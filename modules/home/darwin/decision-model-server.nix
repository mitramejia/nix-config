{
  config,
  unstablePkgs,
  ...
}: let
  log = "${config.home.homeDirectory}/Library/Logs/decision-model-server.log";
  # Reviewed vllm-sr/d3-lite snapshot, pinned by revision and content hash.
  snapshot = import ../common/decision-model-server/snapshot.nix {pkgs = unstablePkgs;};
  # Same environment as the NixOS service.
  python = import ../common/decision-model-server/python.nix {pkgs = unstablePkgs;};
in {
  # OpenCode's model router classifies prompts here; without it Auto models
  # silently fall back to a single model.
  launchd.agents.decision-model-server = {
    enable = true;
    config = {
      # No --device: auto picks MPS and falls back to CPU. CPU alone took 3-21 s
      # per decision here, over the router's 5 s deadline; MPS stays under 1 s.
      ProgramArguments = [
        "${python}/bin/python"
        "${../common/decision-model-server}/launcher.py"
        "--snapshot"
        "${snapshot}"
      ];
      # The snapshot is verified and loaded entirely offline.
      EnvironmentVariables = {
        HF_HUB_OFFLINE = "1";
        TRANSFORMERS_OFFLINE = "1";
      };
      RunAtLoad = true;
      KeepAlive.SuccessfulExit = false;
      ThrottleInterval = 10;
      StandardErrorPath = log;
      StandardOutPath = log;
    };
  };
}
