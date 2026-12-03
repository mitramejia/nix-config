{
  imports = [
    ./hyprland
    ./clipboard.nix
    ./terminal-shortcuts.nix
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
      # Hold Right Super to dictate, through Superwhisper's own Hyprland
      # bindings. Left Super stays free for every other Super shortcut.
      shortcuts = {
        hold = "RightSuper";
        toggle = "none";
      };
      general.language = "auto";
    };
  };
}
