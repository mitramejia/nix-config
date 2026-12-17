{...}: {
  imports = [
    ./agent-skills.nix
    ./bat.nix
    ./claude.nix
    ./decision-model-server.nix
    ./direnv.nix
    ./eza.nix
    ./fastfetch.nix
    ./gh.nix
    ./ghostty.nix
    ./git.nix
    ./herdr.nix
    ./ideavim
    ./jetbrains.nix
    ./kitty.nix
    ./neovim.nix
    ./opencode.nix
    ./packages.nix
    ./rtk.nix
    ./shell-aliases.nix
    ./starship.nix
    ./zen-browser.nix
  ];

  programs.home-manager.enable = true;
}
