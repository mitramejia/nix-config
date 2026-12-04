{host, ...}: {
  imports = [
    ./android.nix
    ./decision-model-server.nix
    ./git.nix
    ./opencode.nix
    ./packages.nix
    ./shell.nix
    ./ssh.nix
    ./zen-browser.nix
  ];

  home = {
    enableNixpkgsReleaseCheck = false;
    inherit (host) username homeDirectory;
    stateVersion = host.homeStateVersion;
  };
}
