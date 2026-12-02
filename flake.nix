{
  description = "Mitra's NixOS and macOS configuration";

  outputs = {self}: let
    pins = import ./.tack;
    # Fetch pins resolve to bare store paths. Give them the flake-style outPath
    # plus the locked rev, tag and version so modules never read the lock file.
    pinLock = builtins.fromJSON (builtins.readFile ./.tack/pins.lock.json);
    # Pick non-flake pins from their declaration; checking pin values would
    # fetch every source just to learn its type.
    pinDeclarations = (builtins.fromTOML (builtins.readFile ./.tack/pins.toml)).inputs;
    fetchPinNames = builtins.filter (name:
      builtins.elem (pinDeclarations.${name}.type or "flake") ["fetch" "fixed"])
    (builtins.attrNames pinDeclarations);
    fetchPinInputs = builtins.listToAttrs (map (name: {
        inherit name;
        value =
          {outPath = pins.${name};}
          // builtins.intersectAttrs {
            rev = null;
            tag = null;
            version = null;
          }
          pinLock.${name};
      })
      fetchPinNames);
    inputs = pins // fetchPinInputs;
    inherit (inputs) darwin nixpkgs;
    hosts = {
      nixos = {
        key = "nixos";
        platform = "nixos";
        system = "x86_64-linux";
        hostname = "nixos";
        username = "mitra";
        homeDirectory = "/home/mitra";
        nixConfig = "/home/mitra/nix-config";
        systemStateVersion = "24.11";
        homeStateVersion = "23.11";
      };
      macos = {
        key = "macos";
        platform = "darwin";
        system = "aarch64-darwin";
        hostname = "MitraMacBook";
        username = "mitramejia";
        homeDirectory = "/Users/mitramejia";
        nixConfig = "/Users/mitramejia/nix-config";
        systemStateVersion = 4;
        homeStateVersion = "23.11";
      };
    };

    mkUnstablePkgs = system:
      import inputs.nixpkgs-unstable {
        inherit system;
        config = {
          allowUnfree = true;
          android_sdk.accept_license = true;
        };
      };

    mkNixos = host: let
      pkgs = import nixpkgs {
        inherit (host) system;
        config.allowUnfree = true;
      };
      kernelPkgs = import inputs.nixpkgs-kernel {
        inherit (host) system;
        config.allowUnfree = true;
      };
      unstablePkgs = mkUnstablePkgs host.system;
      hyprlandPkgs = import ./flake/hyprland-packages.nix {inherit inputs host pkgs;};
    in
      nixpkgs.lib.nixosSystem {
        inherit (host) system;
        specialArgs = {
          inherit
            inputs
            host
            kernelPkgs
            hyprlandPkgs
            unstablePkgs
            ;
        };
        modules = [
          inputs.nix-flatpak.nixosModules.nix-flatpak
          ./hosts/nixos
          ./modules/nixos
        ];
      };

    nixosHost = mkNixos hosts.nixos;
    nixosHome = nixosHost.config.home-manager.users.${hosts.nixos.username};
    darwinHost = darwin.lib.darwinSystem {
      system = hosts.macos.system;
      specialArgs = {
        host = hosts.macos;
        unstablePkgs = mkUnstablePkgs hosts.macos.system;
        inherit inputs;
      };
      modules = [
        inputs.home-manager.darwinModules.home-manager
        inputs.nix-homebrew.darwinModules.nix-homebrew
        ./hosts/macos
        ./modules/darwin
      ];
    };
    darwinHome = darwinHost.config.home-manager.users.${hosts.macos.username};
  in
    (import ./flake/tooling.nix {inherit nixpkgs darwin hosts nixosHome darwinHome mkUnstablePkgs;})
    // {
      nixosConfigurations.nixos = nixosHost;

      darwinConfigurations.macos = darwinHost;
    };
}
