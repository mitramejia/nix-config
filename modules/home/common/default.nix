{...}: {
  imports = [
    ./agent-skills.nix
    ./bat.nix
    ./claude.nix
    ./codex
    ./decision-model-server.nix
    ./direnv.nix
    ./eza.nix
    ./gh.nix
    ./ghostty.nix
    ./git.nix
    ./herdr.nix
    ./ideavim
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
