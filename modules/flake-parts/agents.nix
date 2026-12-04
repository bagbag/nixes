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
}
