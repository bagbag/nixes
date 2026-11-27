# Accept protocol

Entry: [decide.md](decide.md#accept) Accept. Read `$HOME/.agents/skills/shared/change-requests.md` for Git authorization and the CR model.

1. **Claim** a CR or milestone: `agents board claim <id>`.
   Output: `claimed <cr> (look <look>, view <view>); author
   <actor>` or `claimed <id> (milestone)`.
2. **Evidence.** Read `$HOME/.agents/skills/shared/acceptance.md`; check the
   named evidence under its
   [Evidence and gates](../../shared/acceptance.md#evidence-and-gates). For a
   code CR, inspect the check shown for the current tip. A conflict on the
   user's edit commit follows change-requests.md Rebase.
   Note the tip and base the walkthrough starts on.
   Output: one line per gate: command, result; check state and tip.
3. **Walk through** with the user under
   [Asking the user](../../shared/asking.md#asking-the-user), by the CR's
   `view`: `code`, the row's delta since the user's last look and its incoming
   commits. For `result`, show the outcome. A design CR: walk the doc diff, and for a ruling
   it opens, a [Round](decide.md#round) (`start round --discussion --subject <cr>`);
   its pre-pass report is the walkthrough (verdict and findings first, then the
   design). If the refresh changed
   the CR meanwhile, show the range-diff before continuing. Open with the
   defaults its hand-over lists; the user keeps or changes each. After each
   answer, re-check the walkthrough's open verdicts under
   [Changed premises](../../shared/decision-protocol.md#changed-premises).
   Output: the walkthrough; for a design, the round's answers.
4. **Land or return.**
   - **Accept:** `agents board cr land <cr> --tip <tip> --base <base>` with the pair
     shown at Accept.
     **Accept with edits** (the user's commits since Open or uncommitted
     changes in the review folder; the prompt names the `agents board cr edits`
     line): run that line and read the edits like a reviewer. On a likely
     mistake (a missed rename, a broken reference) stop and ask the user before
     landing; never change the edits. Pick the gate by stakes: none for docs
     (`--no-gate`), a targeted command (`--gate`), or the project's checks
     (`--checks`). Commit with that line plus `--commit -m "<msg>" <gate>`, then
     show the newly checked pair and any delta before running Accept. If the
     gate fails, tell the user what `board` printed.
   - **Review:** the user's Review action (or
     `agents board cr request-review <cr> ["<reason>"]`) sends the change since the last
     review to agent review.
   - **Design CR:** name the outcome the round's answers entail for one
     confirmation: the design stands (Accept above), or
     `agents board return <cr> "<records>"`.
   - **Changes wanted:** talk the root fix through with the user, then
     `agents board return <cr> "<findings>"`; add follow-up items to the CR.
     **Return with edits:** `agents board cr edits <cr> --tip <tip> --commit -m
     "<msg>" --no-gate "returned"`. Claim it again if it went to agent review,
     then run `agents board return <cr> "<findings>"`.
   - **Rejected:** `agents board cr reject <cr> "<reason>"`; delete branch `cr/<id>` and its worktree only on the user's
     confirmation (they hold the only copy).
   - **Milestone:** close on the user's acceptance
     (`agents board close <id> --reason "<verdict>"`). Otherwise add the
     findings as members (new CRs moved into it) and unclaim it
     (`agents board unclaim <id>`).
   When the item received a ruling, check that the rule sits in its owner and
   every conflict became a question.
   Output: `landed <cr>`, `returned <cr>`,
   `rejected <cr>`, `closed <id>` or `findings <ids>`.

**Stop:** the user rejects the CR or result: return it (each finding becomes an
item of it), reject it, or add the findings to the milestone. A required gate cannot
run: return it naming the unestablished claim. If the base moves after
the look, show the new Accept row to the user. For a failed check or conflict,
report the refusal and follow Rebase.

**Exit:** the CR is landed, returned or rejected, or the milestone is closed or has new
members.

## User review

The user reviews a CR in its own worktree on its own branch.
`agents board review open <cr>` opens it at the recorded tip. The user's edits are their
commits after the opened tip plus uncommitted changes (tracked files, and new files that are not ignored; a tracked file stays recorded though an ignore pattern matches it). Opening a review already open changes nothing it holds, uncommitted changes included. `cr edits --commit` records the files on disk: a staged version that differs is not what is recorded, and a force-added ignored file is not included. Before Accept or
Return, use `agents board cr edits` to commit the uncommitted changes as the user's
and record all of their edits. `agents board show <cr>` names whether it is open for review
and whether the user edited it.

## Commands

| Command | Effect |
|---|---|
| `agents board cr edits <cr> --tip <sha> [--commit …]` | Prints, or with `--commit` commits and records as the user's, the user's edits in the CR's review; flags and gates: `agents board cr edits --help`. A failing gate keeps the commit and the CR waits for the user. |
