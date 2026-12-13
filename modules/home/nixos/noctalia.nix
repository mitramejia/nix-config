{
  config,
  inputs,
  pkgs,
  ...
}: let
  wallpaperImg = "${config.home.homeDirectory}/Pictures/Wallpapers/pexels.jpg";
  wallpaperImgVertical = "${config.home.homeDirectory}/Pictures/Wallpapers/pexels-vertical.jpg";

  system = pkgs.stdenv.hostPlatform.system;
  noctaliaPackage = inputs.noctalia.packages.${system}.default;

  # Plugin code is loaded into the shell process, so take it only from pinned,
  # hash-checked inputs. Declaring any source replaces Noctalia's two default
  # git sources, which it otherwise clones at startup and re-fetches every six
  # hours at whatever revision the remote catalog.toml names. "path" sources are
  # read straight from the store and never touched by git. The store paths carry
  # no interpolation into the checked-in TOML, hence this appended fragment.
  pluginSources = pkgs.writeText "noctalia-plugin-sources.toml" ''
    [[plugins.source]]
    name = "official"
    kind = "path"
    location = "${inputs.noctalia-official-plugins}"
    enabled = true

    [[plugins.source]]
    name = "community"
    kind = "path"
    location = "${inputs.noctalia-community-plugins}"
    enabled = true
  '';

  noctaliaSettings = pkgs.runCommand "noctalia-settings.toml" {} ''
    cat ${./noctalia-settings.toml} > "$out"
    printf '\n' >> "$out"
    cat ${pluginSources} >> "$out"
  '';

  restartNoctalia = pkgs.writeShellScriptBin "restart.noctalia" ''
    set -euo pipefail

    list_target_pids() {
      ${pkgs.procps}/bin/ps -eo pid=,cmd= | while read -r pid cmd; do
        [ "$pid" = "$$" ] && continue

        if [[ "$cmd" =~ (^|/)noctalia([[:space:]]|$) ]] ||
           [[ "$cmd" =~ (^|/)noctalia-shell([[:space:]]|$) ]] ||
           [[ "$cmd" =~ (^|[[:space:]])(qs|quickshell)([[:space:]]).*-c(=|[[:space:]])?noctalia-shell([[:space:]]|$) ]]; then
          printf '%s\n' "$pid"
        fi
      done
    }

    terminate_targets() {
      mapfile -t pids < <(list_target_pids || true)
      if ((''${#pids[@]} > 0)); then
        kill -TERM "''${pids[@]}" 2>/dev/null || true
      fi

      for _ in {1..15}; do
        mapfile -t left < <(list_target_pids || true)
        ((''${#left[@]} == 0)) && return
        ${pkgs.coreutils}/bin/sleep 0.2
      done

      if ((''${#left[@]} > 0)); then
        kill -KILL "''${left[@]}" 2>/dev/null || true
      fi
    }

    start_noctalia() {
      ${pkgs.util-linux}/bin/setsid -f ${noctaliaPackage}/bin/noctalia >/dev/null 2>&1
    }

    terminate_targets
    start_noctalia
  '';

  setNoctaliaWallpapers = pkgs.writeShellScriptBin "set-noctalia-wallpapers" ''
    set -euo pipefail

    wait_for_noctalia() {
      for _ in {1..50}; do
        if ${noctaliaPackage}/bin/noctalia msg wallpaper-get >/dev/null 2>&1; then
          return 0
        fi
        ${pkgs.coreutils}/bin/sleep 0.2
      done
      echo "set-noctalia-wallpapers: noctalia IPC unavailable" >&2
      exit 1
    }

    wait_for_noctalia
    ${noctaliaPackage}/bin/noctalia msg wallpaper-set DP-1 "${wallpaperImg}"
    ${noctaliaPackage}/bin/noctalia msg wallpaper-set DP-2 "${wallpaperImgVertical}"
  '';

  persistNoctaliaSettings = pkgs.writeShellScriptBin "persist-noctalia-settings" ''
    set -euo pipefail

    target_file="''${1:-}"

    if [ -z "$target_file" ]; then
      echo "Usage: persist-noctalia-settings <target-settings.toml>" >&2
      exit 2
    fi

    temporary_file="$(${pkgs.coreutils}/bin/mktemp)"
    trap '${pkgs.coreutils}/bin/rm -f "$temporary_file"' EXIT

    ${noctaliaPackage}/bin/noctalia config export merged > "$temporary_file"
    ${pkgs.coreutils}/bin/install -D -m 0644 "$temporary_file" "$target_file"
    echo "Saved effective Noctalia settings to $target_file"
  '';
in {
  imports = [
    inputs.noctalia.homeModules.default
  ];

  programs.noctalia = {
    enable = true;
    # Let Noctalia follow the Wayland session target and restart on failure
    # instead of relying on an unobserved Hyprland exec-once process.
    systemd.enable = true;
    package = noctaliaPackage;
    # Declarative baseline. Noctalia owns the higher-precedence UI state at
    # ~/.local/state/noctalia/settings.toml; never seed that file on activation.
    # That overlay deep-merges per key, so [plugins] keys it does not mention
    # (source, auto_update) keep the values set here.
    settings = noctaliaSettings;
  };

  home.packages = [
    persistNoctaliaSettings
    restartNoctalia
    setNoctaliaWallpapers
  ];

  xdg.desktopEntries = {
    slack = {
      name = "Slack";
      genericName = "Team communication";
      comment = "Launch Slack";
      exec = "${pkgs.slack}/bin/slack -s %U";
      icon = "${pkgs.slack}/share/icons/hicolor/512x512/apps/slack.png";
      terminal = false;
      categories = [
        "Network"
        "InstantMessaging"
      ];
      mimeType = ["x-scheme-handler/slack"];
    };

    media-play-pause = {
      name = "Media Play/Pause";
      genericName = "Media control";
      comment = "Toggle playback for the active media player";
      exec = "${pkgs.playerctl}/bin/playerctl play-pause";
      icon = "media-playback-start";
      terminal = false;
      categories = ["AudioVideo"];
    };

    media-next = {
      name = "Media Next";
      genericName = "Media control";
      comment = "Skip to the next track";
      exec = "${pkgs.playerctl}/bin/playerctl next";
      icon = "media-skip-forward";
      terminal = false;
      categories = ["AudioVideo"];
    };

    media-previous = {
      name = "Media Previous";
      genericName = "Media control";
      comment = "Skip to the previous track";
      exec = "${pkgs.playerctl}/bin/playerctl previous";
      icon = "media-skip-backward";
      terminal = false;
      categories = ["AudioVideo"];
    };
  };
}
