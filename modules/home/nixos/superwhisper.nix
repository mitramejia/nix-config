{
  config,
  inputs,
  lib,
  pkgs,
  ...
}: let
  inherit (lib) concatStringsSep escapeShellArgs getExe literalExpression mapAttrsToList mkIf mkMerge mkOption types;
  cfg = config.services.superwhisper;
  exe = getExe cfg.package;

  jsonValue = types.oneOf [types.bool types.int types.float types.str (types.listOf types.anything) (types.attrsOf types.anything)];

  # Superwhisper versions its own preferences files and rewrites them, so they
  # cannot be Nix store symlinks. Like Omarchy's installer, drive the CLI, which
  # validates each value and applies it to the running service.
  commands =
    mapAttrsToList (key: value: ["general" "set" key (builtins.toJSON value)]) cfg.settings.general
    ++ mapAttrsToList (key: value: ["audio" "set" key (builtins.toJSON value)]) cfg.settings.audio
    ++ mapAttrsToList (action: chord: ["shortcuts" "set" action chord]) cfg.settings.shortcuts;

  applySettings = pkgs.writeShellScript "superwhisper-apply-settings" ''
    set -u
    # The daemon is Type=simple; wait until it answers before configuring it.
    for _ in $(${pkgs.coreutils}/bin/seq 1 100); do
      ${exe} status >/dev/null 2>&1 && break
      ${pkgs.coreutils}/bin/sleep 0.1
    done
    failed=0
    run() {
      if ! ${exe} "$@" >/dev/null; then
        echo "superwhisper $* failed" >&2
        failed=1
      fi
    }
    ${concatStringsSep "\n" (map (args: "run ${escapeShellArgs args}") commands)}
    exit "$failed"
  '';

  hyprBindings = "${config.xdg.configHome}/hypr/bindings.lua";
in {
  imports = [inputs.superwhisper.homeManagerModules.default];

  options.services.superwhisper.settings = {
    general = mkOption {
      type = types.attrsOf jsonValue;
      default = {};
      example = literalExpression ''{ language = "auto"; tone = "casual"; }'';
      description = "Values for `superwhisper general set KEY JSON_VALUE`.";
    };
    audio = mkOption {
      type = types.attrsOf jsonValue;
      default = {};
      example = literalExpression ''{ enableSoundEffects = false; }'';
      description = "Values for `superwhisper audio set KEY JSON_VALUE`.";
    };
    shortcuts = mkOption {
      type = types.attrsOf types.str;
      default = {};
      example = literalExpression ''{ hold = "RightSuper"; toggle = "none"; }'';
      description = "Chords for `superwhisper shortcuts set ACTION CHORD`; `none` disables one.";
    };
  };

  config = mkIf cfg.enable (mkMerge [
    {
      # Superwhisper's native Hyprland shortcuts live in a block it manages in
      # ~/.config/hypr/bindings.lua. Home Manager owns hyprland.lua read-only, so
      # keep bindings.lua as a mutable file and load it from there.
      home.activation.superwhisperHyprBindings = lib.hm.dag.entryAfter ["writeBoundary"] ''
        if [ ! -e ${lib.escapeShellArg hyprBindings} ]; then
          run mkdir -p ${lib.escapeShellArg (dirOf hyprBindings)}
          run touch ${lib.escapeShellArg hyprBindings}
        fi
      '';
      wayland.windowManager.hyprland.extraConfig = ''
        -- Superwhisper writes its shortcut bindings here.
        local superwhisper_bindings = io.open("${hyprBindings}", "r")
        if superwhisper_bindings then
          superwhisper_bindings:close()
          dofile("${hyprBindings}")
        end
      '';
    }

    (mkIf (commands != []) {
      systemd.user.services.superwhisper-settings = {
        Unit = {
          Description = "Apply declarative Superwhisper settings";
          After = ["superwhisper.service"];
          Requires = ["superwhisper.service"];
          # Rerun on switch whenever the declared settings change.
          X-Restart-Triggers = ["${applySettings}"];
        };
        Service = {
          Type = "oneshot";
          RemainAfterExit = true;
          ExecStart = "${applySettings}";
        };
        Install.WantedBy = ["superwhisper.service"];
      };
    })
  ]);
}
