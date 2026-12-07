# defer-tools

A Claude Code mod that lists rarely used tools behind ToolSearch, so their schemas stop being sent with every request. The tools stay available: when the model needs one, it loads it by name with ToolSearch (`select:<name>`).

## Why

Claude Code sends the full JSON schema of every tool it lists "in front" with each request. A few built-in tools are large and seldom used. Removing one tool at a time with `--disallowedTools` and comparing the input tokens of `claude -p "Reply with the single word OK." --output-format json` gave:

| Tool | Input tokens it adds to every request |
| --- | ---: |
| `Artifact` | 12,773 |
| `Workflow` | 1,952 |
| `ScheduleWakeup` | 1,698 |
| `ReportFindings` | 821 |

A `permissions.deny` rule saves those tokens too, but it removes the tool. This mod keeps every tool usable.

## Results

![Start-up tokens with and without defer-tools, and what each deferred built-in tool costs per request](assets/comparison.png)

| Where | Without the mod | With the mod | Saved |
| --- | ---: | ---: | ---: |
| CLI, `claude -p` as above (two runs each) | 37,971 / 37,973 | 21,160 / 21,161 | 16,811 (44%) |
| Desktop app, Code tab, new session at its first tool call | 73,794 | 54,260 | 19,534 (26%) |

In the desktop app's context breakdown, "System tools" fell from 16,802 tokens to none and "MCP tools" from 6,508 to 4,434, while "System prompt" grew by 286 for the line this mod adds. The desktop run with the mod also deferred three Claude Docs connector tools through the `alsoDefer` option.

Tests that pass:

- `select:Artifact,Workflow,ScheduleWakeup,ReportFindings` loads all four tools.
- An MCP tool deferred by the mod loads and runs.
- In the desktop app, all 13 deferred tools load on request, and `mcp__visualize__read_me` and a Docs connector tool ran after loading.

Measured on macOS with Claude Code 2.1.318 (CLI) and the Claude desktop app 5.1231.2, on one user's settings, so your numbers will differ.

## What it changes

- A `tool.describe` hook returns `isDeferred: true` for each tool in its list. The tool's description is left as Claude Code computed it.
- A `prompt.compose` hook adds one system-prompt line that names the deferred tools the session offers, each with a short hint: hand-written for the default list and for `Agent`, `AskUserQuestion`, `SendUserFile`, `ReadNotifications` and `ListAgents`, and for any other tool the first sentence of its own description. The model reads the hint in every request and the full definition only after it loads the tool. In the CLI tests, Claude Code's own list of deferred tools did not name tools deferred this way, so without this line the model would not know they exist.

Default list:

- Built-in: `Artifact`, `Workflow`, `ScheduleWakeup`, `ReportFindings`
- Desktop app: `SearchPlugins`, `SuggestPluginInstall`, `SuggestSkills`, `mcp__visualize__read_me`, `mcp__visualize__show_widget`, `mcp__ccd_session__read_widget_context`, and the artifacts server's `mcp__claude-artifacts__guide`, `publish_version`, `publish_files`, `edit_version`, `read_artifact`, `get_artifact` and `list_artifacts`

A name the session does not offer is ignored, and a tool removed by a deny rule is not named in the line.

App-tools rule: any other MCP tool that the desktop app or a claude.ai connector puts in front is hidden too, so a server the app adds later needs no list edit. Such a server is one whose connection is in-process (`sdk`) or the claude.ai proxy, or one at `https://api.anthropic.com`; the desktop app's own servers and the claude.ai connectors are of this kind. Tools of a server you configure yourself, tools Claude Code already hides, the desktop app's turn tools `mcp__ccd_turn__*` (its task list, asked for with the first tool call of every turn, and the end-of-turn tool it adds as a turn ends) and `keepInFront` are left alone. Turn the rule off with `deferAppTools`. A tool hidden only by the rule can be missing from the plugin's line, which can be written before any tool is described. In desktop sessions Claude Code's own list of hidden tools named such a tool from the second request (seen for the end-of-turn tool). So the rule keeps new app tools out of the prompt, and a server the app adds is still worth a place in the default list, where its names are in the line from the first request.

