# Claude Code, Codex and agy agent setup

Shared skills, agent roles, hooks and global instructions for Claude Code and Codex (the global
instructions, agent roles and hooks for the Antigravity CLI, `agy`, too), plus the
Claude Code console mod (round and board pane) and the `board` / `protocol` command-line tools.
`VERSION` names this bundle.

## Install or upgrade

    tar -xzf claude-codex-setup-<version>.tar.gz
    cd claude-codex-setup-<version>
    ./install.py --dry-run     # shows what would change
    ./install.py               # add --no-mod to skip the console mod

Requires `python3` 3.11 or newer and `bd` (beads, tested with 1.3.4); `bun` is optional and needed only for `agents console` and `agents send`. Under an older `python3`
(macOS ships 3.9) the installer continues with the newest `python3.N` on `PATH` that starts, else stops. It stops
before changing anything when `bd` is missing, when a target is a symlink, or when a settings file
isn't valid JSON or `config.toml` isn't valid TOML. Then restart Claude Code, Codex and agy. Codex asks you to trust the changed hooks.

Only the `agents` dispatcher needs to be on PATH; it runs the tools from the private `~/.agents/bin`
directory. At a terminal the installer offers to add `~/.agents/commands` to PATH (step 11). Without a
terminal, after a no, for a symlinked startup file or for a shell other than zsh and bash, it prints the
line and the file to add it to. Codex runs commands in a non-interactive login shell, which does not read
`~/.zshrc`; zsh reads `~/.zshenv` in every mode.

The installer:
1. Backs up everything it replaces or removes to `~/.agent-config-backup/<timestamp>/`.
2. Copies the skills, agents, hooks, dispatcher, private tools and console mod. Your own files next to
   them stay untouched. agy reads the skills from `~/.agents/skills` and the agents from
   `~/.gemini/config/agents/`; its hooks go to `~/.gemini/hooks/`.
3. **Replaces your global instructions** (`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/AGENTS.md`). Your old
   ones are in the backup; merge what you want to keep back by hand. An upgrade replaces them again.
4. Removes files the previous install shipped and this one doesn't, using
   `~/.agents/setup-state.json`.
5. Merges the hook registrations into `~/.claude/settings.json`, `~/.codex/hooks.json` and the `agents` key of
   `~/.gemini/config/hooks.json`, keeping your other hooks and settings. It creates any of them when missing.
6. Sets `env.CLAUDE_CODE_PLUGIN_DIRS` to the console mod. If it already holds a value, the installer
   prints a note and you add the mod path yourself.
7. Pins the dispatcher and private Python tools (`board`, `protocol`, `scratch`, ...) to the `python3` on
   `PATH` that runs the installer (an unversioned `python3` is preferred to a `python3.N`, which gets a
   note), so a session started with a different `PATH` (Dock, IDE) does not pick macOS's 3.9. Rerun
   the installer after switching or removing that Python; it prints the pinned path.
8. Grants the agents their write folders outside repositories (`agents` state, holding scratch and sessions, under
   `$XDG_STATE_HOME` or `~/.local/state`, `agents/decisions` under `$XDG_DATA_HOME` or
   `~/.local/share`): a marked `[sandbox_workspace_write]` block with both folders in `~/.codex/config.toml`, in
   Claude's `permissions.allow` an `Edit(<folder>/**)` rule for `agents/scratch` and `agents/decisions` only plus
   `Bash(agents board:*)` and `Bash(export BEADS_ACTOR=*)`, and in agy's `~/.gemini/antigravity-cli/settings.json`
   `permissions.allow` a `write_file(<absolute folder>)` rule for `agents/scratch` and `agents/decisions` (agy requires
   absolute paths) plus `command(agents)` (board commands skip the auto-mode classifier; the board's
   own rules gate them). If `~/.codex/config.toml` already has the table, or is a symlink, the installer
   prints the folders to add to `writable_roots` and leaves it alone. A rule you had before the
   first install stays yours on upgrade and uninstall.
9. Moves an older session registry, `agent-sessions` under the state folder, to `agents/sessions` when the
   new folder is absent; with both present it leaves both and prints a note (`--dry-run` only reports it).
