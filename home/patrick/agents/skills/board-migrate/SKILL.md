---
name: board-migrate
description: >-
  Brings a project onto the current model: an older board's stored forms and
  its model marker, trackers and TODO/REVIEW files onto the board, an older
  board to change requests, live design checkpoints to ordinary design change
  requests, in-repo `.scratch` folders out of the repository.
argument-hint: "[project or arc] [focus, e.g. scratch]"
disable-model-invocation: true
---

# Board migrate

Migrate the project or arc the user names; derive the work from the gap
between what exists and the target. Give each step's output compactly; detail
only findings and stops. Scripts (`<scripts>`):
`$HOME/.agents/skills/board-migrate/scripts/`, run from the project checkout.

## Start

Parts: [Model](#model), [Tracker](#tracker) (with Stop and Exit),
[Upgrade](#upgrade), [Checkpoints](#checkpoints) and [Scratch](#scratch);
Target and Invariants apply to every part.

1. **Scan.** Read-only, a few commands:
   - trackers: `TODO.md`, `REVIEW.md`, Markdown boards, `docs/` backlogs;
   - board: `.beads/`, the model marker (`agents board bd config get
     custom.board.model`: Model is open unless it is `MODEL` in
     `$HOME/.agents/bin/board`), `agents board check --limit 0` classes with
     counts, `agents board holders`, stored settings (`agents board bd config
     list`), live change requests with `checkpoint` metadata or an open
     design ratification;
   - scratch: in-repo `.scratch` folders (count, size);
   - dirty main-tree paths.
   Output: one line per part: open work found, done, or not applicable.
2. **Ask.** One dialog: a question per part with open work, with its scan
   line and a recommendation (the argument's focus recommended), plus each
   finding that changes a part's scope (an unclassifiable file, a running
   hold). Model's pick is not optional. Run the picked parts in the order
   Model (Checkpoints inside it), Tracker, Upgrade, Scratch.
   Output: the picks, quoted.

## Target

- Board model: read `$HOME/.agents/skills/shared/board-core.md` and
  `$HOME/.agents/skills/shared/board-coordination.md` unless their text is
  already in your context.
- Owners of knowledge, outstanding work, arc state and history:
  `$HOME/.agents/skills/shared/project-memory.md`.
- Sessions enter through `/role`; read `$HOME/.agents/skills/role/SKILL.md` for
  roles and protocols.

## Invariants

- **Live or history.** An entry is live while its own acceptance or decision
  remains open; it moves to the board. Everything else goes to history:
  `history/` files for trackers, comments for board items. A finished plan,
  dispatch or review is history; its remaining criteria move to their live
  owner. Per sentence: rules in force stay in the item's fields; dated logs
  and status go to comments.
- **History is immutable.** Leave closed board items as written: text,
  prefixes, holders and epics. Change live items only (every status except
  closed); fix wrong edges touching a live item, on either end. The one write
  on a closed record is the `outcome` field of a closed decision, gate or
  milestone (Model). Write a rule
  still in force that lives only in a closed record into its owner and link the
  record. Add missing
  `supersedes` edges on closed rulings when a release check meets them, not
  as a sweep.
- **Triage before migrating.** Close a live item whose outcome is moot
  with that reason instead of migrating it. Candidates: a superseded linked
  ruling, an in-force ruling whose linked work is all closed, duplicates.
- **Open findings are questions.** A finding needing a decision (possible
  supersession, conflicting rulings) becomes a question blocking the affected
  items; reports list its id.
- **Nothing lost.** Reconcile counts per source with what the target holds
  plus what history holds.
- **Rules have a user source.** Trace every standing rule and constraint to a
  user source (goal, instructions, decision record). Route findings to the
  deciding session uninvestigated: an in-force record whose rules lack a user
  source or exceed it stays in force, with a non-blocking question
  "Ratify or revise the flagged rules of <id>?" naming the finding. Ask the user only migration-scope choices.
- **One owner.** Write each rule into its owner under project-memory
  [Durable owners](../shared/project-memory.md#durable-owners); the board
  keeps the decision record. A milestone's text holds no rules, status or history.
- **Plain text.** Write board text in plain sentences; rewrite shorthand or
  squashed text of live entries when migrating them. Leave decision records
  past decision time as written; Live or history and text rewrites skip them.
  State missing provenance, dates and reasons as "not recorded".

## Model

Per board whose marker is not the current model version, once the model
change set is installed (not per intermediate landing). Until the marker is
written, every board write verb but `agents board setup` and `agents board join` refuses: write
through `agents board bd --raw --yes`, also where `check` or the converter
names an `agents board` verb as the fix.

1. **Inspect.** Ask the user to pause every session that writes the board.
   Run `agents board check --limit 0` and `agents board holders`; record the
   restore point (`agents board bd --raw --yes sql "select hashof('HEAD')"`)
   and save one `agents board bd export` as `board-baseline.jsonl` in
   `agents scratch dir --shared board-migrate`.
   Output: the user's pause, deviation classes with counts, holds, the
   restore point, the baseline path.
2. **Triage.** For each item `agents board check` lists as `no-cr`, apply
   Triage before migrating with the user: close what is moot or already
   fixed, defer backlog not yet due with its condition as the reason, and add
   work that fits an existing change request as its child. The converter gives
   each remaining one a change request of its own.
   Output: each item's decision.
3. **Setup.** Run `agents board setup`.
   Output: the settings it changed.
4. **Preview.** Run `python3 -u <scripts>/convert-stored-forms.py --rehearse`
   (many minutes on a large board). Leave the decisions it counts as `kept
   without outcome` as they are.
   Output: the rehearsal summary, shown to the user.
5. **Convert.** Run `convert-stored-forms.py --apply`, and rerun it until it
   reports `0 conversion(s) applied`. A `not converted` line names why a
   write failed: fix that cause, then rerun. On a board with live design
   checkpoints, run [Checkpoints](#checkpoints) now.
   Output: the apply log.
6. **Settle.** Run `convert-stored-forms.py --mark` until it prints the
   marker. While forms remain it refuses and lists each: settle each as its
   line says, with the user where the choice is theirs, then rerun `--apply`
   and `--mark`. Forms whose line leaves the fix to this skill:
   - an open design or landing ratification of a change request that is not
     landed: for a landing, close it dropped, quoting the user's verdict in
     the reason; for a design, make an ordinary question (`-t decision`, sections
     Question and Decision) for the user, or close it as dropped;
   - an `unknown-metadata` deviation for `checkpoint`:
     [Checkpoints](#checkpoints) (its holds: step 3), never a manual unset.
   `for the user:` lines `--mark` does not list need no write before the
   mark: a choice record awaits the user's `agents board ratify` after it;
   the rulings listed for planning stay in force, related to their designs; for
   a relink line, read the replacement and relink as the line says only where
   it revised one rule.
   Output: each form's resolution; `custom.board.model = <MODEL>`.
7. **Resume.** Tell the user sessions may resume. Then decide with the user
   each deferral with a condition the converter listed: `agents board wait
   <id> --on <target> --for "<input>"`, then `agents board undefer <id>`, or
   leave it deferred.
   Output: each deferral's decision.

## Tracker

1. **Discover.**
   - Where a board exists, run `agents board check --limit 0` for its mechanical
     deviations, and save one `agents board bd export` as
     `board-baseline.jsonl` in the plan's directory (step 2); derive every
     board mapping from it.
   - Inventory what it can't see: backlog and review files, Markdown boards,
     lead notes, checkpoint files; project instructions and docs that name
     trackers as owners (file roles, backlog pointers); milestone texts holding
     rules, status or history; rules without an owner (including rules in
     force that live only in closed records); acceptance repeated across
     items (one task others wait on, or the milestone acceptance); entries without
     a deliberate priority (rank under [Priority](../shared/board-core.md#priority)); user stops
     stated in comments or deferral reasons (convert those in force under
     [Dependencies](../shared/board-core.md#dependencies) or
     [Deferrals and environment facts](../shared/board-coordination.md#deferrals-and-environment-facts),
     drop lifted ones); `agents board bd memories` past their removal condition (to
     the user).
   - Classify every doc under `docs/` as current owner, proposal (to the
     board) or history (to `history/`).
   - Include untracked files and record each source's hash. Delegate sweeps
     of large sources by range.
   Output: sources with counts of live entries by kind and hashes; the
   baseline path; deviations by class.
2. **Gap plan.** Triage live items first: list moot ones for closing with
   their reason. Map every remaining entry and deviation to its target owner or
   to history, with source path or id; backlog work not yet due becomes a
   deferred item, never a new CR. Write it to
   `board-migrate-plan.md` in `agents scratch dir --shared board-migrate`, with the rule
   findings and the order of changes. Write every command with its full text
   into one change-set file beside it. Have an independent `verify`
   sample retained, archived and merged entries and each class of generated
   text in the change set.
   Output: plan path, mapping counts per source, rule findings.
3. **Confirm.** Show the plan summary, counts and rule findings; the user's
   confirmation authorizes every step below, including retiring trackers.
   Output: the user's confirmation, quoted.
4. **Apply.** Before the first write, ask the user to pause sessions that
   write the board or the sources; re-check every source hash and diff a
   fresh `agents board bd export` against `board-baseline.jsonl` (no board: hashes
   only), and stop on drift; report when they may resume. Run `agents board
   setup` and act on the exclude lines it reports
   (`$HOME/.agents/skills/shared/beads-setup.md`).
   Apply only from the change set, directly, or for large boards through
   outcome-sized tasks under Cut work in
   `$HOME/.agents/skills/role/protocols/plan.md`. Mechanical fixes (edge
   kinds, types, holders, prefixes) write no comments. Write each rule into
   its owner.
   Output: one line per applied part; each moot close with its reason.
5. **Reconcile.** Compare counts per source with the target and history; read
   back mapped dependencies (`agents board bd dep list <id>`); run `agents board check --limit 0`
   until it reports no deviation;
   resolve every gap.
   Output: reconciliation table.
6. **Retire.** With counts reconciled, `git mv` replaced trackers to
   `history/` with a one-line banner naming their new owner; replace migrated
   backlog sections with the board view that lists them; update project
   instructions and docs that named the retired trackers.
   Output: moved files, final counts, milestone ids.

### Stop

- Counts don't reconcile or `agents board check` still reports deviations: stop
  before Retire and report the gap.
- A rule lacks an owner the user accepts: keep its source in place and report
  it.
- A source can't be classified as live or history: list it in the plan as a
  question for the user.

### Exit

The target holds every live entry, history holds the rest, counts reconcile,
replaced trackers sit in `history/`, and sessions are told to enter with
`/role`.

## Upgrade

Per project (model:
[Change requests](../shared/change-requests.md#change-requests),
`$HOME/.agents/skills/shared/change-requests.md`); every git
step goes in a change set and runs on the user's confirmation.

1. **Inspect.** `agents board check --limit 0`, `agents board holders`, items in review, dirty
   main-tree paths. A project whose tests share one database needs
   per-checkout test databases landed first.
   Output: holds by holder, in-review items, dirty path count.
2. **Drain.** The user stops starting pull sessions. [Model](#model) has
   already cleared item holds and filed each leftover standalone review as a
   `plan_first` CR (a no-commit task stays a task). A hold left from before the
   switch cannot hand over: its edits stay in the main tree for the start, its
   holder runs `agents board unclaim`, and planning cuts the work into CRs
   with the rest. Stop no holder. Designs waiting for the user's accept stay;
   step 5 wraps them.
   Output: `no holds`, or the holders still working.
3. **Start.** The user finishes and commits the main tree; that commit is the
   start (no baseline CR); a red project needs no green first.
   Output: the start commit.
4. **Settings.** Add the project's setup and check scripts under
   [Change requests](../shared/change-requests.md#change-requests) Settings,
   then `agents board setup --target … --setup … --checks … --look … --view …`
   (`look` and `view`: ask the user). Make each tool that
   scans from the repository root skip `.worktrees/`. A git commit hook that
   runs the same checks: ask the user whether agents commit with
   `--no-verify` or the hook skips `.worktrees/` (the board's checks cover
   both, user review edits included), and record the answer in the project's
   agent docs.
   Output: the settings as stored; the hook answer.
5. **Reconcile.** Wrap each design still waiting for the user's accept in a
   CR under its topic: the design its child, its text in the topic document
   on the CR's branch for ordinary review. `agents board check --limit 0` clean but for user-accepted
   deviations; one `agents board claim <cr>` works end to end.
   Tell the user pulls may start.
   Output: check result.

## Checkpoints

Inside [Model](#model), between its Convert and Settle steps, on a board with
live design checkpoints: each becomes an ordinary design change request. Run
`python3 <scripts>/convert-design-checkpoints.py` in a registered lead or solo
session.

1. **Inventory.** `convert-design-checkpoints.py inventory --mapping <file>`
   (the file goes in `agents scratch dir --shared board-migrate`).
   Output: the rows; the draft mapping path.
2. **Approve.** Show the user the rows, the `manual:` lines, each `ends:` line (a hold
   from before the switch, which apply ends: its holder cannot unclaim before
   the marker) and each `hold`; the user approves the mapping and any live review exits. A scratch
   reference or a missing provenance line alone approves no text: bring each
   to the user. The user sets `approved_by` in the mapping and removes or
   edits rows.
   Output: the user's approval, quoted.
3. **Resolve holds.** Per `reason:` line: the user ends an open review and
   their edits are recorded, and a dirty worktree's edits are recorded or
   dropped; then rerun step 1 and
   have the user re-approve the changed rows. Block work behind missing bodies on a
   question to the user.
   Output: each hold resolved, or its question.
4. **Convert.** `convert-design-checkpoints.py apply <mapping>` (dry run), then
   with `--apply`. After an interruption, rerun it; on a divergence, return
   the record to step 1.
   Output: the apply log.
5. **Manual steps.** Do each `manual:` line of the inventory, and each
   `edge:` line naming a held waiter.
   Output: each step done, or who it waits on.
6. **Verify.** Run `convert-design-checkpoints.py verify` until it reports
   the conversion complete.
   Output: the verify result.

## Scratch

Save each script's output as a log in `agents scratch dir`.

1. **Records.** Ask the user to pause every session of the repository.
   `python3 <scripts>/move-scratch-records.py`; show the user its dry run,
   then rerun with `--apply` (the records log). Show the user each skipped
   record that differs from the file at its target.
   Output: moved and skipped counts.
2. **Migrate.** `agents scratch migrate` (the migrate log); resolve
   each skipped or broken-link line: loose files go to `shared/loose`; a name
   clash goes to `shared/<name>-<folder that held the .scratch>` (`base/.scratch/orm`
   becomes `shared/orm-base`); anything else goes to the user. Show the user
   what it trashed and restore what they name (move a restored folder a live
   item cites into `items/<id>` only if they ask).
   Output: moved, skipped and trashed counts.
3. **Paths.** `python3 <scripts>/rewrite-scratch-paths.py --moves <records
   log> --moves <migrate log>`; show the user its dry run with the `missing`
   and `unmapped` lines, restore or decide each before rerunning with
   `--apply`; rewrite each `ambiguous` path by hand to the one its item means.
   Tell the user sessions may resume.
   Output: rewritten item and memory counts, the paths rewritten by hand.

## Tool facts (bd 1.3.4)

- Undo a Model run on an unshared board: `agents board bd --raw --yes sql
  "call dolt_reset('--hard','<restore point>')"`, then rerun from Triage. If
  the Dolt store itself fails, import the baseline into a fresh board.
- Comments are permanent. Read them as JSON with
  `agents board show <id> --json --field comments`.
- Merge duplicates after import as [Work items](../shared/board-core.md#work-items) says for redundant items.
- `agents board bd --raw --yes import --dry-run <file>` first; it must report every issue as new,
  otherwise choose other ids. On retry, import only missing entries.
- Import skips a dependency whose target is missing and still succeeds:
  resolve every `Skipped dependency` it reports.
- Import file uses the `agents board bd export` schema (`agents board bd import --help`); an
  omitted `priority` means P0; labels are not inherited from parents; set
  `external_ref` to the old id and `source_system` to the source file; add
  `parent-child` dependencies explicitly.
- Temporary environment facts import as memory rows
  `{"_type":"memory","key":…,"value":…}`.

