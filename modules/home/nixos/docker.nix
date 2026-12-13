_: {
  # `virtualisation.docker.rootless.setSocketVariable` exports DOCKER_HOST from
  # /etc/set-environment, but only bash-family login shells reach that file,
  # through /etc/profile. `programs.zsh.enable` is off system-wide, so NixOS
  # writes no /etc/zshenv to source it and zsh -- the login shell here -- would
  # never see the variable, leaving the docker CLI, docker-compose and
  # lazydocker looking for the removed rootful socket at /var/run/docker.sock.
  #
  # Two layers, because neither covers the other's processes. Home Manager
  # writes this one to ~/.config/environment.d/10-home-manager.conf, which the
  # user systemd manager reads at startup and expands against its own
  # environment, where XDG_RUNTIME_DIR is already set -- hence the literal
  # ${XDG_RUNTIME_DIR} below. nixos/greetd.nix hands the graphical session to
  # UWSM, so Hyprland and everything it launches (keybinds, .desktop entries,
  # IDEs with Docker integration, user units) inherit it without a shell.
  systemd.user.sessionVariables.DOCKER_HOST = "unix://\${XDG_RUNTIME_DIR}/docker.sock";

  # ~/.zshenv runs for every zsh, interactive or not, including those started
  # before or outside the user manager's environment. Guarded like the NixOS
  # module so an inherited or deliberate DOCKER_HOST still wins. Note that a
  # set DOCKER_HOST disables context selection: in docker/cli 29.9.3
  # `resolveContextName` returns the default context as soon as DOCKER_HOST is
  # non-empty, before it looks at DOCKER_CONTEXT or the config file's
  # CurrentContext, so `docker context use <name>` and DOCKER_CONTEXT are both
  # silently ignored. Only `docker --context <name>` and `-H` override it.
  programs.zsh.envExtra = ''
    if [ -z "$DOCKER_HOST" ] && [ -n "$XDG_RUNTIME_DIR" ]; then
      export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"
    fi
  '';
}
