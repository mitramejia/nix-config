{
  config,
  unstablePkgs,
  ...
}: let
  log = "${config.home.homeDirectory}/Library/Logs/decision-model-server.log";
  # The key the model router client reads; minted 0600 on first start.
  keyFile = "${config.xdg.stateHome}/decision-model-server/api-key";
  # Same environment as the NixOS service.
  start = import ../common/decision-model-server/service.nix {
    pkgs = unstablePkgs;
    inherit keyFile;
    inherit (config.private.decisionModelServer) orderCheck;
  };
in {
  # OpenCode's model router classifies prompts here; without it Auto models
  # silently fall back to a single model.
  launchd.agents.decision-model-server = {
    enable = true;
    config = {
      # No --device: auto picks MPS and falls back to CPU. CPU alone took 3-21 s
      # per decision here, over the router's 5 s deadline; MPS stays under 1 s.
      ProgramArguments = ["${start}/bin/decision-model-server-start"];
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
