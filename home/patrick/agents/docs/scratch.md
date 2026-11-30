# Scratch

Reference for `bin/scratch`; the README links here.

`bin/scratch` (installed privately in `~/.agents/bin`, run as `agents scratch`) owns working files outside the
repositories. Tests: `bin/test-scratch.py`.

## Layout

- Root: `${XDG_STATE_HOME:-~/.local/state}/agents/scratch/<repo>/`, with `<repo>` the resolved repository path
  (`--git-common-dir`, so worktrees share it) with `/` as `-`, a `.repo` file naming that path and a `-2` suffix on a
  clash.
- Owners sit in the path: `sessions/<actor>/`, `items/<board id>/`, `shared/<name>/`.
- The write grants for the scratch root (Codex `writable_roots`, Claude `Edit` rules): README, Sharing the setup.

## Verbs

- `dir [--for <id> | --shared <name>]` prints and creates a folder; outside a session `--for` or `--shared` is required;
  `--for` needs a board and a known id.
- `trash` moves a path inside this repository's folder to `.trash/<repo>/<name>/` (`-2`, `-3` on a clash; leading dots
  dropped from the name; the trash time is stored in the entry); root and repo folders are refused, links move as links.
- `restore [<name> | <path>]` lists the trash without an argument; a path is where the entry was trashed from (`~`,
  absolute or relative), and the newest entry of that path wins, which it says.
- `list [--all] [--json]`: `--all` flags gone repositories for removal by hand.
- `status [--line]`: `--line` says what the trash holds, e.g.
  `scratch: 3 trashed (1.0 GB), the first is deleted within 7 days (scratch restore)`, empty when nothing. The console
  shows this text, nothing more.
- `sweep` runs the expiry scan now, in the foreground, over every repository, and prints one line per trashed entry
  (repo folder, path, size, idle days).
- `migrate` moves the entries of every `.scratch` folder at any depth in the main tree and each worktree (except inside
  node_modules and .git) once, then runs the expiry scan, listing what it trashed. board-migrate Scratch moves the
  decision records out before it and rewrites the old paths on the board after it, with the scripts in
  `skills/board-migrate/scripts/`.

## Expiry

- A background scan, hourly for the whole scratch root (marker `.cache/.scanned.json`), starts from `dir` and `status`.
  It goes over every repository folder under that repository's lock folder, skipping a locked one, with an atomic
  per-repository cache.
- It trashes every ready entry in every repository, restorable from inside its own repository:
  - a top-level entry of a session folder, or a whole shared folder, unchanged for 14 days whoever owns it (change =
    the newest mtime or ctime of anything in it, so `cp -a`, `tar x`, `rsync -a` and `restore` count as fresh; no
    session-registry read);
  - a top-level entry of an item folder unchanged for 14 days once its item is closed or unknown to the board: an
    item's folder lives while the item is open.
- The board is read only for an idle item entry, once per item, in the repository the folder belongs to; an
  unreachable board, a failing command or a gone repository keeps the entry, and a repository without `.beads`
  expires by time alone.
- An owner folder left empty and unchanged for 14 days is removed, by time alone.
- Trash entries are deleted after 7 days, counted from the time stored in the entry (its wrapper's mtime if that is
  unreadable).
