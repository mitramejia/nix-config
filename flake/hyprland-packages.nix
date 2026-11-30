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
    # Home Manager still overrides hyprland, which the upstream portal
    # no longer takes. Keep Hyprland's pinned portal and its dependencies.
    xdg-desktop-portal-hyprland =
      hyprlandInputPkgs.xdg-desktop-portal-hyprland
      // {
        override = args:
          hyprlandInputPkgs.xdg-desktop-portal-hyprland.override
          (builtins.removeAttrs args ["hyprland"]);
      };
  }
