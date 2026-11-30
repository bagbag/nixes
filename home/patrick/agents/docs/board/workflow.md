# The board runs the workflow

Owner of the rule: `agents board next` answers "what can I do now" from the board's state, the caller's authority and pulls, and the claim order; the model picks any row. Readiness and authority stay enforced by the verbs, so a row the model skips costs nothing and one it picks is checked again. Three things differ and stay apart: a *visible row* (the record is the caller's to take or act on), an *advertised command* (printed, so it parses and its `MOVES` row admits the caller on the displayed record), and a *prerequisite the verb checks outside `MOVES`* (a worktree, a foreign queue, an unlanded parent). A row is never dropped because one action would refuse: it stays and advertises only the commands its `MOVES` rows admit (`without` lists the rest, the step's legend leaves a command out when no row of the step advertises it); a prerequisite outside `MOVES` is a clause in the row's reason, and the verb refuses with the way out. Two prerequisites are left to the verb's refusal, each naming the way out: `take` on another person's change request under `next --queue all` (names `route`), and `cr land` after claiming a stacked look-before change request by id (names the parent's Accept). Rulings: nixes-5saej (the draft), k7joi (no bare claim, no `queue`), s4qpr (position and console keep their overviews), roni2, ejx24, gm3hd, rh1p5, 2eg7i, i6ii8 (`board show <id>`). Code: `bin/board` (`MOVES`, `STEPS`, `next_data`, `claimable`). The feature CRs (nixes-5smx7, 8b15o, e7j9g; cop95 adds [the user's after-the-fact look](#the-users-after-the-fact-look)) add a section here and a `MOVES` row plus a `STEPS` entry each.

## Sources

- **Who may:** `MOVES` holds every verb's authority, status-less verbs included (same-state rows `review open`, `cr edits`, `cr refresh`, `cr prune`, `wait`; creation rows `create`, `file`, `add`, `task`, `ask` and `choose`, from none). A verb enforces its row through `move(write=False)` (`row_refusal`) and keeps its own refusal text; `next` and the printed-command test read the same rows.
- **Which kind:** `Board.kind` owns the kind of a record (plan, implement, review, refresh, accept, question, milestone).
- **What follows:** `STEPS`, one entry per step kind: the usual move, its alternatives with a cost word (`COST_WORDS`: stays queued, leaves the queue, one-way, hands the hold back, changes no state) and what follows. An element starting `agents board` is a command; any other is a protocol step. `role/SKILL.md`'s claimed-item table stays the owner of step word to protocol file; the board prints no skill paths.

## Filing

One verb per shape, so the right shape is the only path (nixes-fe4am, nixes-2xczf); each is a plan that `create_plan` checks whole before one transaction writes it (`ask --holds` puts the held items' waits in that same graph; their reason comments follow), under its own `MOVES` creation rows.

- `file "<title>" --kind <bug|feature|design|cleanup>`: an item in its own new CR, both in one plan (a failure leaves no empty CR). The CR takes the title, description, priority, `--look`, `--view` and the labels (not the kind; a `queue:` label goes on the CR only, the item takes its queue); the item takes the title, description, priority, design, acceptance, dependencies, `--found-in` and the labels plus `kind:<kind>`. Prints `change-request <id>` and `item <id>`.
- `add <cr> "<title>" --kind <kind>`: an item in an existing CR, which must be open and which the caller may file into (`ITEM_CREATE`); the item copies the CR's labels except its queue and its kind (`--kind` is the item's own). Handover then refuses until the item is closed or moved.
- `task "<title>"`: standalone work that commits nothing to this repository (a probe, research, an outside step).
- `ask "<title>" --holds <ids>|none`: a question; `--holds` is required and names the items it holds up.
- `file`, `add`, `task` and `ask` take the title, `--priority`, `--label`, the description (`--body-file`, `-` reads stdin, as on `choose`, `ruling record` and `ruling revise`), design and acceptance files, `--deps`, `--found-in` and `--dry-run`; `file`, `task` and `ask` take `--for <person>` (a find for another person; `add` joins a CR and takes its queue).
- `choose <cr> "<title>" --body-file <file|->`: a choice record, linked to the change request it shaped and recorded in force awaiting the user's `ratify`; it takes only the CR, the title and `--body-file`, and prints the id. A stop after its creation and before the record's last step (the unclaim) leaves the held decision, finished by `ruling record <id> --body-file <file> --unratified`.
- `create --graph <plan.json>` files a planned set, and is the one way to make a milestone.

## Ranking

One list in claim order (`claim_order`): P0 rows first, then the caller's own held work (unless it waits), then ready work, the user's steps and stale holds interleaved by claim order, then the dispatch row, then waits. Each row has a step word and a reason: priority and what raises it, milestone, a change request's exceptions (check not current, problems). Each appearing step prints once under the list with its alternatives and continuation (a dispatch row without ids has none). Claim-order tiers: P0, planning, milestone work, reviewing and accepting, the rest; within a tier priority, unlock score, kind (plan, review, refresh, accept, question, implement, milestone), age. Rows in `--json` carry the same fields, `without` (on step rows only; wait and dispatch rows omit it: the verbs of the step's commands the caller's `MOVES` row, or for the terminal's Accept without a worktree its `review open`, withholds on that record) and the steps in the views' step shape.

## Who sees what

- Pulls filter plan, implement, review/refresh rows and the dispatch row; the role's own steps come by role and authority: question, accept, milestone; for a lead or solo session also `decided` (release, recorded and held by its recorder or not), `gate` (bring to the user), `due` (undefer), and with the plan pull `stale` (assess another session's idle hold; `gone` for one whose session ended).
- A person's terminal takes only the steps it can run itself (`Step.person`): accept (`review open`, then `cr land`), milestone (`close`), gate (`gate resolve`) and the user's due deferrals; a step only a session takes (claim, ruling release, question) is no row for it.
- Autopilot sees the user's steps (accept, milestone, release, gate) as waits.
- A change request waiting for its Accept shows its unlanded parent as its wait (`row_waits`, the readiness fact).
- A worker sees its held rows only: no dispatch, no plan rows (nixes-sm4es).
- A session's own hand-over is no review row for it; a record whose claim by id would refuse (queue, work item, readiness, `MOVES`) is no ready row. A gone or stale hold stays a row where `take` is refused (the caller's own review): its reason says `no take`, and `unclaim` or a fresh reviewer is the way. The terminal's Accept without a worktree stays and does not advertise `review open` (its reason says it cannot open it; Return and Reject remain).

