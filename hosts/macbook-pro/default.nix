{ inputs, ... }:
{
  nstdl.hosts.macbook-pro = {
    platform = "darwin";
    system = "aarch64-darwin";
    role = "workstation";
    features = [
      "developer"
      "desktop-apps"
      "linux-builder"
      "messaging"
      "podman"
      "qui"
      "battery-charge-limit"
      "remote-access"
      "secrets"
      "sleepless"
      "office-suite"
      "ai-agent-tools"
      "apple-development"
    ];
    systemStateVersion = 7;
    secrets.hostPubkey = "ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAILKTX/gW5kwXvwCEIiHjyRvGG6Tdpy4iJU41Gg8urz2T";
    accounts = {
      primary = "patrick";
      users.patrick.home = {
        enable = true;
        stateVersion = "26.11";
        features = [
          "workstation"
          "developer"
          "system-utilities"
          "desktop-apps"
          "full-stack-developer"
          "developer-extras"
          "syncthing"
          "document-tools"
          "vscode"
          "ai-agent-tools"
          "secret-admin"
        ];
      };
    };
    extraModules = [
      { nixpkgs.overlays = [ inputs.nix-vscode-extensions.overlays.default ]; }
      {
        system.configurationRevision = inputs.self.rev or inputs.self.dirtyRev or null;
        environment.variables.NH_FLAKE = "/etc/nix-darwin";
      }
      {
        home-manager.users.patrick.imports = [
          (inputs.self.outPath + "/home/patrick")
        ];
      }
      (inputs.self.outPath + "/hosts/macbook-pro/linux-builder.nix")
      (inputs.self.outPath + "/hosts/macbook-pro/system.nix")
    ];
  };
}
