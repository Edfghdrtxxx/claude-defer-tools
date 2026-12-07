import { atom, read, update } from 'claude-code'
import type { ElementTable, EngineInterface, Register, RenderChildren, Timer } from 'claude-code'

import type {
  DeferToolsBlock,
  DeferToolsBlockState,
  DeferToolsCatalogTool,
  DeferToolsInstructions,
  DeferToolsSavings,
  DeferToolsSettings,
} from '../types'
import {
  emptySavings,
  reportLines,
  roughTokens,
  sessionRecord,
  statusLine,
  sumRecords,
  toolRow,
  trimRecords,
  savedNow,
  netNow,
  full,
} from './savings'
import type { SessionRecord, Totals } from './savings'
import {
  CHARTS,
  CHART_NAMES,
  STATUS_MODES,
  applyCommand,
  defaultSettings,
  moveChartUp,
  parseSettings,
  matchesAppRule,
  placementOf,
  resetTool,
  settingsText,
  toggleChart,
  toggleTool,
} from './settings'
import type { ChartId } from './settings'
import { aboutTool, firstSentence, placementWords, toolOfFocus } from './about'
import {
  BLOCKS,
  BLOCK_NAMES,
  TOOL,
  TOOL_DESCRIPTION,
  TOOL_NAME,
  blockLine,
  isBlock,
  shortenComputerUse,
  unseenBlock,
  wholeBecause,
} from './condense'
import { FRAMES, FRAME_MS, barRaster, bigNumber, ease, pct, sourceTag, svgPanel, svgSize, T, visualOf, chartName } from './visual'

// Tools whose full schema is sent with every request although most sessions never call them.
// Each is listed behind ToolSearch instead: it stays available, and its schema loads when the
// model asks for it by name. Descriptions are left exactly as the engine computed them.
// The hint after each name goes into one system-prompt line, so the model knows when to load it.
// The person can change the list in the settings view, with /defer-settings, or in the file.
const DEFAULTS: Record<string, string> = {
  Artifact: 'pages, slide decks and documents on claude.ai, and /slides',
  Workflow: 'multi-agent workflow scripts',
  ScheduleWakeup: 'self-paced /loop wake-ups',
  ReportFindings: 'code-review findings, when review instructions name this tool',
  SearchPlugins: 'search the plugin catalog',
  SuggestPluginInstall: 'show a plugin install card',
  SuggestSkills: 'show a skill suggestion card',
  mcp__visualize__read_me: 'setup notes for inline widgets, read before show_widget',
  mcp__visualize__show_widget: 'inline SVG or HTML widgets',
  mcp__ccd_session__read_widget_context: 'read the state of an inline widget',
  // The desktop app's artifacts server. The app-tools rule hides these too, but only a listed name
  // is in the prompt line from the first request: the line can be written before any tool is described.
  'mcp__claude-artifacts__guide': 'rules for writing and publishing an artifact page; read before the first publish',
  'mcp__claude-artifacts__publish_version': 'publish an HTML page as a new artifact or a new version of one',
  'mcp__claude-artifacts__publish_files': 'publish an artifact from files on disk',
  'mcp__claude-artifacts__edit_version': 'change an artifact by replacing text in its page',
  'mcp__claude-artifacts__read_artifact': "read an artifact's HTML",
  'mcp__claude-artifacts__get_artifact': "an artifact's version, title and sharing, without its HTML",
  'mcp__claude-artifacts__list_artifacts': 'list the artifacts you can open',
}

// Hints for tools a person may choose to defer. Any other deferred tool gets the first sentence
// of its own description, so the model always knows what a deferred tool is for.
const HINTS: Record<string, string> = {
  Agent: 'start a subagent for independent parallel work or a search across many files, or fork this session',
  AskUserQuestion: 'ask the user a question with answer buttons, only for a decision that is theirs to make',
  SendUserFile: 'send the user a file card (a report, image or built file) to open here or on another device',
  ReadNotifications:
    "read queued notices (pull-request activity, scheduled triggers, other sessions' messages) when a system notice says some are pending",
  ListAgents: 'list the subagents, teammates and other sessions you can message with SendMessage',
}

const PANE = 'defer-tools-savings'
const COMMAND = 'defer-savings'
const SETTINGS_COMMAND = 'defer-settings'
const STORE_KEY = 'sessions-v1'
// Used only when the home folder is unknown: the settings then live in the mod's store.
const SETTINGS_STORE_KEY = 'settings-v1'

// Change a tag when the fields of its type change: a reload then starts fresh.
const savings = atom({ plugin: 'defer-tools', key: 'savings' } as const, emptySavings(), { shape: 'savings-1' })
const frame = atom({ plugin: 'defer-tools', key: 'frame' } as const, FRAMES)
const playedAt = atom({ plugin: 'defer-tools', key: 'playedAt' } as const, 0)
const settingsAtom = atom({ plugin: 'defer-tools', key: 'settings' } as const, defaultSettings(), { shape: 'settings-3' })
const catalog = atom({ plugin: 'defer-tools', key: 'catalog' } as const, [] as DeferToolsCatalogTool[], {
  shape: 'catalog-3',
})
const view = atom({ plugin: 'defer-tools', key: 'view' } as const, 'charts' as 'charts' | 'settings')
const focusedTool = atom({ plugin: 'defer-tools', key: 'focusedTool' } as const, '')
const explain = atom({ plugin: 'defer-tools', key: 'explain' } as const, false)
const emptyInstructions = (): DeferToolsInstructions => ({
  tool: null,
  isOn: { 'computer-use': false },
  blocks: { 'computer-use': unseenBlock() },
  texts: {},
  firsts: {},
})
const instructions = atom({ plugin: 'defer-tools', key: 'instructions' } as const, emptyInstructions(), {
  shape: 'instructions-4',
})

// The computer-use hook decides and stores one attachment at a time, in the order they arrive: the
// engine can ask about several attachments at once (on a resume, after a reload).
let queue: Promise<void> = Promise.resolve()
// Counts the conversations of this process: /clear and resume start a new one. An attachment that
// arrived in an earlier conversation stores nothing, so the reset never waits for the queue.
let conversation = 0

