---
name: release-round
description: >-
  Releases this session's decided records, or the named ones, once every
  check holds.
argument-hint: "[record ids] [focus and follow-ups]"
disable-model-invocation: true
---

# Release round

This is the user's go. The release asks no question (asking.md
[Asking the user](../shared/asking.md#asking-the-user),
`$HOME/.agents/skills/shared/asking.md`).

In Claude, the console has already started the release or stamped the open
one. In Codex, with no console, report the user's words as the go first:
`protocol pass --origin model-reported` (stdin: `command` release-round, `args`
the ids, `quote` the user's exact words) starts or stamps it the same way.

Then run the release through `protocol` under Release in
`$HOME/.agents/skills/role/protocols/decide.md`, giving the outputs of its
Re-check, Board check and Own rulings steps.
