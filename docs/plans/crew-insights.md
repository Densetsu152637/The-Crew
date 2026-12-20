# Crew insights: seven features (innovation loop, 2026-12-20)

Converged after two innovator↔critic rounds. The spec is the innovator's round 2 list below, with the critic's three corrections, which override it:

- **A2:** an alert fires once per threshold across all sessions: keep a per-window marker in `$.store` (for example `alert:<unit>:<window-or-day>:<threshold>`) and skip it if already set; the notify step runs only where that marker was newly written.
- **A3:** the chain key is the task ID's segment before the first `/` (`crew-innov/innov-r2` → `crew-innov`); with no `/`, strip a trailing `-r<N>`.
- **A5:** "waiting on a prompt" is the engine's AgentStatus `waiting` (d.ts 566) from `$.agent.list`, or a Bash call still in flight; never a guess from tool names.

Ownership: A1 + A2 in node `wt-a`; A3, A4, A5 and A7 in node `wt-b`; A6 in node `wt-c`, after both are integrated. Root bumps the version and writes CHANGELOG at integration.

## Blocking objections

- **B1 (gate, idea 3): dropped.** No d.ts line shows how the root reacts to a denied Agent call. A deny would also break Doctrine's review gates mid-plan, and the running count comes from a polled list that lags a spawn burst. The safe part survives inside the Alerts idea (A2): an advisory toast "pool 6/6 running", never a deny. A spawn gate can return as its own task once a test proves how the root handles a deny.
- **B2 (model-fit, idea 10): fixed.** No new write path. The ledger is computed when List/Insights opens, from this session's runs plus the stored copies others.ts already loads for All sessions. Each session writes only its own copy, so nothing races, and a crashed session's copy still counts.
- **B3 (budget unit and scope): fixed.** There are two units, chosen in config. (a) Rate-limit % (the default on a subscription; it is account-wide, so a cap on it covers every session automatically). (b) Estimated $, scoped to the root tree: this session plus its spawned sessions (children.ts already sums them), labelled "est.". There are no per-role caps.
- **B4 (sampling floor, idea 1): fixed.** No projection appears until there are at least 3 samples spanning at least 10 minutes in the current window. It is shown as "≈", and dropped when resetsAt passes or the window's % falls.

## Drops accepted

- Waste meter (5): no refutation. Its failure cost becomes one column in the model-fit ledger.
- Fleet (9): accepted. The usage chart's All sessions scope (CHANGELOG) already covers it, and A1 covers the shared limit.
- Timeline (11): accepted. Peak and average parallelism are already in the header.

## Gaps

- **Root ledger.** A2 does not duplicate Doctrine's usage accounting. That ledger lives in the root's context and files, where the user cannot see it while they work. A2 is a passive display with thresholds and no enforcement. To avoid two sources of truth, A2 reads caps from its own config, and the README will say the root's ledger is the authority.
- **Combined row budget.** pane.ts reserves the header, details and main row, then gives `room` to rows full or lite (318). Order of precedence: the running cards, then spawned sessions (at most 12 lines, then "+N more"), then task chains as lite rows (one line each), then finished runs. Collapsing chains frees room. Insights and the ledger render only in the opened List view, which already has its own budget.

## Surviving ideas

**A1. Rate-limit runway (T1).** One line in the band: "5h 62% ≈ full 14:20 · resets 15:00", coloured red when full comes before the reset. Hooks: session.measure (4553), rateLimits (11716), percentUsed (11901), resetsAt (11905). The data refreshes only after main-thread turns, so stale samples age out. Defaults: on, display only. Bound: a ring of 32 (t, %) samples per window kind, under 1 KB in the store.

**A2. Alerts: budget and runaway (T1).** One alert channel, firing once per threshold per session. (i) A cap in % or est. $ (per B3), toasting at 80% and notifying at 100%. (ii) A runaway alert when a running agent's cost or steps pass 3× the median for its profile; only after 5 finished runs of that profile; once per agent. (iii) A pool advisory at N running. Hooks: $.ui.toast (2483), $.ui.notify (2501). Defaults: no cap, the runaway alert on, the pool advisory off. Bound: O(1) per cost update; a running median from a 50-run reservoir per profile.

**A3. Task chains (T2).** Runs are grouped by task-ID prefix. The ID is parsed once at spawn from the "Task ID:" line in the prompt (AgentSpawnInput.prompt, 261), keyed on the part before the last `-rN` (so `crew-innov/innov-r2` joins `crew-innov`). The key is stored on the run, so it survives a SendMessage re-title. A run with no ID stays ungrouped. UI: a lite row per chain (rounds, role crabs, total est. $, time, state) that expands to its runs. Defaults: on when 2 or more runs share a key. Bound: one group map with O(1) per event; under the row budget above.

**A4. Context runway (T2).** The main row's existing context figure gains "≈9 turns" from the average fill growth over its last 5 turns, hidden until there are 3 turns of data. A compaction marker comes from session.compact (4521). No new band line. Defaults: on. Bound: a ring of 5 numbers.

**A5. Stall flag (T2).** Flagged when a running agent has had no step for 10 minutes and its last tool is not Bash or a permission wait. Wording: "quiet 12m", not "stalled". An opt-in nudge button (ui.press 4126) shows the message text, and sends via $.session.send (2940-2948) only on click. Delivery happens when the agent next reads its messages, and the label says so. Defaults: the flag on; the button off (config). Bound: one timestamp per running agent, checked on the existing liveness tick.

**A6. Model-fit ledger (T2).** A table in List/Insights per (profile, model, effort) with n, median est. $, median time, failure rate and failure $. It is computed on read (B2), labelled descriptive, and only rows with n of 5 or more are shown. APIs: AgentInfo effort (497-500), stored copies via others.ts. Defaults: on, display only. Bound: computed per open and cached until the next 30 s copy read.

**A7. Tool mix (T2, was T3).** The top 3 tools per run from tool.call (4082, agentId 429-430), using the existing onToolCall (register.tsx 28). Shown as a small chip on the card. Bound: 3 (name, count) pairs per run, which keeps 1,924 runs to about 60 KB.

## Build order

1. A1: smallest, and its data is unused today.
2. A2: reuses A1's % unit.
3. A4.
4. A3: the main workflow value, after the row-budget work.
5. A7.
6. A5.
7. A6: needs the most data before it says anything useful.