## Readiness

One rule per record in `claimable`: unblocked, and for an in-force ruling no live change request it changes is held by another session (`held_waiting_crs`; the hold of the caller's own session does not count). The ruling then shows as a wait whose free step is a comment on that change request (comments hold nothing up). `next`, `position`'s ready counts (`ready_work`) and a claim by id read it alike.

## Worker target

`activate --workers` (else 3, lowered by Codex's thread limits) is a target, not a cap. With fewer workers running than the target and suitable work (implement, review within the pulls) the dispatch row names the idle count and the ids; at or above it a fact line replaces the ids; without live hooks the count is `unknown`. Writes (`claim`, `handover`, `return`, `wait`, `mine`) end with the dispatch line while it applies. Nothing refuses a claim or take for the target.

## Surfaces

- `next` (text; `--limit` and `--offset` page it; `--json` returns every row, as every other `--json` view): the caller's moves. A row's reason carries what orders it: priority, what raises it, milestone, `unlock score <score> (breadth <n>)` (the rank key after priority, shown when the score is above 0), a change request's exceptions.
- `position`: who does what: sessions, held items, every live change request once (holder, stage, check, base, exceptions), questions holding work, ready milestones; ready counts from `ready_work`.
- `show <cr>`: the check line `check <state> on <tip>, base <base>` names the pair the stored check ran on, and says `not the current pair` when the branch or its base moved (no line without a stored check); `mine`: the held slice, its stopped-worker line from `STEPS['held']` or `STEPS['holding']` by the hold kind; `health` points at `position`.
- Writes (`claim`, `handover`, `return`) print `next: ...`: after a claim, what the writer does next (`STEPS[kind].then`; `CHILD_THEN` for a passed look-after child claimed to be returned); after a hand-over, pass or return, who acts next and on what, with no command for that actor (`WRITTEN`). A write prints the dispatch line while it applies; `wait` prints its own sentence only; refusals keep `BoardError.next`.
- `watch`: blocks until `next` has a row of ready work or a user step (`WAKING_STEPS`), or a dispatch id (`new: dispatch <id>`), that it did not have when it started, prints those rows (exit 0); a new stale or gone hold wakes nothing; exit 3 at `--timeout`, 1 for an unregistered session. Rows present at the start never wake it.

## Tiers

The rule (nixes-3w9zo): reversible (two-way) work proceeds and is judged afterwards; only one-way doors and scope changes wait for the user. What stays the user's: push, install, real-data migration runs, outward messages and every one-way or scope-changing choice ([decision-protocol.md](../../skills/shared/decision-protocol.md) Decision authority); autopilot never accepts or ratifies. A two-way choice is taken, recorded as a choice record and judged later ([below](#the-users-after-the-fact-look)). Landing without the user's Accept is the `look` `after` default for new boards (nixes-8b15o); this project stays `look` `before`, where Accept still gates a landing.

## The user's after-the-fact look

Rulings: nixes-ekkx4 (ratify choices, not landings; supersedes the separate confirmation question of nixes-qrnqo), nixes-3w9zo. Code: `bin/board` (`ratify`, `reversal_cr`, `choice_awaiting`, `landed`, `cr_diff`, `landed_open`, `landed_edits`); stored forms and the choice record: [model.md Lifecycles](model.md#lifecycles) and After the fact.

- **Choice records.** Stored and judged as [Lifecycles](model.md#lifecycles) and the `meta.choice` rule say. `choose <cr> "<title>" --body-file <file|->` writes one in one call. `ratify <ids…> yes|no` checks every id still to judge before the first write and leaves one already at the verdict, so a stopped list is finished by the same call; a no files the recorded `## Reversal` as a CR (`plan_first`, tagged `reverses:<id>`, found again on a rerun).
- **`next`.** An unratified choice in force or closed planned (`choice_awaiting`) is the step `ratify` for a lead, solo or the user's terminal (its usual move `ratify <id> yes`; `ratify <id> no` leaves the queue); autopilot sees it as the user's wait. A planner sees the same record as `plan` while it is in force, a separate row for a separate step.
- **Landed since your last look.** `agents board landed` lists the CRs closed landed after the caller's marker (`custom.board.looked.<person>`, the person of `git config agents.person`; `user` without one), oldest first, with their items' outcomes (`done`, `dropped`, `none` for a record closed before the migration) and the `cr diff` command; `--seen` moves the marker (the newest listed one's `closed_at` and id) to it. One marker per person, no per-CR state.
- **Seeing and editing a landing.** `cr diff <id>` shows the range `check_base_tip`..`landing`; `review open <id>` opens it (worktree `.worktrees/<id>` on `review/<id>`, upstream `review/<id>-base`); `cr edits <id> --tip <landing> --commit -m <msg>` makes the edits a follow-up CR (`cr/<new>`, based at the landing, tagged `follow-up:<id>:<landing>`), which a session claims to hand over.
