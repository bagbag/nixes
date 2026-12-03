# Shared agent definitions

`definitions/` is the source of truth for custom agent roles: the runtime
binding of each role (model, effort, tools, sandbox, hooks) in Claude
Code-compatible agent frontmatter as a practical superset, with the canonical
lowercase role name shared by all tools. Keep wording provider-neutral;
tool-specific settings belong in frontmatter adapter fields.

- **Method.** A role's method lives in `skills/shared/roles/<role>.md`, not in a
  skill. Its definition includes it (`<!-- @include shared/roles/<role>.md -->`)
  and every generated agent holds it expanded. `review` and `deep-review` share
  `roles/review.md`. A top-level session or a peer follows it by path,
  `$HOME/.agents/skills/shared/roles/<role>.md`.
- **agy.** `--target agy` writes `~/.gemini/config/agents/<name>.md`:
  the resolved model (`inherit`, `flash` or `pro`) as `model`, `claude-tools`
  mapped to agy tool names (an entry with no mapping fails generation: agy
  rejects an unknown tool name), `commandExecutionPolicy: sandbox`.
- **Global instructions.** `AGENTS.md` also installs as `~/.gemini/AGENTS.md`;
  agy truncates a rule file above 24,000 bytes and a test holds it under.

`skills/` is the source and template tree for shared skills. Markdown files may
include another skills-root-relative Markdown file with a marker on its own
line:

```md
<!-- @include shared/decision-protocol.md -->
```

The build expands includes recursively into complete standalone skill files.
Agent definitions take the same markers, resolved against `skills/`; the role
files hold them (`review` and `verify` take `shared/reuse-check.md`; every file-writing agent takes the report cap in
`shared/report.md`; worker limits come from one of `shared/limits-assessor.md`,
`limits-implementer.md` or `limits-readonly.md`).
Missing targets, escaping paths, cycles, frontmatter markers, and malformed or
unresolved markers fail validation.

Keep role and authority limits before each skill's workflow; place whole-file
shared references after them and link
them from the relevant phases. Includes
retain their heading levels; use one H1 and flat reference sections.

The global instructions describe capabilities and responsibilities rather than
a particular tool's command syntax.

Load shared content per reader; every file in `skills/shared/` stays readable
on its own:

- Include content a skill acts on in every run; the rendered skill carries it,
  so reloading the skill after compaction restores it.
- Reference `$HOME/.agents/skills/shared/<file>` by path for readers without
  includes (`AGENTS.md`), for conditional or
  single-section needs, and for files role sessions already load (board-core,
  decision-protocol, reviewers): the skill reads them "unless its text is
  already in your context".
- Links only navigate loaded content: in-file anchors for included files,
  `../shared/` links for files the skill reads by path. Validation rejects
  other links and unresolved anchors.
- Role protocol files (`skills/role/protocols/`) are read by
  `$HOME/.agents/skills/role/protocols/<name>.md` path; they read shared
  files by path and link them as `../../shared/`. Skills name protocol paths
  in code spans instead of linking them.

`../agents-package.nix` builds the store artifacts (the Claude Code, Codex and agy
representations, the rendered skill tree, the hooks, Codex's hook
registrations, agy's hook registration and the global instructions, `AGENTS.md`) and `pinnedBin` (the
`bin/` tools and the dispatcher); Home Manager links them at activation
(`../agents.nix`), and generated files do not live in Git. Edits to any of them take effect only at
`darwin-rebuild switch`. Only `../claude/settings.json` (Claude's hook
registrations included) and the status line script link to the working tree,
so their edits are live at once.
After a switch that changes Codex hook entries, re-trust the changed hooks in
Codex; untrusted hooks do not run.

To inspect generated output manually:

```sh
output_dir=$(mktemp -d)
python3 home/patrick/agents/bin/generate-agent-configs.py \
  --target codex \
  --output "$output_dir"

python3 home/patrick/agents/bin/expand-skills.py \
  --source home/patrick/agents/skills \
  --output "$output_dir/skills"
```

To validate skills, generated formats, policies and hooks, run the pytest
suite in the flake's `agent-tests` dev shell (pytest, pytest-xdist and PyYAML;
no rebuild needed, any checkout runs it):

```sh
nix develop .#agent-tests --command python3 -B -m pytest -n auto \
  home/patrick/agents/bin/test-agent-configs.py
```

One test: add `-k test_hook_registrations` (or a node id such as
`::test_protocol[rounds-a]`); one group: `-m core` (the markers are in
`pytest.ini`); `-s` shows the sizes `test_read_sizes` prints.

The generator translates portable fields to the Claude Code, Codex and agy
formats. Each definition declares its model tier (`model-tier`: `small`, `mid`,
`large` or `xl`) and its Codex sandbox; Claude-specific tools and hooks remain
optional adapter fields. New roles therefore cannot accidentally inherit write
access or an unintended model.

