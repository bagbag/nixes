# Peers: role skills and the agy target

Topic doc for `topic:peers`. This file holds the base the cross-vendor peers (nixes-3zraz) and agy board sessions
(nixes-fh2vf) build on: role skills and the agy target. Their own sections join it when those CRs land.

## Role skills

Each role's method is a skill, so one text serves the agents, the top-level sessions of all three CLIs and, later, a
peer that follows the skill by path.

- **Skills.** `skills/<skill>/SKILL.md` holds what `definitions/<role>.md` held below its frontmatter, includes
  (`shared/limits-*.md`, `review-method.md`, ...) resolved as for every skill. Manual-only: `disable-model-invocation:
  true` and `agents/openai.yaml` `allow_implicit_invocation: false`, so no description sits in the model's skill listing.
  Typing `/<skill>` (Claude, agy) or `$<skill>` (Codex) runs the method top-level, `-p` and `exec` included.
- **Names.** The role's name, except `architect` -> `architecture` and `second-opinion` -> `assessment` (ruling
  nixes-3e2gt: the caller skills `/architect` and `/second-opinion` keep their names, the agents keep theirs).
  `review` and `deep-review` share skill `review` (one method, two models).
- **Definitions.** `skill: <name>` is required; the body is one line, `Follow your role skill.`. The definition keeps
  the runtime binding: model, effort, tools, sandbox, hooks.
- **Generated agents.** Claude: `skills:` lists the skill, which a subagent preloads in full. Codex and agy: the
  generator inlines the skill text after the body (Codex loads no skill into an agent; agy's `skills:` loads only the
  description). A definition naming a missing skill fails generation, naming both. Tests (`test-agent-configs.py`):
  generator output per target, the missing skill, every definition naming a manual-only skill, `USER_ONLY_SKILLS`.

Probed 1.12.2026 (log: step-back-agents-peer.md runs 4-5, scratch of the planning session):

- `claude -p "/<skill>"`, `codex exec "$<skill>"` and `agy -p "/<skill>"` load a skill top-level, manual-only included
  (agy `/retro`).
- A Claude subagent with `skills: <name>` gets the full skill text, manual-only included, and still lists every other
  skill (nothing is restricted). As the main agent (`--agent`) it gets none: a role skill runs top-level, not as `--agent`.
- agy agent `skills:` loads the description only and restricts nothing.

## agy target

`generate-agent-configs.py --target agy --output <dir>` writes one `<name>.md` per definition for agy's global agents
folder, `~/.gemini/config/agents/` (the workspace form `.agents/agents/` takes the same files).

- **Frontmatter.** `name` (the canonical one, not `claude-name`/`codex-name`), `description`, `tools`, `model`,
  `commandExecutionPolicy`. Body: the definition body, then the skill text.
- **`model`.** The definition's `agy-tier` (required): `inherit`, `flash` or `pro`. Roles on Codex's `gpt-6-luna` take
  `flash`, the others `pro`. `agy-model` (optional, none set yet) names the exact model slug `agents peer` passes with
  `--model` (`agy models` lists them); it does not reach the agent file.
- **`tools`.** `claude-tools` mapped: `Read` `read_file`, `Edit` `edit_file`, `Write` `write_file`, `Bash`
  `run_command`, `WebSearch` `search_web`, `Agent` `invoke_subagent`; no `claude-tools` means all of them. `Grep`,
  `Glob`, `WebFetch` and `Skill` have no agy tool (agy 1.5.20 lists no others; `run_command` covers search) and drop out.
  Any other name fails generation: agy hangs on an unknown tool name.
- **`commandExecutionPolicy`.** `sandbox` for every agent, agy's default. The readonly-Bash hook of some Claude agents has
  no agy counterpart; agy's sandbox is the guard.
- **Global instructions.** `AGENTS.md` installs as `~/.gemini/AGENTS.md`. agy truncates a rule file above 24,000 bytes
  (docs: rules); a test holds `AGENTS.md` under it (19,082 bytes when written).
- **Skills.** agy reads `~/.agents/skills`, which the setup already installs (probed: its model-invocable skills list
  matches).
- **Install.** `agents.nix` links `~/.gemini/AGENTS.md` and `~/.gemini/config/agents`; `agents-package.nix` builds
  `agy/` beside `claude/` and `codex/` and ships both in the setup bundle under `.gemini/`. Not the folders above them:
  `~/.gemini/config` holds agy's own files. `setup/install.py` records and removes `.gemini` paths as it does the others;
  `read_state` accepts them.
- **Headless permissions.** `agy -p` soft-denies every action that would ask: the run continues, exits 0, and names the
  tool on stderr. What a peer needs allowed ahead of time goes under `permissions.allow` in
  `~/.gemini/antigravity-cli/settings.json` (documented in `setup/README.md`; the installer leaves that file alone). The
  rule set a peer needs belongs to the peers CR.
- **Sessions.** `session_registry.py` registers `ANTIGRAVITY_CONVERSATION_ID` as tool `agy`, after Codex's and Claude
  Code's variables (an agy started from either inherits theirs, as a Claude started from Codex does). `agents scratch dir`
  inside agy names its folder after the conversation id's last 8 characters. agy has no hooks adapter yet (nixes-fh2vf):
  no process identity or activity marker is recorded.

## Validation

Verified 1.12.2026 against generated output: the setup bundle holds the `.gemini` files; `install.py --dry-run` against a
temp HOME lists them; `agy --agent scout -p ...` in a workspace holding the generated `.agents/agents` quotes its inlined
skill text and runs with the mapped tools; `agents scratch dir` with the agy variable names the conversation folder.

Open until the next switch installs the setup:

- `agy agents` lists the generated agents (non-interactively it printed nothing even for the workspace agents; the
  `/agents` panel is the check) and an agy session reports `~/.gemini/AGENTS.md` loaded.
- A Claude subagent, a Codex agent and an agy agent of `review` and of `second-opinion` quote their method without reading
  files; `claude -p "/review"`, `codex exec '$review'` and `agy -p "/review"` load it top-level. Only agy's agent form was run.
