{pkgs, ...}: {
  boot = {
    initrd.availableKernelModules = ["nvme" "xhci_pci" "ahci" "uas" "usbhid" "sd_mod"];
    initrd.kernelModules = ["amdgpu"];
    kernelModules = ["kvm-amd"];
    extraModulePackages = [];
    # Test workaround for MT7922/mt7921e Wi-Fi latency and excessive retries.
    extraModprobeConfig = ''
      options mt7921e disable_aspm=1
    '';

    # Kernel
    # Track the latest kernel to retain the upstream MediaTek btmtk Bluetooth fix.
    kernelPackages = pkgs.linuxPackages_latest;

    # Needed For Some Steam Games
    kernel.sysctl = {
      "vm.max_map_count" = 2147483642;
    };
    # Bootloader.
    loader.systemd-boot.enable = true;
    # Drop the boot menu's kernel command-line editor. It otherwise lets anyone
    # at the keyboard append `init=/bin/sh` and boot straight into a root shell.
    loader.systemd-boot.editor = false;
    # Keep the ESP from filling up: each generation with a new kernel and
    # initrd costs about 85 MB of the 511 MB partition. Matches `nh clean
    # --keep 5` in nh.nix.
    loader.systemd-boot.configurationLimit = 5;
    # systemd-boot is already registered in NVRAM, and 26.11's Varlink update
    # writes zero-GUID EFI entries (nixpkgs#598294). Revert once fixed.
    # Re-enable temporarily if the firmware loses the systemd-boot entry,
    # e.g. after an NVRAM reset.
    loader.efi.canTouchEfiVariables = false;
    # Make /tmp a tmpfs
    tmp = {
      useTmpfs = false;
      tmpfsSize = "30%";
    };
    # Appimage Support
    binfmt.registrations.appimage = {
      wrapInterpreterInShell = false;
      interpreter = "${pkgs.appimage-run}/bin/appimage-run";
      recognitionType = "magic";
      offset = 0;
      mask = ''\xff\xff\xff\xff\x00\x00\x00\x00\xff\xff\xff'';
      magicOrExtension = ''\x7fELF....AI\x02'';
    };
    plymouth.enable = true;
  };
}