`effort` is the shared reasoning level; optional `claude-effort` and
`codex-effort` override it for one tool. The resolved value is validated per
tool, since only Codex accepts `ultra`.

Validation covers source instruction/description preservation, per-tool effort
resolution, generated permissions, and local hooks. Live runtime enforcement requires separate checks.

`definitions/models.toml` owns the model of each tier for each CLI (`claude`,
`codex`, `agy`). A role's model for a CLI is its `<cli>-model` override (an
exact model) when set, else the entry of its `<cli>-model-tier` override (a
tier name), else the entry of its `model-tier`. Setting both overrides for one
CLI fails generation, as does an unknown tier, a table missing a tier or CLI,
an empty override, or an agy value outside `inherit`, `flash`, `pro`.

Scout and explore return discovery results in their responses. Other specialists
can write assigned artifacts directly. Native configurations provide file-write
tools and workspace access; role instructions confine edits to assigned
artifacts and temporary probes. Implementation changes belong to implementation
roles, except reported fixes an assessor is certain are the only realistic,
clean option. Claude's investigation shell guard is a deny-list; Codex uses its
native sandbox setting.
Sandboxes and reviewers guard against accidents, not attacks: board hand-overs
and refreshes run a change request's own setup and check scripts as you.

Workflow owners:

- [Role](skills/role/SKILL.md): the user-invoked session entry. It registers
  the session's role (lead, agent with pulls, solo, autopilot) through
  `bin/session` (the command line of the registry that `bin/session_registry.py` owns; `bin/board` and the
  protocol engine import it) and owns the role-to-protocol mapping.
- [Protocols](skills/role/protocols/): [decide](skills/role/protocols/decide.md)
  (rounds, release, acceptance of designs and user-judged outcomes),
  [plan](skills/role/protocols/plan.md) (released rulings into work, framing,
  cutting, briefing, dispatch, integration),
  [work](skills/role/protocols/work.md) (one change request's items),
  [review](skills/role/protocols/review.md) (independent review, review policy,
  evidence and gates) and
  [unattended](skills/role/protocols/unattended.md) (autopilot authority and
  parking); [accept](skills/role/protocols/accept.md) (user acceptance and user
  review), read only at decide's Accept.
- [Board core](skills/shared/board-core.md) and
  [board coordination](skills/shared/board-coordination.md): board model, holds,
  routing, record shapes, waits, milestones and rulings; [board-migrate](skills/board-migrate/SKILL.md)
  moves a project from any starting state onto it, deriving the work from the gap to the target.
- Challenge skills: [step-back](skills/step-back/SKILL.md),
  [challenge-rulings](skills/challenge-rulings/SKILL.md) and
  [ground](skills/ground/SKILL.md) are model-invocable; round checks use the
  full step-back protocol, a confirming pass in a fresh turn, then
  challenge-rulings (the engine sequences a `protocol` round; release checks
  use Ground);
  [ask-advisor](skills/ask-advisor/SKILL.md),
  [question-me](skills/question-me/SKILL.md),
  [release-round](skills/release-round/SKILL.md),
  [start-round](skills/start-round/SKILL.md),
  [round-intake](skills/round-intake/SKILL.md) (a list you hand over),
  [cr-review](skills/cr-review/SKILL.md) (the deciding session reviews a change
  request and walks you through it, owner of the walkthrough) and
  [explain](skills/explain/SKILL.md) are user-invoked only. Their
  argument names the focus and follow-ups.
- [Retro](skills/retro/SKILL.md): rule proposals and regression cases.
- [Define goal](skills/define-goal/SKILL.md) (the goal contract) and
  [staged review](skills/staged-review/SKILL.md) (rounds over a staged or
  committed change set) are model-invoked; [second-opinion](skills/second-opinion/SKILL.md)
  gives the user an independent verdict.
- [Skill authoring](skills/skill-authoring/SKILL.md): writing and reviewing
  skills, definitions and instructions; loaded while writing, user-invoked to
  review.

Component references (behavior, verbs and rulings of each tool):

- [Board model](docs/board/model.md): `bin/board` and `bin/session`: authority, waits,
  readiness, shared boards, change-request review.
- [Scratch](docs/scratch.md): `bin/scratch`, working files outside the repositories.
- [Protocol engine](docs/protocol-engine.md): `bin/protocol`, rounds, releases,
  `bin/round-report`.
- [Console mod & standalone console](docs/console.md): `claude/mods/console/` (Claude Code pane
  and hooks) and `console/` (`agents console`, `agents wrap`, `agents send` — tool-neutral Web Dashboard, TUI and PTY push wrapper).

The validator is one pytest test per check, marked by group (core, hooks, board,
contract, prepass, engine: one `test_protocol` per `PROTOCOL_PARTS` part);
xdist balances them over workers. The switch's build runs only `-m core` (what
it generates: skills, definitions, rendered sizes) from a source without the
test-only files; the full validator is `nix flake check` (`checks.agent-configs`),
the gate to run before staging. The nix sandbox has no `bd`: the board group runs against a fake one. Each engine part starts on a fresh fixture;
sections within a part share state in order, so a section that needs an earlier
one's rounds stays in its part.

