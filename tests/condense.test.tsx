import { expect, test } from 'claude-code/testing'
import type { TestBody } from 'claude-code/testing'

import { CU_SENTENCE, TOOL, computerUseShort, shortenComputerUse } from '../hooks/condense'
import { applyCommand, defaultSettings, parseSettings } from '../hooks/settings'

const FILE = '/home/t/.claude/defer-tools.json'

// Test data shaped like the attachment the engine renders for `mcp_instructions_delta`: a heading,
// then one `## <server>` block per server, with a blank line between them as the engine writes them.
// The computer-use body here is short stand-in text.
const body = (extra = '') =>
  [
    '## computer-use',
    'The `app_*` tools act on one granted app.',
    '',
    `${CU_SENTENCE}. It lets you take screenshots of the user's desktop.`,
    '**Link safety.** Never click web links with computer-use tools.',
    '**Financial actions - do not execute trades or move money.**',
    // Long enough that the short version is shorter, as the real block (about 6,250 characters) is.
    ...Array.from({ length: 40 }, (_, i) => `Filler line ${i} of the stand-in body, which only gives the block its length.`),
    ...(extra ? [extra] : []),
  ].join('\n')
const HEADING = '# MCP Server Instructions\nThe following MCP servers have provided instructions for how to use their tools and resources:'
const DOCS = '## docs\nDocs instructions stay as they are.'
const EASEL = '## easel\nTools registered by the easel plugin through $.tool.register.'
const attachment = (cu: string) => [HEADING, DOCS, cu, EASEL].join('\n\n')
// The same computer-use text as the last server's block.
const attachmentLast = (cu: string) => [HEADING, DOCS, cu].join('\n\n')
const CU_BODY = body()
const ATTACHMENT = attachment(CU_BODY)

const harness = (
  on: Parameters<TestBody>[1],
  file: Record<string, unknown> | undefined,
  registered: (name: string) => string | Error = name => `mcp__defer-tools__${name}`,
  opts: { isPanePlaced?: boolean; isListed?: boolean; gate?: Promise<void> } = {},
) => {
  const files = new Map<string, string>(file ? [[FILE, JSON.stringify(file)]] : [])
  on('env.get', (_, e) => ({ value: e.name === 'HOME' ? '/home/t' : undefined }))
  on('fs.exists', (_, e) => ({ value: files.has(e.path) }))
  on('fs.read', (_, e) => ({ value: files.get(e.path) ?? '' }))
  on('fs.write', (_, e) => {
    files.set(e.path, e.text)
    return { value: undefined }
  })
  on('ui.status', () => ({ value: undefined }))
  on('ui.invalidate', () => ({ value: undefined }))
  on('ui.open', () => ({ value: { isPlaced: opts.isPanePlaced ?? false } }) as never)
  on('command.register', (_, e) => ({ value: { command: e.name } }))
  const asked: string[] = []
  on('tool.register', (_, e) => {
    asked.push(e.name)
    const answer = registered(e.name)
    if (answer instanceof Error) throw answer
    return { value: { tool: answer } }
  })
  // The session's tools: the full-text tool is in them unless a test says a deny rule took it out.
  on('tool.list', () => ({
    value: asked.length > 0 && opts.isListed !== false ? [{ name: TOOL, description: 'Full text.', mcp: true }] : [],
  }))
  on('session.start', (_, e) => ({ cwd: e.cwd }))
  on('session.end', (_, e) => ({ sessionId: e.sessionId }))
  on('session.compact', (_, e) => ({ messages: e.messages }) as never)
  on('prompt.attachment', async (_, e) => {
    // The older copy in the ordering test is answered last.
    if (opts.gate && e.text?.includes('OLD COPY')) await opts.gate
    return { text: e.text }
  })
  on('prompt.compose', () => ({ sections: [] }))
  return { files, asked }
}

const START = { cwd: '/w', surface: 'desktop', isInteractive: true } as const
const TRANSCRIPT = [{ role: 'user', text: 'Open Notes.', toolUses: [] }] as never
const ORIGIN = { kind: 'engine' } as const
const PRESENTATION = { layout: 'main', columns: 100 } as never
const run = (command: string, args = '') => ({ command, args, origin: { kind: 'composer' } as never, presentation: PRESENTATION })
const deliver = ($: Parameters<TestBody>[0], text: string, agentId?: string) =>
  $.prompt.attachment({ type: 'mcp_instructions_delta', text, origin: ORIGIN, ...(agentId && { agentId }) })
