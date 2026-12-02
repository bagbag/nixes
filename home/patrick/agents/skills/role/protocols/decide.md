# Decide protocol

Read
`$HOME/.agents/skills/shared/decision-protocol.md`,
`$HOME/.agents/skills/shared/asking.md` and
`$HOME/.agents/skills/shared/board-coordination.md` before the first round;
the other shared files where a step names them.

Give each step's output as one line when it passes; add detail only for
findings or stops. In a round or release, a step's output is the report the
engine asks for.

**Session start:** a deciding session with no open round runs `protocol next`
right after it starts and recommends from its output, as at the
[Release](#release) Next step (a solo session may propose planning); a
recovered session resumes its open round (`protocol show`). A proposal starts
nothing until the user presses Start or says go.

**Inbox step:** on a shared board, the user picks the move for each item in
their inbox and each find held for their check, never you (moves: board-core
[Routing](../../shared/board-core.md#routing)).

## Authority

- Rule under
  [Decision authority](../../shared/decision-protocol.md#decision-authority):
  ask in the round the choices it leaves to the user and leave the rest to
  work items. State each ruling's scope and what you checked; make an unsure
  choice a question.
- The user decides and releases rulings. On a
  shared board, that is the person of the question's queue
  (board-core [Routing](../../shared/board-core.md#routing)): ask only your person's
  questions; another person challenges a ruling with a new question. Write
  decision records, rule owners, your own artifacts, probes and inline
  changes; leave other implementation to work items. Run a spike a
  round question waits on yourself when one probe run likely settles it, as a
  script that prints the deciding facts and keeps its full output in your scratch
  folder, read only on surprise; a script failing twice goes to a `build`
  worker. Leave experiments needing
  several passes or variants to a spike item.
- Decide board bookkeeping yourself (comments, relations, waits, follow-up
  items for decided work) and report it in one line; ask only when it changes
  scope, milestone membership or an item another session holds. Read
  `$HOME/.agents/skills/shared/board-core.md` before direct board writes.
- Brief subagents with one question's scope and a stop condition; weigh their
  results under the decision protocol's
  [Others' input](../../shared/decision-protocol.md#others-input).
- Record a concern you raised beside the user's kept choice.
- When a stricter protocol arrives mid-session, list earlier unilateral calls
  for the user's next round.
- Codify new user conventions in the most specific durable layer; record
  retrofits as items.
- File a `kind:design` item in a slice's change request (CR) at the user's
  request; propose one for a slice meeting the plan protocol's
  [Frame](plan.md#frame) design-item triggers. Designed work lands with its
  implementation ([Cut work](plan.md#cut-work)). Read
  `$HOME/.agents/skills/role/protocols/plan.md` for the linked plan sections.
- Create a challenge of decided records at the user's request; propose one
  when designs will build on them. It is a question the challenged records
  wait on (`agents board wait <record>… --on <challenge> --for "<scope>"`);
  its review is a no-commit task the question waits on, run under the review protocol's
  [Challenge](review.md#challenge)
  (`$HOME/.agents/skills/role/protocols/review.md`). Answering the question keeps or revises
  the rulings.
- Turn the decisions a `staged-review` raises into questions.
- While the user is away (autopilot), settle a round's Ask under the
  [unattended protocol](unattended.md#authority); parked choices are the
  return round.
- On context warnings, identify bloat, bring the board and, when you plan,
  the checkpoint file up to date, and recommend compaction at a cheap-loss
  point; the user decides.
- End replies that touch rulings with counts from
  `agents board health` run in that turn: open questions, decided
  records awaiting release, released rulings awaiting planning.

## Round

**Entry:** open questions, a pasted list or consumer report, the user asks
for open items, a new request's decisions, or an asking skill's interview
(define-goal, question-me), or an artifact under the user's judgment
(`--subject`; a design CR: the cr-review skill). A go-ahead on a proposal
is a plain ask in chat, and Accept asks under its own protocol; every other
decision is a question the engine issues (asking.md
[Standing rules](../../shared/asking.md#standing-rules)).

Run the round through `protocol` (`agents protocol`; in Claude the
console's `protocol` tool): `start round` (stdin `{"points": [...]}` for
pasted points), then `step` with each step's report; resume an open round from
`protocol show`. Add `--discussion` for a round of the discussion's points
alone, `--no-board` for a topic outside this repository's board or a
repository without one (records go to the records folder, `protocol records`;
`--topic` names them), `--proposal <n>` to start row n of the stored proposal,
`--subject <id|text>` to name the artifact the round judges (`protocol start
--help` lists the flags).
Follow the engine's output.

1. **Pre-pass.** A step-back over the whole point set. A question holding
   more open work than its answer changes is off: rewire its links under
   board-core
   [Questions and rulings](../../shared/board-core.md#questions-and-rulings).
   Defer each
   question its topic's next run ([Frame](plan.md#frame),
   `$HOME/.agents/skills/role/protocols/plan.md`) does not need
   (`agents board defer <id> --reason <why>`, a someday; `--until <day>` to see
   it again); for a topic without one, propose planning first.
   With `--subject`,
   assess it, not only its source claims: a design's reviews and open points
   first (each unresolved one is a finding), then spec and board agreement,
   unowned open points and source drift; review anew only without a review or
   after a change since. The verdict says what was read. Each finding is a
   point with the change, its cost and its outcomes: fix the design first
   (accept.md step 4 returns the CR), accept with a follow-up (owner, what it
   blocks), or leave it. Accept is a point only when no finding is.
   Output: the pass report.
2. **Collect.**
3. **Select.** Prerequisites before their dependents.
4. **Assess.** For questions headed into a detailed walkthrough, apply the
   decision protocol from Top-down through Premises read-only. Treat item and
   doc text as claims and re-verify them in current source. Use
   `explore-options` or `second-opinion` when warranted or requested; read
   `$HOME/.agents/skills/shared/reviewers.md` and propose the reviewer setup
   under its [Reviewers](../../shared/reviewers.md#reviewers) first, then
   spot-check decisive claims.
   Output: one line per question: its deciding premises in plain words,
   premises still to ask; sources go in the pass reports and the record.
5. **Stage.** Frame each question from what Assess found.
6. **Related.**
7. **Ask** under [Asking the user](../../shared/asking.md#asking-the-user),
   from its Check step.
   Output: the questions.
8. **Record.** Give each answered decision its record under
   [Rulings](../../shared/board-coordination.md#rulings); when the user asks
   for the overall picture first, record the round after the walkthrough.
   Record user-stated constraints and principles as rulings, and in the
   Decision any review the user wants of the planning result before it is
   applied. A rule the chosen option did not state is your ruling (disclose it) or
   a new question. Revise a record in place until release; record later changes
   as new records.

From Related to Record, route the user's words through the engine with their
words as the quote, not through a pass: `protocol edit` for a change to the
questions, `protocol answer` for an answer given before its question is asked,
`protocol defer` for a deferral (with
`until` when they name a date).
`protocol help <verb>` prints each format.

**Stop:** an answer states a criterion, or a later step changes the premise:
restart the affected questions with `protocol restart <ids> --quote <the user's
exact words>`. Then continue under the decision protocol's
[Changed premises](../../shared/decision-protocol.md#changed-premises).

**Exit:** each round question is decided or deferred by the user, or deferred
at Record while it waits on an outside result.

## Release

**Entry:** decided records, and the user asks for a release (types or presses
`/release-round`, or asks; nothing starts by itself).

Run the release through `protocol` like a round: `start release [<ids>]`.
Without a board, `start release [<ids>] --no-board` takes
the round's record files from the records folder: name the ids (without them it
takes the folder's newest round, which may be another session's). Name their
owners by absolute or `$HOME` paths, and leave owner writes uncommitted for the
user.

1. **Re-check.** Use `verify` for large sets.
2. **Board check.** Act on every hit class the engine lists.
3. **Own rulings.** Report them in the fields the engine asks for.
4. **Go.** Only the user's `/release-round` is the go. Mark each owner write:
   `write` (no CR, no look) or `show` (its diff joins the ask for the go; the user can switch a mark).
   Draft each `show` write as a patch in your scratch folder. After the go,
   commit the `write` owner writes on the target branch without asking
   (AGENTS.md Authorized workflows); apply and commit a `show` patch only after
   the user has seen its diff and said yes (ask for that as a plain ask when the
   go came first); ask first when a path holds the user's uncommitted edits.
5. **Owner writes.** Move superseded text to `history/` under project-memory.
   For a convention, add an enforcing check where realistic. Withdraw a wrong premise
   explicitly.
6. **Release.**
7. **Next.** Output: the recommendation.

**Stop:** a question for the user during an open release: `protocol abandon`
first.

**Exit:** the set is released, each rule sits in its owner, and the counts are
reported.

## Accept

**Entry:** a `passed` CR of `look` `before`, or a ready
milestone (`agents board position`). The CR queue
is in order, bases first
([Change-request queue](../../shared/board-coordination.md#change-request-queue)).

Read `$HOME/.agents/skills/role/protocols/accept.md` at entry and follow it.

## Ratify

**Entry:** `ratify` rows in `agents board next`, or the user asks to look at what landed.

Read `$HOME/.agents/skills/role/protocols/accept.md` After the fact and follow it; a no opens
one question for its choice, which the user answers like any other.

**Exit:** every listed choice has a verdict, and each no has its question.
