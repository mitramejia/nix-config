{pkgs, ...}: {
  programs.ghostty = {
    enable = true;
    # The macOS application is installed by Homebrew; Home Manager owns its config.
    package =
      if pkgs.stdenv.hostPlatform.isDarwin
      then null
      else pkgs.ghostty;
    enableZshIntegration = true;
    settings = {
      font-family = "JetBrainsMono Nerd Font Mono";
      font-size =
        if pkgs.stdenv.hostPlatform.isDarwin
        then 14
        else 11.5;
      adjust-cell-width = "2%";
      window-padding-x = 14;
      window-padding-y = 14;
      confirm-close-surface = false;
      bell-features = "no-system,no-audio,no-attention,no-title,no-border";
      theme = "light:Catppuccin Latte,dark:Catppuccin Mocha";
      # No clipboard keybinds: ctrl+insert, shift+insert, ctrl+shift+c and
      # ctrl+shift+v are all Ghostty defaults (`ghostty +list-keybinds`).
    };
  };
}
