## Board coordination (beads)

Deciding and planning sessions: topics, change requests in the queue,
milestones, recorded rulings and deferrals. The board model is
[Board core](../shared/board-core.md)
(`$HOME/.agents/skills/shared/board-core.md`).

### Topics

- A topic is a label (`topic:<topic-slug>`); there is no epic type. A
  [change request](../shared/change-requests.md#change-requests) carries its
  topic label and its work items sit under it; loose change requests carry
  none. `agents board create --graph` copies no labels from the parent: give
  each node its `topic:` label.
- A topic carries no rules, holds, status, item lists or history; history goes
  to comments, rules to their owners. An outcome that needs the user's
  judgment is a milestone whose acceptance names the user.

### Milestones

- Track each release checkpoint as one `milestone` item (made by a one-node
  `agents board create --graph` plan of type milestone). Its
  acceptance names the checkpoint's evidence and the user; the goal owner
  states which work belongs to it.
- Add members with `agents board move <change request> --to <milestone>`: a
  change request is part of a milestone, which waits on nothing. Everything a
  member waits on belongs to the milestone too. Make the last release step a
  member as well.
- When release checks must run on the finished scope, members go into a
  `<release> scope` milestone, and the first checks wait on it.
- A member change request brings its items; file work that ships later under
  another milestone.
- Membership orders work and never cuts it: `agents board next` ranks by it.
- Place each new item: a member when the goal owner's criterion covers it.
  Move a change request in with `agents board move <change request> --to <milestone>`, out with `agents board move <change request> --out`.
- When the milestone turns ready, a deciding session walks the user through
  it, closes it on acceptance and reconciles the goal owner under
  project-memory.

### Change-request queue

- **Accept queue:** `passed` CRs of `look` `before`, bases before the CRs stacked on
  them (stacks: [Change requests](../shared/change-requests.md#change-requests)).
- **Refresh work:** the first CR of the accept queue that lands, waits on no other CR and whose check is not
  `current` is claimable by `review` pulls as
  kind `refresh`; that CR only. Protocol: review.md
  [Refresh](../role/protocols/review.md#refresh).

### Rulings

- At decision time, write the record with `agents board ruling record <id> --body-file <file|->`:
  it replaces the packet and sets status `decided`. Record an autopilot ruling
  or a [choice record](board-core.md#questions-and-rulings) on an existing
  question with `--unratified`: in force at once, awaiting the user's
  `agents board ratify`. Write a new choice in one call:
  `agents board choose <cr> "<title>" --body-file <file|->` (the record sections plus `Reversal`).
- `--replaces` and `--answers` name exactly the rulings it replaces and the
  questions it answers (their semantics print from `ruling record --help`); a
  record has one live replacer, so revise that one instead of adding a second.
  `ruling record --unratified` and `ruling release` are refused while the
  ruling waits on an open record not in force: answer that premise first.
  After a stop, rerun `ruling record`, and `ruling release` until its
  `--dry-run` lists nothing left: a ruling in force whose release is not done
  is not planned.
  `agents board ruling supersede <old> --with <new>` is for hand repairs only.
- The file holds these `##` sections: `Question`, `Alternatives Considered`, `Decision`, `Rationale` (with
  provenance: user or the ruling session's role, and date) and `Rule owner`;
  `--unratified` also requires `Reversal`.
- Record each ruling you make as "ruling — rejected: <alternative>, fails
  <cleanliness test, principle or correctness property>". For a consequential
  ruling without a question, create and answer one at once.
- Open a revision with
  `agents board ruling revise <old> --title "<question>" --body-file <packet> --holds <ids>|none`; the old ruling may be released or closed after planning. A one-rule
  change restates the ruling in a new record that replaces it whole.
  `agents board ruling release` supersedes a released old record. A revision
  question blocks only the work items whose part it would change.
- Owner text contradicting a newer released ruling is a missed owner write:
  the ruling binds; fix the owner.
- Write each rule into its owner under project-memory
  [Durable owners](../shared/project-memory.md#durable-owners)
  (`$HOME/.agents/skills/shared/project-memory.md`).

### Deferrals and environment facts

| Item | Lifecycle |
|---|---|
| Deferral | `agents board defer <id> --reason "<why>"`: someday, off the queue, blocked by nothing; `--until <day>` only shows it as due then. For CRs, tasks and questions (an item: move it into its own CR first). A condition on a record or event is a wait ([Dependencies](board-core.md#dependencies)); nothing waits on a deferred record. Only the deferrer's side undefers (`agents board undefer`): a session's deferral, that session or a deciding session; the user's, a lead or solo session for them. Deferred records are the backlog. |
| Environment fact | `agents board bd --raw --yes remember --key <key>` (no board command) for temporary repository-wide facts needed by every current session, a user's broad stop (area, paths, kind of action) included with its words and date; state a removal condition; remove with `agents board bd --raw --yes forget`. |
