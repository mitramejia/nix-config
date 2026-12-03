{host, ...}: {
  services.tailscale = {
    enable = true;
    # Lets the user-level tray app and CLI manage Tailscale without sudo.
    extraSetFlags = ["--operator=${host.username}"];
  };
}
