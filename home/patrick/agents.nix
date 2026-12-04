{
  # Shared agent tooling (skills, agents, hooks, bin/, console mod, Codex & agy wiring)
  # comes from inputs.agents.homeManagerModules.default (wired in modules/flake-parts/agents.nix).
  # Personal cross-machine settings for Claude, agy, and Codex are declared below and deep-merged
  # into each tool's writable config file at activation (preserving machine-local runtime keys
  # such as trustedWorkspaces, Codex projects/hooks.state, and interactive /model changes).
  programs.agents = {
    claude.settings = {
      env = {
        CLAUDE_CODE_SCROLL_SPEED = "0.25";
        DISABLE_ERROR_REPORTING = "1";
        DISABLE_AUTOUPDATER = "1";
        DISABLE_BUG_COMMAND = "1";
        CLAUDE_CODE_DISABLE_POLICY_SKILLS = "1";
        CLAUDE_CODE_SHELL = "/run/current-system/sw/bin/bash";
      };
      attribution = {
        commit = "";
        pr = "";
        sessionUrl = false;
      };
      includeGitInstructions = false;
      disableClaudeAiConnectors = true;
      disableWorkflows = true;
      disableArtifact = true;
      enabledPlugins = {
        "code-simplifier@claude-plugins-official" = true;
        "claude-md-management@claude-plugins-official" = true;
        "code-review@claude-plugins-official" = true;
        "feature-dev@claude-plugins-official" = true;
        "skill-creator@claude-plugins-official" = true;
        "ralph-loop@claude-plugins-official" = true;
        "commit-commands@claude-plugins-official" = true;
        "claude-code-setup@claude-plugins-official" = true;
        "frontend-design@claude-plugins-official" = true;
        "security-guidance@claude-plugins-official" = true;
        "playwright@claude-plugins-official" = true;
        "tstdl-base@tstdl" = true;
        "codex@openai-codex" = true;
      };
      extraKnownMarketplaces = {
        tstdl = {
          source = {
            source = "git";
            url = "https://forge.cloudful.de/patrick/agent-marketplace.git";
          };
          autoUpdate = true;
        };
      };
      autoCompactWindow = 409000;
      advisorModel = "opus";
      tui = "fullscreen";
      autoMemoryEnabled = false;
      autoCompactEnabled = true;
      inputNeededNotifEnabled = true;
      agentPushNotifEnabled = true;
      skipAutoPermissionPrompt = true;
      # `model` is intentionally omitted so interactive `/model` changes persist per machine.
      modelSettings = {
        "claude-opus-5-5".effortLevel = "medium";
        "claude-sonnet-5-5".effortLevel = "medium";
        "claude-haiku-5-5".effortLevel = "medium";
      };
    };

    agy.settings = {
      altScreenMode = "always";
      enableTerminalSandbox = true;
      notifications = true;
      verbosity = "high";
    };

    codex.settings = {
      approvals_reviewer = "auto_review";
      model_reasoning_effort = "medium";
      service_tier = "default";
      features.js_repl = false;
      notice.hide_rate_limit_model_nudge = true;
      tui = {
        status_line = [
          "model-with-reasoning"
          "current-dir"
          "permissions"
          "approval-mode"
          "context-used"
          "weekly-limit"
          "fast-mode"
          "task-progress"
        ];
        status_line_use_colors = true;
        sidebar_width_percent = 50;
      };
    };
  };
}