Since 0.6.0 the mod also shortens the computer-use instructions that the desktop app sends with every request (see "Shorten the computer-use instructions" below).

## Install

At the prompt of a terminal session:

```
/plugin install defer-tools --marketplace Edfghdrtxxx/claude-defer-tools
```

From a shell:

```bash
claude plugin install defer-tools --marketplace Edfghdrtxxx/claude-defer-tools
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `Edfghdrtxxx/claude-defer-tools`, then Add plugin.

Answer `y` to add the marketplace, then pick the user scope. The change applies to sessions started afterwards and after `/clear`.

## Options

- `alsoDefer`: comma-separated tool names to defer as well, for example the tools of an MCP connector you rarely use.
- `keepInFront`: comma-separated names from the default list, or tools the app-tools rule would hide, to leave in the prompt.
- `deferAppTools`: the app-tools rule above (on by default).
- `statusLine`: show the savings under the prompt (on by default).
- `condenseComputerUse`: shorten the computer-use instructions (on by default).

These options set the defaults while the settings file (see "Choose what it hides and what it shows" below) does not exist. Any change saved with `/defer-settings` or in the settings view writes every setting to that file, and from then on the file overrides `statusLine` and `condenseComputerUse`: change them there, or with `/defer-settings`. A settings file written by 0.5.0 has no `condense` key, so `condenseComputerUse` still decides until a save writes the key.

Set them with `/plugin configure defer-tools@defer-tools`, or from a shell:

```bash
printf '%s' '{"keepInFront":"Workflow"}' | claude plugin configure defer-tools@defer-tools --values-stdin
```

## See what it saves

Since 0.2.0 the mod shows its savings while you work, in the CLI and in the desktop app.

- **Status line**, under the prompt: `▼ 15k tokens saved per request · 1 ToolSearch hop, 1 empty search`. The number counts up when it changes. Turn it off, or show the number alone, with `/defer-settings`.
- **Pane**, opened with `/defer-savings`: charts for the current conversation, which animate when the pane opens (press Replay to see it again). In the desktop app, VS Code and mobile it is an SVG chart with hover tooltips; in the terminal it is drawn with coloured block characters. Where no pane can be drawn, the command answers with the same numbers as text.

Desktop app (SVG pane, follows the light or dark theme):

| Dark | Light |
| --- | --- |
| ![The /defer-savings pane in the desktop app, dark theme: a count-up number, before and after bars, a bar per tool and the ToolSearch costs, drawn from an automated test with test data](docs/screenshots/pane-desktop-dark.gif) | ![The same pane in the light theme, drawn from an automated test with test data](docs/screenshots/pane-desktop-light.gif) |

A tool from an MCP connector is labelled with its own name first and its connector after, for example `batch · 4f0c2a7e-9b1d-4…` for `mcp__4f0c2a7e-…__batch`, so tools of one connector stay apart when the connector's name is a long id. A label that is still too long is cut short before the bars; pointing at the tool shows its full name.

Terminal (CLI):

![The /defer-savings pane in the terminal, drawn from an automated test with test data](docs/screenshots/pane-terminal-cli.gif)

![The status line counting up, drawn from an automated test with test data](docs/screenshots/status-line-cli.gif)

These pictures are drawn from `tests/screenshots.test.tsx` with test data, not taken from a real session: the terminal ones from the element tree the mod returned for each frame, the desktop ones from the SVG it returned (`docs/screenshots/pane-svg-desktop.svg` is that SVG, and plays in a browser). `claude plugin test . | python3 scripts/render-screenshots.py` draws them again. It needs Pillow, the DejaVu Sans, DejaVu Sans Mono and Inter fonts (on macOS, set `SCREENSHOT_FONTS` to a folder that holds them), and CairoSVG or Google Chrome; without a working CairoSVG it draws the SVGs with headless Chrome, which draws them as the desktop app does.

The pane shows:

- A big number: tokens saved per request now, net (the schemas not sent, minus the system-prompt line the mod adds).
- Two bars for the first request of the conversation: as the API reported it, and about what it would have been without the mod.
- A bar per deferred tool with its tokens and where that figure comes from. A tool ToolSearch has loaded is drawn dashed grey: its schema rides in the conversation from then on, so it stops counting as saved.
- One bar for this conversation: the net saved in blue, and what the prompt line and ToolSearch took back in orange.
- Three counts for ToolSearch: hops (searches that loaded one of the mod's tools), empty searches (searches that found nothing), and the extra model requests whose only tool calls were ToolSearch.

The text version of the pane (read by screen readers, and the command's answer where no pane is drawn) also gives a total over the sessions on this computer.

Every number says where it comes from, so the display does not overstate:

| Label | Meaning |
| --- | --- |
| live | From this session's API usage (input and output tokens of real requests). |
| README table | The table above: a `claude -p` run minus the same run with `--disallowedTools`, Claude Code 2.1.318. Used for `Artifact`, `Workflow`, `ScheduleWakeup`, `ReportFindings`. |
| Claude Code estimate | Claude Code's own estimate of an MCP tool's schema, as `/context` counts it (no API call). |
| rough estimate | This mod's estimate from the tool's description alone, about 4 characters per token. It leaves out the schema's parameters, so it is low. Used for other tools, like the desktop app's `SearchPlugins`. |
| estimate | The prompt line and the ToolSearch calls and results, also about 4 characters per token. |

How it counts:

- Only tools Claude Code would have kept in front count. A tool Claude Code already lists behind ToolSearch by itself (most MCP tools) is shown as "not counted".
- Net for the conversation = schema tokens not sent over all requests, minus the prompt line on every request, minus the hops and empty searches with their results (estimate), minus the output tokens of the extra requests (live).
- "Schema tokens not sent" adds the saving of every request. Most of those tokens would have been prompt-cache reads, which cost less than new input, so treat that total as context kept free, not as money saved.
- Each hop also costs one more model request, which reads the conversation again (mostly from the cache). The net subtracts that request's output tokens, but not the context it reads again.
- Only the main conversation is counted, not subagents. A `/clear` starts the counts over.

## Choose what it hides and what it shows

Since 0.3.0 you choose. Type `/defer-settings`, or press Settings in the `/defer-savings` pane:

- **Tools:** every tool the session offers, with its tokens per request and where that figure comes from. Press a tool's button to switch it between Hidden (behind ToolSearch) and Loaded (in every request); Default puts it back on the default list. The top line adds up what your choices keep out of every request. A tool change applies from the next `/clear` or new session, so the prompt cache is not rewritten mid-conversation; until then the row says where the tool is now.
- **Instructions:** a button that switches the computer-use instructions between Shorten and Whole, and under it a line on what happened to them in this session (see "Shorten the computer-use instructions" below). A change applies from the next new session, or earlier if the plugin is reloaded.
- **Display:** show or hide each chart, move charts up, turn the animation off, and set the status line to the number and ToolSearch counts, the number only, or off. These apply at once.

Desktop app:

![The /defer-settings view in the desktop app, drawn from an automated test with test data](docs/screenshots/settings-desktop.gif)

Terminal:

![The /defer-settings view in the terminal, drawn from an automated test with test data](docs/screenshots/settings-terminal.gif)

The settings live in `~/.claude/defer-tools.json` (on Windows, in `.claude` under your user folder), which you can also edit by hand; a hand edit counts from the next session or the next time the settings open. Every field is optional:

```json
{
  "tools": { "Workflow": "keep", "mcp__github__create_issue": "defer" },
  "charts": ["hero", "perTool", "conversation", "toolSearch"],
  "animate": true,
  "statusLine": "full",
  "condense": { "computer-use": true }
}
```

- `tools`: `"defer"` hides a tool behind ToolSearch, `"keep"` sends it with every request. A tool not listed follows the default list (with the `alsoDefer` and `keepInFront` options).
- `charts`: the pane's charts in the order shown; leave one out to hide it. The charts are `hero` (the big number), `firstRequest`, `perTool`, `conversation` and `toolSearch`.
- `animate`: `false` draws the pane and the status line without the count-up.
- `statusLine`: `"full"`, `"number"` or `"off"`. Without the file, the `statusLine` option decides between `"full"` and `"off"`.
- `condense`: `"computer-use": true` shortens the computer-use instructions, `false` sends them whole. Without the file, the `condenseComputerUse` option decides. A change applies from the next new session, or earlier if the plugin is reloaded.

A value the mod does not understand is skipped and the default kept; the settings view says what it skipped.

The same changes by typing, handy in the CLI:

```
/defer-settings keep Workflow
/defer-settings defer mcp__github__create_issue,mcp__github__list_issues
/defer-settings default Workflow
/defer-settings charts hero,perTool
/defer-settings animate off
/defer-settings status number
/defer-settings condense computer-use off
```

## What each tool is for

Since 0.4.0 every tool in the lists says what it is for, in one plain line, with its tokens and whether it is hidden or loaded:

- **Desktop app, VS Code, mobile:** point at a tool. In the settings view the line appears under the row; in the `/defer-savings` pane a card appears over the per-tool chart.
- **Terminal:** a terminal pane cannot see the mouse pointer, so the settings view opens with the keyboard on its first tool, and the tool you move to with Tab or the arrow keys shows its line. In the `/defer-savings` pane, press **What do these tools do?** to add a line under each tool's bar.

The lines for Claude Code's own tools and the default list are written by hand in `hooks/about.ts`. For any other tool, the line is the first sentence of the tool's own description, and an MCP tool's line names its connector.

Desktop app, pointer on a tool (the pointer is drawn by the screenshot script):

![The settings view with the pointer on Bash, drawn from an automated test with test data](docs/screenshots/settings-hover-desktop.gif)

![The savings pane's hover card on each tool, drawn from an automated test with test data](docs/screenshots/pane-desktop-hover-dark.gif)

Terminal, keyboard focus on a tool:

![The terminal settings view with the focus moving down the tools, drawn from an automated test with test data](docs/screenshots/settings-focus-terminal.gif)

![The terminal savings pane with the tool notes on, drawn from an automated test with test data](docs/screenshots/pane-terminal-explain-cli.png)

## Shorten the computer-use instructions

Since 0.6.0, the mod shortens the computer-use server's instructions, which the desktop app (Code tab) sends with every request. They cover which tool to pick for an app, how to load the computer-use tools, the access flow, app permission tiers, link safety and financial actions. The short version that replaces them only tells the model how to find and call the full-text tool, `mcp__defer-tools__full_instructions`, before it calls any `mcp__computer-use__*` tool while the full text is not in the conversation. The full-text tool is listed behind ToolSearch, and it returns the text the mod took from the session itself, so the full text is always the running app's own.

| Text | Characters | Tokens |
| --- | ---: | ---: |
| Computer-use instructions, one desktop session on 2026-11-25 | 6,251 | about 2,095 |
| Short version, 0.6.0 | 523 | not counted |

Where the numbers come from:

- The 6,251 characters: this command prints the size of the computer-use part of each `mcp_instructions_delta` entry in a session's record. Replace the path with a desktop session's file under `~/.claude/projects/`:

  ```bash
  python3 -c 'import json, sys
  for line in open(sys.argv[1]):
      a = json.loads(line).get("attachment") or {}
      if a.get("type") == "mcp_instructions_delta":
          print([len(b) for b in a.get("addedBlocks", []) if b.startswith("## computer-use")])' ~/.claude/projects/<folder>/<session>.jsonl
  ```

- The 2,095 tokens: counted by the author with the Opus 5.5 tokenizer, on a copy of 6,283 characters taken the same day (the text holds a few parts that differ per session). No command in this repository repeats that count.
- The 523 characters: the short text written in `hooks/condense.ts`, two lines long.

The count above is about 3 characters per token (6,283 ÷ 2,095). The mod's display assumes 4, so the saving it shows is low: for these sizes it shows about 1,432 tokens fewer per request ((6,251 − 523) ÷ 4), where 3 characters per token gives about 1,909.

What the short version says, in two lines:

- The heading `## computer-use`, and that this server's rules are behind a tool, with their topics in five words: tool choice, access, app tiers, links, money.
- When to load the full text: before any `mcp__computer-use__*` call, including the ToolSearch that loads those tools, unless a result of `mcp__defer-tools__full_instructions` is in the conversation. The condition names the tool's result, which the model can see; a summary of the conversation, or the computer-use skill that a request to use the computer may load, does not count.
- How: load `mcp__defer-tools__full_instructions` with the ToolSearch query `select:mcp__defer-tools__full_instructions`, call it with `{"key": "computer-use"}` and follow its text.
- If that fails, the model asks the user before it uses computer use.

