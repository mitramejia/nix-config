{host, ...}: {
  sv = "sudo nvim";
  open = "xdg-open";
  fr = "nh os switch --hostname ${host.key} ${host.nixConfig}";
  # A full flake update can replace systemd and re-exec the user manager.
  # Activate it at the next boot instead of interrupting Hyprland live.
  # tack 2.x must be installed before updating pins.
  fu = "(cd ${host.nixConfig} && tack update && nh os boot --ask --hostname ${host.key} .)";
  ncg = "nix-collect-garbage --delete-older-than 15d && sudo nix-collect-garbage --delete-older-than 15d && sudo /run/current-system/bin/switch-to-configuration boot";
  top = "btop";
  copy = "wl-copy";
}
