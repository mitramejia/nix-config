{pkgs, ...}: {
  # Only enable either docker or podman -- Not both
  virtualisation = {
    libvirtd.enable = false;

    docker = {
      # The rootful daemon's socket is root-equivalent: every member of the
      # `docker` group can `docker run --privileged -v /:/host` and own the
      # machine without passing a single PAM check, walking straight past the
      # YubiKey touch and password that sudo and polkit demand. The rootless
      # daemon runs as the user inside its own user namespace instead, so a
      # container is never more privileged than the user who started it.
      enable = false;
      rootless = {
        enable = true;
        # Exports DOCKER_HOST=unix://$XDG_RUNTIME_DIR/docker.sock from
        # /etc/set-environment. Only bash-family login shells read that, via
        # /etc/profile, so home/nixos/docker.nix repeats it for zsh.
        setSocketVariable = true;
      };

      # Deliberately no `daemon.settings.ip = "127.0.0.1"`. That setting only
      # matters for the rootful daemon, which publishes ports by writing its
      # own nat and FORWARD rules and so reaches the LAN behind the firewall's
      # back. RootlessKit writes those rules inside its own network namespace
      # and publishes a port as an ordinary listening socket in the host
      # namespace, so `networking.firewall` in default.nix filters it like any
      # other port. It would also only cover the default bridge, not the
      # per-project networks docker-compose creates. Publish as
      # `-p 127.0.0.1:8080:80` when a port must stay off the tailnet, whose
      # interface tailscale.nix trusts.
    };

    podman.enable = false;
  };

  programs = {
    virt-manager.enable = true;
    dconf.enable = true;
  };
}
