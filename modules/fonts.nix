# System fonts shared by the NixOS and nix-darwin hosts.
{pkgs, ...}: {
  fonts.packages = with pkgs; [
    nerd-fonts.jetbrains-mono
    inter
    noto-fonts-color-emoji
    noto-fonts-cjk-sans
    font-awesome
    material-icons
  ];
}
