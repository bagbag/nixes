# Peers: role method files and the agy target

Topic doc for `topic:peers`. This file holds the base the cross-vendor peers (nixes-3zraz) and agy board sessions
(nixes-fh2vf) build on: role method files and the agy target. Their own sections join it when those CRs land.

## Role method files

Each role's method is one shared file, so one text serves the agents of all three CLIs and a peer that follows it by path.
A role is not a skill: a skill lists its method in every CLI's command menu, where a `plan` skill replaces Claude's
built-in `/plan`, and hiding it (`user-invocable: false`) makes a subagent's preload fail.

- **Files.** `skills/shared/roles/<role>.md` holds what `definitions/<role>.md` held below its frontmatter; its includes
  (`shared/limits-*.md`, `reuse-check.md`, ...) resolve as for every skill. `review` and `deep-review` share
  `roles/review.md`. The `plan` file points at the plan protocol (Released rulings, Cut work), which owns how work is cut.
- **Definitions.** The body is the include marker `<!-- @include shared/roles/<role>.md -->`; the definition keeps the
  runtime binding: model, effort, tools, sandbox, hooks.
- **Generated agents.** Claude, Codex and agy agents all hold the expanded method; no `skills:` field, no skill lookup. The
  installed file is `$HOME/.agents/skills/shared/roles/<role>.md`, expanded, which a peer or a top-level session reads by
  path. Tests (`test-agent-configs.py`): generator output per target, a missing role file, every definition including exactly
  one role file, no include marker in any generated agent.

## agy target

`generate-agent-configs.py --target agy --output <dir>` writes one `<name>.md` per definition for agy's global agents
folder, `~/.gemini/config/agents/` (the workspace form `.agents/agents/` takes the same files).

- **Frontmatter.** `name` (the canonical one, not `claude-name`/`codex-name`), `description`, `tools`, `model`,
  `commandExecutionPolicy`. Body: the expanded method.
- **`model`.** The role's agy model: its `agy-model` override, else the `agy` entry of its `agy-model-tier` or
  `model-tier` in `definitions/models.toml`. Only `inherit`, `flash` and `pro` are valid; agy skips an agent with any
  other value. Measured on agy 1.5.21: `flash` is `gemini-4-hydrogen-tiered-high`, `pro` is
  `gemini-4-hydrogen-tiered-xhigh`, `inherit` is the session's model (Neon by default). The agent's `model` applies
  only when it runs as a subagent; a top-level `agy --agent` run takes the session's model.
- **`tools`.** `claude-tools` mapped: `Read` `read_file`, `Edit` `edit_file`, `Write` `write_file`, `Bash`
  `run_command`, `WebSearch` `search_web`, `Agent` `invoke_subagent`, `send_message` and `manage_subagents`; no
  `claude-tools` means all of them. `Grep`, `Glob`, `WebFetch` and `Skill` have no agy tool (`run_command` covers
  search) and drop out. Any other name fails generation: agy 1.5.21 rejects an unknown tool name at start (`tool ... not
  found in registry`, exit 3), older versions hung. A definition whose tools all drop out renders `tools: []`.
- **`commandExecutionPolicy`.** `sandbox` for every agent, agy's default. The readonly-Bash hook of some Claude agents has
  no agy counterpart; agy's sandbox is the guard.
- **Global instructions.** `AGENTS.md` installs as `~/.gemini/AGENTS.md`. agy truncates a rule file above 24,000 bytes
  (docs: rules); a test holds `AGENTS.md` under it (19,088 bytes when written).
- **Skills.** agy reads `~/.agents/skills`, which the setup already installs (probed: its model-invocable skills list
  matches).
- **Install.** `agents.nix` links `~/.gemini/AGENTS.md`, `~/.gemini/config/agents` and, whole like Codex's, `~/.gemini/config/hooks.json`; `agents-package.nix` builds
  `agy/` beside `claude/` and `codex/` and ships both in the setup bundle under `.gemini/`. Not the folders above them:
  `~/.gemini/config` holds agy's own files. `setup/install.py` merges the hooks file's `agents` key for bundle users and records and removes `.gemini` paths as it does the others;
  `read_state` accepts them.
