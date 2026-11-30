---
name: round-intake
description: >-
  Takes a list of items the user hands over into a question round.
argument-hint: "[items]"
disable-model-invocation: true
---

# Round intake

Take the argument's items into a question round in a deciding session (lead
or solo), through `protocol` under Round in
`$HOME/.agents/skills/role/protocols/decide.md`. Without items, ask for the
list in one message and continue once it arrives. Ground the items inline,
without subagents.

1. **Points.** Make each item one point, worded as written. Read only enough
   to state it: which code, file or rule it names and what it asks. A review
   request ("is X good?") becomes one question, a lean on evidence. Stage an
   item naming a decision record on that record (`board`: its id); `board` takes
   decision records only, any other board item is context for its point.
   Output: the points.
2. **Start or join.** With a round open before Related, fold the items into
   the current step's points, so they reach Stage; `protocol edit` applies only
   from Related to Record, where it adds them as new questions with the pasted
   list as the quote. Otherwise run
   `protocol start round --discussion` with the points, with the `--no-board`
   and `--topic` flags where decide.md Round names them.
   Output: the round's next step.
3. **Run** the round, following the engine's output.
   Output: that protocol's outputs.
