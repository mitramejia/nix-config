{
  host,
  inputs,
  lib,
  ...
}: {
  imports = [
    ../fonts.nix
    ./dock
    ./home-manager.nix
    ./homebrew.nix
    ./user.nix
  ];

  # Determinate Nix owns the Nix installation and daemon on this host.
  nix.enable = false;

  # Keep the Mac from sleeping while on AC power so Rex stays reachable remotely.
  # nix-darwin's power.sleep has no per-power-source option, so pmset -c is used.
  # Battery (-b) behavior is untouched.
  system.activationScripts.postActivation.text = lib.mkAfter ''
    /usr/bin/pmset -c sleep 0 disksleep 0
  '';

  # Touch ID for sudo, without reattach: a prompt raised by a background process
  # or inside a terminal multiplexer cannot be satisfied by a single match.
  security.pam.services.sudo_local = {
    touchIdAuth = true;
    # Keep Touch ID usable from Herdr and tmux panes; without reattach the
    # prompt cannot surface from a process outside the foreground GUI session
    # and sudo falls back to a typed password. The timestamp_timeout=0 below
    # is what removes the reusable-authorization window.
    reattach = true;
  };

  # One touch authorizes one command. Without this, the sudo timestamp lets the
  # same session keep running root commands unprompted for the default window.
  # Writes /etc/sudoers.d/10-nix-darwin-extra-config, separate from the
  # /etc/pam.d/sudo_local that sudo_local above renders.
  security.sudo.extraConfig = ''
    Defaults timestamp_timeout=0
  '';

  nixpkgs = {
    config = {
      allowUnfree = true;
      allowInsecure = false;
    };
    overlays = [
      (final: prev: {
        direnv = prev.direnv.overrideAttrs (_: {
          doCheck = false;
        });
      })
    ];
  };

  system = {
    checks.verifyNixPath = false;
    primaryUser = host.username;
    defaults = {
      NSGlobalDomain = {
        AppleShowAllExtensions = true;
        ApplePressAndHoldEnabled = false;
        KeyRepeat = 2;
        InitialKeyRepeat = 15;
        "com.apple.mouse.tapBehavior" = 1;
        "com.apple.sound.beep.volume" = 0.0;
        "com.apple.sound.beep.feedback" = 0;
      };
      dock = {
        autohide = true;
        show-recents = true;
        launchanim = true;
        orientation = "bottom";
        tilesize = 48;
      };
      finder = {
        AppleShowAllExtensions = true;
        ShowPathbar = true;
        _FXShowPosixPathInTitle = false;
      };
      trackpad = {
        Clicking = true;
        TrackpadThreeFingerDrag = true;
      };
    };
  };
}
