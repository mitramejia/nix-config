{
  config,
  lib,
  host,
  ...
}: {
  programs.zsh = {
    enable = true;
    enableCompletion = false;
    syntaxHighlighting.enable = true;
    autosuggestion.enable = true;
    autocd = true;
    # Home Manager 26.11 double-quotes cdpath entries, so `~` would not expand.
    cdpath = ["${config.home.homeDirectory}/.local/share/src"];
    oh-my-zsh = {
      enable = true;
      plugins = ["git" "z" "vi-mode" "aliases" "yarn" "macos"];
      theme = "";
      extraConfig = ''
        DISABLE_AUTO_TITLE=true
      '';
    };
    initContent = lib.mkBefore ''
      if [[ -f /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh ]]; then
        . /nix/var/nix/profiles/default/etc/profile.d/nix-daemon.sh
        . /nix/var/nix/profiles/default/etc/profile.d/nix.sh
      fi

      export PATH=$HOME/.pnpm-packages/bin:$HOME/.pnpm-packages:$PATH
      export PATH=$HOME/.npm-packages/bin:$HOME/bin:$PATH
      export PATH=$HOME/.composer/vendor/bin:$PATH
      export PATH=$HOME/.local/share/bin:$PATH
      export PNPM_HOME=~/.pnpm-packages
      export PATH="$HOME/.local/bin:$HOME/.pyenv/versions/3.12.7/bin/:$PATH"
      export PATH="$HOME/Library/Android/sdk/platform-tools:$PATH"
      # rex ships inside the Rex app's server. Versions/Current follows app updates.
      rex_bin_dir="$HOME/Library/Application Support/com.superlogical.rex/RexServer/Versions/Current/Rex Server.app/Contents/MacOS"
      if [ -x "$rex_bin_dir/rex" ]; then export PATH="$rex_bin_dir:$PATH"; fi
      export HISTIGNORE="pwd:ls:cd"

      export ALTERNATE_EDITOR=""
      export EDITOR="vim"

      if command -v scmpuff >/dev/null 2>&1; then
        eval "$(scmpuff init -s)"
      fi
    '';
    # Home Manager 26.11 always manages ~/.zprofile, replacing the hand-written
    # one that ran `brew shellenv`. Keep Homebrew for non-interactive login
    # shells (zsh -lc).
    profileExtra = ''
      eval "$(brew shellenv 2>/dev/null || true)"
    '';
    shellAliases = {
      fr = "nh darwin switch --no-nom --hostname ${host.key} ${host.nixConfig}";
      # --ask pauses before activation so the lock diff can be reviewed first,
      # matching the NixOS alias. --no-nom: nh's bundled nix-output-monitor
      # cannot parse Determinate Nix build logs.
      fu = "(cd ${host.nixConfig} && tack update && nh darwin switch --ask --no-nom --hostname ${host.key} .)";
      ls = lib.mkForce "eza --icons";
      ll = lib.mkForce "eza -lh --icons --grid --group-directories-first";
      la = lib.mkForce "eza -lah --icons --grid --group-directories-first";
      gpf = "git push --force-with-lease origin";
      pa = "pnpm add";
      y = "yarn";
      vim = "nvim";
    };
  };
}
