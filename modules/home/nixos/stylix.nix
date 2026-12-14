{
  stylix.targets = {
    kitty.enable = false;
    ghostty.enable = false;
    waybar.enable = false;
    hyprland.enable = false;
    noctalia-shell.enable = false;
    # Stylix 26.11 adds a Noctalia v5 target; the settings file stays ours.
    noctalia.enable = false;
    # Leave opencode alone: this target manages tui.json, which opencode
    # rewrites at runtime (the vim plugin toggle persists there).
    opencode.enable = false;
    firefox.profileNames = ["default"];
    yazi.enable = true;
  };
}
