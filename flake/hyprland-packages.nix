{
  inputs,
  host,
  pkgs,
}: let
  hyprlandInputPkgs = inputs.hyprland.packages.${host.system};
  patchedHyprlandGuiutils =
    inputs.hyprland.inputs.hyprland-guiutils.packages.${host.system}.hyprland-guiutils.overrideAttrs
    (old: {
      nativeBuildInputs = (old.nativeBuildInputs or []) ++ [pkgs.pkg-config];
      buildInputs = (old.buildInputs or []) ++ [pkgs.pango];
      preConfigure =
        (old.preConfigure or "")
        + ''
          export NIX_CFLAGS_COMPILE="$NIX_CFLAGS_COMPILE $(pkg-config --cflags pango)"
        '';
    });
in
  hyprlandInputPkgs
  // {
    hyprland = hyprlandInputPkgs.hyprland.override {
      hyprland-guiutils = patchedHyprlandGuiutils;
    };
  }
