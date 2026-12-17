{
  pkgs,
  inputs,
  options,
  ...
}: let
  inherit (import ../variables.nix) keyboardLayout;
in {
  imports = [
    ../fonts.nix
    ./chromium.nix
    ./packages.nix
    ./user.nix
    ./stylix.nix
    ./nix-ld.nix
    ./nh.nix
    ./ollama.nix
    ./llama-cpp.nix
    ./tailscale.nix
    ./boot.nix
    ./timezone.nix
    ./starship.nix
    ./thunar.nix
    ./steam.nix
    ./greetd.nix
    ./yubikey.nix
    ./virtualisation.nix
    inputs.stylix.nixosModules.stylix
  ];

  networking = {
    networkmanager.enable = true;
    networkmanager.plugins = [pkgs.networkmanager-openvpn];
    timeServers = options.networking.timeServers.default ++ ["pool.ntp.org"];
    # No TCP ports are opened to the LAN or WAN. Dev servers are reached over
    # the tailnet, whose interface is trusted in tailscale.nix, and Avahi opens
    # its own mDNS port through `services.avahi.openFirewall`.
    firewall.enable = true;
    # NixOS 26.11 defaults to loose; keep strict. Tailscale's
    # useRoutingFeatures sets loose and will conflict here if enabled.
    firewall.checkReversePath = "strict";
  };

  nixpkgs.config.allowUnfree = true;
  xdg.terminal-exec = {
    enable = true;
    settings.default = ["com.mitchellh.ghostty.desktop"];
  };

  services = {
    xserver = {
      enable = false;
      xkb = {
        layout = keyboardLayout;
        variant = "";
      };
    };
    smartd = {
      enable = false;
      autodetect = true;
    };
    libinput.enable = true;
    fstrim.enable = true;
    gvfs.enable = true;
    # No inbound SSH to this desktop. No authorized_keys was ever set up, so
    # password auth on port 22 was the only way in. This is the sshd daemon
    # only: the ssh client and the git-over-SSH keys in ~/.ssh still work.
    openssh.enable = false;
    usbmuxd.enable = true;
    flatpak = {
      enable = true;
      # Notion ships its official Linux app from its own Flatpak repo.
      remotes = [
        {
          name = "flathub";
          location = "https://dl.flathub.org/repo/flathub.flatpakrepo";
        }
        {
          name = "notion";
          location = "https://app.linux-packages.notion.com/notion.flatpakrepo";
        }
      ];
      packages = [
        "com.stremio.Stremio"
        {
          appId = "com.notion.app.desktop.notion";
          origin = "notion";
        }
      ];
    };
    avahi = {
      enable = true;
      nssmdns4 = true;
      openFirewall = true;
    };
    pipewire = {
      enable = true;
      alsa.enable = true;
      alsa.support32Bit = true;
      pulse.enable = true;
      wireplumber.enable = true;
    };
    udev.packages = [pkgs.yubikey-personalization];
    upower.enable = true;
    power-profiles-daemon.enable = true;
    rpcbind.enable = false;
    nfs.server.enable = false;
  };

  services.blueman.enable = true;
  services.pulseaudio.enable = false;
  zramSwap.enable = true;

  # Apply the balanced power profile at boot. power-profiles-daemon does not
  # persist the profile across reboots on its own.
  systemd.services.power-profile-balanced = {
    description = "Set power profile to balanced";
    wantedBy = ["multi-user.target"];
    after = ["power-profiles-daemon.service"];
    requires = ["power-profiles-daemon.service"];
    serviceConfig = {
      Type = "oneshot";
      RemainAfterExit = true;
      ExecStart = "${pkgs.power-profiles-daemon}/bin/powerprofilesctl set balanced";
    };
  };

  security = {
    rtkit.enable = true;
    polkit = {
      enable = true;
      extraConfig = ''
        polkit.addRule(function(action, subject) {
          if (
            subject.isInGroup("users")
              && (
                action.id == "org.freedesktop.login1.reboot" ||
                action.id == "org.freedesktop.login1.reboot-multiple-sessions" ||
                action.id == "org.freedesktop.login1.power-off" ||
                action.id == "org.freedesktop.login1.power-off-multiple-sessions"
              )
            )
          {
            return polkit.Result.YES;
          }
        })
      '';
    };
  };

  nix.settings = {
    auto-optimise-store = true;
    download-attempts = 10;
    experimental-features = ["nix-command" "flakes"];
    http-connections = 12;
    max-jobs = 12;
    max-substitution-jobs = 12;
    substituters = ["https://hyprland.cachix.org"];
    trusted-public-keys = ["hyprland.cachix.org-1:a7pgxzMz7+chwVL3/pzj6jIBMioiJM7ypFP8PwtkuGc="];
  };

  console.keyMap = keyboardLayout;
}