The `explore-options` skill coordinates `option-explorer` to develop a broad
solution space into realistic alternatives. Sessions name triggers in their protocols; the skill owns how its result is
reused.

The `architect` skill coordinates the architecture specialist without
requiring a role. The agent owns design, `review` assesses it; `second-opinion` independently
challenges decisions. The lead selects each for a concrete question. `plan`
decomposes an agreed design into implementation work when decomposition or
integration needs specialist judgment; leads can write pattern-determined plans
and continuation deltas directly.

The [review protocol](skills/role/protocols/review.md) owns review gates and
acceptance evidence; the [review method](skills/shared/roles/review.md) holds
the numbered shared method, which invokes `step-back` across the whole
artifact. The [decision protocol](skills/shared/decision-protocol.md) owns
default decision authority, end-state criteria and concern classes; role files
read it at runtime. Shared files:
[reviewers](skills/shared/reviewers.md) (selection, briefing, independence,
disagreement), [asking](skills/shared/asking.md) (how deciding sessions
walk the user through a round) and
[upstream waits](skills/shared/upstream-waits.md) (read on demand from
board-coordination).
[Question format](skills/shared/question-format.md) is tool-neutral; asking and retro include it, role reads it by path (question-me through asking).

Tool-specific names are optional and default to the canonical `name`. Shared
`explore` overrides that default as Claude Code's `Explore` and Codex's
`explorer`; shared `plan` becomes Claude Code's `Plan` and remains lowercase
in Codex.

## Command-line tools

Use `agents <command>` from your shell (`agents --help` lists the commands).
Home Manager (`../agents.nix`) installs the dispatcher into the user profile's
`bin`, a PATH entry that sessions started before a switch already carry;
the portable bundle installs it to `~/.agents/commands` (`setup/README.md`).
The dispatcher is the only public command. Hooks and running sessions keep
using the private payload under `~/.agents/bin`.

## Sharing the setup

`./build-agent-setup.sh [folder]` (flake root; default folder: home) runs
`nix build .#agent-setup` and copies out `claude-codex-setup-<date>-<rev>.tar.gz`
for someone without this nix config: new files must be tracked first, and a
`-dirty` version names a build with uncommitted changes. `../agents-package.nix` owns what ships and builds this
machine's links from the same lists, so a shipped hook or tool is added in one
place; hook registrations come from `../claude/settings.json` and
`../codex/hooks.json` (agy's: `../agy/hooks.json`, through `hooks/agy-hook.sh`; see `docs/peers.md`), so only this setup's hooks belong in them.

`setup/install.py` (its use: `setup/README.md`) is stdlib-only Python that stays parseable
by macOS's 3.9, so its version message (or its re-run under a newer `python3.N`) reaches the user;
the validator's hooks group runs it in a fake home. It refuses symlinked targets, so it never runs
over this machine's home-manager links. The `~/.agents/setup-state.json` it writes lists what it
installed, which is how an upgrade or `--uninstall` finds what to remove.

The installer pins the dispatcher and each top-level Python tool in `~/.agents/bin` to the `python3` it ran under (and notes when `bun` is missing on `PATH`, needed by `agents console` and `agents send`). The
nix build pins this machine's copies (`pinnedBin`, linked by `../agents.nix`) to `agentPackage.python` and `bun`, while the bundle ships
`#!/usr/bin/env python3` and `#!/usr/bin/env bun`. It also grants the write roots listed in `GRANT_ROOTS` in `install.py`
(the folders `bin/scratch` and `protocol_engine/cli.py` write; the validator checks them against
those tools): a marked block in `~/.codex/config.toml` with the whole roots (found again by its marker), and in Claude's
`permissions.allow` an `Edit(<part>/**)` rule per root covering only what the model edits (the state root's `scratch/`,
so session and lock state stays checked) plus `CLAUDE_RULES` (board commands, with the actor prefix
`hooks/bd-guard.sh` adds for subagents, skip the auto-mode classifier; the board's own rules gate them, and
`--raw --yes` raw writes), and in agy's `~/.gemini/antigravity-cli/settings.json` `permissions.allow` a
`write_file(<absolute part>)` rule per model-edit root plus `AGY_RULES` (`command(agents)`), all tracked in the state
file. `install.py` owns these rules: this machine's `../claude/settings.json` and `../codex/config.toml` hold copies
(checked by the suite), and `../agents.nix` merges the agy rules via `install.py` at activation.
