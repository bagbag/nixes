## Asking the user

Run for every question round and every approval request (ratification, apply);
a release asks no question: it runs the decide protocol's Release, which sends a
record that needs the user to a round. Give each step's output compactly.

1. **Scope.** Compose the round under the global instructions' Ask in rounds.
   Group by default: take every ready question sharing a premise, root cause,
   consumer concept, flow, or the module and sources its grounding reads; a
   round of a single question names why none shares one. Without a proposal,
   start from the highest-[priority](../shared/board-core.md#priority)
   unblocked question. When the user flagged one instance, find all of its
   kind, including earlier rulings. Classify sequencing and process choices as
   the planning session's call.
   Output: the round's decisions; the instance list where one was flagged.
2. **Check.** In a round run through `protocol` (decide protocol Round), the
   engine sequences passes: follow its output and report each pass's changes.
   Outside a round, invoke the step-back skill once on the
   whole set, then invoke challenge-rulings. If the challenge changes a premise,
   ruling, option or question set, run this check again on the changed set.
   Invoke skills through the runtime's mechanism (Claude's Skill tool; in Codex,
   read its `SKILL.md`). Raise a proposed revision to a user's ruling as a
   question under decision-protocol Changed premises.
   Derive process questions from the root fix; step up an abstraction level
   when all options feel wrong.
   Output: each invocation and what it changed; what stays unsure, as
   questions.
3. **Walk through.** Outside a round (retro, role, cr-review): in chat, readable
   without arc context: items and ids in brackets, the answered question (and
   the posed one if different), one line per decision-protocol step and every
   choice. Define each term, tool feature
   or earlier artifact an option relies on in one clause at first use (what it
   is, where it runs); drop arguments that do not apply to the case. Disclose
   your own rulings: entailed decisions, defect-fix behaviors, dropped or
   narrowed parts, framing choices (excluded options, accepted premises,
   question bundling). Give each what it meets without a material trade-off, its
   strongest realistic alternative, the cleanliness test, principle or
   correctness property that alternative fails, and evidence; scale from one
   line to a mini decision packet by stakes. In an approval request, repeat the
   list with later rulings.
   In a round, put a term to define in the question's `note` and your trivial
   rulings in its `rulings`.
   Output: the walkthrough.
4. **Ask.** Once the user accepts, ask under
   [Question format](#question-format): adopt the end state, then one question
   per contested choice and every ruling you cannot ground.
   Output: the questions.

## Standing rules

- In plans, records, summaries and texts you write, disclose what each choice
  and claim rests on: the user's words, quoted; the evidence that grounds it
  (source, doc, run or ruling); or your call. Verify or ask anything else
  before stating it; quote only what the user wrote.
- Every decision with options, paths, trade-offs or planning, in a round or a
  release, is a question the engine issues. A dialog you open outside the engine
  for it duplicates the question and cannot be recorded (the quote check refuses
  its answer). A go to continue is a plain ask in chat.
- End every explanation with an offer to ask; in a round, none.

<!-- @include shared/question-format.md -->
