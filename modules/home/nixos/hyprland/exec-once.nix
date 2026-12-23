{
  config,
  lib,
  pkgs,
  ...
}: let
  startupCommands = [
    # Required: Home Manager's Hyprland systemd integration is disabled under
    # UWSM (session.nix), so this is what exports the session environment.
    "dbus-update-activation-environment --all --systemd WAYLAND_DISPLAY XDG_CURRENT_DESKTOP"
    "systemctl --user import-environment WAYLAND_DISPLAY XDG_CURRENT_DESKTOP"
    "nm-applet --indicator"
    "blueman-applet"
    "lxqt-policykit-agent"
  ];

  # "silent" places each window on its workspace without switching to it. Without
  # it every launch yanks focus, and apps that map before the previous switch
  # finishes land on whichever workspace is current.
  workspaceStartupCommands = config.private.hyprlandWorkspaceIntent.startupCommands or [];

  startupCommand = command: "  hl.exec_cmd(${builtins.toJSON command})\n";
  workspaceStartupCommand = {
    workspace,
    command,
  }: "  hl.exec_cmd(${builtins.toJSON command}, { workspace = ${builtins.toJSON "${workspace} silent"} })\n";
  workspaceStartupLua = lib.concatMapStrings workspaceStartupCommand workspaceStartupCommands;
  workspaceStartupCheck = assert lib.assertMsg (workspaceStartupLua == "  hl.exec_cmd(\"zen-beta\", { workspace = \"1 silent\" })\n  hl.exec_cmd(\"ghostty -e herdr --session 2\", { workspace = \"2 silent\" })\n  hl.exec_cmd(\"ghostty -e herdr --session 3\", { workspace = \"3 silent\" })\n  hl.exec_cmd(\"zapzap\", { workspace = \"5 silent\" })\n  hl.exec_cmd(\"obsidian\", { workspace = \"6 silent\" })\n  hl.exec_cmd(\"cider-appimage\", { workspace = \"7 silent\" })\n  hl.exec_cmd(\"ghostty\", { workspace = \"9 silent\" })\n") "Hyprland exec-once must preserve workspace startup Lua.";
    pkgs.runCommand "hyprland-workspace-startup-lua" {} "mkdir -p $out";
in {
  options.private.hyprlandExecOnce.workspaceStartupCheck = lib.mkOption {
    type = lib.types.package;
    internal = true;
    description = "Focused exec-once workspace startup Lua verification result.";
  };

  # Noctalia is deliberately absent: its Home Manager user service owns its
  # startup, restart, and Wayland-session lifecycle under UWSM.
  config = {
    wayland.windowManager.hyprland.settings.on = {
      _args = [
        "hyprland.start"
        (lib.generators.mkLuaInline (
          "function()\n"
          # `hl.dsp.exec_cmd` builds a dispatcher for `hl.bind`; it does not run
          # in an event callback. `hl.exec_cmd` launches each command here, and
          # its rule table replaces legacy `[workspace N] command` syntax.
          + lib.concatMapStrings startupCommand startupCommands
          + workspaceStartupLua
          + "end"
        ))
      ];
    };

    private.hyprlandExecOnce.workspaceStartupCheck = workspaceStartupCheck;
  };
}
