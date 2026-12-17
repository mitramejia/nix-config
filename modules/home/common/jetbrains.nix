{
  lib,
  pkgs,
  ...
}: let
  # Command name -> Toolbox product code and optional extra JVM options.
  # Add an IDE here to get its launcher.
  ides = {
    idea.code = "IU";
    # RustRover on Hyprland hangs at startup under the native Wayland AWT
    # toolkit and never opens a window; run it through XWayland instead.
    # IDEA and WebStorm are unaffected. Linux only.
    rustrover = {
      code = "RR";
      vmOptions = ["-Dawt.toolkit.name=XToolkit"];
    };
    webstorm.code = "WS";
  };

  # Toolbox's generated launcher scripts start with `#!/bin/bash`, which does
  # not exist on NixOS, and Toolbox can switch them off entirely. These
  # wrappers resolve the install from Toolbox's state.json on both platforms.
  launcher = pkgs.writeShellApplication {
    name = "jetbrains-launch";
    # setsid comes from util-linux, which only builds on Linux; the macOS
    # path goes through `open`, which already detaches.
    runtimeInputs =
      [pkgs.coreutils pkgs.jq]
      ++ lib.optional pkgs.stdenv.hostPlatform.isLinux pkgs.util-linux;
    text = builtins.readFile ./scripts/jetbrains-launch;
  };

  # `<NAME>_VM_OPTIONS` points the IDE at an options file that replaces the
  # per-user .vmoptions (which only held Toolbox bookkeeping and the heap size).
  wrappers = lib.mapAttrsToList (command: ide: let
    vmOptions = lib.optionals pkgs.stdenv.hostPlatform.isLinux (ide.vmOptions or []);
    vmOptionsFile = pkgs.writeText "${command}.vmoptions" (lib.concatLines vmOptions);
  in
    pkgs.writeShellScriptBin command ''
      ${lib.optionalString (vmOptions != []) ''
        export ${lib.toUpper command}_VM_OPTIONS=${vmOptionsFile}
      ''}exec ${lib.getExe launcher} ${command} ${ide.code} "$@"
    '')
  ides;
in {
  home.packages = wrappers;
}
