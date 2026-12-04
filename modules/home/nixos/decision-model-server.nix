{unstablePkgs, ...}: let
  # Reviewed vllm-sr/d3-lite snapshot, pinned by revision and content hash.
  snapshot = import ../common/decision-model-server/snapshot.nix {pkgs = unstablePkgs;};
  # Shared with the macOS agent. CPU inference measured under one second per
  # routing decision, so no ROCm build.
  python = import ../common/decision-model-server/python.nix {pkgs = unstablePkgs;};
in {
  # OpenCode's model router classifies prompts here; without it Model Router
  # silently falls back to a single model.
  systemd.user.services.decision-model-server = {
    Unit.Description = "D3 decision model server (OpenCode model router)";
    Service = {
      ExecStart = "${python}/bin/python ${../common/decision-model-server}/launcher.py --snapshot ${snapshot} --device cpu";
      Restart = "on-failure";
      RestartSec = 10;
      # The snapshot is verified and loaded entirely offline.
      Environment = ["HF_HUB_OFFLINE=1" "TRANSFORMERS_OFFLINE=1"];
    };
    Install.WantedBy = ["default.target"];
  };
}
