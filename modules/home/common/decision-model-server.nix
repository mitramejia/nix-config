{pkgs, ...}: {
  home.packages = [
    (import ./decision-model-server/package.nix {inherit pkgs;})
  ];
}