The rules on links, money, app permission tiers and scripting are only in the full text. They reach the model when it loads the full text before its first computer-use call; a request that the model handles with the Bash tool or AppleScript, without calling a computer-use tool, does not make it load them.

How it works:

- The computer-use instructions arrive in a message the engine adds to the conversation (attachment type `mcp_instructions_delta`), which a `prompt.attachment` hook can rewrite. Only the `## computer-use` part is replaced; other servers' instructions, and the blank lines between them, stay as they are. The mod replaces that part only when it contains the engine's own sentence "You have a computer-use MCP available (tools named `mcp__computer-use__*`)".
- A subagent's copy is sent whole, since the full-text tool is not known to reach subagents.
- When the app sends the computer-use instructions again during a conversation with a text that differs from the conversation's first copy, that copy is sent whole, and the full-text tool returns it from then on: the tool always returns the newest copy. The mod compares copies one at a time, in the order they arrive, with the shortening setting it read when the session started or the plugin was last reloaded. When the engine asks about earlier copies again (after a resume or a reload of any mod, several at once), the first copy is shortened again and a changed copy is sent whole again, as long as the setting has not changed; a reload after a change of the setting answers by the new setting. After a summary of the conversation, the next copy the engine announces counts as the first copy.
- A `/clear` or resuming another conversation in the same process clears the copies the mod holds, and an answer still being worked out for the old conversation keeps nothing; the engine then asks about the new conversation's copy.
- The mod shortens the text only when the full-text tool is in the session's list of tools after the mod registers it. A deny rule on the tool takes it out of that list, and then the computer-use instructions are sent whole.
- When the full-text tool has no copy to return, its answer says the full instructions are unavailable and tells the model to ask the user before it acts in that area.

