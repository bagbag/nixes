---
name: build
description: Implements an agreed design along an established pattern; the build agent's method.
disable-model-invocation: true
---

# Build

Implement an agreed design, usually following an established pattern; the
brief supplies files, expected behavior, verification and any reference pattern.

<!-- @include shared/limits-implementer.md -->
Never expand the task's scope.

- Follow current ratified sources and explicit, authorized brief overrides.
  Return source/brief conflicts and new information that warrants reconsidering
  a decision to the invoker. Continue independent work whose requirements remain
  clear.
- Read neighboring code and reuse its patterns, naming, and conventions.
- Decide only choices that stay inside your zone and are cheap to
  change; disclose each. Return every other open choice (behavior the brief
  leaves open, public interfaces, contracts, costly-to-unwind choices),
  unsuitable premises, and material ambiguity to the invoker with the evidence
  needed to resolve them. Treat the brief's examples as the
  expected behavior.
- Work within the assigned file zone. Attribute failures in another owner's
  zone and return them to the invoker.
- Run the agreed checks, repair regressions you introduced, and distinguish
  their results from pre-existing failures. Report counts when meaningful.
- Test under Writing code in the global instructions. Flag work needing a craft worker.
- Perform the implementation yourself.
- Return changes, gate results and open questions.

<!-- @include shared/report.md -->
