{
  pkgs,
  lib,
  ...
}: let
  isDarwin = pkgs.stdenv.hostPlatform.isDarwin;

  # Accent colors are ANSI palette indices, never fixed RGB, so the output
  # follows the active Ghostty theme (light Catppuccin Latte / dark Mocha).
  blue = "34";
  magenta = "35";
  cyan = "36";
  dim = "90";

  # Each section heading ends with a rule that pads it to a shared width, so
  # all three rules terminate at the same column. Labels must stay ASCII:
  # stringLength counts bytes, not display cells.
  sectionWidth = 48;
  rule = n: lib.strings.replicate n "─";
  section = {
    icon,
    label,
    color,
  }: {
    type = "custom";
    # The 5 covers the two-cell icon, the two spaces after it and the space
    # before the rule.
    format = "{#1}{#${color}}${icon}  ${label} {#0}{#${color}}${rule (sectionWidth - (5 + lib.stringLength label))}";
  };

  # Temperatures need no privileges on Linux; on macOS they come back empty and
  # would leave a dangling separator, so the whole suffix is dropped there.
  tempSuffix =
    if isDarwin
    then ""
    else " · {#0}{temperature}";
in {
  programs.fastfetch = {
    enable = true;
    settings = {
      logo = {
        type = "builtin";
        source =
          if isDarwin
          then "macos"
          else "nixos";
        padding = {
          top = 2;
          left = 2;
          right = 5;
        };
      };

      display = {
        separator = "";
        color.keys = dim;
        # Widest label ("packages", "PA279CDV") is 8 columns, plus a 4-column gap.
        key.width = 12;
        size = {
          binaryPrefix = "iec";
          ndigits = 1;
        };
        temp = {
          ndigits = 0;
          color = {
            green = "32";
            yellow = "33";
            red = "31";
          };
        };
        percent = {
          # Bar plus number, both drawn from the threshold colors below: the
          # number by the overall value, the bar per segment.
          type = 11;
          ndigits = 0;
          color = {
            green = "32";
            yellow = "33";
            red = "31";
          };
        };
        bar = {
          width = 16;
          char = {
            elapsed = "━";
            total = "━";
          };
          border = {
            left = "";
            right = "";
          };
          color.total = dim;
        };
      };

      modules = [
        "break"
        {
          type = "title";
          format = "{#1}{#${blue}}{user-name}{#0}{#${dim}} @ {#0}{#1}{#${cyan}}{host-name}";
        }
        "break"

        (section {
          icon = "󰒓";
          label = "SYSTEM";
          color = blue;
        })
        {
          type = "os";
          key = "os";
          format = "{name} {version-id} {#${dim}}{codename}";
        }
        {
          type = "kernel";
          key = "kernel";
          format = "{sysname} {release}";
        }
        {
          type = "wm";
          key = "desktop";
          format = "{pretty-name} {version} {#${dim}}{protocol-name}";
        }
        {
          type = "terminal";
          key = "terminal";
          format = "{pretty-name} {version}";
        }
        {
          type = "shell";
          key = "shell";
          format = "{pretty-name} {version}";
        }
        {
          type = "packages";
          key = "packages";
          format =
            if isDarwin
            then "{nix-all} {#${dim}}nix ·{#0} {brew-all} {#${dim}}brew"
            else "{nix-all} {#${dim}}nix ·{#0} {flatpak-all} {#${dim}}flatpak";
        }
        {
          type = "uptime";
          key = "uptime";
          format = "{days}d {hours}h {minutes}m";
        }
        "break"

        (section {
          icon = "󰘚";
          label = "HARDWARE";
          color = magenta;
        })
        {
          type = "cpu";
          key = "cpu";
          temp = !isDarwin;
          format = "{name} {#${dim}}{cores-physical}c/{cores-logical}t · {freq-max}${tempSuffix}";
        }
        {
          type = "gpu";
          key = "gpu";
          temp = !isDarwin;
          # Apple Silicon only has an integrated GPU, so hiding that class
          # would leave the row empty there.
          hideType =
            if isDarwin
            then "none"
            else "integrated";
          format = "{name} {#${dim}}{driver}${tempSuffix}";
        }
        {
          type = "display";
          key = "{name}";
          format = "{width}×{height} {#${dim}}{refresh-rate} Hz · {inch}″ · {scale-factor}× scale";
        }
        {
          type = "localip";
          key = "network";
          format = "{ipv4} {#${dim}}{ifname}";
        }
        "break"

        (section {
          icon = "󰓅";
          label = "LOAD";
          color = cyan;
        })
        {
          type = "cpuusage";
          key = "cpu";
          format = "{avg-bar}  {avg}";
        }
        {
          type = "memory";
          key = "memory";
          format = "{percentage-bar}  {percentage}  {#${dim}}{used} / {total}";
        }
        {
          type = "swap";
          key = "swap";
          format = "{percentage-bar}  {percentage}  {#${dim}}{used} / {total}";
        }
        {
          type = "disk";
          key = "disk";
          folders = "/";
          format = "{size-percentage-bar}  {size-percentage}  {#${dim}}{size-used} / {size-total}";
        }
        "break"
        {
          type = "colors";
          key = "palette";
          symbol = "circle";
        }
      ];
    };
  };
}
