{
  config,
  lib,
  pkgs,
  ...
}: let
  lua = lib.generators.mkLuaInline;
  modKey = key: lua ''mod .. " + ${key}"'';
  appClasses = import ./hyprland/app-classes.nix;
  indent = prefix: text:
    lib.concatMapStringsSep "\n" (line:
      if line == ""
      then ""
      else prefix + line) (lib.splitString "\n" (lib.removeSuffix "\n" text));

  # Mac-style universal clipboard: Super+C/V/X inject the chord the focused
  # window actually understands.
  #
  # Chromium clients ignore injected Insert chords — verified live against an
  # Ozone/Wayland window, where CTRL+C/V/X all worked but CTRL+Insert,
  # SHIFT+Insert and raw code:118 were inert — so the chord is selected from
  # the window class instead: CTRL+<key> for GUI apps, CTRL+SHIFT+<key> for
  # terminals. The class list comes from hyprland/app-classes.nix, the same
  # source window-rules.nix tags from; Hyprland's own tags are unusable here
  # because rule-applied tags are stored with a trailing "*".
  #
  # The press is split into explicit down/up states 50 ms apart: a single
  # send_shortcut can leave Hyprland holding synthetic key state, which then
  # repeats (hyprwm/Hyprland#14099).
  #
  # The chord is targeted at the focused window explicitly. Omitting `window`
  # makes Hyprland skip setKeyboardFocus and the synthetic key never reaches
  # Chromium clients at all — verified live: with a target CTRL+C copied, with
  # no target neither send_key_state nor send_shortcut did anything. The
  # address is captured up front so the delayed "up" lands on the same window.
  #
  # The nil-target fallback is effectively unreachable: with a Noctalia panel
  # focused, hl.get_window("activewindow") still returns the window behind it
  # (measured), so a focused layer-shell surface receives nothing and the chord
  # goes to that window instead. send_key_state takes only a window selector,
  # so panels cannot be addressed. This does not affect the cliphist picker,
  # which closes before clipboard-paste runs.
  terminalLookup = "{${lib.concatMapStringsSep " " (class: "[${builtins.toJSON class}] = true,") appClasses.terminal}}";
  modsFor = terminalMods:
    if terminalMods == null
    then ''local mods = "CTRL"''
    else ''
      local terminals = ${terminalLookup}
      local class = focused and focused.class
      local mods = (class and terminals[class]) and ${builtins.toJSON terminalMods} or "CTRL"
    '';
  chord = {
    key,
    terminalMods ? "CTRL SHIFT",
  }: ''
    local focused = hl.get_window("activewindow")
    ${lib.removeSuffix "\n" (modsFor terminalMods)}
    local target = focused and ("address:" .. focused.address) or nil
    local function key_state(state)
      local args = { mods = mods, key = ${builtins.toJSON key}, state = state }
      if target then
        args.window = target
      end
      hl.dispatch(hl.dsp.send_key_state(args))
    end
    key_state("down")
    hl.timer(function()
      key_state("up")
    end, { timeout = 50, type = "oneshot" })
  '';
  sendChord = args:
    lua ''
      function()
      ${indent "  " (chord args)}
      end
    '';
  pasteChord = chord {key = "V";};
  clipboardPaste = pkgs.writeShellScriptBin "clipboard-paste" ''
    # This runs after Noctalia's external picker returns, so paste through
    # Hyprland's Lua IPC entry point with the same chord as Super+V.
    ${config.wayland.windowManager.hyprland.package}/bin/hyprctl eval ${lib.escapeShellArg pasteChord}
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
        (sendChord {key = "C";})
      ];
    }
    {
      _args = [
        (modKey "V")
        (sendChord {key = "V";})
      ];
    }
    {
      # Cut has no terminal variant: CTRL+SHIFT+X is not a terminal binding.
      _args = [
        (modKey "X")
        (sendChord {
          key = "X";
          terminalMods = null;
        })
      ];
    }
  ];

  systemd.user.services = {
    cliphist-text = mkCliphistWatcher "text" "Clipboard history watcher for text";
    cliphist-image = mkCliphistWatcher "image" "Clipboard history watcher for images";
  };
}
