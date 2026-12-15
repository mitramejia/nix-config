# Shared application-class taxonomy for Hyprland.
#
# Single source of truth consumed by:
#   - hyprland/window-rules.nix — turns each list into a tagging rule regex.
#   - ../clipboard.nix          — picks the clipboard chord from the focused
#                                 window's class.
#
# Plain data, not a Home Manager module: import it, never add it to `imports`.
{
  # Exact Wayland app-id / X11 class names.
  terminal = [
    "org.wezfurlong.wezterm"
    "Alacritty"
    "com.mitchellh.ghostty"
    "kitty"
    "kitty-dropterm"
  ];

  # Exact Wayland app-id / X11 class names. Case-variant and optional-suffix
  # browser classes (Brave-browser, [Ff]irefox, [Gg]oogle-chrome, …) stay as
  # hand-written regexes in window-rules.nix; a literal list cannot express them.
  browser = [
    "ardia"
    "brave"
    "zen"
    "zen-beta"
  ];
}
