# nix-darwin: agent instructions

The shared agent tooling (skills, definitions, hooks, board, protocol engine, console, and setup bundle) lives in its own flake repository (`ssh://forgejo@forge.cloudful.de/patrick/agents.git`, local checkout `~/projects/agents`) and is consumed here via `inputs.agents`.

- Edit and test agent tooling in `~/projects/agents`, then run `nix flake update agents` here.
- Personal cross-machine settings for Claude, agy, and Codex are declared in `home/patrick/agents.nix` (`programs.agents.{claude,agy,codex}.settings`) and deep-merged into each tool's writable config file at Home Manager activation.
