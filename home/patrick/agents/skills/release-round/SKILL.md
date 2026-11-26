---
name: release-round
description: >-
  Release the last round's decided records, or the named ones, once every
  check holds.
argument-hint: "[record ids] [focus and follow-ups]"
disable-model-invocation: true
---

# Release round

This is my go. A record that needs me (an own ruling not sure, a clause the
chosen option did not state) leaves the set for a round; the rest releases. The
release asks no question (asking.md
[Standing rules](../shared/asking.md#standing-rules)).

Run the release through `protocol` under Release in
`$HOME/.agents/skills/role/protocols/decide.md`, giving the outputs of its
Re-check, Board check and Own rulings steps. The console has already started
it (on the argument's ids, else every decided record this session holds that
no release dropped) or stamped the open one; without an open release, start it
(`protocol start release [<ids>]`).

In Codex there is no console: report my words as the go with `protocol pass
--origin model-reported` (stdin: `command` release-round, `args` the ids, `quote`
my exact words), then continue.
