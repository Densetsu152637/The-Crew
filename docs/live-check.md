# Live check (desktop app)

`claude plugin test` runs the hooks against the engine's test kit, which does not paint a pane, so a release is checked by eye in the desktop app. Run this before tagging. Use a session with the mod loaded (installed from the marketplace, or via `claude --plugin-dir <this folder>`) and note the Claude Code version.

## Checklist

1. **Panel opens at start.** With `openAtStart: on` (the default), a new session shows the **Agents** pane without typing anything. With `off` it does not, and opens at the first subagent (with `autoOpen: any`) or on `/crew`.
2. **`/crew`.** Closes the open panel and opens a closed one. `/crew open` opens it, or brings it forward, and never closes an open one.
3. **Main row.** The first row is the main session with its crown, model, effort, context fill, estimated cost and time. The time counts up while it works.
4. **Rows draw with crabs.** Start several subagents of different kinds (an `implementer`, an `Explore`, a `general-purpose`, and one whose brief contains `Role: leaf; Profile: critic`). Each row shows the right costume, its title, model, context and a status mark; no row is blank, overlapped or cut off.
5. **Animation follows status.** Crabs move only while their agent runs. A finished, failed or idle agent's crab is static, and the main row is static between turns. After everything finishes, nothing in the panel keeps moving (watch for a minute).
6. **Status dot pulse.** A running row's status mark pulses; a finished row's does not.
7. **Subagent thread.** Press a subagent row's name. The list is replaced by that agent's brief, replies and a line per tool call, opening at the newest message. While the agent still runs, new messages appear without reopening the thread, and the view follows them while you are at the bottom; scroll up and it stays put, scroll back to the end and it follows again.
8. **Back button.** **‹ Agents** at the top, and again below the newest message, returns to the list.
9. **Reused subagent.** Message a finished subagent again (SendMessage or a resume). It moves back to the top of Running, its title becomes the new task, its cost and tokens are kept, and its timer leaves out the time it sat finished.
10. **Running count.** With several subagents at work, Running · N (and the band's `N running`, for a flow reported without a total) equals the subagents actually working. A subagent waiting on a permission prompt, or on its own background command, stays under Running; one stopped from the tasks view leaves it within a few seconds.
11. **Band progress bar.** Have the main session call `mcp__the-crew__progress` with a title, tasks and a phase. A bar with its label and percent appears above the prompt, advances with `done`, shows finished with `finished: true`, and **✕** dismisses it. The crew button in the band opens the panel.
12. **Step reporting.** A worker that calls `mcp__the-crew__step` shows a bar of its own steps and the note; one that does not shows its context fill in grey.
13. **Light and dark theme.** Switch the app between light and dark: text, rows, bars, dividers and status marks stay legible, the crabs keep their contrast, and no drawing sits on a white or black box.
14. **Collapse.** The collapse control keeps the header tiles and turns every row into one crab in a strip that wraps: the main session first, then every subagent in the order they started, none left out. Running crabs carry a pulsing mark, failed ones a red mark, and no count sits beside the strip. Expanding restores the rows.
15. **Reduced motion.** With the operating system's reduce-motion setting on, no crab animates.
16. **Header tiles.** Three rows whose tiles line up in columns: Cost (est.), Input, Output; Time, Tokens/s, Avg tok/s; and, once a subagent ran, Completed (`9/10`), Peak subagents and Avg parallelism (1.0× with no subagent at work beside the main session). Costs read `$0.00`, token counts past 999 `1.20k`, Tokens/s a whole number (`83 tok/s`), Avg tok/s one decimal. In a long or costly session (`≈$1.25k`, `4d 04:01`) and in a narrow pane, every figure stays inside its tile; a tile with a longer figure is wider than the rest. Tokens/s reads 0 while nothing runs; Avg tok/s is the session's output over its whole time.
17. **Cost by role.** **▸ Cost by role** beside Collapse lists each role's runs, cost and share, costliest first; pressing it again hides the list.
18. **Failed run.** A subagent that ends on an API error, an interruption or a refusal shows why in red on its row, in place of its steps.
19. **Finished section.** Below a line under the running rows, the finished section opens on the usage chart: the last 24 hours by default, its columns stacking every subagent at work by type in their colours, `now` at the right, markers every three hours (a day), each midnight (a week) or eight across (total), and dashed count lines labelled at the left. **Week** and **Total** switch the window, **‹ Earlier** and **Later ›** page it, **This session** and **All sessions** switch whose runs it counts (All sessions adds the stored sessions of this project), **Agents**, **Cost** and **Tokens** switch what it stacks (the scale reads `$` or a token count), and the legend names the types in view. Then it names its standout runs (Longest agent, Most expensive agent, Most context used, Latest failure), each over its own row; a run that stands out twice has its labels stacked a line each over its one row, none running past the pane's edge. Every other finished subagent is a crab in a strip under them; hovering a crab names its run, and **▸ List** lists the strip's runs as rows whose names open their threads. Lines divide the main session, running and finished sections, and nothing reaches under the pane's scroll bar.
20. **Settings.** In `/config`, `defaultWindow: week` opens the chart on Week, `startCollapsed: on` starts a new session's panel collapsed, and `showChart`, `showHighlights` and `showStrip` set to `off` leave that part of the finished section out. Each applies after `/reload-plugins`.
21. **Terminal chart.** In a terminal session with finished subagents, the chart is a line of blocks with its scale at the left and a marker line under it (a `|` per marker, labelled where the label fits).
22. **Crown.** The main row's crown has a blue, a ruby and a green gem on its spikes and white, purple and white jewels in its band, the same colours whether the session runs or rests.

Record the outcome in the release notes or the PR: Claude Code version, platform, and any item that failed.

## What the other surfaces draw

From the code, not from running them. The surface tests live in `register()` in `hooks/register.tsx`; the drawings they pick come from `hooks/draw.ts`, `hooks/usage.ts`, `hooks/strip.ts` and `hooks/flow.ts`.

- **Terminal.** The pane draws text rows, not SVG: its `ui.render` hook for `Pane` takes the SVG branch only when `e.surface === 'desktop' && 'Svg' in ui`, and otherwise falls through to the text rows (the branch commented "Terminal: the same content in text rows"), which draw the usage chart as `usageText` (its blocks), `usageScale` and `usageMarks` (its marker line) from `hooks/usage.ts`. The band's `ui.render` hook for `AbovePrompt` uses its SVG row only when `e.surface !== 'terminal' && 'Svg' in ui` and otherwise draws a text bar. Text rows have no crabs and no animation.
- **Subagent thread.** Desktop only: `isThread` in the `Pane` render hook requires `isDesktop` (`e.surface === 'desktop' && 'Svg' in ui`). The terminal's rows open nothing (covered by the test "the terminal panel's rows open nothing").
- **VS Code and mobile.** By the same conditions, the pane takes the text-row path (it is SVG only on `desktop`), and the band takes its SVG row if the surface's element table has `Svg`. Whether those hosts place a plugin pane or band at all, and whether their table has `Svg`, is unverified: nothing here tests it.

## If something fails

- Run the session with `claude --debug` and read the log. A hook that fails is skipped and the chain continues; the log has a line for every occurrence and every result the engine refused, prefixed `the-crew:`. A tree the engine rejects shows as `ui.render hook skipped`.
- Run `claude plugin validate .` and `claude plugin test .`; they catch manifest and hook problems without the app.
- Try `/reload-plugins`, or restart the session, to rule out a stale load.
- File an issue at <https://github.com/Densetsu152637/The-Crew/issues> with the Claude Code version, the surface (desktop, terminal, VS Code or mobile), the checklist item that failed, what you saw, and the debug lines for `the-crew`.