const fullText = async ($: Parameters<TestBody>[0], key: unknown) => String((await $.tool.call({ tool: TOOL, key } as never)).result)
const settingsText = async ($: Parameters<TestBody>[0]) => String((await $.command.run(run('defer-settings'))).text)

test('the computer-use block is cut out exactly, and the short version says how to load the full text', () => {
  const done = shortenComputerUse(ATTACHMENT, TOOL)!
  expect(done.original).toBe(CU_BODY)
  // The blank lines between the blocks stay.
  expect(done.text).toBe([HEADING, DOCS, computerUseShort(TOOL), EASEL].join('\n\n'))
  expect(shortenComputerUse(attachmentLast(CU_BODY), TOOL)!.original).toBe(CU_BODY)
  expect(done.text).not.toContain('The `app_*` tools act on one granted app.')
  const short = computerUseShort(TOOL)
  // Word for word: the condition names a result of the tool, which the model can see.
  expect(short).toBe(
    "## computer-use\nThis server's rules (tool choice, access, app tiers, links, money) are behind a tool. Before any mcp__computer-use__* call, including the ToolSearch that loads those tools: unless a result of mcp__defer-tools__full_instructions is in this conversation (a summary or the computer-use skill does not count), load that tool with the ToolSearch query \"select:mcp__defer-tools__full_instructions\", call it with {\"key\": \"computer-use\"} and follow its text. If that fails, ask the user before you use computer use.",
  )
  expect(short.length).toBeGreaterThan(500)
  expect(short.length).toBeLessThan(800)

  // The block runs to the note on disconnected servers when it is the last one.
  const last = shortenComputerUse(`${CU_BODY}\n\nThe following MCP servers have disconnected. Their instructions above no longer apply:\nold`, TOOL)!
  expect(last.original).toBe(CU_BODY)
  expect(last.text).toContain(`${computerUseShort(TOOL)}\n\nThe following MCP servers have disconnected.`)
  expect(shortenComputerUse('## docs\nnothing here', TOOL)).toBeUndefined()
  // A computer-use heading without the engine's own opening sentence is not the block the short version describes.
  expect(shortenComputerUse(ATTACHMENT.replace(CU_SENTENCE, 'Some other server text'), TOOL)).toBeUndefined()
})

test('the settings file and the command words turn the block on or off', () => {
  const base = defaultSettings()
  expect(base.condense).toEqual({ 'computer-use': true })
  const { settings, problems } = parseSettings({ condense: { 'desktop-app': true, 'computer-use': false } }, base)
  expect(settings.condense).toEqual({ 'computer-use': false })
  expect(problems).toEqual(['condense: unknown block "desktop-app"'])
  expect(parseSettings({ condense: { 'computer-use': 'no' } }, base).problems).toEqual(['condense.computer-use: use true or false'])
  expect(applyCommand(base, 'condense computer-use off').settings?.condense['computer-use']).toBe(false)
  expect(applyCommand(base, 'condense desktop-app on').settings).toBeUndefined()
})

