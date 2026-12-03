{unstablePkgs, ...}: let
  # Reviewed vllm-sr/d3-lite snapshot, pinned by revision and content hash.
  snapshot = import ../common/decision-model-server/snapshot.nix {pkgs = unstablePkgs;};
  # Unstable carries transformers/torch close to the model card's pins. CPU
  # inference measured under one second per routing decision, so no ROCm build.
  python = unstablePkgs.python3.withPackages (ps:
    with ps; [
      transformers
      torch
      torchvision
      pillow
      opencv-python-headless
      safetensors
      accelerate
    ]);
in {
  # OpenCode's model router classifies prompts here; without it Claude Auto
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
