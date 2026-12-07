// The computer-use instructions, which the desktop app adds to every session, replaced by a short
// version; the model loads the full text with a tool. The full text is taken from the hook that
// sees the block, at run time, so it is always the running build's own text.

import type { DeferToolsBlock, DeferToolsBlockState } from '../types'
import { full, roughTokens } from './savings'

export type Block = DeferToolsBlock

export const BLOCKS: readonly Block[] = ['computer-use']

export const BLOCK_NAMES: Record<Block, string> = {
  'computer-use': 'Computer-use instructions',
}

export const isBlock = (v: unknown): v is Block => typeof v === 'string' && (BLOCKS as readonly string[]).includes(v)

/** The short name the mod registers; the model calls it as `mcp__defer-tools__full_instructions`. */
export const TOOL_NAME = 'full_instructions'
export const TOOL = `mcp__defer-tools__${TOOL_NAME}`

export const TOOL_DESCRIPTION =
  'Returns the full text of the computer-use instructions that defer-tools shortened (key "computer-use").'

// ----------------------------------------------------------------------------------------------
// The computer-use server's instructions, in the `mcp_instructions_delta` attachment

const CU_HEAD = '## computer-use\n'
// The engine's own sentence that opens the server's text: a block without it is not the one the
// short version describes, so it is left as it is.
export const CU_SENTENCE = 'You have a computer-use MCP available (tools named `mcp__computer-use__*`)'
// What can follow the block in that attachment: the next server's block, or the note on servers
// that disconnected.
const CU_ENDS = ['\n## ', '\nThe following MCP servers have disconnected']
// The engine's mark for server texts it cut to save room. A cut text is not the full text, so the
// attachment is left as it is and nothing is kept.
export const CUT_SHORT = '[cut short]'

/** The computer-use block inside the attachment's text, or undefined when it is not there. */
export const findComputerUse = (text: string): { start: number; end: number } | undefined => {
  const start = text.startsWith(CU_HEAD) ? 0 : text.indexOf(`\n${CU_HEAD}`) + 1
  if (start === 0 && !text.startsWith(CU_HEAD)) return undefined
  const ends = CU_ENDS.map(m => text.indexOf(m, start + CU_HEAD.length)).filter(i => i >= 0)
  // The engine puts a blank line between blocks: the block ends at its last character, and the
  // separator stays with the text after it.
  const end = start + text.slice(start, ends.length > 0 ? Math.min(...ends) : text.length).trimEnd().length
  return text.slice(start, end).includes(CU_SENTENCE) ? { start, end } : undefined
}

/**
 * What the model reads in place of the block: how to find and call the full-text tool, and to ask the
 * user when that fails. The condition names something the model can see, a result of the tool: a
 * summary, or the computer-use skill the user's request may load, is not the full text.
 */
export const computerUseShort = (tool: string): string =>
  [
    '## computer-use',
    "This server's rules (tool choice, access, app tiers, links, money) are behind a tool. Before any " +
      'mcp__computer-use__* call, including the ToolSearch that loads those tools: unless a result of ' +
      `${tool} is in this conversation (a summary or the computer-use skill does not count), load that tool ` +
      `with the ToolSearch query "select:${tool}", call it with {"key": "computer-use"} and follow its text. ` +
      'If that fails, ask the user before you use computer use.',
  ].join('\n')

/**
 * The attachment's text with the block shortened (`text`), the block as the app wrote it
 * (`original`) and what replaces it (`short`); undefined when the attachment holds no such block.
 */
export const shortenComputerUse = (
  text: string,
  tool: string,
): { text: string; original: string; short: string } | undefined => {
  const found = text.includes(CUT_SHORT) ? undefined : findComputerUse(text)
  if (!found) return undefined
  const original = text.slice(found.start, found.end)
  const short = computerUseShort(tool)
  return { text: text.slice(0, found.start) + short + text.slice(found.end), original, short }
}

// ----------------------------------------------------------------------------------------------
// What the settings and the savings report say about each block

export const unseenBlock = (): DeferToolsBlockState => ({ seen: false, original: 0, shortened: null })

const WHOLE_BECAUSE: Record<NonNullable<DeferToolsBlockState['whole']>, string> = {
  off: 'shortening was off when they arrived',
  'no-tool': `${TOOL} is not in this session's tools`,
  'not-shorter': 'the short version would not have been shorter',
  changed: 'the app sent a changed copy during the conversation',
}

/** Why a block seen now is sent whole; undefined when it is shortened. */
export const wholeBecause = (isOn: boolean, hasTool: boolean, isShorter: boolean): DeferToolsBlockState['whole'] =>
  !isOn ? 'off' : !hasTool ? 'no-tool' : !isShorter ? 'not-shorter' : undefined

/** One line per block: shortened (with the rough saving), sent whole and why, or not seen by any hook. */
export const blockLine = (key: Block, b: DeferToolsBlockState, isOn: boolean): string => {
  const name = BLOCK_NAMES[key]
  if (!b.seen) return `${name}: not seen by any hook in this session, so nothing was changed${isOn ? '' : ' (shortening is off)'}`
  if (b.loaded) return `${name}: full text loaded in this conversation; no saving now`
  if (b.shortened === null) return `${name}: sent whole (${WHOLE_BECAUSE[b.whole ?? 'off']})`
  const fewer = roughTokens(' '.repeat(Math.max(0, b.original - b.shortened)))
  return `${name}: shortened from ${full(b.original)} to ${full(b.shortened)} characters, about ${full(fewer)} tokens fewer per request (rough estimate)`
}
