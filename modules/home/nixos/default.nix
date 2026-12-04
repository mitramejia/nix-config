{
  imports = [
    ./hyprland
    ./clipboard.nix
    ./neovim.nix
    ./neomutt.nix
    ./android.nix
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
      # Push-to-talk is a plain Hyprland bind (hyprland/binds.nix); disable
      # Superwhisper's own so both don't fire.
      shortcuts = {
        hold = "none";
        toggle = "none";
      };
      general.language = "auto";
    };
  };
}