- **Headless permissions.** `agy -p` soft-denies every action that would ask: the run continues, exits 0, and names the
  tool on stderr. What a peer needs allowed ahead of time goes under `permissions.allow` in
  `~/.gemini/antigravity-cli/settings.json` (documented in `setup/README.md`, with the `command(agents)` and
  `write_file(<agents state folder>)` grants; the installer leaves that file alone). The rule set a peer needs belongs to
  the peers CR.
- **Sessions.** `session_registry.py` registers `ANTIGRAVITY_CONVERSATION_ID` as tool `agy`, after Codex's and Claude
  Code's variables (an agy started from either inherits theirs, as a Claude started from Codex does). `agents scratch dir`
  inside agy names its folder after the conversation id's last 8 characters.
- **Hooks adapter.** `agy/hooks.json` lists the hooks Claude and Codex run, each through the translator
  `hooks/agy-hook.sh <command...>` (the scripts sit beside it in `~/.gemini/hooks/`). The translator turns agy's camelCase
  payload into Claude's, runs the command in the payload's folder (agy runs hooks from the hooks folder), and turns the
  answer into agy's: `PreToolUse` `permissionDecision` deny/ask into `decision` deny/`force_ask` with the reason, no answer
  into `allow` (agy requires a decision); `SessionStart` `additionalContext` into `injectSteps`. Listed: `session-activity.sh`
  on every tool, `git-stash-guard.sh` and `bd-guard.sh` on `run_command` (matcher `run_command`; rules added to the guards
  reach agy), and `SessionStart` runs Claude's beads-prime command. The translator holds no guard list and no combiner: agy
  merges several hooks' decisions itself (a deny wins, in either order; probed on agy 1.5.21, nixes-fh2vf). `SessionStart`
  entries are flat handlers, not groups (a group there never fires). The installer merges the file's `agents` key into
  `~/.gemini/config/hooks.json` as it does Codex's hooks, keeping the user's own entries. No counterpart:
  `compact-reorient.sh` (agy has no compaction event, `SessionStart` does not fire on resume, and `PreInvocation`
  invocation 0 repeats every turn), `session-register.sh` (agy payloads carry no worker id) and `session alive` (the
  registry records a process only for Claude Code). A guard's ask goes to agy as `force_ask`, which always prompts, whatever
  `permissions.allow` covers (headless runs refuse it; the interactive prompt itself is not verified). agy's plain `ask`
  defers to its permission rules, so it would run a covered command unprompted. `deny` is honored whatever the rules.
- **Subagent payloads.** Probe nixes-2grvx found that agy 1.5.21 `PreToolUse` payloads carry no `parentConversationId`,
  `rootConversationId` or `agentName`, for subagents or at top level. The keys present are `artifactDirectoryPath`,
  `conversationId`, `cwd`, `hookEventName`, `lastUserInput`, `modelName`, `stepIdx`, `toolCall`, `transcriptPath` and
  `workspacePaths`. Subagent worker ids stay unsupported until agy fills them in. Evidence: the probe comment on nixes-2grvx.
- **Board tests inside agy.** agy sets `GIT_EDITOR=false`, which overrides `core.editor`; the two tests that continue a rebase
  set `GIT_EDITOR=true` in the command's environment.

## Validation

Verified 1.12.2026 against generated output: the setup bundle holds the `.gemini` files; `install.py --dry-run` against a
temp HOME lists them; `agy --agent scout -p ...` in a workspace holding the generated `.agents/agents` quotes its
method and runs with the mapped tools; `agents scratch dir` with the agy variable names the conversation folder.
Hooks (agy 1.5.21, a workspace `.agents/hooks.json` pointing at the adapter): `git stash push` and bare `bd list` came back
denied with the guards' reasons, `echo hi` ran, and a session-activate call inside agy registered tool `agy` with the
conversation's last 8 characters as actor. Hook handlers get `ANTIGRAVITY_CONVERSATION_ID` in their environment.

Open until the next switch installs the setup:

- `agy agents` lists the generated agents (non-interactively it printed nothing even for the workspace agents; the
  `/agents` panel is the check) and an agy session reports `~/.gemini/AGENTS.md` loaded.
- A Claude subagent, a Codex agent and an agy agent of `review` and of `second-opinion` quote their method without reading
  files (only agy's agent form was run); a top-level session of each CLI follows `shared/roles/review.md` by path.
