{
  config,
  host,
  ...
}: {
  services.tailscale = {
    enable = true;
    # Lets the user-level tray app and CLI manage Tailscale without sudo.
    extraSetFlags = ["--operator=${host.username}"];
    # Accept inbound WireGuard on 41641/udp. Without it every peer falls back
    # to a DERP relay, which adds latency and caps throughput.
    openFirewall = true;
  };

  # Tailscale authenticates peers and applies its ACLs before a packet reaches
  # this host, so the tailnet interface is trusted and can reach any local port.
  # Dev servers are therefore reachable from own devices without opening those
  # ports to the LAN. This trusts the tailnet interface only; default.nix opens
  # no TCP ports at all, so the firewall still drops LAN and WAN traffic.
  networking.firewall.trustedInterfaces = [config.services.tailscale.interfaceName];
}