10. At a terminal, asks for your name for shared boards when `git config --global agents.person`
   is unset. Leave it blank to skip; set it per repository with `git config agents.person <name>`.
11. At a terminal, asks to add a marked PATH block for `~/.agents/commands` when a fresh login shell
   lacks it: `~/.zshenv` for zsh; for bash, the first of `~/.bash_profile`, `~/.bash_login` and
   `~/.profile` that exists (else `~/.profile`) plus `~/.bashrc`. The block adds the folder only when PATH
   lacks it. Then it starts a fresh login shell and prints a note unless that shell runs this `agents`.

Board commands need elevated permissions in Codex's sandbox. To have Codex's reviewer approve them
instead of prompting you, add `approvals_reviewer = "auto_review"` to `~/.codex/config.toml` yourself;
the installer leaves your approval setting alone.

agy: headless runs (`agy -p`) soft-deny every action that would ask: the run continues, exits 0 and
prints the denied tool to stderr. The installer merges the baseline `write_file` grants (`agents/scratch`,
`agents/decisions`) and `command(agents)` into `~/.gemini/antigravity-cli/settings.json` (keeping your other
settings and rules); add any extra peer-specific rules under `permissions.allow` there yourself.

Nothing else in `settings.json` or `config.toml` is touched. Models, plugins, your other
permissions and `env` stay yours. The `settings/` folder holds the unmerged hook templates for reference.

## Boards

Inside a project repository, with your go:

    agents board setup                       # creates the board, or updates an existing one's settings
    agents board setup --server              # converts an existing embedded board to server mode

A new board runs in server mode, so several sessions can write at once; `--embedded` makes a
single-writer board instead. Pause the sessions writing to a board before converting it. Safe to
rerun: it never re-creates a board, prints every setting it changes with its old and new
value, and names `.git/info/exclude` lines that match tracked project files. Rerun it after an
upgrade to bring existing boards to the current settings; on a shared board each person reruns it
for the settings that stay on their machine. When board commands refuse and name `/board-migrate`, the
upgrade changed the board model: run the board-migrate skill in that project (`/board-migrate` in
Claude Code, `$board-migrate` in Codex).

## Shared boards

To share a beads board between people, inside the project repository:

    agents board share [url]                 # first person: says what goes out, changes nothing
    agents board share [url] --yes           # then shares, on an existing server-mode board
    agents board join [url]                  # everyone else

The url defaults to the project's own repository, which needs at least one commit. `share` without
`--yes` says what goes out (the whole board, git emails included) and stops. Both are safe to
repeat; a failed join cleans up after itself. Afterwards `board` syncs by itself and each person's
sessions work their own queue. A Dolt remote added by hand shares nothing. Upgrade bd and Dolt
together: one person migrates and pushes. When the board grows large, `agents board relocate <url>` moves it to
a fresh repository and the others rejoin with `agents board join <url>`.

## Uninstall

    ./install.py --uninstall

Removes everything the install recorded, its hook registrations, the permission rules it added, its
PATH blocks (and a startup file it created that is left empty), and
its `config.toml` block (a block you edited, or in a symlinked file, is left with a note; a `config.toml` the
installer created is deleted when nothing else is in it). Your earlier instructions stay
in the backup folder; restore them by hand.

## Console mod & standalone console

`~/.claude/mods/console` is a Claude Code mod. It registers the `protocol` tool, the Console pane
(`/console`) and the dialog gate for decision rounds. It needs a Claude Code build with mod support.
If yours has none, use `--no-mod`. Claude Code lays the mod's API types into
`.claude-plugin/types/` on first load. The Claude flows for decision rounds expect the mod; Codex and agy
work without it.

For a browser dashboard or terminal companion across Claude, Codex, and `agy` (requires `bun` on `PATH`):

    agents console --web                     # start local Web Dashboard in foreground
    agents console --ensure-web              # start background Web Dashboard for this repo & open it
    agents wrap --web agy                    # wrap a CLI session in a PTY so console buttons push directly
    agents send --list                       # list wrapped PTY sessions and matched board actors
