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

  mkCliphistWatcher = type: description: {
    Unit = {
      Description = description;
      After = ["hyprland-session.target"];
      PartOf = ["hyprland-session.target"];
    };

    Service = {
      ExecStart = "${pkgs.wl-clipboard}/bin/wl-paste --type ${type} --watch ${pkgs.cliphist}/bin/cliphist store";
      Restart = "on-failure";
    };

    Install.WantedBy = ["hyprland-session.target"];
  };
in {
  home.packages = [
    pkgs.cliphist
    pkgs.wl-clipboard
    clipboardPaste
  ];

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

  systemd.user.services = {
    cliphist-text = mkCliphistWatcher "text" "Clipboard history watcher for text";
    cliphist-image = mkCliphistWatcher "image" "Clipboard history watcher for images";
  };
}
