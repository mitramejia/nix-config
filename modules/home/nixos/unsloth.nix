{
  pkgs,
  unstablePkgs,
  ...
}: let
  # Unstable carries the Unsloth release and its transformers/trl pins. This
  # torch is the CPU build: Unsloth trains only on an accelerator, so the
  # AMD GPU here needs a ROCm torch before training runs.
  python = unstablePkgs.python3.withPackages (ps: [ps.unsloth]);

  # Visible only to Unsloth's PATH lookup, so it is not in home.packages.
  opencodeShim = pkgs.writeShellScriptBin "opencode2" ''
    exec oc "$@"
  '';
in {
  home.packages = [
    # Named wrapper so the environment's python3 does not shadow the system one.
    (pkgs.writeShellScriptBin "unsloth-python" ''
      exec ${python}/bin/python3 "$@"
    '')
    # `unsloth start opencode` configures the provider, key and context per
    # session, but launches whatever `opencode2` or `opencode` it finds on PATH,
    # with no option to choose. The shim makes that `oc`, so the session keeps
    # Headroom and the MCP secrets. `unsloth` itself is installed by the Studio
    # app, not by Nix.
    (pkgs.writeShellScriptBin "oc-unsloth" ''
      export PATH=${opencodeShim}/bin:$PATH
      exec unsloth start opencode "$@"
    '')
    # Unsloth Studio desktop app; only packaged in unstable.
    unstablePkgs.unsloth-desktop
  ];
}