/** A place in that queue: `before` settles when every earlier place is done; call `done` when finished. */
function takePlace(): { before: Promise<void>; done: () => void } {
  const before = queue
  let done = () => {}
  const mine = new Promise<void>(r => (done = r))
  queue = before.then(() => mine)
  return { before, done }
}

/** The full-text tool's answer when it has no copy to return. */
const MISSING = (key: unknown): string =>
  `defer-tools has no full text for ${JSON.stringify(key ?? null)} in this session, so the full instructions are ` +
  'unavailable. Ask the user before you act in that area.'

const names = (value: unknown): string[] =>
  typeof value === 'string' ? value.split(',').map(s => s.trim()).filter(Boolean) : []

// Read once per process from the options; the settings file decides over them.
let baseSettings: DeferToolsSettings = defaultSettings()
// The default list after the keepInFront and alsoDefer options, and the tools the app-tools rule added.
let defaults = new Set<string>()
// The keepInFront option, and whether the deferAppTools option lets the app-tools rule run.
let keep = new Set<string>()
let appRule = true
// What the settings file said and whether it could be read, for the settings view.
let settingsPath: string | undefined
let settingsProblems: string[] = []
let settingsLoaded: Promise<DeferToolsSettings> | undefined

async function change($: EngineInterface, fn: (s: DeferToolsSavings) => DeferToolsSavings): Promise<DeferToolsSavings> {
  const next = await update($, savings, fn)
  await showStatus($, next)
  return next
}

// The status line counts up (or down) to a new figure over half a second.
let shownNet = 0
let latest: DeferToolsSavings = emptySavings()
let statusTimer: Timer | undefined
let statusMode: DeferToolsSettings['statusLine'] = 'full'
let animate = true
const STATUS_STEPS = 10

async function showStatus($: EngineInterface, s: DeferToolsSavings): Promise<void> {
  if (statusMode === 'off') return
  countStatus($, s)
}

function lineFor(s: DeferToolsSavings, shown?: number): string | undefined {
  return statusLine(s, shown ?? netNow(s), statusMode === 'number' ? 'number' : 'full')
}

function countStatus($: EngineInterface, s: DeferToolsSavings): void {
  latest = s
  const target = netNow(s)
  if (target === shownNet || !animate) {
    shownNet = target
    // Same figure: a running count picks up the new text as it goes; else show it now.
    if (statusTimer === undefined) $.ui.status(lineFor(s))
    return
  }
  const from = shownNet
  shownNet = target
  statusTimer?.cancel()
  statusTimer = undefined
  if (lineFor(s) === undefined) {
    $.ui.status(undefined)
    return
  }
  let step = 1
  $.ui.status(lineFor(s, from + (target - from) * ease(step / STATUS_STEPS)))
  try {
    const timer = $.clock.every(50, () => {
      step += 1
      const done = step >= STATUS_STEPS
      $.ui.status(lineFor(latest, done ? target : from + (target - from) * ease(step / STATUS_STEPS)))
      if (done) {
        timer.cancel()
        if (statusTimer === timer) statusTimer = undefined
      }
    })
    statusTimer = timer
  } catch {
    $.ui.status(lineFor(s))
  }
}

// Plays the pane's animation: the terminal steps through frames, the SVG surfaces run their own.
let playTimer: Timer | undefined

async function play($: EngineInterface): Promise<void> {
  playTimer?.cancel()
  playTimer = undefined
  if (!animate) {
    await update($, frame, () => FRAMES)
    return
  }
  const now = await $.clock.now()
  await update($, playedAt, () => now)
  await update($, frame, () => 0)
  let at = 0
  const timer = $.clock.every(FRAME_MS, () => {
    at += 1
    void update($, frame, () => Math.min(FRAMES, at))
    if (at >= FRAMES) timer.cancel()
  })
  playTimer = timer
}

// Asks Claude Code for its own estimate of each MCP tool's schema (a local estimate, no API call).
async function readEngineEstimates($: EngineInterface): Promise<void> {
  const usage = await $.session.usage({ breakdown: 'summary' })
  const mcp = usage.context.breakdown?.mcpTools ?? []
  if (mcp.length === 0) return
  const byName = new Map(mcp.map(t => [t.name, t]))
  await update($, catalog, rows =>
    rows.map(t => {
      const found = byName.get(t.name)
      return found && found.tokens > 0 ? { ...t, tokens: found.tokens, source: 'engine' as const } : t
    }),
  )
  await change($, s => ({
    ...s,
    tools: s.tools.map(t => {
      const found = byName.get(t.name)
      if (!found || found.tokens <= 0) return t
      return { ...t, tokens: found.tokens, source: 'engine' as const, isLoaded: t.isLoaded || found.isLoaded }
    }),
  }))
}

async function readRecords($: EngineInterface): Promise<Record<string, SessionRecord>> {
  const stored = await $.store.get(STORE_KEY)
  return stored !== null && typeof stored === 'object' ? (stored as Record<string, SessionRecord>) : {}
}

async function readTotals($: EngineInterface): Promise<Totals | undefined> {
  try {
    return sumRecords(await readRecords($))
  } catch {
    return undefined
  }
}

/** Records what a hook saw of a block and keeps that copy for the full-text tool. */
async function noteBlock(
  $: EngineInterface,
  key: DeferToolsBlock,
  original: string,
  shortened: string | null,
  whole: DeferToolsBlockState['whole'],
): Promise<void> {
  await update($, instructions, x => {
    const b = x.blocks[key]
    const seen: DeferToolsBlockState = {
      seen: true,
      original: original.length,
      shortened: shortened === null ? null : shortened.length,
      ...(shortened === null && { whole }),
      // The same copy again leaves the full text the model read where it was.
      ...(b.loaded && shortened !== null && x.texts[key] === original && { loaded: true }),
    }
    return {
      ...x,
      blocks: { ...x.blocks, [key]: seen },
      texts: { ...x.texts, [key]: original },
      firsts: x.firsts[key] === undefined ? { ...x.firsts, [key]: original } : x.firsts,
    }
  })
}

/**
 * A new conversation, or another one resumed: the copies kept belong to the conversation that ended,
 * and the engine asks about the new conversation's attachments again.
 */
