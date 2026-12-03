{
  pkgs,
  inputs,
  options,
  ...
}: let
  inherit (import ../variables.nix) keyboardLayout;
in {
  imports = [
    ./packages.nix
    ./user.nix
    ./stylix.nix
    ./nix-ld.nix
    ./nh.nix
    ./ollama.nix
    ./tailscale.nix
    ./boot.nix
    ./timezone.nix
    ./starship.nix
    ./thunar.nix
    ./steam.nix
    ./greetd.nix
    ./virtualisation.nix
    inputs.stylix.nixosModules.stylix
  ];

  networking = {
    networkmanager.enable = true;
    networkmanager.plugins = [pkgs.networkmanager-openvpn];
    timeServers = options.networking.timeServers.default ++ ["pool.ntp.org"];
    firewall = {
      enable = false;
      allowedTCPPorts = [80 8081 8082 8080 8083 3000 5000 8000];
    };
  };

  nixpkgs.config.allowUnfree = true;
  xdg.terminal-exec = {
    enable = true;
    settings.default = ["com.mitchellh.ghostty.desktop"];
  };
  fonts.packages = with pkgs; [
    inter
    noto-fonts-color-emoji
    noto-fonts-cjk-sans
    font-awesome
    material-icons
  ];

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
    openssh.enable = true;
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
