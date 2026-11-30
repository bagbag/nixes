---
name: cr-review
description: >-
  Reviews a change request and walks the user through it, so they decide Accept or Return.
argument-hint: "<change request>"
disable-model-invocation: true
---

# CR review

Run in a deciding session (lead or solo). The argument names the change
request (CR), in any status. Review it yourself, reading everything. Claim
nothing until Decide. The board's term for the user's open review folder is
User review (accept.md).

1. **Read** as review protocol step 2
   (`$HOME/.agents/skills/role/protocols/review.md`) without its claim: the
   CR with its fields, links and items (`agents board show <cr> --full`), its
   acceptance, brief, released rulings and their owners, the author's evidence
   comments and any Return findings (`agents board show <cr> --comments
   --full`). Take the diff by the CR's `view`: `code`, the full diff and the
   incoming commits (the row's delta is no walkthrough record), plus the range-diff when
   a refresh changed the CR meanwhile; `result`, the outcome; a design CR, the doc diff. Widen
   where the change meets the rest. Check the named evidence under
   [Evidence and gates](../shared/acceptance.md#evidence-and-gates)
   (`$HOME/.agents/skills/shared/acceptance.md`); for a
   code CR, inspect the check shown for the current tip.
   Output: ids and owners read; tip and base; one line per gate: command,
   result.
2. **Assess** as review protocol step 5, under the shared
   [review method](../shared/review-method.md)
   (`$HOME/.agents/skills/shared/review-method.md`): confirmed defects, the
   author's disclosed judgment calls, expansion findings.
   Output: confirmed findings, risks and open questions with evidence.
3. **Present** in chat under [Asking the user](../shared/asking.md#asking-the-user)
   (`$HOME/.agents/skills/shared/asking.md`) Walk through, in this order:
   - Intent: what the CR must do and the rulings it implements.
   - For a large CR, a map by concern.
   - Per concern: what changed, why, the key excerpt, and what is the user's
     to judge.
   - The author's disclosed choices, with the choice records linked to the CR
     (`agents board show <cr>`): the user ratifies or rejects each.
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
4. **Recommend:** accept, accept with follow-ups (each its own item outside the
   CR: owner, what it blocks), or return, with reasons and the findings it
   rests on.
   Output: the recommendation.
5. **Decide.** Settle every real decision in a question round on the CR
   (`--subject <cr>`). A `passed` CR waiting for Accept continues in
   `$HOME/.agents/skills/role/protocols/accept.md` steps 1, 2 and 4.
   Route each confirmed finding by kind and end with the recommendation and the
   status:
   - a small in-scope finding (you can write its exact result): fix it before
     landing (small-fix route below);
   - a big in-scope finding: Return. On a CR not `passed`, an open item in the
     CR, filed by you whether a worker holds the CR or not; on a closed
     (landed) CR, a new item or CR;
   - a finding the CR need not fix (out of scope, pre-existing, nice-to-have):
     its own item outside the CR (`agents board file` or `task`), never an item
     in the CR;
   - a user decision: a question round on the CR.

   Small-fix route:
   - A `passed` CR at Accept: run `agents board review open <cr>`,
     write the fix in that review folder and show the user the diff. On the
     user's OK record it with `agents board cr edits <cr> --tip <opened tip>
     --commit -m "<msg naming you as writer, user-approved>" <gate>` (gate by
     stakes). The CR stays at Accept, with no agent review.
   - Any other status, an unheld CR with no user review folder open
     (`agents board show <cr>` says): claim it (`agents board claim <cr>`; it
     refuses a blocked, deferred or other-held CR: file an item then), commit on
     `cr/<id>`, gate by stakes, run `agents board cr refresh <cr>` with a gate
     option
     ([Change requests](../shared/change-requests.md#change-requests),
     `$HOME/.agents/skills/shared/change-requests.md`), then release an `open` CR
     with `agents board unclaim <cr> --resume "<next>"`.
   - On a CR a worker holds, or while the review folder is open (not at
     Accept), file an item in the CR instead; an open item blocks `cr land`, so
     the user's Return takes it into the CR.

   Output: the accept protocol's, or the status and the routed findings.
