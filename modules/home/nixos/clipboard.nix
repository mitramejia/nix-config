{
  config,
  lib,
  pkgs,
  ...
}: let
  lua = lib.generators.mkLuaInline;
  modKey = key: lua ''mod .. " + ${key}"'';
  # Omarchy-style universal clipboard: Ctrl+Insert / Shift+Insert work in GUI
  # apps and terminals alike, so no per-app class detection is needed.
  sendShortcut = mods: key:
    lua ''
      function()
        hl.dispatch(hl.dsp.send_shortcut({ mods = ${builtins.toJSON mods}, key = ${builtins.toJSON key} }))
      end
    '';
  clipboardPaste = pkgs.writeShellScriptBin "clipboard-paste" ''
    # This runs after Noctalia's external picker returns, so paste through
    # Hyprland's Lua IPC entry point.
    ${config.wayland.windowManager.hyprland.package}/bin/hyprctl eval 'hl.dispatch(hl.dsp.send_shortcut({ mods = "SHIFT", key = "Insert" }))'
  '';
in {
  home.packages = [
    pkgs.wl-clipboard
    clipboardPaste
  ];

  # Starts with graphical-session.target, which UWSM manages.
  services.cliphist = {
    enable = true;
    allowImages = true;
    # Keep cliphist's own defaults (750 items) instead of the module's 500.
    extraOptions = [];
  };

  wayland.windowManager.hyprland.settings.bind = [
    {
      _args = [
        (modKey "C")
        (sendShortcut "CTRL" "Insert")
      ];
    }
    {
      _args = [
        (modKey "V")
        (sendShortcut "SHIFT" "Insert")
      ];
    }
    {
      _args = [
        (modKey "X")
        (sendShortcut "CTRL" "X")
      ];
    }
  ];
}
