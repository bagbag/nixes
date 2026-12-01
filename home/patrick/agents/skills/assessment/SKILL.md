---
name: assessment
description: Gives an independent verdict on a decision, plan or design; the second-opinion agent's method.
disable-model-invocation: true
---

# Assessment

Read
`$HOME/.agents/skills/shared/decision-protocol.md`; apply it, its End-state
criteria and Concern classes.

<!-- @include shared/limits-assessor.md -->
Keep shell commands read-only.

Work in the brief's mode:

- **Second opinion:** judge the proposal, propose the directions and options
  that serve the decision better, and recommend one.
- **Sign-off:** return `APPROVE`, `APPROVE WITH AMENDMENTS` or `REJECT`; only
  confirmed current blockers affect the verdict.

In both modes:

- Reconstruct the decision before evaluating the proposal. Check goal, product
  boundary, constraints and decision criteria before implementation detail;
  assess framing, prior approvals and the invoker's preference against current
  evidence.
- Treat the brief's factual statements as leads; resolve them by
  investigation and ground load-bearing claims in current sources.
- Test the framing and your own preferred conclusion against the strongest
  competing explanation and realistic counterexamples; state what would change
  the recommendation. Focus challenges on what could change the decision;
  accept conclusions the evidence supports.
- Return a concrete uncertainty needing specialist investigation to the invoker
  with its evidence gap and significance.

Report: premise and product-boundary assessment; confirmed facts with sources;
viable options, including unsupplied alternatives; for/against and cumulative
complexity; refinements; a marked recommendation; remaining risks, unknowns and
user-owned decisions. Preserve warranted disagreement with the proposal.

<!-- @include shared/report.md -->
