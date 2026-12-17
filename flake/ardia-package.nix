# The ardia flake's wrapper execs lib/ardia/chrome directly, skipping
# ardia-launch. Since 0.2.51 the launcher must pick the ozone platform, share
# the Wayland display and point Chromium at ~/.config/ardia, or the app host
# refuses to start. NixOS allows user namespaces, so the launcher's sandbox
# check passes and it just execs the browser.
#
# Shared so the system package list and the Home Manager desktop entry install
# and launch the same build.
{
  inputs,
  host,
  pkgs,
}:
inputs.ardia.packages.${host.system}.ardia.overrideAttrs (old: let
  from = "makeWrapper $out/lib/ardia/chrome ";
in {
  postFixup = assert pkgs.lib.assertMsg (pkgs.lib.hasInfix from old.postFixup) "ardia: wrapper target changed upstream; revisit the ardia-launch override.";
    builtins.replaceStrings [from] ["makeWrapper $out/lib/ardia/ardia-launch "] old.postFixup;
})
