# Changelog

All notable changes to the-crew. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project follows [Semantic Versioning](https://semver.org/) from 1.0.0 on; the surface that policy covers is listed in [docs/public-surface.md](docs/public-surface.md).

Version bumps before 0.13.0 were not committed one by one, so entries before 0.13.0 are grouped by the commits and README notes that survive and may not match each release boundary exactly.

## [Unreleased]

## [2.5.0] - 2026-12-27

### Changed
- **Lighter on very long sessions.** The live list keeps every running subagent and the newest 24 finished ones (was 100); past 32 (was 125) the oldest fold into the one row that indexes them by role, model and effort: how many ran and failed, estimated cost, tokens, steps and time, with samples for the medians. The breakdown by role, the model-fit table, the runaway alert and the totals read that index, so they still count every subagent. Folded runs are no longer drawn one by one: **▸ List**, the usage chart's Day and Week figures, Peak subagents and average parallelism cover the live runs, and the folded crab stands for the rest. Fewer rows make every event, redraw and save cheaper.
- **Folded runs kept for reuse only.** The in-memory copy of folded runs no longer grows with the session: it is keyed by agent, holds the newest 500, and is read only when a folded agent is reused, which brings its run back as a row and takes its figures out of the index. An older reused agent starts a new row, and its earlier run stays counted in the index.
- **Fewer store writes.** Each save rewrites the plugin's whole store file. A change is now saved after 10 seconds (was 2), and a subagent's turn end no longer forces a save; the end of a main turn and of the session still save at once.
- **Spawned sessions are scanned every 2 minutes** (was 30 seconds).

## [2.4.3] - 2026-12-22

### Fixed
- **Earlier subagents keep their roles.** The row that sums the oldest finished subagents no longer counts as a role of its own: it keeps a tally per role, so the breakdown by role, the model-fit table, the runaway alert and the band's count read each subagent under the role it ran as. The usage chart's Total legend counts them too; their columns are not drawn, as their times are not kept. The model-fit and runaway medians read the newest 16 runs of each role, model and effort. A session stored by an older version has no tally: its row loads with its totals, and those runs show as earlier subagents of no known role.

## [2.4.2] - 2026-12-21

### Changed
- **Task chains fold and page by ten.** The heading (`▾ Task chains · N`) folds the section to itself. The chains are shown ten at a time, with **‹ Previous** and **Next ›** (`11–20 of 34`); a group whose open chains list more runs than the room still pages its rows as before. The terminal does the same.

## [2.4.1] - 2026-12-21

### Changed
- **Spawned sessions fold and open.** The heading (`▾ Spawned sessions · …`) folds the section to itself. Each session's line opens (`▸`/`▾`) to list its subagents, the running ones first and then its latest finished, up to 8 with a count of the rest. The runs are read from that session's stored copy only while its line is open, and again only once it saves a change.

## [2.4.0] - 2026-12-21

Seven features from an innovator and critic loop (docs/plans/crew-insights.md).

### Added
- **Rate-limit runway.** The band shows the current rate-limit window's use and when it will be full at the current pace (`5h 62% ≈ full 14:20 · resets 15:00`), red when that comes before the reset. No projection until 3 samples over 10 minutes.
- **Alerts.** A budget cap in rate-limit per cent or estimated dollars (this session and the sessions it spawned): a toast at 80%, a native notification at 100%, each once across every session. A runaway alert when a running agent's cost or steps pass 3× its profile's median (after 5 finished runs), once per agent. An optional advisory when a set number of subagents run at once. Display only: nothing is ever denied. Options `capUnit`, `capValue`, `runawayAlert`, `poolAdvisory`.
- **Task chains.** Runs whose briefs carry a Doctrine `Task ID:` sharing a prefix are grouped into one row (rounds, role crabs, cost, time) that opens to its runs; chain rows page when they pass their room.
- **Context runway.** The main row's context figure adds roughly how many turns are left at the recent rate, and marks a compaction.
- **Quiet flag.** A running agent with no step for 10 minutes, not waiting on a prompt and with no tool call in flight, reads `quiet 12m`. With `nudgeButton` on (default off), a Nudge button shows a status-check message and sends it only when you press Send.
- **Tool mix.** Each card shows the three tools its agent used most.
- **Model-fit table.** The opened List shows, per profile, model and effort with at least 5 runs, the median cost and time, the failure rate and the cost of failures; computed when shown, never stored.

## [2.3.1] - 2026-12-20

### Fixed
- **Spawned sessions after /clear.** A spawned session is one line per desktop app record, adding up every engine session the record names, so work after a `/clear` counts and is never listed twice.
- **Spawned sessions that ended.** A session shows running only while its record saw activity in the last 20 minutes, so one that exited or crashed with a subagent at work no longer reads running for good.
- **A scan for an earlier session** in the same process no longer writes its spawned sessions into the next one.

## [2.3.0] - 2026-12-20

### Added
- **Spawned sessions.** Under the main session's row, the panel lists the sessions this one started in the Claude desktop app, and the ones those started, indented by depth: each one's title, state (running, idle or archived), subagents (how many run and how many failed) and estimated cost (its main session and subagents together), under a heading with their totals. The panel finds them through the desktop app's session records (`spawnedFrom`) and reads each one's own stored panel every 30 seconds. Their last figures are kept in this session's copy, so they stay after a spawned session is archived and its copy let go. Cloud sessions are not listed: they keep no copy on this computer.

## [2.2.2] - 2026-12-20

### Fixed
- **Reused folded runs.** Bringing a folded run back is now safe when the engine retries a state write: the run leaves the archive only once its row is stored, so it is never lost and its later cost is always counted. An agent the engine lists at work again, or resumes through a spawn, gets its folded run back instead of a second row, so the opened list shows each run once.
- **Running pages.** When the running cards page, their pager's room is kept, so the panel stays within the tree budget. A new session opens on the first page of running cards.

## [2.2.1] - 2026-12-20

### Changed
- **Long sessions stay fast.** The live list keeps every running agent and the newest 100 finished runs; past 125, the oldest finished runs fold into the one row that carries their totals (cost, tokens, steps, time and failures stay exact). Their full rows stay in memory and are read only when **▸ List** is open, which then reaches every run of the session; the usage chart and the breakdown by role still count them all. Before this, every event and redraw walked the whole list: at 2,000 subagents each spawn and finish cost about 143 ms in the plugin; it now costs about 14 ms at any size. A reused agent whose run was folded comes back as its own row. After a restart, folded runs are counted, not listed, as before.
- **Running agents are always whole cards.** They are never cut to one-line rows: when more run than the panel can draw at once, the cards page with **‹ Previous** and **Next ›** within two thirds of the panel, and the finished section keeps the rest.

## [2.2.0] - 2026-12-20

### Added
- **Innovator costume.** Doctrine 0.6's `innovator` profile wears a light bulb over its head that flickers on while it runs, and holds a gear that turns; its colour is violet (`#9D4EDD`).
- **Model scout costume.** Doctrine 0.6's `model-scout` profile wears a scout's neckerchief and holds up a gauge whose needle revs as it benchmarks; its colour is mint (`#2DD4A3`).
- **Known plugin agents.** `plugin-dev`'s `agent-creator`, `plugin-validator` and `skill-reviewer` draw as the implementer, validator and critic; `searchfit-seo`'s `competitor-analyzer`, `content-strategist` and `seo-auditor` (whose types end in `:AGENT`) as the analyst, architect and auditor. Each keeps its agent type as its label.
- **A costume for agent types no table names.** A word in the type picks a costume (`doctrine:release-tester` draws as the tester, labelled with its type), so a profile added after this release gets a fitting crab; a type with no such word is still the plain crab.

## [2.1.14] - 2026-12-15

### Changed
- **Internal: code brought in line with the coding rules.** `hooks/register.tsx` (2,067 lines) is now 41 lines of wiring over 26 modules, each under 400 lines with every function under 100; `hooks/draw.ts` and `hooks/format.ts` are split by responsibility and re-export what they held; the usage chart is a functional pipeline (`hooks/usage.ts`, `usage-axis.ts`, `usage-draw.ts`); exported functions and types carry TSDoc. No behaviour change: the drawings are byte-identical, no existing test changed, and one test was added (the usage chart cache).

## [2.1.13] - 2026-12-15

### Fixed
- **Saved copies.** The store's sweep and promotion run in order with every other write, so a sweep can no longer delete a snapshot saved a moment before; a failed write evicts at most 3 other sessions. Revived rows are rebuilt field by field: a row with no status or save time never ends before it started or ticks forever, and a stored flow is parsed, not trusted.
- **Observer hooks.** The panel's bookkeeping no longer blocks the tool call, spawn or turn it observes when the store or clock fails; unhandled promises from the pane button, ticker, auto-open and recheck timer are handled, and a failed auto-open is retried.
- **Progress input.** The progress tool's input is parsed once: a blank title no longer wipes the flow mid-run, and a non-numeric count no longer draws `NaN`.
- **Drawing.** Control characters (such as terminal escape codes) in a title or step note no longer blank a row; titles are cut by character, never through an emoji; negative times, widths and shares are clamped.
- **Usage chart.** A run with more than 8 idle spans keeps its work time between them; a missing cost no longer blanks the chart.
- **Folded row.** The row holding older subagents' totals is told by its id, titled in the pane's words, and counted as its runs.
- **render-panel --check** fails when the fixtures folder is missing and names a fixture that does not parse.

### Added
- **Built-in transcripts.** Clicking a run's name opens its transcript in the app's own main view (as the tasks list does); the panel draws the thread itself only where the app will not.
- **Two columns on wide panes.** From 112 columns, running and planned agents sit at the left and the finished section at the right.
- **Badges.** The runs that stand out carry coloured badges on their rows (Longest, Costliest, Most context, Latest failure) in place of a label line over each.

### Changed
- **Cost and token lines.** With **Cost** or **Tokens** chosen, the usage chart draws one line per role instead of stacked columns, each the running total from the window's start, scaled to the highest; **Agents** keeps its columns.
- **One-row header.** The desktop header is the main session's crowned crab (walking while it works) and the key figures: time, rate, agents at work, runs done. **▸ Details** opens only the figures that row leaves out: Input, Output and Avg tok/s, then Peak subagents and Avg parallelism. The panel state gains `isHeaderOpen`.
- **Short finished rows.** A finished run is one 34 px line (crab, title, badges, cost, time, status); its model, context, rate and steps show on hover. Running rows keep their full height and gain a bar in the role's colour.
- **Section headings.** Each section's rule and heading are one drawn line, with a dot per running agent in its role's colour.
- **Usage chart.** Every window shows eight evenly spaced, labelled markers, the last at its end (`now`); labels shrink before any is dropped. Its controls share one row that wraps, and its legend is gone: the breakdown by role above the main session names the roles in the same colours.
- **Breakdown by role.** On the desktop, a table in a tile above the main session's row once a subagent ran (colour, runs, share bar, estimated cost, per cent, total row). Its button, **▾ By role · ≈$12.34**, folds it away and carries the session's estimated cost either way, in place of the header's cost tile. The panel state gains `isRolesClosed`. The table drops columns on a narrow pane; it is placed before the rows, so a busy session's rows give way to it (fold it to give them the room back). The terminal keeps **▸ Cost by role**, as aligned columns with a block bar.

### Fixed
- **Pane scrolling snapped back to the top.** A development hook left in the release wrote to the plugin's store on every scroll, which redrew the pane, which moved the scroll again: a loop of scroll events that threw the pane back to its top. It is gone, and its stored samples are deleted at session start.
- **Pane scrolling clipped its end.** The pane is sized by its content, most text rows are drawings now, and a spacer at the end covers the rows the desktop draws taller than the engine counts them, so the pane scrolls to its last row.
- **Finished titles ran under their badges.** The pressable title laid over a finished row was fitted to 45% of the row while its badges may start at a third of it; it now takes the drawing's own title width, so it stops short of the badges.
- **By role did not toggle on a busy session.** The table was placed only after the rows had spent the pane's size bound, so with many agents it never appeared and its button only flipped its arrow. It now comes right after the running cards.
- **Running cards were cut to one line.** The chart, the finished strip's floor (and, briefly, the role table) took the pane's size bound before the running agents' cards, so a session with nine running and a busy finished section drew some as one-line rows. Every running card now comes first while they all fit (a dozen at once); only past that do the others keep their share first. Each card is also about a fifth smaller (the font named once per drawing, a crab's pixels merged into runs, only the keyframes its costume uses, the clock's styling written once), and the bound is 90,000 characters of the engine's 100,000.
- **Presses lost and the pane jumping while agents worked.** Each redraw drops the buttons of the drawing before it, so a press landing just after one was lost (the app logs `ui_press not handled`), and every model request redrew the pane twice. A request now writes the panel's time only while no ticker does, and the layout's choices (a card drawn or one line, the chart and table shown) are weighed against a rounded room, so a figure growing by a character no longer flips them from one redraw to the next.
- **The pane reopened after you closed it.** Auto-open kept only the last reason it opened for, so a subagent starting and a plan arriving took turns reopening it. Each reason now opens it once per session.
- **`/clear` wrote over the cleared session's copy.** The process goes on under a new id without a session start, and the copy kept the old one. A session's end now writes its copy, and later copies follow the current id.
- **A spawn that answered late reset its run.** A subagent's first step can be heard before its spawn answers; the spawn then replaced that row with a fresh one, its tokens, cost and steps lost. It now keeps the row's counts and gives it the spawn's name and role.
- **The archive scan** no longer marks a desktop record as read before its copies are discarded, so a failed discard is tried again; and it no longer writes over the index entry a save made while it ran.
- **A refused resume** left its run untracked as finished, and the usage chart could keep stale axis labels in the Total window.

### Performance
- Rows past the size bound no longer build drawings they never show; the finished strip's layout is not redone when a header figure changes length; the engine's agent list is matched against the rows in one pass; unused code is gone.
- The usage chart's figures are counted once per change of its runs, not on every redraw. A subagent's model request reads no agent list to find its row. Each row is serialized once per redraw for its keys, and a drawing's size is measured once. A save serializes its copy once and writes nothing when the copy is what is already stored.

### Removed
- **The panel's own thread view.** A run's name now only opens its transcript in the app's main view. Where the app will not show one, the press does nothing; the panel no longer draws the thread itself, reads no subagent conversation, and drops the `viewing` panel field and the `the-crew.threadRows` state key.

### Removed
- **The dotted grid backdrop**, which the desktop painted over the panel's content.

## [2.0.0] - 2026-12-09

### Breaking
- **Savvy-flow retired.** A `savvy-*` agent type is no longer drawn as its tier: it falls to the plain crab labelled with its type (public rule 4 is gone; rule 5 is now rule 4). Savvy workers no longer get a step-reporting line added to their brief, and a savvy launch no longer puts up the band by itself.
- **`autoOpen`** takes `any` (default) or `off`. `savvy` is gone; a stored `savvy` reads as `any`. `off` keeps the panel from opening on its own, for subagents and for reported plans.
- **`mcp__the-crew__progress` tasks** take `role` (optional, a profile name) in place of `tier` (was required, one of the savvy tiers). A task sending `tier` is accepted and the field ignored until 3.0; a task with no known role is drawn as the plain crab. The tool's description no longer names `/savvy-flow`.

### Added
- **Usage chart scope.** **This session** (default) or **All sessions**: every stored session of this project (same working folder) counted with this one. Runs folded out of large stored copies have no span to chart and are counted in a note under it. Session copies now record their working folder; copies saved before 2.0 have none and are left out of All sessions. The panel state gains `usageScope`.
- **Usage chart metric.** **Agents** (default), **Cost** or **Tokens** (input + output), stacked by type: cost and tokens spread each run's amount evenly over its active time. The count axis and its gutter read in the metric's unit, and the legend gives each type's cost or tokens in the window. The panel state gains `usageMetric`.
- **Open any finished run.** **▸ List** under the finished strip lists its runs as one-line rows, each name opening its thread; each crab in a strip shows its run's name and state on hover. The panel state gains `isStripList`.
- **Every finished run reachable.** Past what the panel can draw at once, the finished strip, its list and the collapsed strip page instead of ending in a `+N` cell: **‹ Previous** and **Next ›** under them, with which runs the page holds (`41–80 of 312`). With **List** on, the rows replace the strip, so a page holds more of them. The collapsed strip keeps the main session on its first page. However many agents are running, a page keeps room for about two dozen crabs (or six listed rows): running rows past that are drawn as one-line rows. The panel state gains `stripPage`, reset on List, Collapse/Expand and session start.
- **Settings**, each defaulting to today's behaviour: `defaultWindow` (`day`, `week`, `total`; the usage chart's window until one is chosen), `startCollapsed` (`off`, `on`; a new session's panel starts collapsed), and `showChart`, `showHighlights`, `showStrip` (`on`, `off`; each section of the finished runs can be left out, and runs the strip would draw are then counted).
- **Panel gallery.** The README shows the panel's header, rows (the crowned main session, a running, a failed and a finished subagent), the finished strip and the usage chart (Day, Week, Total; Agents, Cost, Tokens) as drawings rendered from fixtures in `tools/fixtures/` by `node tools/render-panel.mjs` into `media/panel/`, in place of screenshots. CI and the release checklist run its `--check`, so the drawings follow the code.
- **Terminal usage chart parity.** The line of blocks has its scale (the tallest column's figure, in the metric's unit) at its left and a marker line under it: a `|` at each of the desktop's markers, labelled where the label fits. A cost chart under a dollar now fills its tallest column, and count lines below a cent or a token are no longer drawn as repeated `$0.00` labels.

### Migration
- Orchestrators reporting plans: send each task's `role` (the profile it will be delegated as) instead of `tier`.
- Users with `autoOpen: savvy`: nothing to do (it reads as `any`); set `off` to keep the panel shut.

### Changed
- The usage chart's controls are three rows: window and paging (Day, Week, Total, ‹ Earlier, Later ›), metric (Agents, Cost, Tokens) and scope (This session, All sessions).
- **Costs read as estimates.** The header's cost tile is labelled **Cost (est.)** and its alt text reads `Estimated cost`; every cost figure keeps its `≈`. The price table is dated (2026-12-09) and each listed model has a cost test.
- The usage chart leaves out the time a reused subagent sat finished; rows keep up to 8 such spans (`idle`).
- Tokens/s, in the header and on every row, reads as a whole number rounded to the nearest (`83 tok/s`); Avg tok/s keeps one decimal.
- `hooks/register.tsx` is split into pure modules (`format.ts`, `draw.ts`, `flow.ts`, `usage.ts`, `strip.ts`); behaviour is unchanged. The README's development notes name each module, and the live check's surfaces section cites modules and functions, not line numbers. Relative imports carry the `.ts` extension (`tsconfig.json` sets `allowImportingTsExtensions`), so Node can import the drawing modules directly.

### Fixed
- **All sessions found no other session.** A stored copy now matches this project by its project root (the engine's, not the start event's folder), its path compared however it is written (slashes, a trailing separator, a Windows drive's case), and this session's copy records the root that way. When no other session of this project has been saved since 2.0, a note under the chart says so; copies saved before 2.0 name no folder and stay out. A read the store refused is no longer kept, so the next drawing reads again.
- With **List** on, the "+N more not shown" count no longer includes runs the strip still draws; with `startCollapsed` off, a session start no longer reopens a panel the person had collapsed.
- Narrow panes: drawings keep clear of the scroll bar at any width, and an agent row's stats always fit, the title giving way first.

## [1.9.1] - 2026-12-09

### Changed
- **Usage chart axes.** The time axis has markers: every three hours on the clock in a day (`03:00`, `06:00`, …), each midnight in a week (`Mon 19`), and eight evenly spaced over the total, the last reading `now`. Each marker is a faint line through the chart with its label below; a label that would overlap another is left out. The count axis has dashed lines across the chart at round steps (1, 2 or 5 times a power of ten, at most four), labelled in a gutter at the left with `0` at the base, in place of the `max N` label.

## [1.9.0] - 2026-12-09

### Changed
- **Subagent usage chart** in place of the 1.8.1 timeline, first in the Finished section. It shows a window of time cut into columns: the last 24 hours in 15-minute columns by default, or **Week** (7 days in 2-hour columns) or **Total** (the session from its first subagent to now). Each column stacks every subagent at work at any moment of it, grouped and coloured by type, so a burst of any size shows whole (the timeline's 8-lane cap is gone). **‹ Earlier** and **Later ›** page a day or a week at a time, Earlier only while a subagent started before the window shown. The axis is labelled in clock time (`now` at the right; a day paged back names its weekday and date), the chart's scale (`max N`) at its top left, and a legend lists each type in the window with its number of runs. Running subagents are counted. Neighbouring columns of the same height merge into one block, and a chart too large for the pane is drawn with fewer, wider columns rather than left out. The window ends at the time the chart is drawn, even after the panel sat idle. The terminal draws it as a line of blocks with the window's ends and a legend.
- The Peak subagents tile counts runs that started at the same instant together.

### Added
- The panel state's `usage` (`day`, `week` or `total`) and `usageBack` (windows paged back).

## [1.8.1] - 2026-12-09

### Fixed
- **The subagent timeline is back,** first in the Finished section (it was dropped in 1.7.0): every finished run as a bar on one time axis in its role's colour, a failed one as a red outline, stacked where runs overlapped. The terminal draws it as a line of activity blocks. Bars of one colour are now drawn as one path, so a long session's graph stays within the pane's size bound; a graph that would still crowd out the rows is left out.

### Changed
- **Figures read to fixed decimals.** Costs always show two decimals (`$4.21`, `$42.10`, `$421.00`, `$1.25k`); token counts past 999 show two decimals in their unit (`200.00k`, `12.35M`); Tokens/s and Avg tok/s, here and on every row, show one decimal (`0.0`, `83.4`, `1.2k`).
- **Avg parallelism counts the main session,** so 1.0× means no parallelism and each subagent at work on average adds one.
- **The header's tiles line up in columns.** All three rows share column widths, each column as wide as its widest tile needs.
- **A run with several highlights** has one line per label, stacked over its row, in place of one line joining them that could run past the pane's edge.

## [1.8.0] - 2026-12-09

### Changed
- **Header in three rows.** Cost, Input and Output; Time, Tokens/s and Avg tok/s; and, once a subagent ran, the subagents' counts: **Completed** (completed of finished, as `9/10`), **Peak subagents** (the most at work at once) and **Avg parallelism** (their summed time over the time from the first one's start to the last one's end). The counts that sat under the Finished section move here.
- **Collapsed, a crab per agent.** The strip wraps to show every agent, the main session first and then the subagents in the order they started, in place of as many as one line held and a `+N`. Each costume is drawn once and reused for every run that wears it. Running crabs keep their pulsing mark, failed ones get a red one, and the `N running · N finished` note is gone.
- **Finished section.** The expandable list and its toggle are removed. Under the highlighted runs, every other finished subagent is a crab in the same strip, in the order they started. Lines now divide the main session, the running subagents and the finished ones.
- **The root's crown** is a pixel taller, with a blue, a ruby and a green gem on its spikes and white, purple and white jewels in its band. The jewels no longer blink, so they keep their colours; the sparkle still twinkles.

### Removed
- The panel state's `isDoneOpen` (from 1.6.0).

## [1.7.0] - 2026-12-09

### Changed
- **The finished overview shows counts and standout runs.** Closed, the Finished section shows three tiles: Completed, Failed (in red when any did) and Peak at once. Under them, the runs that stand out are named, each over its own full row: **Longest agent**, **Most expensive agent**, **Most context used** and **Latest failure**. A run that stands out more than once is drawn once, under every label it earns. With a single finished run there is nothing to compare, so that run is drawn as a plain row. **▸ Finished · N** still opens the full list.
- The overview no longer repeats the header's cost, tokens and time. The timeline and the one-line highlights are gone, and failed runs are no longer all listed in the overview: the latest one is named, and the full list holds the rest.

## [1.6.1] - 2026-12-09

### Changed
- **The finished overview's figures are tiles.** In place of one line of text, the overview opens on a row of tiles drawn like the header's: Runs (failures noted in red), Cost, In / out, Agent time, Wall time, and Parallel (agent time over wall time, with the peak number of runs at once). The terminal labels each figure the same way. The header and the overview share one tile layout.

### Fixed
- In the desktop app, the panel's drawings stop 20 px short of the pane's right edge, so tiles, row marks and the timeline no longer run under the scroll bar or clip at the right.

## [1.6.0] - 2026-12-09

### Changed
- **Finished subagents read as an overview.** The Finished section starts closed and shows, in place of a row per run: one line of totals (finished and failed counts, estimated cost, tokens in and out, summed agent time against the wall time it took, and the most runs at once), a timeline with a bar per run in its role's colour on one time axis, stacked where runs overlapped (a failed run is a red outline), and the longest and costliest runs by name. Failed runs stay listed as rows under it. The terminal draws the timeline as one line of activity blocks. **▸ Finished · N** opens the full list of rows as before. The panel state's `isDoneCollapsed` is replaced by `isDoneOpen`; a stored session's copy opens on the overview.

## [1.5.0] - 2026-12-09

### Added
- **Avg tok/s**, a sixth header tile: the session's output tokens over its whole time, main session and subagents together. The terminal's summary line ends with the same `avg N tok/s`.
- **Cost by role.** A **▸ Cost by role** control beside Collapse opens a list under the header: each role (the word under a row's title, `root` for the main session) with its number of runs, its estimated cost and its share of the total, costliest first. It is not kept with a session's copy.
- **Why a run failed.** A failed subagent's row says why in place of its steps, in red: `API error`, `interrupted` or `refused`, followed by the turn's last line or the API's refusal explanation; one the engine stopped reads `stopped by the engine`. The one-line rows, the terminal rows and the row's alt text carry it too. `AgentRun` gains the optional `failReason`.
- **Collapsed count.** Collapsed, the strip of crabs ends with `N running · N finished` (and `N failed` when any did), in the desktop app and the terminal.

### Changed
- Tokens/s in the header reads what runs now, and 0 when nothing does; before, it fell back to the session's lifetime average, so an idle session never read 0. The main session's row reads 0 between turns for the same reason. A finished subagent's row still shows its lifetime average.
- Costs from $1000 read in thousands (`$1.25k`, `$12.3k`, `$123k`), and from $100 without cents (`$123`). Times from 24 hours read in days (`4d 06:12`) instead of `102:12:40`.

### Fixed
- Claude Fable 5.2 and Mythos 5.2 are priced at their own rates ($8 input, $40 output, $0.20 cache reads, $16 1-hour cache writes per million tokens). They were priced at the generic Fable rates, with cache reads at $1, so a long session's estimate could be several times too high.
- The header's summary tiles size to their figures. Each tile is as wide as its figure or label needs and the pane's spare width is shared out evenly, so long figures no longer run past their tile; the figures shrink only when the pane is too narrow for all of them at a size, and are cut with an ellipsis only past the smallest.

## [1.4.0] - 2026-11-29

### Added
- Output tokens per second, per agent and for the session. Every row (each subagent's and the main session's) ends its usage with a rate, as `ctx 40% · 120k  ≈$0.12 · 42 tok/s`; the header has a fifth tile, Tokens/s, that adds the main session and every subagent at work. A running row reads its output over a rolling 60 seconds of its steps (at least a 5 second span, so a first step does not spike); a finished or idle row shows its lifetime average, and the header does the same when nothing runs. Only output tokens count. `AgentRun` gains the optional `rate` samples, which are not stored with a session's copy.

### Fixed
- The number of working subagents is right again. Which subagents are running now follows Claude Code's own agent list (`$.agent.list()` and each agent's `status`), read at start, at a subagent's turn end and a moment after it, and every 5 seconds while a subagent runs (never while nothing does). Before, the panel inferred it from spawn and turn-end events alone.
  - A subagent whose turn ended while the engine holds it on background work it owns (`waiting`: a background command, an Agent call, a plan's approval) stays running instead of reading finished until it woke.
  - A subagent with a tool call in flight (a permission prompt, a long command) stays running whatever the list says.
  - A subagent the engine stopped without a turn end (`killed`, `failed`) is finished instead of running for good, and one the engine has at work with no row gets one.
  - The band's `N running` counts the subagents at work, as the panel's Running section does. It counted only `savvy-*` Agent calls in flight, and a background call answers as soon as its agent starts, so it read 0 while agents worked.
  - A loop the engine's list does not name (its own forks for compaction or memory) no longer gets a row of its own.
  - A teammate's listed status is not followed: in a terminal pane of its own it is the last word it wrote in its team's roster, which a closed or dead pane leaves standing as `running`. It no longer puts up a row, wakes one, holds one running or keeps the list polled; a teammate's row follows its own events.
  - A read of the list asked for while one is under way runs once more after it instead of being dropped, so a change between the two is not missed until the next poll.
  - A tool call its turn left unanswered (a cancelled permission prompt) no longer holds the agent's row running after the turn ended.
  - A subagent whose turn was interrupted is not put back to running by a list that has not caught up yet; an event of its own (a turn, a step, a tool call, a message or a resume) wakes it.
- A subagent at work again goes first under Running however it is noticed. A model request or a tool call of a finished agent whose turn's start went unheard put it back to running where it stood, at the bottom of Running, under its old title; it is now renewed and moved first, as a resume or a message does. The collapsed strip orders its crabs the same way.

### Changed
- A session opened again moves to the front of the store's index, so a session in use is the last one dropped, however long ago it was first saved.
- Copies of sessions the Claude desktop app has archived are discarded at once: at start and every five minutes the panel reads the app's session records (`claude-code-sessions/**/local_*.json`), only those changed since the last scan, and drops the copies of those marked archived. The open session's copy is never dropped. Without the desktop app, nothing changes.

## [1.3.0] - 2026-11-17

### Fixed
- A busy session's panel no longer resets after a reload or resume. The store kept the ten most recently saved sessions whatever their size, so a run of short or empty sessions pushed a 200-subagent session's copy out. Copies are now kept by size: empty sessions are not stored, and older ones are dropped only once all copies together pass 3 MiB.
- A subagent reused after more than 200 others ran now shows as running again. The panel kept only the newest 200 rows, so an older agent's row (and its tokens and cost in the totals) was dropped and its reuse had no row to show. Every row is kept now, and a subagent that turns up at work with no row (a turn, a model request, a resume or a message to it) gets one, named from the engine's agent list.
- A save the store refuses no longer fails silently. The oldest other copies are dropped one at a time until it lands, and copies an index lost are swept at start.

### Changed
- The stored copy holds telemetry only (rows, tokens, cost, times, steps, the flow, the panel's settings). Subagent conversations are no longer copied; a thread is read from the session's transcript when opened.
- A copy stays under 1 MiB at any scale: past that, the oldest finished subagents are folded into one `N earlier subagents` row that carries their tokens, cost, steps and failures, so the panel's totals stay exact. Tested at 20,000 subagents and 1.2T tokens.
- A damaged row in a stored copy is skipped on its own instead of discarding the whole copy.
- Token counts of a trillion or more read as T (`1.20T`).

## [1.2.0] - 2026-11-09

### Fixed
- The panel no longer goes blank ("Nothing to show yet") in a long session with many subagents. The engine refuses a pane whose tree passes 100,000 characters serialized, and a 20-subagent session drew about 255,000. Every pane drawing is now spent from an 80,000-character budget: the newest rows are drawn in full while it lasts, keeping room for up to 40 more agents as one-line rows (title, which still opens the thread, and state), and any past those are counted on a `+N more not shown` line. The same session now draws about 79,000.

### Changed
- Crab drawings are paths, one per run of a colour, instead of a rect per pixel (about a quarter of the size), and a walking crab carries only its own costume's motion rules.
- A running time's glyphs inherit their styling from their strip, and the slow strips carry only the glyphs the next redraw can reach (a running row's text drawing went from about 18,000 to 3,000 characters).
- Each drawing carries the colour rules of the classes it uses, not all of them.
- A subagent's thread reads like the main transcript: its brief (cut to 1,200 characters), its replies, and each run of tool calls between them as one summary line (`Read 3 files, ran 2 commands`) instead of a line per call. Tool results are left out. The thread's size is spent from the same tree budget, newest first.
- A subagent's conversation is read only while its thread is open. Ending a subagent's turn no longer reads it, so the copy kept for a resumed session holds the conversations of threads that were opened.

## [1.1.2] - 2026-11-08

### Changed
- Token counts in M and B show two decimals (`12.35M`, `2.34B`) instead of one.

## [1.1.1] - 2026-11-08

### Fixed
- Token counts of a billion or more read as B (`2.3B`) instead of thousands of M (`2340.0M`).

## [1.1.0] - 2026-11-01

### Added
- A session resumed in a new process keeps its panel. The engine holds a plugin's state only for the process, so a session that sat inactive and was resumed came back with an empty panel and lost the open thread. The panel's flow, rows, main-session row and open thread are now copied to the plugin's store under the session's id a moment after they change (and at the end of every turn), together with each subagent's conversation, cut to what a thread draws. A resumed session restores them: runs that were still running when the old process ended read as finished with the error mark, and a thread the engine can no longer read is drawn from the kept copy. The copies of the ten most recent sessions are kept.

### Changed
- When a subagent's turn ends, the panel reads its conversation once to keep it.

## [1.0.1] - 2026-10-27

### Added
- `CONTRIBUTING.md` and agent instructions (`AGENTS.md`, loaded by `.claude/CLAUDE.md`): changes target the `experimental` branch, and a release into `main` needs the maintainer's explicit confirmation. CI also runs on pushes to `experimental`.

### Fixed
- On the desktop, a running time no longer redraws its drawing every second. The main session's row, each running subagent's row and the header's time tile wrote the time into their SVG, so the app loaded a new image per running row each second while anything ran; its renderer's handle count rose by about 300 a minute with the panel open. A running time is now drawn as digit strips moved by stepped CSS animations: the drawing counts by itself and changes only when its row does, or once a minute to correct a strip that was loaded again. On the desktop the panel's clock ticks once a minute; a panel drawn as text still ticks every second.

## [1.0.0] - 2026-10-26

First stable release. The [public surface](docs/public-surface.md) now follows semantic versioning: a breaking change to it needs a new major version.

### Changed
- No code changes from 0.15.0. The [live check](docs/live-check.md) passed in the Claude Code desktop app (2.1.308, Windows).

## [0.15.0] - 2026-10-26

### Added
- `tsc -p .` now passes from a clean clone: the engine's API declarations are vendored at `types/vendor/claude-code.d.ts` (pinned to Claude Code 2.1.308) and `tsconfig.json` is self-contained.
- A `CI` GitHub Actions workflow runs `claude plugin validate .`, `claude plugin test .`, `tsc -p .` and the costume check on every push to `main` and every pull request.
- A plugin icon (`.claude-plugin/icon.png`, the root crab), so `claude plugin validate .` reports no warnings.
- [docs/public-surface.md](docs/public-surface.md), the surface frozen for 1.0, and [docs/live-check.md](docs/live-check.md), a manual checklist for the desktop app.

### Changed
- A reused subagent is detected from its own events (a new prompt or delivered message in its conversation) instead of a 5-second poll, so no timer runs once every agent has finished.
- The progress bar's twinkle restarts in phase when its inputs change, and its drawing is reused while they don't.
- The hook that keeps an open thread current does no state reads unless the stored row belongs to the viewed or a finished agent.

### Fixed
- `hooks/view.test.ts` no longer queries a nonexistent `alt` field of the test kit's element query; it finds the row's drawing by its `alt` prop.

## [0.14.2] - 2026-10-26

### Fixed
- Crab animations are consistent and free of visual defects across costumes.

## [0.14.1] - 2026-10-26

### Changed
- **Breaking:** the `language` option is removed, and with it the Russian and Hebrew translations. The panel is English only, left to right.
- Row sprites are drawn in the flow of the row instead of as an overlay, which fixes sprites that were not drawn or were misplaced.

## [0.14.0] - 2026-10-26

### Changed
- **Breaking:** the mod is renamed to the-crew. The plugin id is `the-crew@the-crew`, the tools are `mcp__the-crew__progress` and `mcp__the-crew__step`, the pane is `crew-agents` and the command is `/crew`. It can be installed beside savvy-progress.

## [0.13.4] - 2026-10-26

### Fixed
- The crab overlay spans its row so the sprite is drawn.

## [0.13.3] - 2026-10-26

### Fixed
- Sprite animations keep looping across redraws instead of restarting.

## [0.13.2] - 2026-10-26

### Fixed
- An open subagent thread refreshes on each new message.

## [0.13.1] - 2026-10-26

### Added
- Generalist costume (beanie and a red Swiss army knife) for the `general-purpose` and `claude` agent types.

## [0.13.0] - 2026-10-26

### Changed
- Performance: animation CSS is emitted only for drawings with running work, so idle and finished crabs are static; the idle clock stops; rows are memoised and a thread's view is cached.

## [0.6.1 to 0.12.0] - 2026-10-24

### Added
- A subagent's thread in the panel: pressing a row's name replaces the agents list with its brief, replies and a line per tool call; it follows new messages at the bottom and has **‹ Agents** buttons at both ends to go back.
- A reused subagent (SendMessage, resume) moves back to Running on its new task, keeping its cost and tokens and leaving idle time out of its timer.

### Changed
- The thread scrolls natively, with a fixed header row for the back button.

## [0.5.1] - 2026-10-23

### Added
- Panel token totals split into input and output; an open-task button on a subagent's desktop row and a Back to main button on the main session's row.

### Fixed
- The `guide` costume has its own cap; the metric tiles stay when the pane is collapsed.

## [0.5.0] - 2026-10-23

### Added
- Costumes for Claude Code's built-in agent types (Explore, Plan, web-fetch, claude-code-guide, statusline-setup); the agent type, not the borrowed profile, is shown under the title.

## [0.4.0] - 2026-10-23

### Added
- Domain profile costumes (researcher, debugger, analyst, architect, auditor, navigator, inspector) and the animated costume gallery in the README.

### Removed
- The savvy-flow tier costumes and the built-in Explore pirate; savvy-flow agents wear the plain crab.

## [0.1.0] - 2026-10-23

### Added
- First release as crew-progress, a fork of [savvy-progress](https://github.com/johnnyvizz/claude-kit/tree/main/plugins/savvy-progress) by johnnyvizz (MIT): the main session's own row (model, effort, context, estimated cost, time), a costume per workflow profile and the panel opening at session start.

[Unreleased]: https://github.com/Densetsu152637/The-Crew/compare/v2.1.14...HEAD
[2.1.14]: https://github.com/Densetsu152637/The-Crew/compare/v2.1.13...v2.1.14
[2.1.13]: https://github.com/Densetsu152637/The-Crew/compare/v2.0.0...v2.1.13
[2.0.0]: https://github.com/Densetsu152637/The-Crew/compare/v1.9.1...v2.0.0
[1.9.1]: https://github.com/Densetsu152637/The-Crew/compare/v1.9.0...v1.9.1
[1.9.0]: https://github.com/Densetsu152637/The-Crew/compare/v1.8.1...v1.9.0
[1.8.1]: https://github.com/Densetsu152637/The-Crew/compare/v1.4.0...v1.8.1
[1.4.0]: https://github.com/Densetsu152637/The-Crew/compare/v1.2.0...v1.4.0
[1.2.0]: https://github.com/Densetsu152637/The-Crew/compare/v1.1.2...v1.2.0
[1.1.2]: https://github.com/Densetsu152637/The-Crew/compare/v1.1.1...v1.1.2
[1.1.1]: https://github.com/Densetsu152637/The-Crew/compare/v1.1.0...v1.1.1
[1.1.0]: https://github.com/Densetsu152637/The-Crew/compare/v1.0.1...v1.1.0
[1.0.1]: https://github.com/Densetsu152637/The-Crew/compare/v1.0.0...v1.0.1
[1.0.0]: https://github.com/Densetsu152637/The-Crew/releases/tag/v1.0.0
