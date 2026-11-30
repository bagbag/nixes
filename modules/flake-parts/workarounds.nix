{ inputs, ... }:
let
  # Use the separately pinned, cache-verified Node 26 on both Darwin hosts.
  cachedNodejsOverlay = final: _: {
    nodejs_26 = inputs.nixpkgs-nodejs.legacyPackages.${final.stdenv.hostPlatform.system}.nodejs_26;
  };

  # qui's tests take t.TempDir() from nixpkgs' preCheck TMPDIR=/tmp, which is a
  # symlink to /private/tmp on darwin; qui's partial-pool escape guard leaves the
  # root unresolved and rejects every propagation. Remove once nixpkgs resolves
  # TMPDIR on darwin.
  # The patch: qui's case-folding test fakes a case-insensitive filesystem with
  # an upper-case symlink, which already exists on APFS ("file exists"); it now
  # uses the real folded path when the filesystem resolves it. Remove once a qui
  # release fixes TestExecuteScan_KeepsFilesOfAPeerBehindASymlink on darwin.
  quiDarwinTestsOverlay = _: prev: {
    qui = prev.qui.overrideAttrs (old: {
      preCheck = "export TMPDIR=/private/tmp";
      patches = (old.patches or [ ]) ++ [ ./qui-case-insensitive-fs-test.patch ];
    });
  };
in
{
  nstdl.hosts = {
    nixbook-air.extraModules = [
      { nixpkgs.overlays = [ cachedNodejsOverlay ]; }
    ];
    macbook-pro.extraModules = [
      {
        nixpkgs.overlays = [
          cachedNodejsOverlay
          quiDarwinTestsOverlay
        ];
      }
    ];
  };
}
