{
  lib,
  pkgs,
  ...
}: {
  # Read by the NixOS service and the macOS agent, so both hosts start alike.
  options.private.decisionModelServer.orderCheck = lib.mkOption {
    type = lib.types.bool;
    default = false;
    description = "Start the decision model server with --permutation-average: each choice question is also scored with its options reversed and the two answers averaged. Off until a labelled measurement shows it improves accuracy (MIT-181).";
  };

  config.home.packages = [
    (import ./decision-model-server/package.nix {inherit pkgs;})
  ];
}
