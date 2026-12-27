# the-crew

A Claude Code mod: a live panel of your crew (the main session plus every subagent) and a progress bar above the prompt. It is a fork of [savvy-progress](https://github.com/johnnyvizz/claude-kit/tree/main/plugins/savvy-progress) by [johnnyvizz](https://github.com/johnnyvizz), MIT licensed, with these additions:

- **Main session row.** The panel's first row is the main session itself, wearing a crown: its model and effort, how full its context window is, an estimated cost, and how long the session has run. It walks while a main turn runs and rests between turns.
- **A costume per workflow profile.** A subagent is drawn as the profile it was dispatched with, each with its own pixel-crab costume and colour, instead of the generic crab.
- **A subagent's transcript from the panel.** Clicking a subagent row's name opens that agent's transcript in the app's own main view, as picking it from the tasks list does.
- **Reused subagents run again.** A finished subagent that is messaged again (SendMessage, a resume, or any run the engine reports) moves back to the top of the running list on its new task: its title becomes the message's summary (or its first line), its role follows a new brief's `Profile:` tag, and its reported steps start over. Its cost and tokens are kept, and its timer leaves out the time it sat finished.
- **Running means at work.** Which subagents count as running follows Claude Code's own agent list (`$.agent.list()`): one the engine holds on its background work, or whose tool call waits on a permission prompt or a long command, stays running; one the engine stopped is finished. The list is read every few seconds only while a subagent runs. The band's `N running` counts the same subagents as the panel's Running section.
- **Long sessions stay drawn.** The engine refuses a pane past 100,000 characters, which a session with dozens of subagents used to reach, leaving the panel empty. The newest rows are drawn in full while that budget lasts, the rest as one line each (title and state; the title still opens the transcript), and any past those are counted.
- **Light on very long sessions.** Only every running subagent and the newest 24 finished ones are kept as rows. Past 32 finished, the oldest are indexed into one row as they finish: per role (and model and effort) it keeps how many ran, how many failed, their estimated cost, tokens, steps and time, and a few samples for the medians, so the breakdown by role, the model-fit table, the runaway alert and the cost, token and run totals still count every subagent. Those runs are not drawn one by one, and what needs each run's own times (the usage chart's Day and Week columns and lines, Peak subagents and average parallelism) covers only the live runs. A reused subagent whose run was indexed comes back as its own row, its earlier figures taken back out of the index (for the newest 500 such runs; an older one starts a new row and its earlier run stays counted in the index). The copy in the store is written at most every 10 seconds while things change, and at once when a main turn ends or the session ends.
- **Resumed sessions keep the panel.** The panel's telemetry (rows, the main session's row, tokens, cost, times, steps, the flow and the panel's settings) is copied to the plugin's store within 10 seconds of a change, so a session resumed after sitting inactive shows its history instead of an empty panel. Conversations are not copied. Runs that were still running when the old process ended read as finished with the error mark. Copies are kept by size, not count: each session's copy stays under 1 MiB however many subagents it ran (past that, its oldest finished subagents become one row carrying their totals), sessions with nothing on their panel are not stored, and the least recently saved sessions are dropped only once the copies together pass 3 MiB of the engine's 4 MiB store.

Everything else works as in savvy-progress: running, finished and planned subagents with model, effort, task progress, context, estimated cost and time; the progress bar for orchestrated flows.

## Panel gallery

