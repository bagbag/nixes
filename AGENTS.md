# nix-darwin: agent instructions

## Testing

- Before hand-over, run the targeted tests covering what the change touched once (not per pass), each command through
  `agents board slot --` (a machine-wide test pool; it waits for a free unit and runs niced):
  `agents board slot -- nix develop .#agent-tests --command python3 -B -m pytest -n auto -m <group> home/patrick/agents/bin/test-agent-configs.py`
  (or `-k <test>`; the groups are the markers in `home/patrick/agents/pytest.ini`) and
  `agents board slot -- python3 -B home/patrick/agents/bin/test-shared-board.py --only <name>,<name>`.
- The shared-board suite's `--shared` groups (sharing, sync), `--migrate` groups (board-migrate) and `--upgrade` groups
  (the soak and bd's guards, after a bd or Dolt upgrade) run on request, not in the full check: when a change touches what
  they cover (see the suite's docstring).
- The full check (`./board-checks.sh`) runs once per change request, on its final tree before Accept.
- Work released mid-change (`agents board unclaim --resume`) runs no full check.
- Read a failed check's kept output (the one its verdict names) before any rerun; calling a failure a flake names the failing test and why. A deadline in a test is a hang guard, never a pass condition.
- Rerun mutants or probes only when a review asks for them.

## Changes

- Changes to the agent tooling (`home/patrick/agents`, `home/patrick/claude`, `home/patrick/codex`) go through a change
  request, never as direct edits in main; a small one hands over with `agents board handover <cr> --no-agent-review "<reason>"`.
