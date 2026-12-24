{
  config,
  unstablePkgs,
  ...
}: let
  # The key the model router client reads; minted 0600 on first start.
  keyFile = "${config.xdg.stateHome}/decision-model-server/api-key";
  # Shared with the macOS agent. CPU inference measured under one second per
  # routing decision, so no ROCm build.
  start = import ../common/decision-model-server/service.nix {
    pkgs = unstablePkgs;
    inherit keyFile;
    inherit (config.private.decisionModelServer) orderCheck;
  };
in {
  # OpenCode's model router classifies prompts here; without it Model Router
  # silently falls back to a single model.
  systemd.user.services.decision-model-server = {
    Unit.Description = "D3 decision model server (OpenCode model router)";
    Service = {
      ExecStart = "${start}/bin/decision-model-server-start --device cpu";
      Restart = "on-failure";
      RestartSec = 10;
      # The snapshot is verified and loaded entirely offline.
      Environment = ["HF_HUB_OFFLINE=1" "TRANSFORMERS_OFFLINE=1"];
    };
    Install.WantedBy = ["default.target"];
  };
}
