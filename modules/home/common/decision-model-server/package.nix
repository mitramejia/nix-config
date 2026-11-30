{pkgs}:
# Use an explicitly provisioned Python environment; never download model data.
let
  launcher = name:
    pkgs.writeShellApplication {
      inherit name;
      text = ''
        exec "''${D3_PYTHON:-python3}" ${./.}/launcher.py "$@"
      '';
    };
in
  pkgs.symlinkJoin {
    name = "decision-model-server";
    paths = [
      (launcher "decision-model-server")
      (launcher "opencode-decision-model-server")
      (launcher "opencode-d3-server")
    ];
  }