async function forgetConversation($: EngineInterface): Promise<void> {
  await update($, instructions, x => ({ ...emptyInstructions(), tool: x.tool, isOn: x.isOn }))
}

/**
 * A summarised conversation: no full text read earlier is in it now, and the engine announces the
 * computer-use instructions again, so the copy it announces next is compared afresh.
 */
async function forgetSummarised($: EngineInterface): Promise<void> {
  await update($, instructions, x => ({
    ...x,
    blocks: Object.fromEntries(
      Object.entries(x.blocks).map(([k, b]) => [k, { ...b, loaded: false }]),
    ) as DeferToolsInstructions['blocks'],
    firsts: {},
  }))
}

/** The report's lines with the instructions' state under a heading of its own. */
const withInstructions = (lines: string[], blocks: string[]): string[] =>
  blocks.length === 0 ? lines : [...lines, '', 'Instructions', ...blocks.map(l => `  ${l}`)]

/** One line per instruction block, for the settings and the savings report. */
async function instructionLines($: EngineInterface, condense: DeferToolsSettings['condense']): Promise<string[]> {
  try {
    const x = await read($, instructions)
    return BLOCKS.map(k => blockLine(k, x.blocks[k], condense[k]))
  } catch {
    return []
  }
}

// ----------------------------------------------------------------------------------------------
// Settings: a JSON file in the home folder's .claude directory

async function findSettingsPath($: EngineInterface): Promise<string | undefined> {
  const home = (await $.env.get('HOME').catch(() => undefined)) ?? (await $.env.get('USERPROFILE').catch(() => undefined))
  if (!home) return undefined
  const sep = home.includes('\\') && !home.includes('/') ? '\\' : '/'
  return `${home.replace(/[\\/]$/, '')}${sep}.claude${sep}defer-tools.json`
}

/** Reads the settings file (or the store), sets the display to match, and returns the settings. */
async function loadSettings($: EngineInterface): Promise<DeferToolsSettings> {
  settingsPath = await findSettingsPath($)
  let raw: unknown
  settingsProblems = []
  try {
    if (settingsPath !== undefined) {
      if (await $.fs.exists(settingsPath)) raw = JSON.parse(String(await $.fs.read(settingsPath)))
    } else raw = (await $.store.get(SETTINGS_STORE_KEY)) ?? undefined
  } catch (error) {
    settingsProblems = [`could not read it (${error instanceof Error ? error.message : 'unknown error'})`]
  }
  const { settings, problems } = parseSettings(raw, baseSettings)
  settingsProblems = [...settingsProblems, ...problems]
  await applyDisplay($, settings)
  return settings
}

function settingsNow($: EngineInterface): Promise<DeferToolsSettings> {
  settingsLoaded ??= loadSettings($).catch(() => baseSettings)
  return settingsLoaded
}

/** Takes the display settings into effect at once: the status line and the animation. */
async function applyDisplay($: EngineInterface, s: DeferToolsSettings): Promise<void> {
  await update($, settingsAtom, () => s)
  statusMode = s.statusLine
  animate = s.animate
  statusTimer?.cancel()
  statusTimer = undefined
  if (s.statusLine === 'off') $.ui.status(undefined)
  else {
    const current = await read($, savings)
    shownNet = netNow(current)
    $.ui.status(lineFor(current))
  }
}

/** Saves the settings and takes what can change now into effect; tool moves wait for /clear. */
async function saveSettings($: EngineInterface, s: DeferToolsSettings): Promise<void> {
  settingsLoaded = Promise.resolve(s)
  await applyDisplay($, s)
  const text = settingsText(s)
  if (settingsPath !== undefined) await $.fs.write(settingsPath, text)
  else await $.store.set(SETTINGS_STORE_KEY, JSON.parse(text))
  // Claude Code asks the hooks again, and takes the new placements at the next /clear or new session.
  try {
    $.ui.invalidate('tool.describe')
  } catch {
    // Without it, the change waits for a new session.
  }
}

async function editSettings($: EngineInterface, fn: (s: DeferToolsSettings) => DeferToolsSettings): Promise<void> {
  await saveSettings($, fn(await settingsNow($)))
}

/** The savings rows for the tools the mod moves behind ToolSearch in this conversation. */
function savingsRows(rows: DeferToolsCatalogTool[], s: DeferToolsSettings): DeferToolsSavings['tools'] {
  return rows
    .filter(t => t.appliedDeferred && (defaults.has(t.name) || s.tools[t.name] === 'defer'))
    .map(t => ({ name: t.name, tokens: t.tokens, source: t.source, wasInFront: !t.engineDeferred, isLoaded: false, isMcp: t.isMcp }))
}

// ----------------------------------------------------------------------------------------------

