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
  ];

  home.file."Pictures/Wallpapers" = {
    source = ../../../assets/wallpapers;
    recursive = true;
  };

  services.espanso.enable = true;

  services.superwhisper = {
    enable = true;
    settings = {
      # Hold Super+D to dictate, through Superwhisper's own Hyprland bindings.
      shortcuts = {
        hold = "Super+D";
        toggle = "none";
      };
      general.language = "auto";
    };
  };
}
