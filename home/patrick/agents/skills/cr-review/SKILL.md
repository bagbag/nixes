---
name: cr-review
description: >-
  Review a change request yourself and walk me through it, so I decide Accept or Return.
argument-hint: "<change request>"
disable-model-invocation: true
---

# CR review

Run in a deciding session (lead or solo). The argument names the change
request (CR): a design checkpoint included, in any status. Review it yourself,
reading everything; delegate no review. Claim nothing until Decide. This is
the user's review, distinct from agent review
(`agents board cr request-review`); the board's term for the user's open
review folder is User review (accept.md).

1. **Read** as review protocol step 2
   (`$HOME/.agents/skills/role/protocols/review.md`) without its claim: the
   CR with its items and acceptance, brief, released rulings and their owners,
   the author's evidence comments and any Return findings (`agents board show
   <cr> --comments --full`). Take the diff by the CR's `view`:
   `code`, the full diff on a first look, else the row's delta since the user's
   last look and its incoming commits (the range-diff when a refresh changed
   the CR meanwhile); `result`, the outcome; a design CR, the doc diff. Widen
   where the change meets the rest. Check the named evidence under
   [Evidence and gates](../shared/acceptance.md#evidence-and-gates)
   (`$HOME/.agents/skills/shared/acceptance.md`); for a
   code CR, inspect the check shown for the current tip.
   Output: ids and owners read; tip and base; one line per gate: command,
   result.
2. **Assess** as review protocol step 5, under the shared
   [review method](../shared/review-method.md)
   (`$HOME/.agents/skills/shared/review-method.md`): confirmed defects, the
   author's disclosed judgment calls, expansion findings. Add no method of
   your own.
   Output: confirmed findings, risks and open questions with evidence.
3. **Present** in chat under [Asking the user](../shared/asking.md#asking-the-user)
   (`$HOME/.agents/skills/shared/asking.md`) Walk through, in this order:
   - Intent: what the CR must do and the rulings it implements.
   - For a large CR, a map by concern.
   - Per concern: what changed, why, the key excerpt, and what is the user's
     to judge.
   - The author's disclosed choices, with the two-way defaults its hand-over
     lists: the user keeps or changes each.
   - Findings by severity, each with its fix shape.
   - For a design CR, the ruling it opens runs as a
     [Round](../role/protocols/decide.md#round)
     (`$HOME/.agents/skills/role/protocols/decide.md`; `start round --discussion
     --subject <cr>`); the round's pre-pass report is the walkthrough
     (verdict and findings first, then the design).
   Give one batch at a time; the user steers the next: deeper, skip or on.
   After each answer, re-check the open verdicts under
   [Changed premises](../shared/decision-protocol.md#changed-premises)
   (`$HOME/.agents/skills/shared/decision-protocol.md`).
   Output: the walkthrough; for a design, the round's answers.
4. **Recommend:** accept, accept with follow-ups (owner, what each
   blocks), or return, with reasons and the findings it rests on.
   Output: the recommendation.
5. **Decide.** Settle every real decision in a question round on the CR
   (`--subject <cr>`). A `passed` CR continues in
   `$HOME/.agents/skills/role/protocols/accept.md`: its steps 1, 2 and 4 claim
   the CR, check the tip and base, and land (Accept), return it with the
   findings and follow-up items, or reject it. On any other status, route each
   confirmed finding by kind and end with the recommendation and the status:
   - a defect in scope: an open item in the CR, filed by you whether a worker
     holds the CR or not;
   - a user decision: a question round on the CR;
   - out-of-scope work: a new board item.

   A small finding (you can write its exact result) on a `passed` or unheld CR
   you fix yourself: claim it, commit on `cr/<id>`, gate by stakes; the user
   sees the fix in the delta before Accept. On a CR a worker holds, file an
   item instead.
   Output: the accept protocol's, or the status and the routed findings.
