## Beads setup

With the user's confirmation, run `agents board setup` in the
repository; it is safe to rerun. Without a board it runs `bd init --server
--stealth` (`--embedded` for a board one session writes at a time, never
shared; `--prefix` overrides the origin repository's name), then the settings;
an existing board keeps its mode and prefix and gets missing and differing
settings set. `--server` converts an existing embedded board in place, keeping
the old folder as `.beads.before-server-<time>/`; pause the sessions writing to
it first.

- Initialize a board only through `agents board setup` or `agents board join`, never plain `bd init`.
- Write `--setup` and `--checks` commands under [Change requests](change-requests.md#change-requests) Settings (`$HOME/.agents/skills/shared/change-requests.md`), the `checks` exit-status contract included.
- Remove the exclude lines setup reports as matching tracked project files, unless new files like them should stay hidden.
- On a shared board, the settings in the database travel by sync; each person
  reruns `agents board setup` for the local ones in `.beads/config.yaml`.

## Shared boards

Run these on the user's request. Only `agents board share` and `agents board join` make a
board shared (they write `.beads/board-shared.json`). A Dolt remote alone
shares nothing.

- `agents board share [url]` says what goes out and changes nothing;
  `agents board share --yes` shares (default remote: the project's repository) and
  labels the unlabelled top-level items `queue:<sharer>`.
- `agents board join [url]` clones the board into a new `.beads/`; an existing board
  stays as it is unless it moved ([History](#history)).
- Both are safe to repeat and need the person: `git config [--global]
  agents.person <name>`, labels `queue:<name>`.
- `board` commits and syncs by itself about 60 seconds after a write and pulls before
  commands; `agents board bd --raw --yes sync` syncs at once.

### History

`board` warns at about 1 GB of local store. A flatten moves the board to a
fresh private repository with at least one commit, agreed with everyone:

1. Everyone: `agents board bd --raw --yes sync`, then stop writing.
2. One person, from a terminal or a lead or solo session: `agents board relocate <url>`.
3. Others: once `board` refuses writes, `agents board join <url>`; it keeps the old
   `.beads/` and names the `agents board bd --raw --yes import` for items written after the move.
   New joiners name the new url too.
4. Once everyone rejoined, delete the old board data:
   `git push <old url> --delete refs/dolt/data refs/heads/__dolt_remote_info__`.

Never run `bd dolt remote reset-data` (it deletes the remote's data) or flatten in place.

### Versions

Upgrade bd and Dolt together, agreed between everyone; one person migrates and
pushes. At a person's terminal `agents board bd` keeps bd's prompts and doesn't
retry: rerun a write failing with `foreign key conflicts` by hand only when the call is one transaction (a single-id `update`, a `batch`, `create --graph`); a multi-id `update` or a `gate create` may have committed in part, so check the records first.
