{
  host,
  hyprlandPkgs,
  inputs,
  pkgs,
  unstablePkgs,
  ...
}: let
  # The ardia flake's wrapper execs lib/ardia/chrome directly, skipping
  # ardia-launch. Since 0.2.51 the launcher must pick the ozone platform, share
  # the Wayland display and point Chromium at ~/.config/ardia, or the app host
  # refuses to start. NixOS allows user namespaces, so the launcher's sandbox
  # check passes and it just execs the browser.
  ardia = inputs.ardia.packages.${pkgs.stdenv.hostPlatform.system}.ardia.overrideAttrs (old: let
    from = "makeWrapper $out/lib/ardia/chrome ";
  in {
    postFixup = assert pkgs.lib.assertMsg (pkgs.lib.hasInfix from old.postFixup) "ardia: wrapper target changed upstream; revisit the ardia-launch override.";
      builtins.replaceStrings [from] ["makeWrapper $out/lib/ardia/ardia-launch "] old.postFixup;
  });
in {
  programs = {
    _1password = {
      enable = true;
      # Stable's 2.34 lacks 1Password Environments (`op run --environment`, 2.41+).
      package = unstablePkgs._1password-cli;
    };
    _1password-gui = {
      enable = true;
      # Stable's 8.12.21 lacks the bundled `1password-mcp` server (8.12.48+).
      package = unstablePkgs._1password-gui;
      # Lets the app use polkit (password or YubiKey touch) to unlock, and
      # connects the op CLI to the desktop app.
      polkitPolicyOwners = [host.username];
    };
    neovim = {
      enable = true;
      defaultEditor = true;
    };
    firefox.enable = false; # Firefox is not installed by default
    hyprland = {
      enable = true; # someone forgot to set this so desktop file is created
      # UWSM keeps graphical-session.target active so user services inherit
      # the Wayland session lifecycle and environment.
      withUWSM = true;
      # Use the same current 0.56 Hyprland package Home Manager renders for.
      package = hyprlandPkgs.hyprland;
      portalPackage = hyprlandPkgs.xdg-desktop-portal-hyprland;
    };
    seahorse.enable = true;
    fuse.userAllowOther = true;
    mtr.enable = true;

    gnupg.agent = {
      enable = true;
      enableSSHSupport = true;
    };
  };

  environment.etc."1password/custom_allowed_browsers" = {
    text = ''
      # 1Password verifies Zen against the inner browser binary name.
      zen
      .zen-beta-wrapped
      # Ardia's wrapper execs ardia-launch, which execs the Chromium binary `ardia`.
      ardia
      chrome
    '';
    mode = "0755";
  };

  nixpkgs.config.allowUnfree = true;

  environment.systemPackages = with pkgs;
    [
      hyprshot
      bash
      vim # Text editor
      wget # File download utility
      killall # Process termination utility
      eza # Modern replacement for ls
      git # Version control system
      cmatrix # Terminal matrix effect
      lolcat # Rainbow text colorizer
      libvirt # Virtualization API
      lxqt.lxqt-policykit # PolicyKit authentication agent
      lm_sensors # Hardware monitoring utilities
      unzip # ZIP file extraction utility
      unrar # RAR file extraction
      v4l-utils # Video4Linux utilities
      ydotool # X11 automation tool
      duf # Disk usage utility
      ncdu # NCurses disk usage analyzer
      wl-clipboard # Wayland clipboard utilities
      pciutils # PCI utilities
      ffmpeg # Multimedia framework
      socat # Multipurpose relay tool
      ripgrep # Fast grep alternative
      lshw # Hardware lister
      pkg-config # Development tool
      meson # Build system
      hyprpicker # Color picker for Hyprland
      ninja # Build system
      brightnessctl # Brightness control
      chromium # Web browser
      ardia # Web browser (default)
      discord # Chat and voice communication
      virt-viewer # Virtual machine viewer
      swappy # Screenshot editor
      appimage-run # AppImage runner
      networkmanagerapplet # Network manager GUI
      proton-vpn # Proton VPN GUI
      yad # Dialog display utility
      inxi # System information tool
      playerctl # Media player controller
      nixfmt # Nix formatter
      libvirt # Virtualization API
      grim # Screenshot utility
      slurp # Region selector
      file-roller # Archive manager
      imv # Image viewer
      mpv # Media player
      tree # Directory listing tool
      fastfetch # System info display (neofetch removed in 26.05, unmaintained upstream)
      gearlever # Distrobox manager
      pavucontrol # PulseAudio volume control
      nwg-displays # configure monitor configs via GUI
      zoxide
    ]
    ++ [
      (import ../android-studio.nix {inherit unstablePkgs;})
    ];
}
