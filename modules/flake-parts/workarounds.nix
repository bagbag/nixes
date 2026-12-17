{ inputs, ... }:
let
  # Use the separately pinned, cache-verified Node 26 on Darwin hosts.
  cachedNodejsOverlay = final: _: {
    nodejs_26 = inputs.nixpkgs-nodejs.legacyPackages.${final.stdenv.hostPlatform.system}.nodejs_26;
  };
in
{
  nstdl.hostModules.darwin = [
    { nixpkgs.overlays = [ cachedNodejsOverlay ]; }
  ];
}
