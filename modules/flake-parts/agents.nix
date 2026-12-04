{ inputs, lib, ... }:
let
  agentHosts = [
    "macbook-pro"
    "nixbook-air"
    "nixmobil"
    "nixstation"
  ];

  agentHostModule = {
    environment.etc."codex/config.toml".source = inputs.agents.lib.codexConfig;
    home-manager.users.patrick.imports = [
      inputs.agents.homeManagerModules.default
    ];
  };
in
{
  nstdl.hosts = lib.genAttrs agentHosts (_: {
    extraModules = [ agentHostModule ];
  });

  perSystem =
    { pkgs, ... }:
    {
      # Keep Patrick's git-versioned home/patrick/claude/settings.json aligned with the shared
      # hooks and baseline permission grants owned by inputs.agents.
      checks.claude-settings-sync = pkgs.runCommand "claude-settings-sync" {
        nativeBuildInputs = [ pkgs.python3 ];
      } ''
        python3 - ${../../home/patrick/claude/settings.json} ${inputs.agents.lib.claudeHooks} ${inputs.agents.lib.installer} <<'EOF'
import importlib.util, json, pathlib, sys

settings_path, hooks_path, installer_path = map(pathlib.Path, sys.argv[1:4])
settings = json.loads(settings_path.read_text(encoding="utf-8"))
expected_hooks = json.loads(hooks_path.read_text(encoding="utf-8"))["hooks"]
if settings.get("hooks") != expected_hooks:
    raise SystemExit(
        f"home/patrick/claude/settings.json hooks drifted from inputs.agents ({hooks_path}); "
        "sync the hooks block from inputs.agents/claude/hooks.json"
    )

spec = importlib.util.spec_from_file_location("agent_install", installer_path)
installer = importlib.util.module_from_spec(spec)
spec.loader.exec_module(installer)
roots, edits = installer.grant_roots("/home/user", {})
expected_grants = {*map(installer.edit_rule, edits), *installer.CLAUDE_RULES}
actual_grants = set(settings.get("permissions", {}).get("allow", []))
missing = expected_grants - actual_grants
if missing:
    raise SystemExit(f"home/patrick/claude/settings.json permissions.allow missing: {sorted(missing)}")
wider = {installer.edit_rule(r) for r, e in zip(roots, edits) if r != e} & actual_grants
if wider:
    raise SystemExit(f"home/patrick/claude/settings.json grants a wider root than install.py allows: {sorted(wider)}")
EOF
        touch "$out"
      '';
    };
}
