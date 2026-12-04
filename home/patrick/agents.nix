{
  config,
  lib,
  pkgs,
  ...
}:
let
  # Shared agent tooling (skills, agents, hooks, bin/, console mod, Codex & agy wiring)
  # comes from inputs.agents.homeManagerModules.default (wired in modules/flake-parts/agents.nix).
  # Only Patrick's personal Claude settings and statusline stay in this repository.
  flakeRoot = if pkgs.stdenv.hostPlatform.isDarwin then "/etc/nix-darwin" else "/etc/nixos";
  claudeSrc = "${flakeRoot}/home/patrick/claude";
in
{
  # Keep ~/.claude/settings.json as a single-hop symlink into this repo so personal settings
  # (model, enabledPlugins, statusLine, extraKnownMarketplaces) stay synced across machines.
  # checks.claude-settings-sync verifies hooks and baseline grants stay aligned with inputs.agents.
  programs.agents.claude.manageSettings = false;

  # settings.json is written by Claude Code itself (atomic write: temp file
  # + rename, one readlink deep). home.file's mkOutOfStoreSymlink goes
  # through home-manager's per-generation store symlink farm, so the
  # resolved path is a multi-hop chain whose first hop still lands in the
  # (read-only) Nix store -> EROFS. Link directly, single-hop, instead.
  #
  # The declared setting owns a symlink at this path. A regular file remains
  # user-owned and is never overwritten.
  home.activation.linkClaudeSettings = lib.hm.dag.entryAfter [ "writeBoundary" ] ''
    target="$HOME/.claude/settings.json"
    wanted=${lib.escapeShellArg "${claudeSrc}/settings.json"}
    if [ -L "$target" ]; then
      ln -sfn "$wanted" "$target"
    elif [ -e "$target" ]; then
      echo "agents.nix: $target exists and is not the expected symlink -> $wanted; leaving it untouched" >&2
    else
      ln -s "$wanted" "$target"
    fi
  '';

  home.file.".claude/statusline-command.sh".source =
    config.lib.file.mkOutOfStoreSymlink "${claudeSrc}/statusline-command.sh";
}
