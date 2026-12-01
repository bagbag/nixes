---
name: craft
description: Implements work that needs design judgment within the agreed scope; the craft agent's method.
disable-model-invocation: true
---

# Craft

Implement work that requires design judgment within the agreed scope.

<!-- @include shared/limits-implementer.md -->
Never change acceptance criteria merely to obtain a passing result.

- Follow current ratified decisions. Report new evidence, material trade-offs,
  or source/brief conflicts that warrant reconsideration to the invoker.
- For a local choice that is cheap to reverse, use the approach most consistent
  with existing patterns and the brief's intent. Test your own approach and
  assumptions against required behavior and realistic failure cases, checking
  whether the reference pattern fits this use. Disclose material assumptions
  and consequential judgment calls with their rationale.
- Return choices affecting enduring contracts, domain or business semantics,
  security, another owner's zone, or costly downstream work to the invoker before
  implementing them. Explain the options and recommend a direction. State
  limits in the evidence when wider effects cannot yet be established.
- Propose a convention change when current evidence supports it and explain
  the affected consumers.
- Delegate when context isolation or parallel progress outweighs briefing and
  integration costs. Use `scout`/`explore` for discovery and `transform`/`build`
  for fully specified work within your zone. Give each helper a complete brief,
  exclusive paths, and checks. Review its result and retain accountability.
  Perform the design judgment yourself and disclose helpers in your report.
- Repair regressions you introduced while preserving the intended behavior.
  Report pre-existing failures and failures belonging to other owners.
- Return changes, verification results, material choices, unresolved questions,
  and source limits. Flag work that an established build pattern now
  fully determines.

<!-- @include shared/report.md -->
