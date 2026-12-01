---
name: step-back
description: >-
  Rethinks the direction from scratch: derives the cleanest end state and
  tests it against the whole design. Use before presenting a plan or design,
  or when the user says "step back".
argument-hint: "[lenses] [focus and follow-ups]"
---

# Step back

Lens names at the start of the argument select lenses (`/step-back root-fix
bloat`); the rest of the argument is the focus. Without lens names, assess all
lenses deeply. A named lens set gets deep treatment; give every other lens
one line. Keep the greenfield stance: prior rulings, contracts and current
usages do not define the end state, though priorities and deferral rules decide
when to do the work. Judge the cleanest end state with DX in mind. Name known
bad practice in the design, recommendation or requested behavior with its
source; push back and recommend the established practice.

## Protocol

Report only step 15. Steps 3–13 are the lenses; each outputs its findings
with their evidence (source, run or item), or `nothing: checked <what>`.
Verify a claim a finding rests on under step 2 before using it.

1. **Frame.** Name the focus, current recommendation, artifact or outcome, and
   the goal one level up.
   Output: the focus and goal being judged.
2. **Premises.** List every fact the recommendation and options rely on:
   current behavior, consumers, constraints, and what other owners already do.
   Confirm or refute each from current source, or from a run wherever one
   settles it, and cite it; ask the user only for facts they alone hold. Rest no
   recommendation on an unverified premise.
   Output: verified and unverified premises with sources.
3. **Goal (`goal`).** Judge against the goal behind the request and the real
   problem behind the ask.
4. **Decisions (`decisions`).** Assess every decision in the discussion together.
5. **Foundations (`foundations`).** Reassess earlier rulings, conventions and
   contracts the design builds on.
6. **Mechanics (`mechanics`).** Trace each part end to end and identify what
   breaks.
7. **Options (`options`).** Find materially different mechanisms, owners, or
   ways to remove the need. Argue each at its strongest and drop it only for a
   stated constraint or sourced fact. Reassess the frame and return proposed
   changes to it.
8. **Consumer (`consumer`).** Walk each realistic consumer through the whole
   flow, noting what each step needs: current callers and, for a library,
   external consumers without in-repo call sites; for an API: set up,
   configure, use, handle failure, test. Judge the options against those walks.
9. **Root fix (`root-fix`).** Trace the cause and recommend its fix, even when
   it lies outside the module or repository.
10. **Gaps (`gaps`).** Find what the next run or a realistic consumer still
    needs; name each later need in the result.
11. **Bloat (`bloat`).** Find over-engineering and unnecessary magic.
12. **Overfit (`overfit`).** Test the design against neighboring cases.
13. **Clean (`clean`).** Apply each of the six cleanliness tests one by one.
14. **Converge.** When a step changes the recommendation, recheck the premises
    and lenses the change touches; stop when they hold. If a recheck returns to
    an earlier recommendation, stop and list the decisive trade-offs.
    Output: what was rechecked or `no change`, or the cycle and its decisive
    trade-offs.
15. **Result.** Output, as the report: the end state as strong or a lean
    under Recommendation strength in
    `$HOME/.agents/skills/shared/decision-protocol.md`, with the evidence for
    each criterion; what changed from the recommendation the run started from;
    the dropped options with why, one line each; the questions on premises you
    could not verify; and the later needs.
