_: {
  # `virtualisation.docker.rootless.setSocketVariable` exports DOCKER_HOST from
  # /etc/set-environment, but only bash-family login shells reach that file,
  # through /etc/profile. `programs.zsh.enable` is off system-wide, so NixOS
  # writes no /etc/zshenv to source it and zsh -- the login shell here -- would
  # never see the variable, leaving the docker CLI, docker-compose and
  # lazydocker looking for the removed rootful socket at /var/run/docker.sock.
  # Home Manager's ~/.zshenv runs for every zsh, interactive or not. Guarded
  # like the NixOS module so an inherited or deliberate DOCKER_HOST still wins,
  # which keeps `docker context` and remote daemons usable.
  programs.zsh.envExtra = ''
    if [ -z "$DOCKER_HOST" ] && [ -n "$XDG_RUNTIME_DIR" ]; then
      export DOCKER_HOST="unix://$XDG_RUNTIME_DIR/docker.sock"
    fi
  '';
}