test('shortened in the attachment, the full text returned by the tool, and the display follows', async ($, on) => {
  const { asked } = harness(on, undefined)
  await $.session.start(START)
  expect(asked).toEqual(['full_instructions'])

  const { text } = await deliver($, ATTACHMENT)
  expect(text).toBe(shortenComputerUse(ATTACHMENT, TOOL)!.text)

  // A subagent's copy is left whole.
  expect((await deliver($, ATTACHMENT, 'a1')).text).toBe(ATTACHMENT)

  const short = computerUseShort(TOOL).length
  const fewer = Math.ceil((CU_BODY.length - short) / 4).toLocaleString('en-US')
  const shortened = `Computer-use instructions: shortened from ${CU_BODY.length.toLocaleString('en-US')} to ${short.toLocaleString('en-US')} characters, about ${fewer} tokens fewer per request (rough estimate)`
  expect(await settingsText($)).toContain(shortened)
  expect((await $.command.run(run('defer-savings'))).text).toContain('Instructions\n  Computer-use instructions: shortened from')

  // A key with no copy, including names every object has, says the full text is unavailable.
  for (const key of ['desktop-app', '__proto__', 'toString', undefined]) {
    const miss = await fullText($, key)
    expect(miss).toContain('so the full instructions are unavailable. Ask the user before you act in that area.')
    expect(miss).not.toContain('complete')
  }

  expect(await fullText($, 'computer-use')).toBe(CU_BODY)
  expect(await settingsText($)).toContain('Computer-use instructions: full text loaded in this conversation; no saving now')

  // The same text as the last server's block is the same copy: shortened, not counted as changed.
  expect((await deliver($, attachmentLast(CU_BODY))).text).toBe(shortenComputerUse(attachmentLast(CU_BODY), TOOL)!.text)

  // A new conversation, after a /clear or a resume, starts with no copy: the engine asks again.
  for (const reason of ['clear', 'resume'] as const) {
    await $.session.end({ reason, sessionId: 's', resume: { id: 's' } })
    expect(await settingsText($)).toContain('Computer-use instructions: not seen by any hook in this session')
    expect(await fullText($, 'computer-use')).toContain('unavailable')
    // A changed copy in the new conversation is not compared with the old one.
    const next = attachment(body(`After ${reason}.`))
    expect((await deliver($, next)).text).toBe(shortenComputerUse(next, TOOL)!.text)
  }
  // A summary of this conversation drops the full text: the saving is shown again.
  await fullText($, 'computer-use')
  // A precompute installs nothing, and a subagent's summary is not the main conversation's.
  await $.session.compact({ trigger: 'precompute', messages: TRANSCRIPT })
  await $.session.compact({ trigger: 'manual', messages: TRANSCRIPT, agentId: 'a1' })
  expect(await settingsText($)).toContain('full text loaded in this conversation')
  await $.session.compact({ trigger: 'manual', messages: TRANSCRIPT })
  expect(await settingsText($)).toContain('Computer-use instructions: shortened from')
})

test('the setting taken at the session start decides, so asking again gives the same answer', async ($, on) => {
  harness(on, undefined)
  await $.session.start(START)
  await $.command.run(run('defer-settings', 'condense computer-use off'))
  expect((await deliver($, ATTACHMENT)).text).toBe(shortenComputerUse(ATTACHMENT, TOOL)!.text)
})

test('a changed copy announced during the conversation goes whole, and the tool returns the new copy', async ($, on) => {
  harness(on, undefined)
  await $.session.start(START)
  await deliver($, ATTACHMENT)
  const changed = attachment(body('A line the app added.'))
  expect((await deliver($, changed)).text).toBe(changed)
  expect(await settingsText($)).toContain('Computer-use instructions: sent whole (the app sent a changed copy during the conversation)')
  expect(await fullText($, 'computer-use')).toBe(body('A line the app added.'))
  // The copy in the conversation is whole: reading the full text saves nothing to lose.
  expect(await settingsText($)).toContain('sent whole (the app sent a changed copy during the conversation)')
  // Asked again about the first copy (after a reload of any mod), the engine gets the same short answer,
  // while the tool keeps returning the newest copy.
  expect((await deliver($, ATTACHMENT)).text).toBe(shortenComputerUse(ATTACHMENT, TOOL)!.text)
  expect((await deliver($, changed)).text).toBe(changed)
  expect(await fullText($, 'computer-use')).toBe(body('A line the app added.'))
})

test('attachments asked about at once are decided one at a time, in the order they arrived', async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  harness(on, undefined, undefined, { gate })
  await $.session.start(START)
  // The older copy's own answer comes last, yet it is decided first.
  const old = attachment(body('OLD COPY'))
  const changed = attachment(body('NEW COPY'))
  const answers = Promise.all([deliver($, old), deliver($, changed)])
  release()
  const [first, second] = await answers
  expect(first.text).toBe(shortenComputerUse(old, TOOL)!.text)
  expect(second.text).toBe(changed)
  expect(await fullText($, 'computer-use')).toBe(body('NEW COPY'))
})

