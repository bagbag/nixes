## Decision protocol

Run before each consequential question, ruling or recommendation. Use one line
per step for a local, reversible choice.

1. **Top-down:** derive intended behavior from the goal and user principles:
   concept, owning module, consumer use.
2. **Bottom-up:** establish current behavior from authoritative sources. Verify
   each premise; use probes or documentation for runtime claims. Probe the
   production path with its real source types, not a stand-in. Show the
   decider only measured figures and verified claims; mark the rest unverified.
3. **Root fix:** identify gaps between intended and current behavior. Resolve
   the question that settles dependent questions; fix the cause of symptoms.
   For each mechanism the framing assumes (conversion, wrapper, listener,
   observer, or a check, approval, grant or stop), ask why it exists and
   whether an upstream owner can produce the right result at its source; a
   mechanism whose need disappears is the root fix. For a proposed guard or
   check, show the concrete failure it catches (code and error) and fix what it
   finds at the cause. A failure an option
   triggers (compiler depth limit, crash, performance cliff) is a clue to a
   defect: name its suspected cause, propose tracking the root-cause search (a
   board item where one exists) and still weigh it against the option.
4. **End state:** derive the end state of the global end-state principle
   (Core principles) as if designed fresh, under the project's quality
   criterion (e.g. consumer DX for a library), independent of effort, churn,
   earlier rulings, docs and their reasoning; list the revisions it implies as
   information, not cost. Show consumer use, size, replacements and breakage.
   Apply the global instructions' six Cleanliness tests and the [End-state
   criteria](#end-state-criteria).
5. **Options:** compare materially different approaches, including alternatives
   outside the posed framing: rank, decisive trade-offs, strongest downside,
   conditions changing the recommendation. Screen each choice in the selected
   option: behavior, failure handling, naming, exposure, scope limits and
   documented non-features. Construct its strongest alternative. Treat any
   realistic, coherent alternative as contested, even when worse or revising
   an earlier ruling or convention; include alternatives from other sources.
   When realistic scenarios favor different options, add "support both" (a
   default plus an opt-in) as an option.
6. **Premises:** list what the recommendation rests on: facts, consumer
   needs, absences (a gap, an unhandled case, a missing rule or owner),
   current contracts and earlier rulings. Give each its evidence: `path:line`,
   probe output, or the contract or ruling re-derived on its merits with its
   current status (superseded, closed, revised by a later ruling). Verify an
   absence by searching its owner docs and, where a board exists,
   `agents board related <terms> --docs <paths>`. Verify each unverified premise now
   or ask it first as its own question. When an earlier ruling, an existing owner or the platform
   already answers a question, present that answer with its re-derivation
   instead of an open question. Turn each released ruling the end state
   revises into a question.
7. **Decide:** apply [Decision authority](#decision-authority). Bring contested
   choices, options and a recommendation to the decider.

### Decision authority

The decider is the user unless the active role protocol or agent definition
names another; either may adapt the handling. Apply the stricter row when
uncertain.

| Choice | Handling |
|---|---|
| Trivial: reversible, consumer-invisible, sets no convention | Decide; mention in one line. |
| Entailed (the only realistic clean option): meets ratified goals, constraints and principles without material residual trade-off; every other realistic option fails a cleanliness test, principle or correctness property (a preference is no failure) | Decide; report with one-line reason. In a round, list it as your disclosed ruling. |
| Two-way door: any other choice a code change alone fixes after the next run | Take the simplest correct option that fails safe and keep going. Record it as a choice record (the option taken, the one not taken, why, how to reverse it): a decision in force at once, linked to the CR it shaped (`agents board choose <cr> "<title>" --body-file <file|->`, board-coordination [Rulings](board-coordination.md#rulings)). The user judges the list later with `agents board ratify <ids> yes|no`; a no closes the choice rejected and opens a question for what replaces it (the recorded reversal first). No separate confirmation question. |
| One-way door (fixing it after the next run takes more than a code change: a migration of real data, changes outside the repository, effects already happened; always security and isolation, money, public contracts, privacy and legal) or scope-changing | Ask the decider; act only on confirmation. |

Reviewer agreement is evidence, not authority; it settles no product, semantic,
risk or scope trade-off.

### End-state criteria

- Apply AGENTS.md's code-level rules (Core principles end state; Writing code
  Ladder and No unrequested structure) to existing and proposed parts. For each
  option, name the consumer or failure each part (log, option, status,
  mechanism) serves, drop parts without one, and roughly estimate its size in
  lines and files.
- Separate required properties from mechanisms; compare mechanisms by those
  properties.
- For coordination, use platform state, lifecycle, failure and retry semantics
  before parallel state. Follow analogous module patterns or state the reason
  for divergence.
- Justify each added durable concept, abstraction, workflow boundary,
  coordination mechanism or acceptance layer by its current or committed
  consumer, the realistic failure or contract instability it prevents, and why
  existing types, transactions, constraints or focused invariants fall short;
  accept cleaner contracts, protected integrity, proven variation or credible
  extensibility as benefits.
- Implement for a current consumer. For a later committed consumer, keep a clean
  additive path and defer, unless deferral would replace a semantic identity or
  boundary required now or leave a plausible integrity failure.
- Check footguns, failure modes, performance, latency and resource
  retention/leaks.
- Keep implicit behavior ("magic") only where it is the realistic default and
  a real DX win; make the rest explicit.
- Reassess existing designs, documents and decisions against the goal. Retain
  supported commitments; name each revision, its evidence and affected finished
  work.

### Concern classes

| Class | Definition | Handling |
|---|---|---|
| Current blocker | Violates committed behavior, an enduring current contract or realistic integrity under supported workloads; a failure path names its trigger and outcome. | Blocks acceptance. |
| Accepted edge | A failure path whose trigger is unrealistic (a microsecond race, a broken setup, contrived input, the user's own concurrent action), or rare with an outcome that fails safe or closed and has a clean manual repair; never data lost beyond recovery, a leak or a trust-boundary breach. | A note in the review or verdict: neither built nor blocking. |
| Deferred committed requirement | Later committed behavior, addable without replacing current architecture. | A deferred item with its revisit condition; keep out of current scope. |
| Speculative concern | No committed consumer or plausible supported-workload failure. | Drop: neither report, build nor ask it. |

A recommendation expanding structure states its cumulative cost, its effect on
the next run and why a smaller coherent option fails. When findings
repeatedly add structure without executable progress, re-derive the premise.

### Recommendation strength

A recommendation is strong only when every criterion holds; name the evidence
for each when asked or recorded:

- **No assumptions** (`noAssumptions`): every premise checked in current
  source, a run or an item; name where.
- **Alternatives fail** (`alternativesFail`): each other realistic option,
  listed or not, fails a named criterion (a cleanliness test, the goal,
  correctness, a consumer need); name the strongest unlisted one and why it
  fails or was added. A simpler option fails realistic integrity or a consumer
  need only on a failure shown by a fact (source, run, count, incident) or a
  consumer case the user or the goal names; on a supposed failure, recommend
  the simpler option or lean on preference.
- **Not a preference** (`notPreference`): the choice does not depend on what
  the user values.
- **Consumer walk** (`consumerWalk`): a realistic consumer walk supports it;
  does not apply to internal choices.
- **Rulings challenged** (`rulingsChallenged`): judged as if no released ruling
  existed. Challenge in `priorRulings` each released ruling it rests on or the
  round's Related step links to it (holds or fails, and why); raise each that
  fails as a revision. Does not apply when none touches it. An answer from the
  open round stays a premise.

Otherwise it is a lean that names its cause: `preference` (what the choice
depends on) or `evidence` (a fact no read or run within reach settles; name
what you read or ran and what it lacked, or why the check is out of reach,
such as the user's environment or data or a costly or irreversible run).
Before a lean goes out, and again on Think more, aim it at strong: redo the
question from scratch, walk a realistic consumer through it, and read, probe
or count what settles the deciding fact. A lean still resting on the user's
values then asks the value question as its text, options unchanged, still
recommending on merits, with `flipsIf` naming what they would have to value to
pick another option. Write the marks as `strong: <option>`,
`lean (unverified: <fact>; <check tried, or why out of reach>): <option>` or
`lean (your call: <what it depends on>): <option>`.

### Others' input

- While deciding, prior rulings, docs and contracts are evidence: they never
  narrow the option set or settle an open question. Released rules bind
  implementation until a new ruling revises them.
- At any step, verify others' proposals, options and verdicts against sources
  and the derived end state; form your own option set, treating their
  constraints and framing as evidence, not premises.
- Assess each hybrid independently for retained benefits and combined costs.
- Treat agreement after shared framing or an amendment you authored as correlated
  evidence. Distinguish facts from preferences; preserve material disagreement
  and return trade-offs with a recommendation.

### Changed premises

- On a changed problem from a later step, answer or new evidence, restart at
  Top-down and record the changed premise and its effect.
