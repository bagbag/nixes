# nix-darwin: agent instructions

The shared agent tooling (skills, definitions, hooks, board, protocol engine, console, and setup bundle) lives in its own flake repository (`ssh://forgejo@forge.cloudful.de/patrick/agents.git`, local checkout `~/projects/agents`) and is consumed here via `inputs.agents`.

- Edit and test agent tooling in `~/projects/agents`, then run `nix flake update agents` here.
- `nix flake check` here verifies `checks.claude-settings-sync` so `home/patrick/claude/settings.json` stays aligned with `inputs.agents`'s hooks and baseline permission grants.
