{
  config,
  host,
  pkgs,
  lib,
  ...
}: {
  # Home Manager 26.11 always manages ~/.zprofile, which used to add this
  # directory for login shells.
  home.sessionPath = ["$HOME/.local/bin"];

  programs.zsh = {
    enable = true;
    dotDir = config.home.homeDirectory;
    enableCompletion = true;
    syntaxHighlighting = {
      enable = true;
      highlighters = ["main" "brackets" "pattern" "regexp" "root" "line"];
    };
    historySubstringSearch.enable = true;
    history = {
      ignoreDups = true;
      save = 10000;
      size = 10000;
    };
    autosuggestion.enable = true;
    oh-my-zsh = {
      enable = true;
      plugins = ["node" "git" "aws" "z" "vi-mode" "aliases" "yarn" "nvm" "jenv"];
      theme = "";
    };
    initContent = ''
      # Ctrl+D on an empty prompt must not exit the shell (it closes the Herdr pane).
      setopt IGNORE_EOF

      export PATH="/home/mitra/.local/bin:$PATH"

      if command -v scmpuff 2>&1 >/dev/null
      then
        eval "$(scmpuff init -s)"
      fi
    '';
    shellAliases = import ./shell-aliases.nix {inherit host pkgs lib;};
  };
}
