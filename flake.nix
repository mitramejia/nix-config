{
  description = "Mitra's NixOS and macOS configuration";

  outputs = {self}: let
    pins = import ./.tack;
    # Consumers of non-flake fetch pins expect the flake-style outPath field.
    fetchPinInputs = builtins.listToAttrs (map (name: {
      inherit name;
      value = {outPath = pins.${name};};
    }) ["homebrew-bundle" "homebrew-cask" "homebrew-core" "homebrew-voxtype" "cursor-plugins" "expo-skills" "mattpocock-skills"]);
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