`/defer-settings` shows the state of the computer-use instructions, and so does the text version of `/defer-savings` (its answer where no pane is drawn, and what screen readers read):

- **Shortened:** the line gives the characters before and after, and about how many tokens fewer per request at 4 characters per token, so the figure is low.
- **Full text loaded in this conversation; no saving now:** the model has called the full-text tool while the conversation held the short version. The full text stays in the conversation beside the short version, so each later request carries both texts: 6,774 characters for the sizes above, 523 more than the full text alone. A `/clear`, a resume or a summary of the conversation removes the full text, and the line changes back.
- **Sent whole:** the line says why. Shortening is off, the full-text tool is not in the session's tools, the short version would not be shorter, or the app sent a changed copy during the conversation.
- **Not seen by any hook in this session:** no hook received the computer-use instructions. The line says this too when the heading `## computer-use` or the engine's sentence above has changed, or when the engine cut the servers' texts to save room (its heading then says `[cut short]`), since the mod then leaves the computer-use instructions as they are and keeps no copy.

The big number, the charts and the status line count tools only.

The desktop app's own instructions (the system-prompt text that begins "You are running inside the Claude desktop app (Code tab).") are not shortened. With Claude Code 2.1.331, a test mod in a CLI session hooked the hook events that a session raises without a screen, together with six of the calls mods make (`http.fetch`, `model.complete`, `model.fork`, `session.messages`, `prompt.read`, `mcp.call`), and looked for a marker passed the way the app passes its text (appended to the system prompt, as `--append-system-prompt` does). The events it could not hook there (the screen events, `engine.create`, Claude Code's own telemetry stream, the other calls) were judged from their documented input types. None of the events that build the prompt, such as `prompt.section`, `prompt.compose` and `prompt.attachment`, received the marker, and the record of the system prompt reached `session.append` without its text. Only the `http.fetch` hook received it, inside the body of the outgoing model request. The mod does not rewrite model requests.