test("a /clear while an attachment waits: the old conversation's copy is not kept", async ($, on) => {
  let release = () => {}
  const gate = new Promise<void>(r => (release = r))
  harness(on, undefined, undefined, { gate })
  await $.session.start(START)
  const waiting = deliver($, attachment(body('OLD COPY')))
  await $.session.end({ reason: 'clear', sessionId: 's', resume: { id: 's' } })
  release()
  await waiting
  expect(await fullText($, 'computer-use')).toContain('unavailable')
  expect(await settingsText($)).toContain('Computer-use instructions: not seen by any hook in this session')
})

test('after a summary, the next copy announced is compared afresh', async ($, on) => {
  harness(on, undefined)
  await $.session.start(START)
  await deliver($, ATTACHMENT)
  const changed = attachment(body('A line the app added.'))
  expect((await deliver($, changed)).text).toBe(changed)
  await $.session.compact({ trigger: 'manual', messages: TRANSCRIPT })
  expect((await deliver($, changed)).text).toBe(shortenComputerUse(changed, TOOL)!.text)
})

test('when the tool is not in the session (a deny rule) or cannot be registered, the block is sent whole', async ($, on) => {
  harness(on, undefined, undefined, { isListed: false })
  await $.session.start(START)
  expect((await deliver($, ATTACHMENT)).text).toBe(ATTACHMENT)
  expect(await settingsText($)).toContain(`Computer-use instructions: sent whole (${TOOL} is not in this session's tools)`)
})

test('when registering fails, the block is sent whole', async ($, on) => {
  harness(on, undefined, () => new Error('refused'))
  await $.session.start(START)
  expect((await deliver($, ATTACHMENT)).text).toBe(ATTACHMENT)
  expect(await settingsText($)).toContain(`Computer-use instructions: sent whole (${TOOL} is not in this session's tools)`)
})

test('when the engine cut the server texts to save room, the attachment is left as it is and nothing is kept', async ($, on) => {
  harness(on, undefined)
  await $.session.start(START)
  const cut = ATTACHMENT.replace(
    'for how to use their tools and resources:',
    "for how to use their tools and resources. To save room, some are cut, and [cut short] marks where a server's text stops:",
  )
  expect((await deliver($, cut)).text).toBe(cut)
  expect(await fullText($, 'computer-use')).toContain('unavailable')
  expect(await settingsText($)).toContain('Computer-use instructions: not seen by any hook in this session')
})

test('a block without the engine sentence is left as it is and shows as not seen', async ($, on) => {
  harness(on, undefined)
  await $.session.start(START)
  const other = ATTACHMENT.replace(CU_SENTENCE, 'Some other server text')
  expect((await deliver($, other)).text).toBe(other)
  expect(await settingsText($)).toContain('Computer-use instructions: not seen by any hook in this session, so nothing was changed')
})

test('with shortening off, no tool is registered and the attachment is untouched', async ($, on) => {
  const { asked } = harness(on, { condense: { 'computer-use': false } })
  await $.session.start(START)
  expect(asked).toEqual([])
  expect((await deliver($, ATTACHMENT)).text).toBe(ATTACHMENT)
  expect(await settingsText($)).toContain('Computer-use instructions: sent whole (shortening was off when they arrived)')
})

test('the settings view has a button that saves the choice', async ($, on) => {
  const { files } = harness(on, undefined, undefined, { isPanePlaced: true })
  await $.session.start(START)
  await $.command.run(run('defer-settings'))
  const ui = await $.ui.mount({
    plugin: 'defer-tools',
    component: 'Pane',
    requestId: 'defer-tools-savings',
    surface: 'desktop',
    props: { title: 'defer-tools settings', isFocused: false, bodyColumns: 110, placement: 'dock', scroll: { offset: 0, bodyRows: 60 }, view: {} },
  } as never)
  expect((await ui.find({ type: 'Button', key: 'condense:computer-use' }))?.props.label).toBe('Shorten')
  await ui.press({ key: 'condense:computer-use' })
  expect(JSON.parse(files.get(FILE)!).condense).toEqual({ 'computer-use': false })
  expect((await ui.find({ type: 'Button', key: 'condense:computer-use' }))?.props.label).toBe('Whole')
  await ui.unmount()
})