export const register: Register = (on, options) => {
  keep = new Set(names(options.keepInFront))
  appRule = options.deferAppTools !== false
  defaults = new Set([...Object.keys(DEFAULTS), ...names(options.alsoDefer)].filter(t => !keep.has(t)))
  baseSettings = defaultSettings(options.statusLine !== false, { 'computer-use': options.condenseComputerUse !== false })
  settingsLoaded = undefined

  // Every tool: recorded for the picker, and placed where the person or the default list says.
  on('tool.describe', async ($, e, next) => {
    const result = await next(e)
    const engineDeferred = e.isDeferred === true
    const byRule = appRule && matchesAppRule(e.tool, e.mcpServer, engineDeferred, keep)
    if (byRule) defaults.add(e.tool)
    let s: DeferToolsSettings
    try {
      s = await settingsNow($)
    } catch {
      s = baseSettings
    }
    const { isDeferred, isChosen } = placementOf(e.tool, s, defaults, engineDeferred)
    try {
      // Only the first description counts: an MCP tool behind ToolSearch is described again once loaded,
      // and a changed setting asks again; that placement waits for /clear.
      const rows = await read($, catalog)
      if (!rows.some(t => t.name === e.tool)) {
        const row = toolRow(e.tool, e.description, !engineDeferred)
        await update($, catalog, list => [
          ...list,
          {
            name: e.tool,
            tokens: row.tokens,
            source: row.source,
            isMcp: row.isMcp,
            engineDeferred,
            appliedDeferred: isDeferred,
            byRule,
            about: aboutTool(e.tool, e.description),
          },
        ])
        if (isDeferred && (defaults.has(e.tool) || isChosen))
          await change($, sv => (sv.tools.some(t => t.name === e.tool) ? sv : { ...sv, tools: [...sv.tools, row] }))
      }
    } catch {
      // The display is best effort: the placement below never waits on it.
    }
    if (isDeferred === engineDeferred && !isChosen && !defaults.has(e.tool)) return result
    return { ...result, isDeferred }
  }).catch(($, e, next) => next(e))

  // Name the tools the mod moved behind ToolSearch, so the model knows they exist.
  on('prompt.compose', async ($, e, next) => {
    const result = await next(e)
    // The tools placed in this conversation; before any is described, the ones the settings defer.
    let ours: string[] = []
    try {
      ours = (await read($, savings)).tools.map(t => t.name)
      if (ours.length === 0) {
        const s = await settingsNow($)
        ours = e.tools.filter(t => s.tools[t] === 'defer' || (s.tools[t] === undefined && defaults.has(t)))
      }
    } catch {
      ours = [...defaults]
    }
    const offered = e.tools.filter(tool => ours.includes(tool))
    if (offered.length === 0) return result
    let described = new Map<string, string>()
    if (offered.some(tool => !DEFAULTS[tool] && !HINTS[tool])) {
      try {
        described = new Map((await $.tool.list()).map(t => [t.name, t.description]))
      } catch {
        // Without the list, such a tool is named alone.
      }
    }
    const items = offered
      .map(tool => {
        const hint = DEFAULTS[tool] ?? HINTS[tool] ?? firstSentence(described.get(tool) ?? '').replace(/\.$/, '')
        return hint ? `${tool} (${hint})` : tool
      })
      .join('; ')
    const text =
      `These tools are available behind ToolSearch: ${items}. ` +
      'Before you call one, load it with ToolSearch, query "select:<name>".'
    try {
      await change($, s => ({ ...s, noteTokens: roughTokens(text) }))
    } catch {
      // Best effort.
    }
    return { ...result, sections: [...result.sections, { id: 'defer-tools:note', text, scope: 'session' as const }] }
  }).catch(($, e, next) => next(e))

  // The computer-use server's instructions arrive in this attachment, beside any other server's.
  // Subagents get them whole: the full-text tool is not known to reach them.
  on('prompt.attachment', { type: 'mcp_instructions_delta' }, async ($, e, next) => {
    if (e.agentId !== undefined) return next(e)
    // A place in the queue, taken before any wait so that it follows the order of arrival.
    const { before, done } = takePlace()
    const arrivedIn = conversation
    let result: Awaited<ReturnType<typeof next>> | undefined
    try {
      result = await next(e)
      if (result.text === null) return result
      // An abandoned dispatch stops waiting, and keeps nothing: the model receives none of its answer.
      const stopped = new Promise<void>(r => next.signal.addEventListener('abort', () => r(), { once: true }))
      if (!next.signal.aborted) await Promise.race([before, stopped])
      if (next.signal.aborted || conversation !== arrivedIn) return result
      const x = await read($, instructions)
      const shortened = shortenComputerUse(result.text, x.tool ?? TOOL)
      if (shortened === undefined) return result
      const first = x.firsts['computer-use']
      // A copy that differs from the conversation's first copy, announced again during it, goes whole:
      // the short version the model read earlier points to a full text that has changed. Compared with
      // the first copy, the first copy itself is shortened again when the engine asks about it again
      // (after a reload). The setting is the one read when the session started, or when the plugin was
      // last reloaded.
      const whole =
        wholeBecause(x.isOn['computer-use'], x.tool !== null, shortened.short.length < shortened.original.length) ??
        (first !== undefined && first !== shortened.original ? 'changed' : undefined)
      const isShortened = whole === undefined
      if (next.signal.aborted || conversation !== arrivedIn) return result
      await noteBlock($, 'computer-use', shortened.original, isShortened ? shortened.short : null, whole)
      return isShortened ? { text: shortened.text } : result
    } catch (err) {
      // A lower hook's answer stands; without one, the hook's own .catch asks the chain again.
      if (result !== undefined) return result
      throw err
    } finally {
      done()
    }
  }).catch(($, e, next) => next(e))

  // The full-text tool, answered here ahead of the permission check: it only returns text the
  // session already had. The name is written out so the hook's matcher reads it as is (TOOL).
  on('tool.call', { tool: 'mcp__defer-tools__full_instructions' }, async ($, e) => {
    const key = (e as { key?: unknown }).key
    const x = await read($, instructions)
    const text = isBlock(key) && Object.hasOwn(x.texts, key) ? x.texts[key] : undefined
    if (!isBlock(key) || text === undefined) return { result: MISSING(key) }
    // Shown as loaded only for the main conversation, the one whose requests the display counts, and
    // only while it holds the short version: otherwise nothing was saved to lose.
    await update($, instructions, y =>
      e.agentId === undefined && y.blocks[key].shortened !== null
        ? { ...y, blocks: { ...y.blocks, [key]: { ...y.blocks[key], loaded: true } } }
        : y,
    ).catch(() => undefined)
    return { result: text }
  }).catch(() => ({ deny: MISSING(undefined) }))

  // Each ToolSearch call of the main conversation: a hop that loaded the mod's tools, an empty search,
  // or a search for tools Claude Code defers by itself.
  on('tool.call', { tool: 'ToolSearch' }, async ($, e, next) => {
    const ran = await next(e)
    if (e.agentId !== undefined || ran.deny !== undefined || ran.isError === true) return ran
    const result = ran.result as { matches?: unknown } | undefined
    const matches = Array.isArray(result?.matches) ? result.matches.filter((m): m is string => typeof m === 'string') : []
    const cost = roughTokens(JSON.stringify({ query: e.query, max_results: e.max_results }) + (ran.text ?? ''))
    await change($, s => {
      if (matches.length === 0) return { ...s, emptySearches: s.emptySearches + 1, emptyTokens: s.emptyTokens + cost }
      const ours = new Set(matches.filter(m => s.tools.some(t => t.name === m && t.wasInFront)))
      if (ours.size === 0) return { ...s, otherSearches: s.otherSearches + 1 }
      return {
        ...s,
        hops: s.hops + 1,
        hopTokens: s.hopTokens + cost,
        tools: s.tools.map(t => (ours.has(t.name) ? { ...t, isLoaded: true } : t)),
      }
    })
    return ran
  }).catch(($, e, next) => next(e))

  // Each model request of the main conversation: what it left out, and what the API says it cost.
  on('turn.step', async function* ($, e, next) {
    const before = e.agentId === undefined ? await read($, savings) : undefined
    const response = yield* next(e)
    if (before === undefined) return response
    try {
      const notSent = savedNow(before)
      const usage = response.usage
      const isExtra = response.toolUses.length > 0 && response.toolUses.every(u => u.name === 'ToolSearch')
      await change($, s => ({
        ...s,
        requests: s.requests + 1,
        tokensNotSent: s.tokensNotSent + notSent,
        noteTokensSent: s.noteTokensSent + s.noteTokens,
        firstRequestTokens:
          s.firstRequestTokens ??
          (usage ? usage.input_tokens + usage.cache_read_input_tokens + usage.cache_creation_input_tokens : null),
        extraRequests: s.extraRequests + (isExtra ? 1 : 0),
        extraOutputTokens: s.extraOutputTokens + (isExtra && usage ? usage.output_tokens : 0),
      }))
    } catch {
      // The display is best effort: the request itself is never touched.
    }
    return response
  })

  let hasEngineEstimates = false
  on('turn.complete', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId !== undefined) return result
    try {
      if (!hasEngineEstimates) {
        hasEngineEstimates = true
        await readEngineEstimates($)
      }
      const s = await read($, savings)
      const id = await $.session.id()
      const records = await readRecords($)
      records[id] = sessionRecord(s, await $.clock.now())
      await $.store.set(STORE_KEY, trimRecords(records))
    } catch {
      // Best effort.
    }
    return result
  })

  on('session.start', async ($, e, next) => {
    await $.command.register({ name: COMMAND, description: 'Show the tokens defer-tools saves in this session' })
    await $.command.register({
      name: SETTINGS_COMMAND,
      description: 'Choose which tools defer-tools hides behind ToolSearch, and what its display shows',
      argumentHint:
        '[defer|keep|default <tool>] [charts <list>] [animate on|off] [status full|number|off] [condense computer-use on|off]',
    })
    let s = baseSettings
    try {
      // Read the file afresh: a hand edit since the last session counts.
      settingsLoaded = loadSettings($)
      s = await settingsLoaded
    } catch {
      // The defaults stand.
    }
    try {
      // A reload starts the default list over; the tools the app-tools rule added stay in it.
      if (appRule) for (const t of await read($, catalog)) if (t.byRule && !keep.has(t.name)) defaults.add(t.name)
    } catch {
      // Best effort: the next description adds them again.
    }
    // The session binds at its start: register after core's own start has run.
    const started = await next(e)
    // The tool that returns a shortened block's full text. A block is shortened only once that tool
    // is in the session's tools under the name the short versions give. Registered whether or not
    // computer-use tools are listed yet: MCP servers can join after the session starts.
    let tool: string | null = null
    if (BLOCKS.some(k => s.condense[k])) {
      try {
        const registered = await $.tool.register({
          name: TOOL_NAME,
          description: TOOL_DESCRIPTION,
          inputSchema: {
            type: 'object',
            properties: { key: { type: 'string', enum: [...BLOCKS], description: 'Which block: ' + BLOCKS.join(' or ') } },
            required: ['key'],
          },
          isDeferred: true,
        })
        // The name comes back even when a deny rule withholds the tool or registering timed out:
        // the session's tool list says whether the model can call it.
        const listed = registered.tool === TOOL && (await $.tool.list()).some(t => t.name === TOOL)
        tool = listed ? TOOL : null
      } catch {
        // The block is sent whole.
      }
    }
    await update($, instructions, x => ({ ...x, tool, isOn: { ...s.condense } })).catch(() => undefined)
    return started
  })

  // A /clear starts a new conversation: the counts start over, and tool changes take effect.
  on('session.end', async ($, e, next) => {
    // The computer-use copies kept belong to the conversation that ends, after a /clear and when
    // another conversation is resumed in this process.
    if (e.reason === 'clear' || e.reason === 'resume') {
      conversation++
      await forgetConversation($).catch(() => undefined)
    }
    if (e.reason === 'clear') {
      hasEngineEstimates = false
      try {
        const s = await settingsNow($)
        const rows = await update($, catalog, list =>
          list.map(t => ({ ...t, appliedDeferred: placementOf(t.name, s, defaults, t.engineDeferred).isDeferred })),
        )
        await change($, sv => ({ ...emptySavings(), noteTokens: sv.noteTokens, tools: savingsRows(rows, s) }))
      } catch {
        await change($, sv => ({ ...emptySavings(), noteTokens: sv.noteTokens, tools: sv.tools.map(t => ({ ...t, isLoaded: false })) }))
      }
    }
    return next(e)
  }).catch(($, e, next) => next(e))

  // A summary of the main conversation drops the full text the model read: the display counts the
  // saving again, and the next copy announced is the first of the summarised conversation. A
  // precompute installs nothing, and a skipped compaction leaves the conversation as it is.
  on('session.compact', async ($, e, next) => {
    const result = await next(e)
    if (e.agentId === undefined && e.trigger !== 'precompute' && result.skip === undefined)
      await forgetSummarised($).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  on('command.run', { command: COMMAND }, async $ => {
    await update($, view, () => 'charts' as const)
    redraw($)
    const opened = await $.ui.open({ id: PANE, title: 'Token savings' })
    if (opened.isPlaced) {
      await play($).catch(() => undefined)
      return { text: 'Opened the defer-tools savings pane.' }
    }
    // No surface draws a pane here: answer with the report itself.
    return { text: withInstructions(reportLines(await read($, savings), await readTotals($)), await instructionLines($, (await settingsNow($)).condense)).join('\n') }
  })

  on('command.run', { command: SETTINGS_COMMAND }, async ($, e) => {
    settingsLoaded = loadSettings($)
    const s = await settingsLoaded
    if (e.args.trim() !== '') {
      const done = applyCommand(s, e.args)
      if (done.settings) await saveSettings($, done.settings)
      return { text: done.text }
    }
    await update($, view, () => 'settings' as const)
    redraw($)
    // With the keys, Tab and the arrows walk the rows and each row says what its tool does.
    const opened = await $.ui.open({ id: PANE, title: 'defer-tools settings', focus: true })
    if (opened.isPlaced) return { text: 'Opened the defer-tools settings.' }
    return { text: settingsReport(s, await read($, catalog), await instructionLines($, s.condense)) }
  })

  // The terminal has no pointer to hover with: the row under the keyboard focus explains its tool.
  on('ui.focus', { requestId: PANE }, async ($, e, next) => {
    const result = await next(e)
    if (result.deny === undefined) await update($, focusedTool, () => toolOfFocus(e.element)).catch(() => undefined)
    return result
  }).catch(($, e, next) => next(e))

  on('ui.render', { component: 'Pane', requestId: PANE }, async ($, e) => {
    if ((await read($, view)) === 'settings') {
      const { Box, Text, Button, Select } = $.ui.resolve(e) as ElementTable<'desktop'>
      const s = await read($, settingsAtom)
      const rows = [...(await read($, catalog))].sort((a, b) => b.tokens - a.tokens || a.name.localeCompare(b.name))
      const NAME = 40
      // Under the name column: the button's width and the gap before the name.
      const ABOUT_INDENT = e.surface === 'terminal' ? 11 : 12
      const focused = await read($, focusedTool)
      const blockLines = await instructionLines($, s.condense)
      const pending = rows.filter(t => placementOf(t.name, s, defaults, t.engineDeferred).isDeferred !== t.appliedDeferred)
      const nextSaved = rows.reduce((sum, t) => {
        const isDeferred = placementOf(t.name, s, defaults, t.engineDeferred).isDeferred
        return isDeferred && !t.engineDeferred ? sum + t.tokens : sum
      }, 0)
      return (
        <Box flexDirection="column">
          <Text bold>TOOLS</Text>
          <Text dimColor>
            Hidden tools wait behind ToolSearch and load when the model asks. Tokens are per request; changes apply from
            the next /clear or new session.
          </Text>
          <Text dimColor>
            {e.surface === 'terminal'
              ? 'Move with Tab or the arrow keys: the tool you are on says what it does.'
              : 'Point at a tool to see what it does.'}
          </Text>
          <Text>
            With these choices: about <Text bold color="#3987e5">{full(nextSaved)}</Text> schema tokens kept out of every
            request{pending.length > 0 ? ` · ${pending.length} change${pending.length === 1 ? '' : 's'} waiting for /clear` : ''}
          </Text>
          {rows.length === 0 && <Text dimColor>No tools described yet: send a first message, then open this again.</Text>}
          {rows.map((t, i) => {
            const { isDeferred, isChosen } = placementOf(t.name, s, defaults, t.engineDeferred)
            const isPending = isDeferred !== t.appliedDeferred
            // Each row is a hover scope: the pointer on it lights the name and shows the line under it,
            // which the keyboard focus shows too (the terminal's way in).
            return (
              <Box key={`row:${t.name}`} flexDirection="column">
              <Box flexDirection="row">
                <Button
                  key={`tool:${t.name}`}
                  label={isDeferred ? 'Hidden' : 'Loaded'}
                  variant={isDeferred ? 'primary' : undefined}
                  autoFocus={i === 0 ? true : undefined}
                  onPress={() => editSettings($, x => toggleTool(x, t.name, isDeferred)).catch(() => undefined)}
                />
                <Box width={NAME} marginLeft={1}>
                  <Text hover={{ bold: true, color: 'suggestion' }}>{chartName(t.name, NAME - 1)}</Text>
                </Box>
                <Box width={8} justifyContent="flex-end">
                  <Text>{full(t.tokens)}</Text>
                </Box>
                <Text dimColor>
                  {' '}
                  {sourceTag(t.source)}
                  {t.engineDeferred ? ' · Claude Code hides it too' : ''}
                  {isPending ? ` · now ${t.appliedDeferred ? 'hidden' : 'loaded'}` : ''}{isChosen ? ' ' : ''}
                </Text>
                {isChosen && (
                  <Button
                    key={`reset:${t.name}`}
                    label="Default"
                    dimColor
                    onPress={() => editSettings($, x => resetTool(x, t.name)).catch(() => undefined)}
                  />
                )}
              </Box>
              <Box
                display={focused === t.name ? 'flex' : 'none'}
                hover={{ display: 'flex' }}
                flexDirection="column"
                marginLeft={ABOUT_INDENT}
              >
                <Text>{t.about}</Text>
                <Text dimColor>
                  {placementWords(isDeferred)} · {full(t.tokens)} tokens per request
                </Text>
              </Box>
              </Box>
            )
          })}
          <Text> </Text>
          <Text bold>INSTRUCTIONS</Text>
          <Text dimColor>
            The short computer-use instructions tell the model to load the full text with a tool before a computer-use call,
            unless it is in the conversation. Changes apply from the next new session, or earlier if the plugin is
            reloaded.
          </Text>
          {BLOCKS.map((k: DeferToolsBlock, i) => (
            <Box key={`block:${k}`} flexDirection="column">
              <Box flexDirection="row">
                <Button
                  key={`condense:${k}`}
                  label={s.condense[k] ? 'Shorten' : 'Whole'}
                  variant={s.condense[k] ? 'primary' : undefined}
                  onPress={() => editSettings($, x => ({ ...x, condense: { ...x.condense, [k]: !x.condense[k] } })).catch(() => undefined)}
                />
                <Box width={NAME} marginLeft={1}>
                  <Text>{BLOCK_NAMES[k]}</Text>
                </Box>
              </Box>
              <Box marginLeft={ABOUT_INDENT}>
                <Text dimColor>{blockLines[i] ?? ''}</Text>
              </Box>
            </Box>
          ))}
          <Text> </Text>
          <Text bold>DISPLAY</Text>
          <Text dimColor>Display changes apply at once.</Text>
          {[...s.charts, ...CHARTS.filter(c => !s.charts.includes(c))].map((c: ChartId) => {
            const isShown = s.charts.includes(c)
            return (
              <Box flexDirection="row">
                <Button
                  key={`chart:${c}`}
                  label={isShown ? 'Shown' : 'Hidden'}
                  variant={isShown ? 'primary' : undefined}
                  onPress={() => editSettings($, x => toggleChart(x, c)).catch(() => undefined)}
                />
                <Box width={NAME} marginLeft={1}>
                  <Text dimColor={!isShown}>{isShown ? `${s.charts.indexOf(c) + 1}. ${CHART_NAMES[c]}` : `   ${CHART_NAMES[c]}`}</Text>
                </Box>
                {isShown && s.charts.indexOf(c) > 0 && (
                  <Button key={`up:${c}`} label="Move up" dimColor onPress={() => editSettings($, x => moveChartUp(x, c)).catch(() => undefined)} />
                )}
              </Box>
            )
          })}
          <Box flexDirection="row">
            <Button
              key="animate"
              label={s.animate ? 'On' : 'Off'}
              variant={s.animate ? 'primary' : undefined}
              onPress={() => editSettings($, x => ({ ...x, animate: !x.animate })).catch(() => undefined)}
            />
            <Text> Animation (count-up and growing bars)</Text>
          </Box>
          <Select
            key="status"
            label="Status line: "
            value={s.statusLine}
            options={STATUS_MODES.map(m => ({
              value: m,
              label: m === 'full' ? 'number and ToolSearch counts' : m === 'number' ? 'number only' : 'off',
            }))}
            onSelect={value =>
              void editSettings($, x => ({ ...x, statusLine: value as DeferToolsSettings['statusLine'] })).catch(() => undefined)
            }
          />
          <Text> </Text>
          <Text dimColor>
            Saved in {settingsPath ?? "the mod's own store (no home folder found)"}
            {settingsProblems.length > 0 ? `; skipped: ${settingsProblems.join('; ')}` : ''}
          </Text>
          <Box flexDirection="row">
            <Button key="back" label="Back to charts" onPress={() => showCharts($).catch(() => undefined)} />
          </Box>
        </Box>
      )
    }

    const s = await read($, savings)
    const settings = await read($, settingsAtom)
    const known = new Map((await read($, catalog)).map(t => [t.name, t.about]))
    const base = visualOf(s)
    const v = { ...base, tools: base.tools.map(t => ({ ...t, about: known.get(t.name) ?? aboutTool(t.name, '') })) }

    // Terminal: big block digits and coloured bars, stepped frame by frame.
    if (e.surface === 'terminal') {
      const { Box, Text, Button, Raster } = $.ui.resolve(e) as ElementTable<'terminal'>
      const p = ease((await read($, frame)) / FRAMES)
      const isExplaining = await read($, explain)
      const LABEL = 24
      const barW = Math.max(10, Math.min(48, e.props.bodyColumns - LABEL - 24))
      const label = (text: string) => <Text>{(text.length > LABEL - 1 ? `${text.slice(0, LABEL - 2)}…` : text).padEnd(LABEL)}</Text>
      const buttons = (
        <Box flexDirection="row">
          <Button key="replay" label="Replay" onPress={() => play($).catch(() => undefined)} />
          <Text> </Text>
          <Button key="refresh" label="Refresh estimates" onPress={() => readEngineEstimates($).catch(() => undefined)} />
          <Text> </Text>
          <Button key="settings" label="Settings" onPress={() => showSettings($).catch(() => undefined)} />
          <Text> </Text>
          <Button
            key="explain"
            label={isExplaining ? 'Hide tool notes' : 'What do these tools do?'}
            onPress={() => void update($, explain, x => !x).catch(() => undefined)}
          />
        </Box>
      )
      if (v.isEmpty)
        return (
          <Box flexDirection="column">
            <Text>No tool from the list was in front in this session, so defer-tools saves nothing here yet.</Text>
            {buttons}
          </Box>
        )
      const maxTool = Math.max(1, ...v.tools.map(t => t.tokens))
      const total = Math.max(1, v.session.notSent)
      const costShare = (p * v.session.overhead) / total
      const costBump = v.session.overhead > 0 ? Math.max(0, 0.5 / barW - costShare) : 0
      const blocks: Record<ChartId, () => RenderChildren[]> = {
        hero: () => [
          <Text dimColor>SAVED ON EVERY REQUEST (NET)</Text>,
          <Box flexDirection="row" alignItems="flex-end">
            <Raster key="hero" {...bigNumber(Math.round(v.net * p), T.saved)} />
            <Text> tokens</Text>
          </Box>,
          <Text dimColor>
            {full(v.schemas)} schema tokens minus {full(v.note)} for the prompt line (est.)
          </Text>,
        ],
        firstRequest: () =>
          v.before
            ? [
                <Text dimColor>FIRST REQUEST OF THIS CONVERSATION</Text>,
                <Box flexDirection="row">
                  {label('Without defer-tools')}
                  <Raster key="without" {...barRaster(barW, [{ fraction: p, color: T.without }])} />
                  <Text> {full(Math.round(v.before.without * p))} (about)</Text>
                </Box>,
                <Box flexDirection="row">
                  {label('With defer-tools')}
                  <Raster key="with" {...barRaster(barW, [{ fraction: (p * v.before.with) / Math.max(1, v.before.without), color: T.saved }])} />
                  <Text> {full(Math.round(v.before.with * p))} (live)</Text>
                </Box>,
                <Text color="#3987e5">
                  {''.padEnd(LABEL)}
                  {full(v.before.without - v.before.with)} fewer tokens ({pct(v.before.without - v.before.with, v.before.without)} smaller)
                </Text>,
              ]
            : [],
        perTool: () => [
          <Text dimColor>PER TOOL, TOKENS PER REQUEST</Text>,
          ...v.tools.flatMap(t => [
            <Box flexDirection="row">
              {label(chartName(t.name, LABEL - 1))}
              <Raster key={`tool-${t.name}`} {...barRaster(barW, [{ fraction: (p * t.tokens) / maxTool, color: t.isLoaded ? T.loaded : T.saved }])} />
              <Text> {full(t.tokens)} </Text>
              <Text dimColor>
                {sourceTag(t.source)}
                {t.isLoaded ? ' · loaded' : ''}
              </Text>
            </Box>,
            // The terminal has no hover: one press shows a line under each tool on what it does.
            ...(isExplaining
              ? [
                  <Text dimColor>
                    {''.padEnd(LABEL)}
                    {t.about}
                  </Text>,
                ]
              : []),
          ]),
          ...(v.notCounted.length > 0 ? [<Text dimColor>Not counted (Claude Code defers them anyway): {v.notCounted.join(', ')}</Text>] : []),
        ],
        conversation: () => [
          <Text dimColor>
            THIS CONVERSATION · {v.session.requests} REQUEST{v.session.requests === 1 ? '' : 'S'}
          </Text>,
          <Box flexDirection="row">
            {label('Net saved, all requests')}
            <Raster
              key="session"
              {...barRaster(barW, [
                // The cost gets at least half a cell so it shows; the net gives up that much.
                { fraction: Math.max(0, (p * Math.max(0, v.session.net)) / total - costBump), color: T.saved },
                { fraction: costShare + costBump, color: T.cost },
              ])}
            />
            <Text> {full(Math.round(v.session.net * p))} net</Text>
          </Box>,
          <Box flexDirection="row">
            <Text>{''.padEnd(LABEL)}</Text>
            <Text color="#3987e5">■</Text>
            <Text dimColor> net  </Text>
            <Text color="#d95926">■</Text>
            <Text dimColor>
              {' '}taken back {full(v.session.overhead)} ({pct(v.session.overhead, v.session.notSent)})
            </Text>
          </Box>,
        ],
        toolSearch: () => [
          <Text>
            {'ToolSearch  '}
            <Text bold>{Math.round(v.session.hops * p)}</Text>
            {` hop${v.session.hops === 1 ? '' : 's'} (~${full(v.session.hopTokens)} est.)  ·  `}
            <Text bold>{Math.round(v.session.empty * p)}</Text>
            {` empty (~${full(v.session.emptyTokens)} est.)  ·  `}
            <Text bold>{Math.round(v.session.extra * p)}</Text>
            {` extra request${v.session.extra === 1 ? '' : 's'} (${full(v.session.extraOut)} out, live)`}
          </Text>,
        ],
      }
      const shown = settings.charts.map(c => blocks[c]()).filter(b => b.length > 0)
      return (
        <Box flexDirection="column">
          {shown.flatMap((b, i) => (i === 0 ? b : [<Text> </Text>, ...b]))}
          {shown.length === 0 && <Text dimColor>Every chart is hidden: press Settings to show some.</Text>}
          <Text> </Text>
          <Text dimColor>live = API usage · table = README (2.1.318) · CC est. = Claude Code's estimate · rough = text ÷ 4</Text>
          {buttons}
        </Box>
      )
    }

    // Desktop, VS Code and mobile: one SVG with its own animation.
    const { Box, Button, Svg } = $.ui.resolve(e) as ElementTable<'desktop'>
    let isPlaying = false
    try {
      isPlaying = settings.animate && (await $.clock.now()) - (await read($, playedAt)) < 2000
    } catch {
      isPlaying = false
    }
    const totals = await readTotals($)
    const blocks = await instructionLines($, settings.condense)
    const source = svgPanel(v, { animate: isPlaying, charts: settings.charts })
    const { width, height } = svgSize(source)
    return (
      <Box flexDirection="column">
        <Svg source={source} width={width} height={height} alt={withInstructions(reportLines(s, totals), blocks).join('\n')} isInteractive />
        <Box flexDirection="row">
          <Button key="replay" label="Replay" onPress={() => play($).catch(() => undefined)} />
          <Button key="refresh" label="Refresh estimates" onPress={() => readEngineEstimates($).catch(() => undefined)} />
          <Button key="settings" label="Settings" onPress={() => showSettings($).catch(() => undefined)} />
        </Box>
      </Box>
    )
  })
}

/**
 * Asks for the pane again after the view changes. Reading `view` while drawing should be enough,
 * but in a desktop session whose plugin was updated while the pane was open, /defer-settings
 * left the charts on screen under the settings title.
 */
function redraw($: EngineInterface): void {
  try {
    $.ui.invalidate('ui.render')
  } catch {
    // An engine without it draws on the next change anyway.
  }
}

async function showSettings($: EngineInterface): Promise<void> {
  settingsLoaded = loadSettings($)
  await settingsLoaded
  await update($, view, () => 'settings' as const)
  redraw($)
}

async function showCharts($: EngineInterface): Promise<void> {
  await update($, view, () => 'charts' as const)
  redraw($)
  await play($)
}

/** The settings as text, where no pane can be drawn. */
function settingsReport(s: DeferToolsSettings, rows: DeferToolsCatalogTool[], blocks: string[]): string {
  const lines = ['defer-tools settings', '', 'Tools (hidden = behind ToolSearch; changes apply from the next /clear or new session):']
  for (const t of [...rows].sort((a, b) => b.tokens - a.tokens)) {
    const { isDeferred, isChosen } = placementOf(t.name, s, defaults, t.engineDeferred)
    lines.push(`  ${isDeferred ? 'hidden' : 'loaded'}  ${t.name}: ${full(t.tokens)} (${sourceTag(t.source)})${isChosen ? ', your choice' : ''}`)
    lines.push(`          ${t.about}`)
  }
  lines.push('', 'Instructions (shortening applies from the next new session, or earlier if the plugin is reloaded):')
  for (const k of BLOCKS) lines.push(`  ${s.condense[k] ? 'shorten' : 'whole  '}  ${k}`)
  lines.push(...blocks.map(l => `          ${l}`))
  lines.push('', `Charts, in order: ${s.charts.join(', ') || 'none'}`, `Animation: ${s.animate ? 'on' : 'off'}`, `Status line: ${s.statusLine}`)
  lines.push(
    '',
    `Change one with /${SETTINGS_COMMAND} keep <tool>, defer <tool>, condense computer-use on|off, charts <list>, animate on|off or status full|number|off.`,
  )
  return lines.join('\n')
}