Drawings of the desktop panel, rendered from the fixtures in `tools/fixtures/` by the same code the panel runs (they stand in for screenshots; see [Development](#development)). Figures with `≈` are estimates.

The header: cost, tokens, time and rates, and the subagents' counts.

<img src="media/panel/header.svg" alt="Panel header: Cost (est.), Input, Output; Time, Tokens/s, Avg tok/s; Completed, Peak subagents, Avg parallelism">

Rows: the main session, crowned, between turns and during a turn; a running subagent with its reported steps; a failed one saying why; a finished one.

<img src="media/panel/row-root.svg" alt="The main session's row, crowned, between turns"><br>
<img src="media/panel/row-root-working.svg" alt="The main session's row during a turn"><br>
<img src="media/panel/row-running.svg" alt="A running implementer at step 3 of 5"><br>
<img src="media/panel/row-failed.svg" alt="A failed implementer: API error: overloaded"><br>
<img src="media/panel/row-done.svg" alt="A finished architect">

The finished strip: one crab per run in the order they started, a failed one with a red mark.

<img src="media/panel/strip.svg" alt="The finished strip of crabs">

The usage chart over a day, a week and the whole time (Agents), then a day by Cost and by Tokens.

<img src="media/panel/usage-day.svg" alt="Usage chart, Day, Agents"><br>
<img src="media/panel/usage-week.svg" alt="Usage chart, Week, Agents"><br>
<img src="media/panel/usage-total.svg" alt="Usage chart, Total, Agents"><br>
<img src="media/panel/usage-day-cost.svg" alt="Usage chart, Day, Cost"><br>
<img src="media/panel/usage-day-tokens.svg" alt="Usage chart, Day, Tokens">

## Costume gallery

Every crab the mod ships, as it looks while its agent runs (`prefers-reduced-motion` stops the animation). The images are generated from the drawing code; see [Development](#development).

<table>
<tr><td align="center" width="25%"><img src="media/costumes/root.svg" width="128" height="128" alt="root crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/workflows/AGENTS.root.md">root</a></b><br><sub>gold crown, a blue, ruby and green gem on its spikes and white and purple jewels in its band; a sparkle twinkles</sub></td><td align="center" width="25%"><img src="media/costumes/manager.svg" width="128" height="128" alt="manager crab"><br><b>manager</b><br><sub>headset with mic and a conductor's baton; the baton conducts</sub></td><td align="center" width="25%"><img src="media/costumes/explorer.svg" width="128" height="128" alt="explorer crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.explorer.md">explorer</a></b><br><sub>pith helmet and a lantern; the lantern swings</sub></td><td align="center" width="25%"><img src="media/costumes/implementer.svg" width="128" height="128" alt="implementer crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.implementer.md">implementer</a></b><br><sub>bandana and a claw hammer; the hammer strikes</sub></td></tr>
<tr><td align="center" width="25%"><img src="media/costumes/documenter.svg" width="128" height="128" alt="documenter crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.documenter.md">documenter</a></b><br><sub>scroll and a quill; the quill writes</sub></td><td align="center" width="25%"><img src="media/costumes/tester.svg" width="128" height="128" alt="tester crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.tester.md">tester</a></b><br><sub>lab goggles and a flask; the bubbles rise</sub></td><td align="center" width="25%"><img src="media/costumes/validator.svg" width="128" height="128" alt="validator crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.validator.md">validator</a></b><br><sub>visor cap and a clipboard; the check mark blinks</sub></td><td align="center" width="25%"><img src="media/costumes/critic.svg" width="128" height="128" alt="critic crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.critic.md">critic</a></b><br><sub>beret and a gold monocle; the monocle glints</sub></td></tr>
</table>

**Domain profiles**

<table>
<tr><td align="center" width="25%"><img src="media/costumes/researcher.svg" width="128" height="128" alt="researcher crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.researcher.md">researcher</a></b><br><sub>mortarboard and an open book; the page flips</sub><br><sub>workflow: <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/skills/research/SKILL.md">research</a></sub></td><td align="center" width="25%"><img src="media/costumes/debugger.svg" width="128" height="128" alt="debugger crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.debugger.md">debugger</a></b><br><sub>bug net and a ladybird; the net swings, the bug buzzes</sub><br><sub>workflow: <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/skills/debugging/SKILL.md">debugging</a></sub></td><td align="center" width="25%"><img src="media/costumes/analyst.svg" width="128" height="128" alt="analyst crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.analyst.md">analyst</a></b><br><sub>tie and a bar-chart board; the bars rise</sub><br><sub>workflow: <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/skills/data-analysis/SKILL.md">data-analysis</a></sub></td><td align="center" width="25%"><img src="media/costumes/architect.svg" width="128" height="128" alt="architect crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.architect.md">architect</a></b><br><sub>blueprint roll and a set square; the set square measures</sub><br><sub>workflow: <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/skills/architecture/SKILL.md">architecture</a></sub></td></tr>
<tr><td align="center" width="25%"><img src="media/costumes/auditor.svg" width="128" height="128" alt="auditor crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.auditor.md">auditor</a></b><br><sub>shield with a padlock; the padlock glints</sub><br><sub>workflow: <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/skills/security-assessment/SKILL.md">security</a></sub></td><td align="center" width="25%"><img src="media/costumes/navigator.svg" width="128" height="128" alt="navigator crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.navigator.md">navigator</a></b><br><sub>browser window with a cursor; the cursor clicks a link</sub><br><sub>workflow: <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/skills/browser-verification/SKILL.md">browser</a></sub></td><td align="center" width="25%"><img src="media/costumes/inspector.svg" width="128" height="128" alt="inspector crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.inspector.md">inspector</a></b><br><sub>headphones and a camera; the flash fires, a note rises</sub><br><sub>workflow: <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/skills/media-analysis/vision.md">vision</a>, <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/skills/media-analysis/audio.md">audio</a>, <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/skills/media-analysis/video.md">video</a></sub></td></tr>
<tr><td align="center" width="25%"><img src="media/costumes/innovator.svg" width="128" height="128" alt="innovator crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.innovator.md">innovator</a></b><br><sub>light bulb over its head and a gear; the bulb flickers on, the gear turns</sub></td><td align="center" width="25%"><img src="media/costumes/model-scout.svg" width="128" height="128" alt="model-scout crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/agents/model-scout.md">model-scout</a></b><br><sub>scout's neckerchief and a gauge; the needle revs</sub></td><td align="center" width="25%"><img src="media/costumes/other.svg" width="128" height="128" alt="other crab"><br><b>any other agent</b><br><sub>the plain crab, labelled with its agent type; walks</sub></td><td></td></tr>
</table>

**Claude Code built-in agents**

The built-in subagent types wear a costume too: those that overlap a workflow profile reuse its costume, the rest have their own. The agent type, not the profile name, is shown under the title.

<table>
<tr><td align="center" width="25%"><img src="media/costumes/explorer.svg" width="128" height="128" alt="explorer crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.explorer.md">Explore</a></b><br><sub>pith helmet and a lantern; the lantern swings</sub><br><sub>uses the <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.explorer.md">explorer</a> costume</sub></td><td align="center" width="25%"><img src="media/costumes/architect.svg" width="128" height="128" alt="architect crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.architect.md">Plan</a></b><br><sub>blueprint roll and a set square; the set square measures</sub><br><sub>uses the <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.architect.md">architect</a> costume</sub></td><td align="center" width="25%"><img src="media/costumes/researcher.svg" width="128" height="128" alt="researcher crab"><br><b><a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.researcher.md">web-fetch</a></b><br><sub>mortarboard and an open book; the page flips</sub><br><sub>uses the <a href="https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/profiles/AGENTS.researcher.md">researcher</a> costume</sub></td><td align="center" width="25%"><img src="media/costumes/generalist.svg" width="128" height="128" alt="generalist crab"><br><b><a href="https://code.claude.com/docs/en/sub-agents">general-purpose</a> / <a href="https://code.claude.com/docs/en/sub-agents">claude</a></b><br><sub>beanie and a red Swiss army knife; the blade flicks</sub><br><sub>its own costume</sub></td></tr>
<tr><td align="center" width="25%"><img src="media/costumes/guide.svg" width="128" height="128" alt="guide crab"><br><b><a href="https://code.claude.com/docs/en/sub-agents">claude-code-guide</a></b><br><sub>red info cap and a tour flag; the flag waves</sub><br><sub>its own costume</sub></td><td align="center" width="25%"><img src="media/costumes/statusline.svg" width="128" height="128" alt="statusline crab"><br><b><a href="https://code.claude.com/docs/en/sub-agents">statusline-setup</a></b><br><sub>paint roller and a status bar; the roller rolls</sub><br><sub>its own costume</sub></td></tr>
</table>

**Retired:** the earlier tier costumes and the Explore agent's pirate (0.4.0), and the tiers themselves (2.0.0; see the [changelog](CHANGELOG.md)). Since 0.5.0 the built-in agents have costumes again (see above).

## Install

At the prompt of a terminal session:

```
/plugin install the-crew --marketplace Densetsu152637/The-Crew
```

From a shell:

```
claude plugin install the-crew --marketplace Densetsu152637/The-Crew
```

In the desktop app, where `/plugin` does not run: click + next to the prompt box, then Plugins, Add marketplace with `Densetsu152637/The-Crew`, then Add plugin.

the-crew uses its own names throughout (`/crew`, the `crew-agents` pane, `mcp__the-crew__*` tools), so it can be installed beside savvy-progress; you will usually want only one of them enabled, since both draw a panel.

## Using it

- `/crew` shows or hides the panel; `/crew open` opens it, or brings it forward, without toggling.
- With the default `autoOpen: any`, the panel opens by itself once per session when a subagent starts, and whenever a flow reports a plan.
- On the desktop the header is one row: the main session's crowned crab (walking while it works), then Time, Tokens/s, Agents at work and Done (a red count of failures beside it). **▸ Details** opens only what that row leaves out: input and output tokens and Avg tok/s (output over the session's whole time), and once a subagent ran, Peak subagents (the most at work at once) and Avg parallelism (1.0× is none). The terminal shows every figure as text. Costs show two decimals, token counts past 999 two decimals in their unit.
- On the desktop, once a subagent ran, a table above the main session's row breaks the session down by role: each role's colour, runs, a share bar, estimated cost and per cent, costliest first, with a total row. Its button, **▾ By role · ≈$12.34**, folds it away and shows the session's estimated cost either way. In the terminal, **▸ Cost by role** beside Collapse lists the same.
- Each section opens on one drawn heading (`RUNNING · 3`, with a dot per running agent in its role's colour). Running rows are full height with a bar in the role's colour at their left; finished runs are one short line each (crab, title, cost, time, status), their model, context, rate and steps showing on hover. Under Finished, a usage chart comes first: the last day (or **Week**, or **Total**) cut into columns, each stacking every subagent at work in it by type; **Cost** and **Tokens** draw one line per type instead, each a running total that climbs over the window. Its controls share one row that wraps: **Day**, **Week**, **Total** with **‹ Earlier** and **Later ›**; **Agents**, **Cost** or **Tokens**; **This session** or **All sessions** (every stored session of this project saved since 2.0; a note under the chart says when there is none). The time axis has eight evenly spaced labelled markers in every window, and dashed count lines at round steps. The runs that stand out (longest, most expensive, most context used, latest failure) carry coloured badges on their rows; every other finished subagent is a crab in a strip below them; hovering a crab names its run, and **▸ List** shows the strip's runs as rows whose names open their transcripts. When the strip holds more runs than the panel can draw at once, it pages with **‹ Previous** and **Next ›** (`41–80 of 312`). In a long session the strip and **▸ List** show the newest 24 to 32 finished runs and one crab for the older ones (their totals and per-role figures kept); the usage chart draws those live runs (its Total legend still counts the folded ones by role). Running agents are always whole cards, paging the same way when more run than fit. On a pane of 112 columns or more, running and planned agents sit in a left column and the finished section in a right one. The terminal draws the same content as text, with the chart as a line of blocks.
- Sessions this one started in the desktop app (and the ones they started) are listed under the main session's row, indented by depth, with each one's state, subagents and estimated cost and their totals in a heading (which folds the section); a session's line opens to list its subagents, running first; read from each session's own stored panel every 2 minutes, and kept after one is archived. At most 12 are listed, then `+N more` (the heading still counts every one).
- A failed subagent's row says why (`API error`, `interrupted`, `refused`, with the last line or the API's explanation). Collapsed, the header stays and every agent becomes a crab in one strip that wraps: the main session first, then the subagents in the order they started. In very long sessions, past what the panel can draw at once, the strip pages with **‹ Previous** and **Next ›**, the main session on the first page. Each costume is drawn once and placed again for each run that wears it, so a long session's strip stays small.

### Insights on the rows

- **Task chains.** A brief's `Task ID:` groups its run with the others of the same task: the part before the first `/` (`crew-innov/innov-r2` and `crew-innov/critic-r1` both join `crew-innov`), or, with no `/`, the ID less a trailing `-r<N>` (`foo-r3` joins `foo`). The key is read once when the run starts and kept through a SendMessage re-title. Once two or more runs share a key, a **Task chains** section after the running cards gives each chain one line (its key, state, rounds, roles, estimated cost and time); pressing the key opens a line per run, whose title opens its transcript. A chained run's finished crab leaves the strip, as its chain lists it; it still counts for the highlights and stays in the opened **List**, so every finished run can be reached there. A run with no task ID stays ungrouped. On the desktop the chains take rows after the running cards and spawned sessions and before the finished runs; past the room the panel's budget gives them, their rows page with Previous and Next. The terminal lists the first 12 chain lines, then "+N more", and the finished runs of a chain cut short go back among the strip's glyphs.
- **Context runway.** The main row's context figure gains `≈9 turns`: how many more main turns the window holds at the average growth over its last five turns. It stays hidden until three turns were measured, and starts over when the fill falls. Each compaction of the main conversation adds a mark (`↺1`).
- **Quiet flag.** A running subagent with no step for 10 minutes reads `quiet 12m` beside its role, in amber. It is not flagged while the engine's agent list holds it as `waiting` (background work, a plan's approval, an Agent call) or while a tool call of its own is in flight (a Bash command, a permission prompt). It is a note, not a verdict: long thinking is quiet too. With the `nudgeButton` setting on, a quiet card carries **Nudge…**: pressing it shows the status-check message it would send; only **Send** sends it (`$.session.send`), and the agent reads it when it next reads its messages.
- **Tool mix.** Each subagent's card ends its role line with its three most used tools (`Bash 12 · Read 5 · Edit 3`), counted from its tool calls and kept on the row through reuse.

### The main session row

| Shown | Where it comes from |
| --- | --- |
| Model and effort | The main loop's latest model request (`turn.step`); `—` until the first one after the mod loads. |
| Context | The engine's own measure of the live window after each main turn (`session.measure`, `SessionContextUsage`), and the request's input side between measures. |
| Input and output tokens | Each request's prompt side (uncached input plus cache reads and writes) and its output, summed separately; the panel totals show them as two figures. |
| Estimated cost | Each main-loop request's token counts priced with the same table as the subagents (`PRICES` in `hooks/format.ts`). |
| Time | Since the session began (`$.session.usage().startedAt`). |

The cost is an estimate and counts only requests made while the mod is loaded: requests from before it loaded are not in it. The row is not reset by `/clear` (its cost, tokens and time keep counting from the first start). The engine's own ledger (`/cost`) also includes subagents, so it is not used for this row.

### Profiles and costumes

A subagent's costume is picked in this order, the first match winning:

1. Its agent type is a profile name, e.g. `implementer` or `my-plugin:implementer`.
2. Its brief carries a tag such as `Role: leaf; Profile: implementer` anywhere in it ([the brief tag convention](https://github.com/Densetsu152637/Imperium-Doctrine/blob/main/templates/subagent-brief.md#compact-schema)); the first `Profile:` counts.
3. Its agent type is a Claude Code built-in: `Explore` (or `explore`) draws as `explorer`, `Plan` (`plan`) as `architect`, `web-fetch` as `researcher`, `general-purpose` and `claude` as `generalist`, `claude-code-guide` as `guide` and `statusline-setup` as `statusline`. Known plugin agents borrow a profile's costume too: `plugin-dev`'s `agent-creator` as `implementer`, `plugin-validator` as `validator` and `skill-reviewer` as `critic`; `searchfit-seo`'s `competitor-analyzer` as `analyst`, `content-strategist` as `architect` and `seo-auditor` as `auditor`. The label under the title stays the agent type (e.g. `Explore`), so a built-in is not mistaken for the profile it borrows.
4. A word in its agent type names a costume: `doctrine:release-tester` draws as `tester`, `code-reviewer` as `critic`. This is how a profile added after this release (or another plugin's agent) still gets a fitting crab; it is labelled with its agent type.
5. Otherwise the plain crab, labelled with its agent type.

The profiles are those of [Imperium Doctrine](https://github.com/Densetsu152637/Imperium-Doctrine): the generic `explorer`, `implementer`, `validator`, `critic`, `documenter` and `tester`; and the domain profiles `researcher`, `debugger`, `analyst`, `architect`, `auditor`, `navigator`, `inspector`, `innovator` and `model-scout`, plus the `manager` costume kept from the workflow's former manager tier. The [costume gallery](#costume-gallery) shows each one and links its profile and workflow files.

### Model fit

With the finished section's **▸ List** open, a **Model fit** table heads the list: one line per profile, model and effort with the runs counted (`n`), their median estimated cost and active time, the share that failed and what the failed runs cost (`implementer · Opus 5.5 · high: n 12 · ≈$0.84 · 6:10 · 8% failed · ≈$1.20`). It counts runs that ended (done or failed) in this session, including those folded out of the live list (from the folded row's per-role samples), and, while the usage chart's scope is **All sessions**, the other stored sessions' runs. Only lines with 5 or more runs show, the most runs first. It is labelled "observed, not a recommendation": the runs differ in their tasks, so it describes what happened rather than which model to pick. It is computed when drawn, never stored, and kept until the runs change. On the desktop it takes room from the list's page (its top lines by runs, leaving the list at least six rows); the terminal shows up to 12 lines under the finished glyphs while the list is open.

The profile's name appears under the agent's title. `prefers-reduced-motion` stops every animation.

### Rate-limit runway

On a subscription, a line under the progress bar shows the most urgent rate-limit window: `5h 62% ≈ full 14:20 · resets 15:00`. Every session adds a sample each time the engine measures a window moving (after main-thread turns), into one store entry all sessions share (at most 32 samples per window kind). The `≈ full` projection is a straight line through those samples, and appears only once there are at least 3 samples spanning at least 10 minutes in the current window. A window is named by its reset time to the minute, so a reset reported a second apart is the same window. It is dropped when the window resets or its per cent falls. A new session (or `/clear`) clears the line until the next measure. The line turns red when the window would fill before it resets. With no flow on the bar, only a red line shows. It is display only.

### Alerts

Passive alerts: nothing is denied or stopped. Doctrine's own usage ledger (in the root's context and files) stays the authority; these read only their own settings.

- **Budget cap** (`capUnit`, `capValue`; none by default). In `percent`, the cap is a rate-limit per cent, which covers every session because the windows are account-wide. In `usd`, it is the estimated cost (est.) of this session, its subagents and the sessions it spawned. At 80% of the cap a toast; at 100% a native notification. Each threshold fires once per window (per session tree for `usd`) across all sessions: the first session to cross it writes a marker to the shared store, and the others see the marker and stay quiet. The store has no atomic claim, so a session reads its marker back twice and stands down if another session's write replaced it; two sessions crossing the same threshold within a few store round trips can still both notify, rarely.
- **Runaway agent** (`runawayAlert`, on by default). A toast when a running agent's estimated cost or steps pass 3× the median of its profile's finished runs. It needs at least 5 finished runs of that profile, keeps a sample of at most 50 per profile, counts the step just taken, and fires once per agent. A new session starts the samples, the runaway alerts and the pool advisory over.
- **Pool advisory** (`poolAdvisory`, off by default). A toast when that many subagents are running at once. It fires again only after the count drops below that number.

## Tools it adds

- `mcp__the-crew__progress`: an orchestrator reports the plan, phase and accepted tasks for the progress bar. Each planned task may name the `role` (a profile) it will be delegated as, and shows in that costume until it starts. Only the main session can; a call from a subagent is ignored.
- `mcp__the-crew__step`: a subagent reports its own steps (`done`, `total`, `note`). A worker that does not report shows its context fill in grey instead.

Costs are rough estimates from token counts and list prices (as of 2026-12-09), not a bill. Cache writes are priced at the 1-hour rate.

## Settings

`defaultWindow`: `day` (default), `week` or `total`, the usage chart's window until you choose one. `startCollapsed`: `off` (default) or `on`, whether a new session's panel starts collapsed. `showChart`, `showHighlights`, `showStrip`: `on` (default) or `off`, to leave a section of the finished runs out (runs the strip would draw are then counted).

`autoOpen`: `any` (default) or `off`. With `any` the panel also opens when a subagent starts (once per session) and when a plan with tasks is reported (once per new flow title); with `off` it opens only at session start (`openAtStart`) or on `/crew`.

`nudgeButton`: `off` (default) or `on`. With `on`, a running agent flagged quiet gets a **Nudge…** button that shows its message and sends it only when you press **Send**.

`openAtStart`: `on` (default) or `off`. With `on` the panel opens when a session starts (once per session, so closing it stays closed); with `off` it opens only per `autoOpen` or `/crew`.

`capUnit`: `percent` (default) or `usd`, and `capValue`: the budget cap in that unit (`0`, the default, is no cap); see [Alerts](#alerts). `runawayAlert`: `on` (default) or `off`. `poolAdvisory`: the number of running subagents that raises the pool advisory (`0`, the default, is off).

Set them in `/config`, or in `~/.claude/settings.json`:

```json
{ "pluginConfigs": { "the-crew": { "options": { "autoOpen": "any", "openAtStart": "on" } } } }
```

## Changes

See [CHANGELOG.md](CHANGELOG.md). From 1.0.0 the [public surface](docs/public-surface.md) (tool schemas, brief tag, costume mapping, `/crew`, options) follows semantic versioning; [docs/live-check.md](docs/live-check.md) is the manual checklist for the desktop app.

## Development

Changes go to the **`experimental`** branch through a release train; `main` is the release branch and takes a release only with the maintainer's explicit confirmation. See [CONTRIBUTING.md](CONTRIBUTING.md).

`claude plugin validate .` checks the manifest and the hooks module; `claude plugin test .` runs the tests in `hooks/*.test.ts(x)`.

`tsc -p .` type-checks the hooks and the tests against `types/vendor/claude-code.d.ts`, a committed copy of the engine's API declarations, so it works from a clean clone with no engine loaded (TypeScript 5.4 or newer). The engine lays the same file at `.claude-plugin/types/claude-code/index.d.ts` only after it has loaded the mod, which is why the repository does not rely on it. On a Claude Code bump, load the mod once with the new CLI, copy `.claude-plugin/types/claude-code/index.d.ts` over `types/vendor/claude-code.d.ts` (its first line names the version), set `CLAUDE_CODE_VERSION` in `.github/workflows/ci.yml` to the same version, and re-run the checks.

The `CI` workflow (`.github/workflows/ci.yml`) installs the pinned CLI with npm and runs `claude plugin validate .`, `claude plugin test .`, `tsc -p .` and the costume check on every pull request except one into a `release/**` train branch, not on pushes to `main` or `experimental`. None of them calls the model API.

The code is split by concern. The modules below are pure (they import nothing that runs the engine), so tools can import them:

- `hooks/format.ts`: words and figures: the strings table, roles and costumes, `PRICES` and cost, token, time and rate formats.
- `hooks/draw.ts`: the panel's drawings: the header's tiles, an agent's row, planned rows, the overview and the clock.
- `hooks/flow.ts`: the orchestrated flow the progress tool reports, its band above the prompt and its planned tasks.
- `hooks/usage.ts`: the usage chart: its window, agents as columns stacked by type, cost and tokens as one running-total line per type, axes, and the terminal's blocks, scale and marker line.
- `hooks/usage-axis.ts`, `hooks/usage-draw.ts`: the usage chart's axes and markers, and its bars and running-total lines; `hooks/usage.ts` counts the window and re-exports them.
- `hooks/draw-core.ts`, `hooks/draw-clock.ts`, `hooks/draw-header.ts`, `hooks/draw-rows.ts`, `hooks/draw-cost.ts`: the drawings `hooks/draw.ts` re-exports, split by what they draw. `hooks/format-strings.ts`, `hooks/format-text.ts`, `hooks/format-price.ts`, `hooks/format-run.ts`: the words and figures `hooks/format.ts` re-exports.
- `tools/lib/svg-sync.mjs`: what the two render tools share: writing a folder of SVGs and checking it against what the code draws.
- `hooks/strip.ts`: the strip of crabs, each costume drawn once and placed for every run that wears it.
- `hooks/keep.ts`: the session's copy in the plugin store (sizes, folding, the index) that a resumed session reads back.
- `hooks/pane.ts`: the panel's layout as pure functions: what each section shows and how much of the pane it gets, before anything is drawn.
- `hooks/runs.ts`, `hooks/track.ts`, `hooks/memo.ts`, `hooks/atoms.ts`: the rows' transitions and the settling against the engine's agent list, what events showed about each subagent, the render memo, and the plugin's names.
- `hooks/chains.ts`, `hooks/ctxfill.ts`, `hooks/quiet.ts`, `hooks/toolmix.ts`, `hooks/modelfit.ts`: task chains, the context runway, the quiet flag, the tool mix and the model-fit table.
- `hooks/fold.ts`, `hooks/tally.ts`: a long session's older finished runs, folded out of the live list, and the figures summed for them.
- `hooks/panectx.ts`, `hooks/controls.tsx`, `hooks/deskframe.tsx`, `hooks/deskrows.tsx`, `hooks/desksections.tsx`, `hooks/desktop.tsx`, `hooks/terminal.tsx`, `hooks/deskchains.tsx`, `hooks/nudge.tsx`: the desktop and terminal panels, drawn from the layout.

The rest run the engine:

- `hooks/register.tsx`: the entry hooks.json loads; it only wires each hook to its handler.
- `hooks/lifecycle.ts`, `hooks/reuse.ts`, `hooks/spawn.ts`, `hooks/turns.ts`, `hooks/report-tools.ts`, `hooks/panerender.ts`, `hooks/band.tsx`: the handlers: session start and end, `/crew`, saves on change; reuse of a finished subagent (tool calls, messages, appended rows, turn starts); spawns; each model request and turn end; the progress and step tools; the pane's redraw; the band above the prompt.
- `hooks/liveness.ts`, `hooks/readpane.ts`, `hooks/panectl.ts`, `hooks/guard.ts`: the clock and the engine-list reconcile, the state a redraw reads, opening and closing the pane, and the guard that keeps the panel's bookkeeping from failing what it watches.
- `hooks/session.ts`, `hooks/save.ts`, `hooks/store.ts`, `hooks/others.ts`: the session's id and folder, the debounced save and load of its copy, ordered writes to the plugin store with its sweep and archive scan, and other sessions' copies for the All sessions chart.
- `hooks/alerts.ts`, `hooks/runway.ts`, `hooks/children.ts`: the budget, runaway and pool alerts; the rate-limit runway; the sessions this one spawned.

The engine's scan reads a hooks module the way it loads it: a function handed `$` across an import is a function declaration, a hook is a function literal or the name of one, and each file that reads or updates the panel's state declares the atoms it uses.

The crab drawings live in `hooks/crabs.ts` (pixel grids, `COSTUMES`, `CRAB_CSS`), and `hooks/archive.ts` lets go of archived sessions' copies. After changing a costume, regenerate the gallery images with Node 22.18 or later, which runs the TypeScript directly:

```
node tools/render-costumes.mjs          # writes media/costumes/<costume>.svg, one per COSTUMES entry
node tools/render-costumes.mjs --check  # exits 1 when an image is missing, stale or has no costume
```

The test harness cannot read files, so the `Costumes` GitHub Actions workflow (`.github/workflows/costumes.yml`) and the `CI` workflow run the `--check` on every pull request except one into a `release/**` train branch.

The [panel gallery](#panel-gallery) is rendered the same way, from `tools/fixtures/<name>.json` (a drawer, `header`, `row`, `strip` or `usage`, a width and the drawer's input, with fixed times so the output does not change from run to run) into `media/panel/<name>.svg`. After changing a drawer, rerun it and commit the result:

```
node tools/render-panel.mjs          # writes media/panel/<name>.svg for each fixture
node tools/render-panel.mjs --check  # exits 1 when a drawing is missing, stale or has no fixture
```

The `Costumes` workflow runs this `--check` too. The live panel itself is checked by hand in the desktop app (see [docs/live-check.md](docs/live-check.md)).

## Credits and licence

Built on [savvy-progress](https://github.com/johnnyvizz/claude-kit/tree/main/plugins/savvy-progress) by johnnyvizz: the panel, the progress bar, the cost table and the pixel crabs (themselves after DockCrab's Clawd). MIT licence; see [LICENSE](LICENSE), which carries both copyrights.