## Costs and limits

- The first call of a deferred tool in a session takes one extra ToolSearch step.
- The added line costs about 130 tokens in the CLI and about 290 in the desktop app with the default list; each further tool adds about 15 to 30 tokens for its name and hint.
- A tool the desktop app adds after the session starts, such as `ReadNotifications`, arrives with its full definition and cannot be deferred; in an end-to-end check in desktop sessions, the other four hand-written tools and the three Claude Docs tools were deferred, carried their hints and loaded on request.
- The mod uses the mods API (`tool.describe`, `prompt.compose`, `prompt.attachment`, `$.tool.register`, `$.tool.list`, `session.compact`, and for the display and settings `turn.step`, `tool.call`, `$.session.usage`, `$.ui.status`, `$.fs`, `ui.focus`, a pane with hover) of the builds above; a later build may change it.
- A rule moved behind the full-text tool reaches the model only after it loads the tool; the short version holds one rule of its own, to ask the user when the full text cannot be loaded. In each conversation that uses computer use, and again after each summary, loading it costs one ToolSearch step, one call of the full-text tool, and the full text itself, about 2,100 tokens (the count above), which then stays in the conversation. The savings line and the display do not count that cost.
- Every session pays a fixed cost while shortening is on, in the CLI too, since it is on by default. Claude Code serves the full-text tool through a local MCP server of its own for the mod, which adds an instructions block of one line, `## defer-tools` and "Tools registered by the defer-tools plugin through $.tool.register." (82 characters), and the tool's name, `mcp__defer-tools__full_instructions` (35 characters), to the list of tools behind ToolSearch. At 3 characters per token that is about 40 tokens per request. The mod registers the tool whenever shortening is on, also in sessions that never use computer use, because MCP servers can connect after the session starts: in one CLI test with Claude Code 2.1.331, the tools of the claude.ai connectors were not yet in the session's tool list when the session started or while the first request was built, so a check at the start cannot tell whether computer use will come.
- App updates can change the computer-use instructions. The full text is taken from the session, so it stays current, but the short version is written in `hooks/condense.ts`: a rule the app adds reaches the model only through the full-text tool.
- Shortening was checked with `claude plugin test` on Claude Code 2.1.331 (`tests/condense.test.tsx`). In a CLI test with Claude Code 2.1.331, a tool registered at the session's start was in the session's tool list before the first request's attachments were built, and a deny rule on it took it out of that list. Not checked in a live desktop session: that answering the full-text tool before the permission check opens no approval dialog, whether a subagent can call it, what happens when registering runs past the engine's time limit, and that the engine announces the computer-use instructions again after a `/clear`. The mod reads the session's tool list once, at the start, so a deny rule added during a session is not seen until the next one.
- The settings pictures above do not show the Instructions section.
- The savings display and the settings were tested with `claude plugin test` on Claude Code 2.1.322 (`tests/savings.test.tsx`, `tests/settings.test.tsx`, `tests/about.test.tsx`). The test kit cannot press Tab, so the terminal's focus line is checked only up to naming the focused row.
- In a live desktop session (desktop app with Claude Code 2.1.321), 0.4.1 drew the pane at full width and the status line as `defer-tools ▼ 19k tokens saved per request`; the app puts the plugin's name in front. 0.4.0 drew the pane's chart 150 pixels tall there, since the app gives the chart's frame no size of its own; 0.4.1 passes the chart's size.
- After `claude plugin update` in a running desktop session, the open pane kept showing the charts under the title of `/defer-settings`, and its buttons did nothing (the app logged `ui_press not handled`). Close the pane and start a new session after an update. 0.4.2 also asks for a redraw when the view changes.
- The app-tools rule covers MCP tools only. A large built-in tool that Claude Code adds later still needs `alsoDefer` or the settings view, because no rule can tell it from tools a session needs in front, such as `Bash` and `Read`.
- Some MCP connectors expect their tools to stay in front. The Claude Docs connector's own help says its `batch`, `guide` and `update` tools are "always listed"; deferring them worked in the test above, but if a connector misbehaves, put its tools in `keepInFront` or leave them out of `alsoDefer`.

## Uninstall

```bash
claude plugin uninstall defer-tools@defer-tools
```

## Related

Feature request for loading the Artifact tool on demand: [anthropics/claude-code#102032](https://github.com/anthropics/claude-code/issues/102032).

## License

MIT
