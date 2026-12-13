{
  config,
  host,
  inputs,
  ...
}: {
  nix-homebrew = {
    enable = true;
    user = host.username;
    autoMigrate = true;
    mutableTaps = false;
    # nix-homebrew only exports HOMEBREW_NO_INSTALL_FROM_API when the core tap is
    # pinned; set it explicitly so cask metadata stays tap-sourced regardless.
    extraEnv.HOMEBREW_NO_INSTALL_FROM_API = "1";
    taps = {
      "homebrew/homebrew-core" = inputs.homebrew-core;
      "homebrew/homebrew-cask" = inputs.homebrew-cask;
      "homebrew/homebrew-bundle" = inputs.homebrew-bundle;
    };
  };

  homebrew = {
    enable = true;
    taps = builtins.attrNames config.nix-homebrew.taps;
    casks = import ./casks.nix;
    onActivation.cleanup = "uninstall";
  };
}
