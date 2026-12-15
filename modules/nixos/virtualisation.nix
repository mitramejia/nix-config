{
  host,
  pkgs,
  ...
}: {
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
        # /etc/profile, so home/nixos/docker.nix re-exports it in two layers:
        # `systemd.user.sessionVariables` for anything the graphical session
        # launches, and ~/.zshenv as a fallback for shells.
        setSocketVariable = true;
      };

      # Deliberately no `ip = "127.0.0.1"` default binding address. The live
      # knob would be `rootless.daemon.settings.ip` -- `daemon.settings` here
      # configures the now-disabled rootful daemon -- and it would take effect,
      # because the nat mapper resolves a binding's host IP and hands it to
      # RootlessKit as the parent IP. It is skipped as both unnecessary and
      # insufficient: unnecessary because RootlessKit publishes a port as an
      # ordinary listening socket in the host namespace, which
      # `networking.firewall` in default.nix filters on INPUT like any other
      # port, and insufficient because it only sets the default bridge's
      # DefaultBindingIP, which the per-project networks docker-compose creates
      # never see. Publish as `-p 127.0.0.1:8080:80` when a port must stay off
      # the tailnet, whose interface tailscale.nix trusts.
    };

    podman.enable = false;
  };

  # The rootless unit is a global user unit (WantedBy=default.target), so every
  # user manager starts it, including the greeter's, where it fails at each
  # login. Restrict it to the owner; this merges with upstream's
  # ConditionUser=!root, and systemd requires both.
  systemd.user.services.docker.unitConfig.ConditionUser = [host.username];

  programs = {
    virt-manager.enable = true;
    dconf.enable = true;
  };
}
