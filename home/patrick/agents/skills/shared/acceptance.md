## Acceptance

Choose each result's acceptance gate by its stakes and the evidence that
settles it.

### Review policy

Use one acceptance gate per coherent target (plus `verify` for claims it leaves
open), sized to stakes; a role protocol may tighten it.

| Claim | Gate |
|---|---|
| Settled by a cheap check | Inline check by the acceptor. |
| Checkable beyond that | `verify`. |
| Consequential code, cross-cutting change, plan, design, contract or challenge | `review`, reproducing decisive checks; add `verify` only for remaining open claims. |
| A `review`'s escalation of a hidden-and-costly path, escalation at the retry limit, or the user's request | `deep-review` of the whole item, the escalated path first. |
| Repair after a return | The reviewer that returned it ([Reviewers](../shared/reviewers.md#reviewers)). |

- A reviewer or depth an item's text names is escalation evidence for this
  table, not the pick.
- Reuse a planned later review of the same target (staged or integration
  review) where it replaces a redundant earlier gate.
- A `review` escalates under review.md
  [Steps](../role/protocols/review.md#steps) step 7; brief the
  `deep-review` with that review's findings and evidence, not its verdict.
- Select and brief reviewers under
  [Reviewers](../shared/reviewers.md#reviewers).
- **Judging findings:** classify each under
  [Concern classes](../shared/decision-protocol.md#concern-classes): an over-built
  change blocks like a current blocker; accepted edges are notes in the verdict.
- **Hidden and costly:** a concrete failure path the review could not settle
  (no test settles it: a race, real production data) through a
  [one-way door](../shared/decision-protocol.md#decision-authority): data
  lost beyond recovery, a leaked secret or access, writes into the wrong
  tenant, money moved or messages sent to outside parties, a one-way
  migration of production data.
- Use agent review by default. As the author of a look-before CR, use
  `agents board handover <cr> "<evidence>" --no-agent-review "<reason>"` only when
  the user can settle the change by looking and it changes no behavior, rule
  or contract.
- A conflict resolution is new authored code: it goes to agent review of its
  delta by default. Only on the user's explicit word may a lead or solo session
  skip it, with `agents board cr refresh <cr> --no-agent-review "<the user's words>"`,
  on a passed look-before CR; it covers that one resolution, and autopilot always
  takes the review. The user's look at Accept is judgment, not an agent review.

### Evidence and gates

- Accept author gate results with recorded command and output. Reproduce the
  decisive check as a non-author for missing or contradictory output,
  surprising or disputed claims, security, data-integrity or persistence
  changes, or an escalated item.
- Let gates fail; fix causes, not results.
- For test gates, confirm the required cases executed and record passed, failed
  and skipped counts alongside the exit code. Skipped or setup-blocked
  cases do not satisfy a required gate.
- Put each gate's command and outcome in the hand-over (on a board, its one
  comment: [Hand-over and acceptance](../shared/board-core.md#hand-over-and-acceptance));
  rerun decisive checks after relevant changes and state the final results in
  the closing verdict. Authors run implementation gates; the planning session
  runs an outcome's acceptance at its close.
- Scope evidence to the change's own effects and their consumers; attribute
  failures outside it to their cause instead of fixing them.
- Without a board, scope the hand-back run to the change: targeted for
  isolated changes; whole-repository for cross-cutting ones, at agreed
  milestones and at final acceptance. With a red baseline, target the touched
  surfaces the broken gate would cover.
- Run each gate once per tree, at hand-over; on a board, the handover's stored
  check is that run. While implementing, run only a new test's first run where
  the Tests rule in AGENTS.md asks for it, the targeted tests for what the
  change touched once before hand-over, and checks before an irreversible
  write; after a failed check, run the failing tests, then hand over again.
  Read the stored result instead of rerunning a pass on the same tree and
  base; reproduce a decisive check only under the first bullet.
- A whole-project check in an item's criteria, failing for others' reasons,
  means no new errors from the item's change: compare the errors before and
  after, tracing new ones to their files; an item with no
  earlier run checks its touched and consuming files. Record that comparison;
  leave the criteria as written. Gate items keep the full check; once it passes,
  the criterion binds as written. An item whose own tests cannot run stays open.
- Proof is the command and its output; leave out hash pins and byte copies. A
  tiny edit gets one check.
