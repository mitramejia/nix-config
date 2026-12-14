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
      keybind = [
        "ctrl+insert=copy_to_clipboard"
        "shift+insert=paste_from_clipboard"
      ];
    };
  };
}
