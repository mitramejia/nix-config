{
  imports = [
    ./hyprland
    ./clipboard.nix
    ./neovim.nix
    ./neomutt.nix
    ./android.nix
    ./opencode.nix
    ./packages.nix
    ./noctalia.nix
    ./noctalia-clipboard.nix
    ./zen-browser.nix
    ./virtualisation.nix
    ./stylix.nix
    ./qt.nix
    ./swapy.nix
    ./btop.nix
    ./xdg.nix
    ./yazi.nix
    ./fzf.nix
    ./lazygit.nix
    ./zsh.nix
    ./superwhisper.nix
    ./decision-model-server.nix
    ./unsloth.nix
  ];

  home.file."Pictures/Wallpapers" = {
    source = ../../../assets/wallpapers;
    recursive = true;
  };

  services.espanso.enable = true;
  services.tailscale-systray.enable = true;

  services.superwhisper = {
    enable = true;
    settings = {
      # Push-to-talk is a plain Hyprland bind (hyprland/binds.nix), so
      # Superwhisper's own hold is off. It insists on keeping one recording
      # shortcut, so park toggle on an otherwise unused chord.
      shortcuts = {
        hold = "none";
        toggle = "Super+Shift+F12";
      };
      general.language = "auto";
    };
  };
}
