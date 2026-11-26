# Board model

What `bin/board` and `bin/session` do and why; the README links here. The code is the source of truth. [Write rules](#write-rules) is the exception: that table is the contract the code and its tests follow (nixes-jczod). Prose says only what the code cannot show. The statuses and outcomes by type print from `agents board help`, and each verb's transition rows (from, to, holder, who, guards, outcomes) and the who words print from `agents board <verb> --help`; they are not copied here. Skills under `skills/` keep procedure and judgment and name these rules; they are not installed beside this file, so a rule a session must follow without it is in the verb's refusal or help.

Parts not yet built are marked **planned** with their change request.

## Principles

- One lifecycle level: the change request (CR) owns work and review; items are structured parts without their own lifecycle.
- One meaning per status; every lifecycle ends in `closed` with an outcome, stored as the record's `outcome` metadata (a record closed before the migration may carry none: history is not rewritten).
- Bookkeeping vs content: what code (a rule, verb, queue, script) reads, or a next step must act on exactly, is a field or record. Prose is for a reader's judgment. Nothing reads a fact out of prose to decide state or routing; nothing actionable lives only in prose.
- Code is declarative: one table per type and one transition function (`move`) writing status and holder through bd compare-and-set. Writers, queue, check and help read the tables, which is how sessions see the model; this document is the maintainers' design. No state-machine library: `bin/board` and the setup bundle stay stdlib-only.
- Guards are enforced at the write, not restated: a rule the board can check at one command lives in that command (refusal, next step, help). `check` reports only shapes that came from outside the verbs (direct bd edits, a clone's sync). The wait invariants are one rule set (nixes-pn847): a write that touches waits, deferrals, drops or membership is refused when it leaves a problem the board before it lacked around the records it touches ([Write rules](#write-rules)).
- Every write verb refuses a board without the model marker `custom.board.model` (the model version, `MODEL` in `bin/board`) and names `/board-migrate`. Reads and raw bd stay open so migration can inspect and convert. Two writes are exempt, with their reasons: `setup` (it creates the board or brings its settings to the current model, so the marker cannot be its precondition) and `join` (it fetches a board whose marker travels with the database). `setup` writes the marker on a board it creates; an existing board gets it last from board-migrate (`convert-stored-forms.py --mark`), never from a setup rerun. A CR that changes stored forms raises `MODEL` and adds its conversions to the converter, which reads `MODEL` from `bin/board` and refuses a board whose marker is higher.

## Types

No epic (topic labels and milestones group), no standalone review type or status, no work assigned to the user. A plan graph (`create --graph`) files a planned set; `create` takes no status or holder. The verbs `file`, `add`, `task` and `ask` replace single-item `create`: **planned** (nixes-5smx7).

## Lifecycles

- **Change request:** `open` → `in_review` → `passed` → `closed` (landed or dropped). `passed` is review passed, landing pending: with `look` `before` it waits for the user's Accept; with `look` `after` it lands at once, or when its base lands if it stacks on an unlanded base (derived, not stored). Return (a reviewer, or the user at Accept) turns each finding into an open item of the CR and sets it back to `open`. A non-blocking finding is filed as its own work or dropped.
- **Decision:** `open` (a question; it can wait and be waited on) → `decided` (answered or ruled and recorded, not yet binding: a wait on it stays unmet until release) → `in_force` (a ruling) → `closed`. Outcome `planned` means carried into work: planning closes the ruling, citing the CRs or tasks it made. `rejected` (an agent's choice the user rejected) arrives with `ratify` (**planned**, nixes-cop95); no row writes it yet.

A **choice record** (**planned**, nixes-cop95) is an agent's two-way choice: the option taken, the one not taken, why, how to reverse it and the CR it shaped. It is in force at once with `ratified` unset; `ratify <ids…> yes|no` sets it, or closes it as rejected and files the recorded reversal as a CR. Today `agents board ruling record --unratified` writes such a record with a `## Reversal` and a `Confirm or revise` question linked by `relates-to`.

The protocol engine owns a round (questions asked, quotes, staged text); the board owns the record's stage, so an answer survives a session that never resumes and no other session asks it again.

### Change request fields

`look` (`before` | `after`; the project default, overridable per CR) says whether the user's Accept gates landing; `view` (`code` | `result`) how the console shows a landing. `plan_first` (a reason) marks a CR that needs planning before anyone implements it: set by base rejection and by board-migrate for migrated loose work, cleared by the plan claim; an open CR carrying it is `plan` work. `hold` (below) says how it is held. `deep_review` is the path a review escalated to a deep review: set by `unclaim --deep-review <path>` under the hold, cleared only by the reviewer's pass; `unclaim`, `return` and the author's handover keep it (nixes-df7kf, nixes-fy01y). A look-after default for new boards is **planned** (nixes-8b15o); this project stays `before`.

- **Stacking:** a CR may stack on any `passed` CR (its base is that CR's branch; `stackable` in `bin/board`: not one in agent review). A passed look-after CR waiting for its own base is a base too: landing the first base lands each look-after CR stacked on it in turn, and a look-before one stays for its Accept with its base reset to the target; a CR on an unlanded, unstackable base is not ready. "Its base allows it" means the base has landed, or is stackable and this CR stacks on it. When the base lands the stacked CR's base becomes the target.
- **Refresh:** when the base moves a CR's stored check is stale; a `passed` look-after CR with a stale check does not land with its base but becomes refresh work (rebase, check again) for its holder or the queue.
- A CR whose branch has no commits of its own lands on its passed review in either look, with no Accept (a stacked one with its base).
- Design text lands with its implementation in the same CR; direction choices (scope, one-way doors) are questions asked before the work. A separate design CR is the exception and names its reason ([ordinary-design-requests.md](ordinary-design-requests.md)).

## Guards

Each guard names its Write-rules cell and carries its refusal text (`GUARDS`). Those whose meaning the refusal does not give: `no-waiters` (a close as dropped leaves no open or deferred record waiting on it: unlink the wait, wait on the keeper, or close them in the same call), `not-superseded` (a superseded ruling is put back by a revision record), `no-dropped-target` (a reopened record leaves no wait problem of any class: a dropped or deferred target, a cycle), `settled-premises` (a record moves into `in_force` only when nothing it waits on is open outside `in_force` and no live record revises it, unless the same call brings them into force: `status.release-holds`), `no-hung-waiters` (a deferral leaves no live record waiting on it: `blocks.target`), `no-deferred-target` (an undeferral leaves nothing it reopens waiting on a deferred record, an item of a deferred CR closed done included, unless the same call undefers that too: `blocks.target`). `no-waiters`, `no-dropped-target`, `no-hung-waiters` and `no-deferred-target` read the board the call's status writes leave (`guard_problems`: the wait problems it adds, of the class the guard names; every class for `no-dropped-target`); `no-deferred-target` also refuses any wait left on a deferred record (`deferred_targets`, stricter than `check`, as a new wait's target rule is). `defer` and `undefer` write their ids once each, in an order whose every prefix leaves no new problem (`write_order`: a waiter is deferred before its target, a target undeferred before its waiter; none safe: refused before the first write), so a stop between two writes leaves a board `check` accepts.

## Authority

One writer per write kind applies each item write (close, reopen, wait, move, and every field write: `update`, `field apply`), reading the CR that holds the item: `move`, `write_edges`, `write_fields` in `bin/board`; `put_meta` writes only the keys of the `meta.*` rows owned by its callers. A test allows each bd write verb only in its owner. Which rule guards which data, its owner and the cells each write verb's tests cover: [Write rules](#write-rules).

- Authority follows what a move risks, as the unattended protocol classes it. Two-way moves (sending a passed CR back to review, the Return of a `passed` CR) are for any deciding session, autopilot included, or the user. The `attended` word (a lead or solo session, or the user) covers the moves autopilot leaves to the user: rejecting a CR (one-way: it closes, and no CR reopen exists), releasing a ruling, closing or reopening a gate, and claiming, taking, closing or reopening a milestone. Accept (landing a `passed` look-before CR) is the user's through a lead or solo session (landing is `anyone` in the table; its command is the gate).
- The writes to an item of a CR nobody holds come from the user, a deciding session or a planner (the plan-pulling session itself, not its workers; nixes-sm4es); any other session claims the CR first. A planner never writes an item of a held CR: it comments the change on the CR, and its ruling stays in force until the hold ends. A deciding session also waits an item of a held CR. Filing a new item into a CR is a write to its items, and handover then refuses until the holder closes it or a deciding session moves it; any other session files the work as a no-commit task, as a new CR with its items in one `create --graph`, or comments on the CR. A CR the same plan creates is its creator's to fill. Comments and `relates-to` links are free of the hold rule: they hold nothing up. A held CR, task, decision or milestone guards its own writes the same way; an unheld record is free.
- Autopilot never accepts or ratifies (acceptance needs the user; the unattended protocol owns it; `autopilot_barred` keeps it out of the queue's accept work, and `assignee.ready` refuses its claim by id), undefers only its own deferrals, and runs the agent rows unattended.

## Holding

- The holder field, written by compare-and-set. Status never says who works. The holder is always a session's actor; a user step is a human gate.
- CR metadata `hold` says how it is held: `work` (the holder works it in its worktree) or `plan` (a planner holds it without a worktree). `claim` writes it and every release clears it; an implement claim of a plan-held CR turns it into work, with a worktree and setup as a fresh claim.
- A session registers a role and pulls (`plan`, `implement`, `review`; no design pull: design lands with its implementation in the same CR, and review runs as its own pull, so sessions on different models split implement and review).
- **Stale holds** are surfaced, never freed by a timer or a new state (nixes-lleg9, nixes-qzzc1): `queue` and `health` print a `stale holds` section (a heading, one indented row per idle or GONE hold of another session, paged like any rows; a row asks for `--agreed` when the hold needs it: idle, or GONE on a shared board whose holder this machine's registry does not know); `take` and `unclaim` of another session's live hold refuse without `--agreed` and show the last comment and, for a work hold, the worktree state (uncommitted, ahead) in that refusal, and a take or unclaim of a GONE hold (or one agreed to) prints them as it changes hands; a plan or review hold, or a work hold whose worktree is already gone, shows the last comment only, whether or not a checkout exists. A work hold whose worktree path is present or inaccessible but git cannot read it as that worktree (restored files, a broken pointer, no access to `.worktrees`) refuses the transfer, naming the path and the failure; only a checkout that is not there gives the comment alone. `take` and `unclaim` check every id before the first write (`transfer_plan`, each id once in input order: the no-ops, an id already held by the caller (take) or not held (unclaim); the table's authority; the verb's hold rules; take's worker cap, a skip of that id before any evidence is read; then this evidence, read once and printed after the move and its comment, with a shared board's agreement checked for the caller's own hold too): any refusal is reported with the others and nothing is written. The lead's judged step is plan.md step 1 (nixes-b8y69). `prune_days` is registry cleanup, not liveness.
- A close is one compare-and-set write of status `closed`, the outcome and the holder (a closer takes a record another actor holds, which `bd close` requires), checked against the status and holder just read; `bd close` then only records the reason. A refused close writes nothing. A forced close (landing, `cr reject`, `gate resolve`, a question answered past its blockers) cannot combine `--force` with a compare-and-set in bd, so its guard takes the record instead: holder becomes the closer (releasing first when the closer already holds it), then `bd close --force` records the reason. If bd then refuses the close, the guard is undone (the previous holder and the metadata it set are put back), best effort: a process that dies between the guard and the close leaves an open record held by the closer with its outcome set, and neither can be closed without bd support for `--force` with a compare-and-set. The other window is the release of a closer's own record, in which another session may claim it; the closer's retake then fails as changed meanwhile, as does a second closer's guard expecting a gone holder. The closed record keeps the closer as its assignee, which is history, not a hold.
- An unregistered session has no worker cap; one whose registration exists but is unreadable is refused until it registers again.

## Waits

One relation, written on the waiter, with a short "for" (content): "X waits on Y for …" (`agents board wait <item> --on <target> --for "<input>"`). A cycle is refused at the write (`wait-cycle` in `check` covers what came from outside). Waiters: an item, a whole CR (scope: every item, present and future), a task, a question. Milestones do not wait. Every writer meets the same rules, a new record at either end included: nothing waits on a deferred record or one in a deferred CR (set aside, it would never end), on an `external:` target (it never blocks), or on a record closed dropped (a question excepted: it releases its waiters; naming the keeper is the fix), and an in-force ruling waits only for its planning (a live decision, an in-force ruling until it is planned and closed, or a human gate).

| Waits on | Met when |
|---|---|
| another CR, or one of its items | that CR lands, or the waiter's CR stacks on it; `cr reject` is refused while an open or deferred record waits on it or its items |
| a question | it closes: planned (planning may rewrite the waiter, so in force is not enough), dropped or superseded |

A wait is met only by a delivering close, so nothing closes dropped under an open or deferred waiter and no wait names a record closed dropped. A close of several ids is all or none: every id's whole close (row, authority, guards) is checked before the first write. `check` reports a wait on a dropped record (`dropped-blocker`) only when it was written outside the verbs.

## Readiness

- CR: unheld, its base allows it, every CR-scope wait met, and either an open item is ready or no item is open (its next step is handover).
- Task, question: unheld, waits met; outside any CR it cannot stack, so a wait on another CR's item holds it until that CR lands.
- A CR waits as a whole only for CR-scope waits; what an item waits on holds the item. A CR stacks on at most one base (`stack_choice`); two CR-scope bases hold the CR, and an item's other base holds that item. An evaluation chooses a CR's base once; the unlock projection chooses it again after each simulated delivery.

## Deferral

- `deferred` = set aside, blocked by nothing, off the queue: someday or maybe, no condition. Only an explicit `undefer` reopens it.
- A condition on another record or event is a wait, not a deferral: `defer` takes no condition. The round engine follows it: an answer resting on an open premise waits on it (nixes-rzfij), it is never deferred.
- A deferral records who deferred (`deferred_by`: `user` for the user, a lead or solo session acting for them, or a migrated deferral that records none; else the deferring session's actor, autopilot's included) and an optional `revisit` day (a board field; not bd's `defer_until`, so bd never wakes it). Due is derived at read (revisit <= today): a due user deferral shows in the user's view, a due session deferral as plan work. It stays deferred until undeferred: parked work never starts unasked. Only the deferrer's side undefers. `defer --until` sets the day.

## Relations and fields

part of (item in its CR, CR in a milestone: the only parent pairs), supersedes, context (`relates-to`, ruling context). A duplicate is a `relates-to` link to the original and a close with outcome `dropped` whose reason names it. Found-in is a field on the found record (`--found-in`), so bd's one link per pair stays free for the real relation; `discovered-from` is refused, naming it. A parent changes only through `move`; every edge meets one set of rules, `edge_rules` in `bin/board`, whichever bd write carries it ([Write rules](#write-rules)). Retired metadata keys and the earlier `related` link are board-migrate's to convert; the board keeps no repair for them (`check` has no `--fix`).

## Write rules

Every rule is keyed to the data it guards, not to the verb that writes it (nixes-jczod). The wait rules are one rule set with `check` (nixes-pn847); `test_board_rules`'s seeded random verb sequences hold every accepted write to a clean `check` and the unlock projection to a rebuilt board. Each one runs in its row's owner on every write of that data, for a new record and an existing one. The first table is the contract: a row is an edge kind, a field or a metadata key, spelled as bd stores it, and each rule has a cell id `<row>.<rule>`. `New` covers a record the same call creates; `Existing` covers one already on the board. Each of the two columns holds exactly one token:

- `runs`: the named owner runs the rule for every writer of that case. A rule that runs only in a verb's own code, or only on some writers, is a gap, not `runs`.
- `n/a`: the case cannot arise.
- `gap Gn`: the code does not meet the rule yet; [Gaps](#gaps) says what it does today.
- `open Qn`: waits on a ruling. None is open.

An owner column names where the rule must run: a function, not a verb; a function in parentheses is the owner's helper that holds the check. Every refusal is built by `refuse(cell, text)` naming its cell, and only inside a function of that cell's Owner column; an input error (malformed whatever the board holds: an unknown id, the wrong record type for the verb, bad flags, files or plan shape) by `bad_input`, and a failure of the environment (git, bd, the server, setup, a lost compare-and-set) or of the board's invariants by `fault` (nixes-h1igl). A refusal a verb prints for one id before it goes on to the next is such an object too (nixes-mfglk). `test_board_rules` checks the form only: no bare `BoardError`, every `refuse` names a cell of this table and stands in one of its owners, every printed refusal is a `BoardError`, and a rule cell's case runs its verb (a static reach case is left to the bookkeeping cells and a listed few). Whether a refusal is a rule or an input error is the author's judgment, which review checks (nixes-3d4pu): a board-data rule built with `bad_input` passes the test.


| Row (data) | Cell | Rule | Owner | New | Existing |
|---|---|---|---|---|---|
| `parent-child` | `parent-child.only-move` | An existing record's parent changes only by `move` (nixes-j65oa). `link` refuses `parent-child`, `unlink` refuses a parent edge, and a plan refuses a parent for an existing record. | `edge_rules` | n/a | runs |
| | `parent-child.kind-fit` | Only a task is a child of a CR, and only a CR is a child of a milestone; every other pair is refused (nixes-s378b, nixes-7oqkc). A decision, gate or milestone has no parent: `ruling revise` has no `--parent`, and a revision or confirmation inherits none. | `edge_rules` | runs | runs |
| | `parent-child.work-needs-cr` | A work task's parent is a CR (`loose_work_refusal`). A no-commit task has no parent. | `edge_rules` | runs | runs |
| | `parent-child.open-parent` | The parent is not closed. | `edge_rules` | runs | runs |
| | `parent-child.one-parent` | A record has exactly one parent (Types: an item of exactly one CR). | `edge_rules` | runs | runs |
| | `parent-child.item-create` | Entering a CR is a write to its items (`ITEM_CREATE`): the holder, the user, a planner or a deciding session, held or not (nixes-308o2, nixes-0an9j). A CR the same plan creates is its creator's to fill. | `edge_rules` | runs | runs |
| | `parent-child.leave` | Only an open record changes its parent; leaving a CR needs `ITEM_WRITE` on that CR, and the item must be unheld (`parent_move_refusal`). | `edge_rules` (`parent_move_refusal`) | n/a | runs |
| | `parent-child.enter` | A task enters a CR only open and unheld: an item has no deferral or hold of its own (Deferral, Holding), so a deferred or held task is refused, naming `undefer` or `unclaim`, after the hold rule (another session's hold is refused as `held-record.write`). | `edge_rules` | n/a | runs |
| | `parent-child.cr-stays` | A CR keeps its parent and moves only into a milestone. | `edge_rules` (`parent_move_refusal`) | n/a | runs |
| | `parent-child.queue` | On a shared board, only a lead, solo or person moves an item into another queue by its parent. | `edge_rules` (`parent_move_refusal`) | n/a | runs |
| | `parent-child.no-commit` | Entering a CR clears `no_commit` in the same write (nixes-x62oy). | `write_edges` | n/a | runs |
| | `parent-child.owner` | No other writer: `write_fields` refuses `--parent`. | `write_fields` | n/a | runs |
| | `parent-child.refusal-text` | A refusal by `item-create` names routes that work: a no-commit task, a new CR with its items in one `create --graph`, or a comment (nixes-psxz8). | `edge_rules` | runs | runs |
| `blocks` (a wait) | `blocks.writers` | A wait is written only as a wait: `wait`, `waits_on` and `--deps`, `--holds`, `gate create`, and the ruling verbs (`ruling record --waits-on` and the waits `--answers` and `ruling release --closes` hand on). `link` refuses one, and bd's link words are refused, naming `wait`. | `edge_rules` (`refuse_old_link`) | runs | runs |
| | `blocks.target` | Nothing waits on a deferred record, on a record in a deferred CR, or on a record closed dropped, a question excepted (nixes-ze5lx). Held when a wait is written (`wait_target_refusal` names the target; the board the write leaves has no new `deferred-blocker` or `dropped-blocker`), when a waited-on record moves into a deferred CR (`move`), when a record is deferred (`move`'s guard `no-hung-waiters` on the defer rows, every id before the first write: `deferred_waiters`, a question is refused only when an in-work unit would hang on it, any other record when a live record waits on it), and when a record is undeferred (guard `no-deferred-target` on the undefer rows: it, or an open item of a CR, would hang on a deferred record or an item of a deferred CR, done ones included, that the same call does not undefer). A plan's new record sits in the CR the plan gives it. | `edge_rules` (`wait_target_refusal`), `move` (`guard_problems`, `deferred_targets`) | runs | runs |
| | `blocks.external` | An `external:` wait target is refused at every writer: it never blocks (Operation notes, Beads features the board avoids), and upstream waits use a human gate (nixes-7oqkc). | `edge_rules` (`wait_target_refusal`) | runs | runs |
| | `blocks.waiter` | A milestone waits on nothing. An in-force ruling waits only for its planning: a live decision, another in-force ruling until it is planned and closed (nixes-r0e01), or a human gate. Checked on the wait write; a record coming into force has only in-force waits (`status.release-holds`). | `edge_rules` (`wait_target_refusal`) | runs | runs |
| | `blocks.cycle` | No cycle in the lifted wait graph (waits between items of different CRs count as waits between the CRs, a done item of a live CR standing for its CR; a plan's new records sit in the CRs it gives them), after any write that changes it: a wait added (`wait`, plan `deps`, `waits_on` and edges, `--holds`, `gate create`, supersede waits, `ruling record --waits-on`, an answered question's waits) or an item's CR changed (`move`). Checked before the first write, on the board the write leaves (`post_state`, `wait_problems`). | `edge_rules` (`wait_cycle`) | runs | runs |
| | `blocks.hold` | Adding or removing an item's wait needs `ITEM_WAIT` on its CR. A held non-item waiter: `held-record.wait`. | `edge_rules` | n/a | runs |
| | `blocks.for` | A wait on work needs a for, whichever writer adds it; a plan file names a for on every wait (`load_plan`). An existing record made to wait on a new work item is refused, naming `wait`. | `edge_rules`, `wait_one`, `load_plan` | runs | runs |
| | `blocks.pair` | One edge per pair; a `relates-to` link gives way to a wait. | `edge_rules` | n/a | runs |
| | `blocks.no-dropped-close` | A close as dropped (`close`, `cr reject`) is refused while an open or deferred record waits on the record or its items (nixes-ze5lx). Several ids are all checked before the first write. A mid-call conflict names what closed and any dead wait (nixes-i2cgg). | `move` (guard `no-waiters`) | n/a | runs |
| | `blocks.reopen` | `reopen` refuses a record whose reopening adds any wait problem `check` reports: a dropped or deferred target, a cycle (guard `no-dropped-target`). | `move` | n/a | runs |
| `relates-to` | `relates-to.free` | Free of the hold rule (nixes-dy2u0). | `edge_rules` | runs | runs |
| | `relates-to.types` | `link` writes only `LINK_VERB_TYPES`, and a plan or `--deps` writes only `PASS_LINKS`; the retired words `related` and `discovered-from` are refused naming their replacement. | `edge_rules` (`refuse_old_link`) | runs | runs |
| | `relates-to.pair` | One link per pair (`link`, `ruling record`). | `edge_rules` | n/a | runs |
| `supersedes` | `supersedes.ruling-only` | Only the ruling verbs write or remove it: `--partial` through `write_edges`, and a full supersede through bd supersede inside `move`. | `edge_rules`, `move` | n/a | runs |
| | `supersedes.row` | A full supersede is `move`'s `supersede` row. A superseded ruling comes back only through a revision (guard `not-superseded`). | `move` | n/a | runs |
| | `supersedes.who` | Writing or removing a supersedes edge, partial or full, needs the supersede row's Who (deciding or user), checked before the first write: a refused supersede leaves no carried `tracks` edge, `board.revises_rule` or wait behind. | `edge_rules` (`supersede_who_refusal`) | n/a | runs |
| | `supersedes.hold` | Every writer of the edge (`ruling record`, `ruling release`, `ruling supersede`, partial included) is refused by another live session's hold on the record, and a gone session's hold is taken first (`gone_hold`); `ruling record` and `ruling release` check every record they supersede before their first write, and `ruling check-replaces` previews it for Stage. | `hold_refusal` (called by supersede_pair, the writers' common path, replaced_checks, release and check_replaces) | n/a | runs |
| `tracks` (a revision) | `tracks.ruling-only` | Only the ruling verbs write or remove it (`revise`, `record --replaces`, and the carried revisions of `supersede` and `release`). | `edge_rules` | runs | runs |
| | `tracks.one-revision` | A record revises at most one record or rule. | `one_revision_refusal` (called by replaced_checks and check_replaces), `carry_revisions` | runs | runs |
| | `tracks.revisable` | A revision or a replacement takes a ruling: decided, in force, or closed planned; not an open question, a closed one, or one already superseded. | `replaceable_refusal` (called by revise, replaced_checks and check_replaces) | n/a | runs |
| `status`, `close_reason` | `status.row` | The `MOVES` row for the command, type and status, with its held rule, `Who` and guards, written in one compare-and-set. bd's own blockers and children are seen before a multi-id call writes. A verb checks its row, held rule and guards first (`move(..., write=False)`, or `table_refusal` for the `Who` alone) and keeps only what the row cannot read as its own cell: status and holder checks live here alone (nixes-0yida); `non-author` is `self_review_refusal`. | `move` (`refuse_held`, `table_refusal`, `self_review_refusal`) | n/a | runs |
| | `status.who-planner` | `planner` means the plan-pulling session itself (`actor == session`), as `deciding` does (nixes-sm4es). This applies to every row and tuple using the word (`ITEM_WRITE`, `ITEM_CREATE`, `DEFER`), with one copy of the check (`authority_part`). | `authority_part` | runs | runs |
| | `status.open-parent` | An open record's parent is open: `reopen` refuses an item of a closed CR. | `move` | n/a | runs |
| | `status.owner` | No other writer: `write_fields` refuses `--status`/`-s`, `--claim` and `--defer`. | `write_fields` | runs | runs |
| | `status.release-holds` | A record comes into force (`ruling release`, `ruling record --unratified`) only on settled premises: nothing it waits on is open outside `in_force`, and no live record revises it, unless the same call brings them into force too (nixes-9cbib, r9-q33). Applied on the move from `open` or `decided`; an in-force re-record keeps its planning waits. `health`'s `blockedBy` reads the same list (`release_holds`). | `move` (guard `settled-premises`, `release_holds_refusal`) | n/a | runs |
| | `status.items-closed` | A CR is handed over, passed or rejected only with every item closed (guard `items-closed`); `handover`, `land_core` and `prepare_land` check it before their checks run, `handover` again after its check (an item filed while it ran), and `cr reject` names the dropped close. | `move` (`open_item_refusal`), `reject` | n/a | runs |
| | `status.not-open-for-review` | While the user's review is open (`opened_tip`), `handover` (guard `not-open-for-review`), a claim and `cr refresh` refuse the CR. | `move` (`refuse_open`) | n/a | runs |
| | `status.return` | `return --ruling`: before the claim that reserves it, a CR in review (the row's From; its Held is then the caller), and an in-force ruling the caller holds that an open item of the CR waits on. The claim and return rows check the rest. | `reserve_planner_return` | n/a | runs |
| | `status.land` | `cr land`: a lead, solo or person; a passed CR, unheld or the caller's, whose stacked base has landed; a CR passed without agent review lands only the series the user saw. | `land` (`prepare_land`) | n/a | runs |
| | `status.landing` | A landing needs a landed base, a passing check stored for the current pair and a review covering the series (an uncovered passed CR goes back to agent review). | `land_core` | n/a | runs |
| | `status.prune` | `cr prune`: a lead, solo or person, on a CR closed `dropped` (a missing or other outcome is refused, saying which). A refusal before the removal leaves the worktree and the branch; a success deletes both (and the branch's config section). Its checks only read (git status without the index refresh) and refuse the branch checked out by a worktree at another path, a locked or stale registration, a worktree not on its `cr/<id>` branch (detached or another branch), uncommitted changes, ignored files. It resolves the target and `refs/heads/cr/<id>` to tips and prints "would drop" with that range, removes the worktree (`git worktree remove`, no force), then deletes the branch only at the listed tip: a tip moved meanwhile is refused after the worktree is removed (the branch stays with its commits; a rerun prunes it). It also refuses a `cr/<id>` that is the board's target branch. No board write of its own, and not `CR_AWARE`: it acts on a CR already closed, which a landing in progress is not, so settling first would only write before a possible refusal. It guards against mistakes, not every failure (ruling nixes-ddofe): git can fail partway through removing the worktree directory, and can remove the registration but leave directory contents (a rerun then refuses until you remove that directory), and a failure at the ref deletion after the worktree is removed leaves the branch alone, which a rerun prunes. | `prune` | n/a | runs |
| | `status.refresh` | `cr refresh`: a CR in work, in review or passed, unheld or the caller's. | `refresh` | n/a | runs |
| | `status.release` | `ruling release --closes` and `ruling record --answers`: each question it closes is an open question, unheld or the caller's, checked for every id before the first write (stricter than the `close` row, which `close` shares); what waits on a question waits on the ruling that answers it when the question closes, written just before its close (`answer_waits`; a question left open hands on nothing); `ruling record` checks its premises and these waits together in one edge check, a wait counting only in the direction required, and `ruling release` writes several pending rulings premise first. | `answered_refusals` (called by release and record) | n/a | runs |
| `assignee` | `assignee.row` | Only claim, take, unclaim and the closing rows write it, by compare-and-set (non-author, gone). A claim or take past the worker cap is refused without `--force` (`cap_refusal`). `create` takes no holder. | `move`, `cap_refusal` | runs | runs |
| | `assignee.ready` | A claim by id takes only a record ready for a pull (Readiness): a milestone whose work is done, a record other than a CR whose waits are met, a CR some pull admits (`cr_problems` says why not, and the user's open review); autopilot never claims a CR waiting for the user's Accept. | `ready_refusal` | n/a | runs |
| | `assignee.work-needs-cr` | A work task outside any CR is not claimed (`work_item_refusal`); an item is held with its CR (`item_hold_refusal`). | `work_item_refusal`, `item_hold_refusal` | n/a | runs |
| | `assignee.stale-evidence` | `take` and `unclaim` of another session's live hold refuse without `--agreed` where agreement would admit the caller (the transition table's own refusal otherwise), showing the last comment and, for a work hold, the worktree state (dirty, ahead) in that refusal (a GONE hold, or one the user agreed to free: in the output as it changes hands); a held record with no worktree shows the last comment only; a shared board's hold by an unregistered session keeps its own refusal (nixes-lleg9; Holding). | `transfer_evidence` | n/a | runs |
| | `assignee.owner` | `write_fields` refuses `--assignee` and `--if-*`. | `write_fields` | n/a | runs |
| `issue_type` | `issue_type.types` | Only board types; a gate only through `gate create`. | `create_plan` (`type_refusal`) | runs | n/a |
| | `issue_type.owner` | `write_fields` refuses `--type`. | `write_fields` | n/a | runs |
| any bd update flag | `fields.allowlist` | `write_fields` writes only the flags listed above and refuses every other (`--metadata`, `--set-labels`, `--force`, `--description` and the rest). | `write_fields` (`field_pairs`, `field_values`) | n/a | runs |
| a held CR, task, decision or milestone (the record itself) | `held-record.write` | Its fields, labels and parent moves (a held CR into a milestone) need `ITEM_WRITE` read on the record: its holder, the user, or a deciding session once the holder is gone. An unheld record is free (nixes-7mt77). `share`'s first queue label on an unlabelled top-level record passes this rule (nixes-3se1p: before a share every holder is the user's own session); `route` and `send` stay under it. | `write_fields`, `edge_rules` | n/a | runs |
| | `held-record.wait` | Adding or removing a wait of a held record needs `ITEM_WAIT` read on the record (`ITEM_WRITE` plus `deciding`). An unheld record is free (nixes-7mt77). | `edge_rules` | n/a | runs |
| `title`, `priority`, `description`, `design`, `acceptance_criteria`, `notes`, `external_ref`, `spec_id`, `estimate` | `content.hold` | Writes to an item need `ITEM_WRITE` on its CR. | `write_fields` | n/a | runs |
| | `content.size` | A work task's long fields stay within `FIELD_LIMIT` (2500) unless the write shrinks them or only changes paths; a return's finding counts as the item description it becomes. Decisions are exempt. | `create_plan` (new), `write_fields` (`field_values`, existing), `return_item` (a finding) | runs | runs |
| | `content.export` | `field apply` refuses a field that moved since its export, or an empty file. | `field_apply_one` | n/a | runs |
| `labels` | `labels.hold` | A label write to an item needs `ITEM_WRITE` on its CR. | `write_fields` | n/a | runs |
| | `labels.form` | A label has a known prefix, a `kind:` from `KIND_LABELS`, and no status word. | `create_plan` (new), `write_fields` (`field_values`, existing) | runs | runs |
| `queue:`, `for:` labels | `queue.route` | Only `route`, `send`, `create --for`, `gate create --for` and the creator's own queue on a parentless node change these; `update` refuses them. | `write_fields` (`field_values`), `create_plan` | runs | runs |
| | `queue.attended` | `route`, `send`, and a plan putting work in another person's queue: a lead, solo or person only. | `attended_issues`, `plan_queue_refusal` | runs | runs |
| | `queue.top-level` | `send` takes only a top-level item: one with a parent takes its parent's queue. | `send` | n/a | runs |
| | `queue.claim` | On a shared board a session takes or reserves only what is in its person's queue; an unrouted item waits for a lead's route. | `foreign_claim` | n/a | runs |
| | `queue.owner` | Every label write goes through the label owner. `share` checks every write, its labels included, before its first push, so a refusal leaves nothing half-done (nixes-3se1p). | `write_fields` | n/a | runs |
| comments | `comments.size` | A session's comment stays within `COMMENT_LIMIT` (1000) whichever verb writes it, and a verb whose comment follows its other writes checks the session's text before them, in the comment's final form where known (`refuse_long_comment`; a wait's reason, by `board wait` or a plan's waits_on, is the text counted, whatever the target id's length). A comment the board composes after a write (land's accept record, reject's and return's, a wait's, `cr edits`' commit list) and `--board-packet` text are written without the limit. Comments are free of the hold rule. | `comment` (`refuse_long_comment`) | runs | runs |
| | `comments.owner` | `comment()` is the one comment writer: it passes the text to bd on stdin (`-f -`) and runs `comments.size`, and `comment_command` and every verb that comments call it (nixes-7oqkc). | `comment` | runs | runs |
| `no_commit`, `look`, `view` | `setting.values` | `setting_refusal`: `no_commit` on a task only, `look`/`view` on a CR from their value sets, never the project default. | `create_plan` (new), `write_fields` (`field_values`, existing) | runs | runs |
| | `setting.who` | `update` sets them only from a lead, solo or person, on an unheld record: `no_commit` outside any CR, `look`/`view` on an open CR. | `write_fields` (`field_values`) | n/a | runs |
| any metadata key | `meta.allowlist` | `put_meta` writes only the keys of the `meta.*` rows whose owner is a caller of `put_meta` (not `move`, `write_fields` or board-migrate) and refuses every other key. | `put_meta` | n/a | runs |
| `outcome`, `deferred_by`, `revisit` | `meta.move-keys` | Written only with `move`'s row: the closing row (reopen clears `outcome`), `defer` and `undefer`. `put_meta` and `write_fields` (`--metadata`, `--set-metadata`, `--unset-metadata`) refuse them. | `move`, `write_fields` (`field_values`) | n/a | runs |
| `hold`, `author` | `meta.holder-keys` | `move` writes both: `hold` by the claim rows (an implement claim of one's own plan-held CR is a `MOVES` row, held `you` to `you`, writing `hold=work`) and cleared by every release, `author` by the hand-over. `put_meta` refuses them (nixes-7oqkc). | `move` | n/a | runs |
| `found_in` | `meta.found-in` | Set at creation to a known record; `discovered-from` is refused. | `create_plan` | runs | n/a |
| `board.revises_rule` | `meta.revises-rule` | Written only by the ruling verbs (`revise --partial`, `carry_revisions`). | `create_ruling_revision`, `carry_revisions` | runs | runs |
| `sent_at` | `meta.sent-at` | `send` stamps it in the same bd update as its `for:` label, every send, a pass-on and a repeat included; the label and its stamp never diverge. `put_meta` refuses it. | `write_fields` | n/a | runs |
| `landing` | `meta.landing` | Written only by landing; it decides that a CR has landed. | `land_core` | n/a | runs |
| `check_at`, `check_base_count`, `check_base_tip`, `check_command`, `check_kind`, `check_new`, `check_output`, `check_reason`, `check_result`, `check_tip`, `check_tip_count` | `meta.check` | The stored check is written only where the check runs; it decides landing and refresh. | `sync_branch`, `store_gate` | n/a | runs |
| `review_tip`, `review_base_tip`, `opened_tip`, `reviewing_tip`, `review_edits`, `no_agent_review_reason` | `meta.review` | Review currency and the open review: `review_tip`, `review_base_tip` and `no_agent_review_reason` by `handover`; `opened_tip` by `review_open`, `end_review` and `land_core`; `review_edits` by `record_edits`, `cr_edits` and `record_merged`; `reviewing_tip` by the claim rows and `handover`. | `handover`, `review_open`, `end_review`, `land_core`, `record_edits`, `cr_edits`, `record_merged`, `move` | n/a | runs |
| | `meta.seen-tip` | A reviewer's pass records `review_tip` only for the tip its reviewer saw (`reviewing_tip`, set by the review claim): a tip that moved since, by a rebase onto a new base or new commits, refuses the pass and records the new tip as seen. | `handover` | n/a | runs |
| `user_seen_tip`, `user_seen_base_tip` | `meta.user-review` | The user's last-seen range. | `review_open`, `prepare_land` | n/a | runs |
| the user's review of a CR (its opened tip and edits) | `meta.review-unrecorded` | A user review holding edits not yet recorded refuses `cr land`, `return` and `cr request-review` until `cr edits --commit` records them. | `refuse_unrecorded` | n/a | runs |
| | `meta.review-open` | `review open`: a lead, solo or person, on a passed CR no agent session holds at work. | `review_open` | n/a | runs |
| | `meta.edits` | `cr edits`: a passed CR with the user's review open at `--tip`; `--commit` and `--merged` by a lead, solo or person, the CR unheld or theirs; `--merged` records only the merge of a recorded edit commit. | `cr_edits`, `edits_target`, `record_merged` | n/a | runs |
| `base`, `base_sha`, `rebase_onto`, `rebase_from` | `meta.base` | Stacking: written where a base is chosen, refreshed or landed. | `open_worktree`, `adopt_stack_base`, `sync_branch`, `finish_landing`, `reject` | n/a | runs |
| `plan_first` | `meta.plan-first` | A rejected base sets it; the plan claim clears it. | `reject`, `move` | n/a | runs |
| `resume` | `meta.resume` | One owner: `move` sets it on unclaim and clears it in the claim row. `unclaim` of one's own work in progress needs `--resume`, and `--resume` hands back only one's own work (`resume_refusal`). | `move`, `resume_refusal` | n/a | runs |
| `forced_hold_by`, `forced_hold` | `meta.forced` | Written only by a forced claim. | `mark_forced` | n/a | runs |
| `since`, `setup_sha` | `meta.info` | `since` orders the queue within a tier and `setup_sha` decides whether setup reruns; neither decides status, authority or landing. | `move`, `reject`, `ensure_setup` | n/a | runs |
| `deep_review` | `meta.deep-review` | Written by `unclaim --deep-review <path>` under the CR's hold (`put_meta`); cleared only by the reviewer's pass (`handover` of an `in_review` CR by a non-author); `unclaim`, `return` and the author's `handover` keep it (nixes-df7kf, nixes-fy01y). review.md's step uses it. | `unclaim`, `handover` | n/a | runs |
| `checkpoint` | `meta.checkpoint` | A legacy key owned by board-migrate (`convert-design-checkpoints.py`); `check` flags it (`cr-checkpoint`). No board verb writes it. | board-migrate | n/a | n/a |
| `custom.board.*` (`target`, `setup`, `checks`, `look`, `view`, `model`, `shared`, `moved`) | `config.owner` | `setup` writes the settings, and the model marker on a board it creates (board-migrate's converter marks an existing one). `share` and `join` write the shared config (`set_config`) and `shared`; `relocate` (`move_board`) writes `moved`. They are not records. | `setup`, `share`, `join`, `move_board` | runs | runs |
| the database (init, backup, dolt commit, push, pull, remote, sync, flatten) | `db.owner` | Run by `setup`, `share`, `join`, `relocate` (`move_board`), `Shared.before` (pull) and `_sync-wait` (commit and sync). They are not records. Only a lead, solo or person relocates a board. | `setup`, `share`, `join`, `move_board`, `Shared.before`, `_sync-wait` | runs | runs |
| any (raw) | `raw.door` | `bd --raw --yes` runs bd without the board's rules, by design (board-core). `bd` alone runs `--readonly`. The protocol engine reaches bd only through `board`, and its one `board bd` is a `list`, so no allowlist covers it (nixes-k7617). | `run_bd` | n/a | n/a |
| any write | `actor.none` | A missing actor never stands for the user: an explicit `actor` is a non-empty actor or None, `''` is refused, and a session whose actor cannot be derived is refused. | `acting` (run by `move`, `write_fields`, `edge_rules`, `create_plan`, `table_refusal`, `may_attend`, `caller`) | runs | runs |

### Gaps

What the code does today where a cell reads `gap Gn`. None is open: nixes-fmf56 closed G1-G24 and nixes-qzzc1 G25.


### Verbs

`Verb` is the name the parser gives it. `Input form` names the argument shape the case runs. `Kinds` is `any` or a list of `task`, `no-commit`, `cr`, `decision`, `gate`, `milestone`. `Cells` holds cell ids and `row.{a, b}` groups only. A test checks that every parser write verb and every non-verb writer has a row, that every cell is named by a row or is writer-less (`meta.checkpoint`), and that each (verb, input form, kind, cell) has a test: `test_board_rules` in `bin/test-agent-configs.py`, which parses both tables and fails on a token other than `runs` or `n/a` outside the open gaps. A refusal case passes only when its own cell refuses (the reported refusal, else the last one a printing verb built); a flag the verb's parser lacks is refused by the parser.

| Verb | Input form | Kinds | Cells |
|---|---|---|---|
| `create` | any | any | issue_type.types, content.size, labels.form, setting.values, meta.found-in, assignee.row, actor.none |
| `create` | parent | any | parent-child.{kind-fit, work-needs-cr, open-parent, item-create, refusal-text} |
| `create` | deps-id | any | blocks.{writers, target, external, waiter, cycle, for}, comments.size |
| `create` | holds | decision | blocks.{target, waiter, cycle, hold}, held-record.wait |
| `create` | deps-type | any | relates-to.types, tracks.ruling-only, supersedes.ruling-only |
| `create` | label | any | queue.route |
| `create` | for | any | queue.{route, attended} |
| `create` | graph | any | parent-child.{kind-fit, work-needs-cr, open-parent, item-create, refusal-text, one-parent, only-move}, blocks.{writers, target, external, waiter, cycle, for}, queue.{route, attended}, issue_type.types, content.size, labels.form, setting.values, meta.found-in, comments.size |
| `move` | any | task | parent-child.{kind-fit, item-create, leave, open-parent, cr-stays, queue, no-commit}, blocks.{target, cycle}, held-record.write, actor.none |
| `move` | any | no-commit | parent-child.{kind-fit, item-create, enter, leave, open-parent, cr-stays, queue, no-commit}, blocks.{target, cycle}, held-record.write, actor.none |
| `move` | any | cr | parent-child.{cr-stays, queue, leave, open-parent}, held-record.write, actor.none |
| `move` | any | decision, gate, milestone | parent-child.{kind-fit, leave}, actor.none |
| `wait` | same-cr | any | blocks.{writers, target, external, waiter, cycle, hold, for, pair}, held-record.wait, status.row, actor.none, comments.size |
| `wait` | other-cr | any | blocks.{writers, target, external, waiter, cycle, hold, for, pair}, held-record.wait, status.row, actor.none, comments.size |
| `wait` | cr | cr | blocks.{writers, target, external, waiter, cycle, for, pair}, held-record.wait, status.row, actor.none, comments.size |
| `link` | any | any | relates-to.{free, types, pair}, parent-child.only-move, blocks.writers, supersedes.ruling-only, tracks.ruling-only, actor.none |
| `unlink` | any | any | blocks.hold, held-record.wait, parent-child.only-move, supersedes.ruling-only, tracks.ruling-only, relates-to.free, actor.none |
| `update` | content | any | content.hold, held-record.write, actor.none, fields.allowlist |
| `update` | label | any | labels.{hold, form}, queue.route, held-record.write, fields.allowlist |
| `update` | setting | any | setting.{values, who}, fields.allowlist |
| `update` | refused-flag | any | status.owner, assignee.owner, issue_type.owner, parent-child.owner, meta.move-keys, fields.allowlist |
| `field apply` | any | any | content.{hold, size, export}, held-record.write, fields.allowlist, actor.none |
| `route` | any | any | queue.attended, labels.hold, held-record.write, fields.allowlist, actor.none |
| `send` | any | any | queue.{attended, top-level}, meta.sent-at, held-record.write, fields.allowlist, actor.none |
| `comment` | any | any | comments.{size, owner}, actor.none |
| `close` | one-id | any | status.row, blocks.no-dropped-close, meta.move-keys, actor.none |
| `close` | ids | any | status.row, blocks.no-dropped-close |
| `close` | conflict | any | blocks.no-dropped-close |
| `reopen` | any | task, decision, gate, milestone | status.{row, open-parent}, blocks.reopen, supersedes.row, meta.move-keys, actor.none |
| `defer` | any | task, cr, decision | status.row, blocks.target, meta.move-keys, comments.size, actor.none |
| `undefer` | any | task, cr, decision | status.row, blocks.target, meta.move-keys, actor.none |
| `claim` | any | any | status.row, assignee.{row, ready, work-needs-cr}, status.who-planner, meta.{holder-keys, review, plan-first, resume, forced}, meta.allowlist, actor.none |
| `claim` | agreed | any | comments.size |
| `take` | any | any | status.row, assignee.{row, stale-evidence}, queue.claim, meta.{holder-keys, review}, actor.none |
| `take` | agreed | any | comments.size |
| `unclaim` | any | any | status.row, assignee.{row, stale-evidence}, meta.{holder-keys, resume, review}, meta.deep-review, actor.none |
| `unclaim` | resume | any | meta.{resume, deep-review}, comments.size |
| `unclaim` | agreed | any | comments.size |
| `unclaim` | deep-review | cr | meta.deep-review, meta.allowlist |
| `handover` | any | cr | status.{row, items-closed, not-open-for-review}, meta.{holder-keys, review, seen-tip, check, deep-review}, comments.size, meta.allowlist, actor.none |
| `handover` | look-after | cr | status.row, meta.{landing, check, base, review} |
| `return` | any | cr | status.row, meta.{review, info, review-unrecorded, deep-review}, content.size, actor.none |
| `return` | ruling | cr | status.{row, who-planner, return}, assignee.row, queue.claim, meta.holder-keys |
| `return` | finding | task | parent-child.{kind-fit, open-parent, work-needs-cr, item-create}, labels.form, queue.route |
| `cr request-review` | any | cr | status.row, meta.{review, review-unrecorded}, comments.size, meta.info, actor.none |
| `cr refresh` | any | cr | status.{row, refresh, not-open-for-review}, meta.{landing, review, base, check, info, allowlist}, actor.none |
| `cr edits` | any | cr | status.row, meta.{review, check, base, info, allowlist, edits}, actor.none |
| `review open` | any | cr | meta.{review, user-review, allowlist, review-open}, actor.none |
| `cr land` | any | cr | status.{row, land, landing, items-closed}, meta.{landing, review, user-review, base, review-unrecorded}, meta.allowlist, actor.none |
| `cr reject` | any | cr | status.{row, items-closed}, blocks.no-dropped-close, meta.{base, plan-first, info}, comments.size, actor.none |
| `cr prune` | any | cr | status.prune, actor.none |
| `gate create` | any | gate | blocks.{target, waiter, cycle, hold}, issue_type.types, held-record.wait, actor.none |
| `gate create` | for | gate | queue.route |
| `gate resolve` | any | gate | status.row, actor.none |
| `ruling record` | any | decision | status.row, assignee.row, actor.none |
| `ruling record` | replaces | decision | tracks.{ruling-only, one-revision, revisable}, supersedes.{ruling-only, row, who, hold} |
| `ruling record` | unratified | decision | status.release-holds, assignee.row, parent-child.kind-fit, relates-to.types, supersedes.{ruling-only, row, who, hold} |
| `ruling record` | waits-on | decision | blocks.{writers, target, waiter, cycle, pair}, status.release-holds |
| `ruling record` | answers | decision | status.release, blocks.{writers, cycle} |
| `ruling revise` | any | decision | tracks.{ruling-only, revisable}, actor.none |
| `ruling revise` | holds | decision | blocks.{waiter, hold}, held-record.wait |
| `ruling revise` | label | decision | labels.form, queue.route |
| `ruling revise` | partial | decision | meta.revises-rule |
| `ruling release` | any | decision | status.{row, release-holds, release}, supersedes.{ruling-only, row, hold}, blocks.{waiter, cycle}, assignee.row, actor.none |
| `ruling release` | partial | decision | comments.size |
| `ruling supersede` | any | decision | supersedes.{ruling-only, row, who, hold}, blocks.{target, waiter, cycle}, tracks.one-revision, meta.revises-rule, actor.none |
| `ruling supersede` | partial | decision | supersedes.{ruling-only, who, hold}, comments.size |
| `setup` | any | any | config.owner, db.owner |
| `share` | any | any | config.owner, db.owner, queue.owner, held-record.write, actor.none |
| `join` | any | any | config.owner, db.owner |
| `relocate` | any | any | config.owner, db.owner |
| `_sync-wait` | any | any | db.owner |
| `Shared.before` | any | any | db.owner |
| `command start` | any | cr | status.row, meta.base, actor.none |
| `bd` | any | any | raw.door |

`command start` is `settle_landed`, which runs before every `CR_AWARE` command, `health`, `queue`, `position`, `console`, `check` and `mine` included: it finishes a landing (`finish_landing`: the landing move and the stacked CRs' `base`), and does nothing on a board without the current model marker (`model_value`), where reads stay open and write nothing. `Shared.before` and `_sync-wait` are the other writers that are not parser verbs. `field export`, `field discard` and `ruling check-replaces` have no cells: they write no record.

## After the fact (look after)

- "Landed since your last look": derived from landed CRs and one marker per person; each row shows the outcome and how to see it. **Planned** (nixes-cop95).
- `agents board cr diff <id>` shows a landed CR's range (the landing is a fast-forward, so the range stays intact on the target) and `review open <id>` opens a landed CR with that range as upstream; edits there become a follow-up CR. **Planned** (nixes-cop95): today `review open` takes a `passed` look-before CR.
- No landing ratification task and no separate confirmation question: the user ratifies choice records.

## Operation notes

### Setup and settings

`agents board setup` owns a board's settings and creates a server-mode board with `bd init --server --stealth` (`--embedded` opts out: embedded mode takes one writer at a time). `no-git-ops` stays `true`, as stealth init sets it: bd 1.3's stealth handling keys on it (with `false`, `bd doctor --fix` writes a project `.gitignore`).

### bd and the hooks

`agents board bd` runs bd with `--readonly`. `--readonly` does not catch every write: on a server-mode board `import`, `rename`, `config set` and `dolt remote add`/`dolt set` pass (probed on bd 1.3.2; no further guard, by decision). board runs bd as a child, never an exec (to retry the write errors `bd()` names, start the sync window and add its warning). Every bd call sets `BD_NO_REMOTE_ADOPT=1`. Board-made commits and branch moves (`commit-tree`, `rebase --onto`/`--continue`, `merge --ff-only`) run no git hooks: what a hook enforces belongs in `custom.board.checks`.

Hooks: bd-guard denies bare `bd` and sets Claude subagents' own actors (without it they act as their session, so in-session reviews by them are not independent); session-register keeps workers from registering. Probed on Codex 0.166: SubagentStart fires on first spawn, the matcher-less PreToolUse group fires for shell and apply_patch calls, a worker's payload `session_id` is its parent's and its `agent_id` equals its `CODEX_THREAD_ID`, which the worker actor's suffix comes from.

### Beads features the board avoids (bd 1.3.1; re-check before adopting)

- `external:` dependencies never block: no production code calls `ResolveExternalProjectPath`, so upstream waits use a local human gate.
- `bd human respond`/`dismiss` close on answer; questions close once their ruling is planned.
- `bd close --suggest-next` lists only what one close unblocked; next steps follow priority and decision clusters.
- Claim leases, `bd heartbeat` and `bd reclaim`: nothing reads the 5-minute leases, and `bd reclaim` would free every held item.

`bd lint` checks `decision` descriptions for the record sections; the Decide protocol owns the record lifecycle, and closed records keep their shape (board-migrate Invariants).

### Sessions

`position` marks holders GONE when their session's process ended (Claude; Codex records no process: the nearest `codex` ancestor can be a shared app-server or a per-command sandbox helper, so GONE can be wrong) or their registration was pruned. Registration writes and the prune hold one `lockf` lock (`$state/.lock`, freed when its holder dies; the prune re-reads each registration under it and skips when the lock is busy); `list` is a pure read and prints a registration it cannot parse as `{"unreadable": <file>}`. A role sets the authority (`ROLE_KINDS`); the stored pulls set the work, and a later `session activate` without `--pulls` or `--without` keeps the stored ones.

### Shared boards

Only board's own mark, `.beads/board-shared.json`, makes a board shared, so a board without it costs no bd call and a stray Dolt remote shares nothing. `share` (two steps: it says what goes out, `--yes` sends) and `join` write it after the first push or the clone; a failed join removes what it made. `route`, `send` and `create --for` move items between queues and inboxes (`for:` labels; every send stamps `sent_at`, and an inbox item's row and `waitingSince` count from it). `relocate` flattens to a fresh repository and leaves a moved note (`custom.board.moved`) that `Shared.check_moved` reads after each pull, so stale clones refuse writes until `join` rejoins them. `Shared` in `bin/board` owns sync: `before` pulls, `after` opens the window, a detached `board _sync-wait` commits and syncs, and `.beads/board-sync/` holds its locks, stamps and reported problem. `AGENT_BOARD_SYNC_SECONDS` shortens the window for tests. `bin/test-shared-board.py --shared` runs the behaviour through real clones and a local bare remote, which the build sandbox cannot; the change-request gate (`board-checks.sh`) runs only its default tier, so run `--shared` before a board is first shared and when a change touches sharing or sync, and `--upgrade` (the write-retry soak and bd's compare-and-set guards) after a bd upgrade. `Board.listed` applies the queue filter and `parent_move_refusal` refuses a reparenting by a session that may not move items (and of a CR or its held items). `create_item` makes plain child ids on every board.

### Machine-wide limits

Why: parallel sessions' check runs and bd calls otherwise pile onto one machine and make each other flake. `slot` in `bin/board` takes `flock`s on files under `$XDG_STATE_HOME/agents/limits` (a relative value is ignored, as in `bin/scratch`, so every checkout shares them); the kernel frees a lock when the last process holding its file is gone. The constants (`POOL_UNITS`, `CHECK_UNITS`, `RUN_UNITS`, `BD_SLOTS`, `STOP_GRACE`) live in the code. The limits shape load for cooperating runs; they are not a strict guarantee, so a state dir that cannot be written (a read-only session) runs without them (the test pool says so on stderr).

- **Test pool.** A full check takes more units than any other test run; `agents board slot -- <command>` runs a command niced under one unit and passes its exit status through. One claimant at a time takes units, and the one at the gate keeps the free units it found while it waits for the rest, so a waiting check is not passed by a stream of small runs; only that claimant prints one line naming the holders it waits for (a holder's label is cleared when board exits, even if a descendant still holds the units).
- **Lease.** A workload (the `slot` command, a hand-over's check, its base setup: `run_pooled`) runs in its own process group with its unit fds open, so the units live as long as any process holding them does, a background process it leaves behind included, and after a SIGKILL of board. `BOARD_POOL_LEASE` names those fds; a nested `test_pool` takes no units only when every fd it names is open on a unit file of the same pool, else it goes through admission.
- **Stop.** INT, TERM or HUP to board goes to the workload's group, which gets `STOP_GRACE` (above `board-checks.sh`'s own grace) before SIGKILL; board exits 128 + n whatever the workload returned, so a stopped check records no verdict and hands nothing over. `board-checks.sh` stops every suite on TERM or HUP, and on INT when it runs in the foreground (a background start inherits INT ignored: stop it with TERM).
- **Gotchas.** Not counted: a process that opens a slot file itself (a descriptor of the same file passes the lease check whether or not it holds the lock) and a child started with the lease descriptors closed (Python's `subprocess` by default, `bd`), whose nested board waits for units of its own. A descendant that leaves the workload's process group still holds the units if it inherits the fds; only the stop signal misses it (and a nested `board slot` runs its command in a group of its own).
- **bd cap.** At most `BD_SLOTS` (the core count) concurrent bd calls from the board's own runs: `bd()` and the `Shared` reads, syncs and automatic pulls. An interactive `board bd` and the server start are outside it.

### Field exports, limits and comments

`agents board field export|apply|discard` replaces rewriting a field from memory: export writes `<scratch>/fields/<id>/<field>.md` and one hidden `.base.json` per item with each field's hash; `apply` makes one `bd update` per item with its changed fields and removes the files. An item is refused whole (files kept, exit 2) when an edited field changed on the board since its export or an edited file is empty. Export never overwrites an export edited since and not applied. `create` and `field apply` refuse a work record whose description, design, acceptance or notes is over 2500 characters (the refusal prints the field rule); an update that shrinks an over-limit field, or only replaces paths in it, passes; decision records are not limited. Comments a session writes are held to 1000; the board's own packets are exempt (`--board-packet`). A `return`'s findings are held to the field limit (each becomes an item's description). The one field rule (`FIELD_RULE`: fields hold the current state; cite rulings and items by id; history stays in `bd history`; long material in a linked doc; open decisions are questions, not prose; a go to continue is a plain ask) is printed by `field export` (stderr), `create --help` and the limit refusal. Plain `show` prints the newest 5 comments cut at 1000 characters; `--comments` prints them whole within the overall read budget (`--comments --full` lifts that too). Refused calls of the write-by-flags verbs exit 2 (`REFUSAL_EXIT_2`).

### Ruling verbs and the queue

`ruling release <ids> --closes <question>=<record>` releases the decided rulings, then closes the answered questions in dependency order; what waits on a question waits on its rulings first (`answer_waits`), and any other open blocker leaves the question open (exit 1). `ruling record --replaces` supersedes the old ruling when the new one comes into force. `ruling record --waits-on <ids>` writes the record's waits on its premises (a for comment where the target needs one) and `--answers <questions>` (with `--unratified`) closes the questions the ruling answers the way `--closes` does, all in the one call that releases the hold last: a stop leaves the record held and the call rerunnable, and no session plans the ruling before its waits stand (nixes-ymay1). The unlock rank in the CR queue uses the complete dependency graph even in a scoped queue.

### Review and landing

`agents board review open <cr>` opens a `passed` CR for the user in its own worktree (`<main>/.worktrees/<id>`) on its own branch. It refuses a CR that is not `passed`, one held by an agent session, a worktree mid git operation, with uncommitted changes or off its branch (`meta.review-open`), and moves nothing in git: no detach, no reset. It records the tip in `opened_tip` and, for a new review, the user's look as `user_seen_tip` and `user_seen_base_tip`; a validated `cr land --tip --base` also records the seen tip. Open makes the remote `board` when missing (`pushurl` `no-push://the-board-lands-requests`, which no helper serves, so any push fails) and sets the branch's upstream to `board/<base branch>` with `branch.<name>.rebase=false` and `mergeOptions=--ff-only`, so a plain Pull fast-forwards or fails and never rewrites reviewed commits. Open does not refresh: Accept brings in a moved base. From Open until the user's Accept or Return the CR is held: `claim`, `handover` and `cr refresh` refuse it, and the queue offers no review or refresh for it.

The user's edits are their commits after `opened_tip` plus the uncommitted changes. The opened tip must still be an ancestor of the branch, and `opened..tip` must hold no merge commit and no commit of the base branch; otherwise `cr land`, `return`, `cr edits` and `show` refuse with the way back (`git -C <worktree> reset --hard <opened sha>`, which drops the user's commits after it, so they re-apply them). `return` and `cr land` end an unedited review (`opened_tip` cleared) and refuse one holding edits, naming the `cr edits --commit` line.

`cr edits <cr> --commit` records every commit after the opened tip in the CR's `review_edits` metadata, commits the uncommitted changes as one more (author the repository's `user.name`/`user.email`, committer the session), moves the branch by compare-and-swap (a branch that moved meanwhile commits nothing and unrecords), and clears `opened_tip` before any check or rebase that can stop. A recorded edit commit stays covered by the review (`is_replay`: replaying the recorded change onto the commit's parent by 3-way merge gives exactly its tree). A conflict on one is no special path: the CR stays an ordinary CR mid its own board rebase, the deciding session merges with the user, and the user's confirmation is `cr edits <cr> --merged <commit>`, which replaces the pre-rebase entry in `review_edits`. A CR with no stored review whose own commits are all recorded edit commits is reviewed (`review_current`).

A CR whose worktree is mid a rebase, merge, cherry-pick, revert or bisect the board did not start (marker files in the worktree's git dir; a rebase is the board's when its `onto` equals the CR's `rebase_onto`) leaves the claim queue, `claim` refuses it and `check` lists it as `cr-git-state`. A rebase the board started and stopped on a conflict stays claimable: `sync_branch` refuses while unmerged paths remain and otherwise runs `git rebase --continue` itself.

### Console and refusals

`agents board console` prints the console pane's JSON from one snapshot. Each `crs[]` row's `problems` lists what holds the CR up with the step that clears it, `{kind, text, next: {action, command?, paths?}}` (`cr_problems`). A refusal (`BoardError`) carries its steps in the same shape; `report_error` prints the reason, then one `next: <step>` line per step, on stderr after flushing stdout. The console pane reads review state from the board's JSON only (`review: {opened, edited, files}`); edits made after the board's last read are caught by the board's own refusal of `land` and `return`. More: [console.md](../console.md).

An unknown `board` verb that the installed bd knows fails with exit 2 and `board: no verb 'ready'; run: agents board bd ready <args>`; nothing runs or forwards.
