{
  pkgs,
  unstablePkgs,
  ...
}: let
  # Unstable carries the Unsloth release and its transformers/trl pins. This
  # torch is the CPU build: Unsloth trains only on an accelerator, so the
  # AMD GPU here needs a ROCm torch before training runs.
  python = unstablePkgs.python3.withPackages (ps: [ps.unsloth]);
in {
  home.packages = [
    # Named wrapper so the environment's python3 does not shadow the system one.
    (pkgs.writeShellScriptBin "unsloth-python" ''
      exec ${python}/bin/python3 "$@"
    '')
    # Unsloth Studio desktop app; only packaged in unstable.
    unstablePkgs.unsloth-desktop
  ];
}
