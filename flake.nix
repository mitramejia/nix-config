{
  description = "Mitra's NixOS and macOS configuration";

  inputs = {
    nixpkgs.url = "github:nixos/nixpkgs/nixos-26.05";
    nixpkgs-unstable.url = "github:nixos/nixpkgs/nixpkgs-unstable";

    nix-flatpak.url = "github:gmodena/nix-flatpak/v0.8.0";
    ardia = {
      url = "github:Yucklys/ardia-flake";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # Linux-only pin for the MediaTek btmtk Bluetooth fix.
    nixpkgs-kernel.url = "github:nixos/nixpkgs/c67afa6adaf99e9b3af8f3432e6c084ffdfc252d";

    # Keep Hyprland's nixpkgs independent: its master package set provides the
    # guiutils override used by the NixOS desktop configuration.
    hyprland.url = "github:hyprwm/Hyprland";
    hyprmod = {
      # Pinned unstable has 0.4.0; upstream includes Hyprland 0.57 fixes.
      url = "github:BlueManCZ/hyprmod";
      inputs.nixpkgs.follows = "nixpkgs-unstable";
    };

    stylix = {
      url = "github:danth/stylix/release-26.05";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    # Keep Noctalia's nixpkgs independent because it needs recent Quickshell.
    noctalia.url = "github:noctalia-dev/noctalia-shell";

    noctalia-greeter = {
      url = "github:noctalia-dev/noctalia-greeter";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    nixvim = {
      url = "github:nix-community/nixvim/nixos-26.05";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    home-manager = {
      url = "github:nix-community/home-manager/release-26.05";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    direnv-instant = {
      url = "github:Mic92/direnv-instant";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    darwin = {
      url = "github:nix-darwin/nix-darwin/nix-darwin-26.05";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    nix-homebrew.url = "github:zhaofengli-wip/nix-homebrew";
    homebrew-bundle = {
      url = "github:homebrew/homebrew-bundle";
      flake = false;
    };
    homebrew-core = {
      url = "github:homebrew/homebrew-core";
      flake = false;
    };
    homebrew-cask = {
      url = "github:homebrew/homebrew-cask";
      flake = false;
    };
    homebrew-voxtype = {
      url = "github:peteonrails/homebrew-voxtype";
      flake = false;
    };

    agent-skills = {
      url = "github:Kyure-A/agent-skills-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    mattpocock-skills = {
      url = "github:mattpocock/skills";
      flake = false;
    };
    cursor-plugins = {
      url = "github:cursor/plugins";
      flake = false;
    };
    expo-skills = {
      url = "github:expo/skills";
      flake = false;
    };

    claude-code = {
      url = "github:sadjow/claude-code-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    claude-desktop = {
      # Third-party Nix packaging of Anthropic's Linux beta; absent from our nixpkgs pins.
      url = "github:poeck/claude-desktop-nix-flake/55ba585546fe222bf18f391a98c1ee60f79684d2";
      inputs.nixpkgs.follows = "nixpkgs-unstable";
    };
    codex-cli-nix = {
      url = "github:sadjow/codex-cli-nix";
      inputs.nixpkgs.follows = "nixpkgs";
    };

    firefox-addons = {
      # Use upstream Git transport because GitLab's API returns HTTP 403 to Nix.
      url = "git+https://gitlab.com/rycee/nur-expressions.git?dir=pkgs/firefox-addons&ref=master";
      inputs.nixpkgs.follows = "nixpkgs";
    };
    zen-browser = {
      # Keep the browser's newer ffmpeg requirements scoped to this input.
      url = "github:0xc000022070/zen-browser-flake/main";
      inputs = {
        nixpkgs.follows = "nixpkgs-unstable";
        home-manager.follows = "home-manager";
      };
    };
  };

  outputs = inputs @ {
    darwin,
    nixpkgs,
    ...
  }: let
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
      hyprlandInputPkgs = inputs.hyprland.packages.${host.system};
      patchedHyprlandGuiutils =
        inputs.hyprland.inputs.hyprland-guiutils.packages.${host.system}.hyprland-guiutils.overrideAttrs
        (old: {
          nativeBuildInputs = (old.nativeBuildInputs or []) ++ [pkgs.pkg-config];
          buildInputs = (old.buildInputs or []) ++ [pkgs.pango];
          preConfigure =
            (old.preConfigure or "")
            + ''
              export NIX_CFLAGS_COMPILE="$NIX_CFLAGS_COMPILE $(pkg-config --cflags pango)"
            '';
        });
      hyprlandPkgs =
        hyprlandInputPkgs
        // {
          hyprland = hyprlandInputPkgs.hyprland.override {
            hyprland-guiutils = patchedHyprlandGuiutils;
          };
          # Home Manager still overrides hyprland, which the upstream portal
          # no longer takes. Keep Hyprland's pinned portal and its dependencies.
          xdg-desktop-portal-hyprland =
            hyprlandInputPkgs.xdg-desktop-portal-hyprland
            // {
              override = args:
                hyprlandInputPkgs.xdg-desktop-portal-hyprland.override
                (builtins.removeAttrs args ["hyprland"]);
            };
        };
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
    hyprlandWorkspaceIntentCheck = nixosHome.private.hyprlandWorkspaceIntent.check;
    hyprlandKeybindingIntentCheck = nixosHome.private.hyprlandKeybindingIntent.check;
    hyprlandWorkspaceStartupCheck = nixosHome.private.hyprlandExecOnce.workspaceStartupCheck;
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

    forSupportedSystems = nixpkgs.lib.genAttrs [hosts.nixos.system hosts.macos.system];
    validationPkgs = forSupportedSystems (system: import nixpkgs {inherit system;});
    linuxValidationPkgs = validationPkgs.${hosts.nixos.system};
    openCodePackage = nixosHome.programs.opencode.package;
    openCodeFixtures = ./modules/home/common/opencode;
    openCodeE2ERunner = linuxValidationPkgs.writeShellApplication {
      name = "opencode-auto-e2e-runner";
      runtimeInputs = [linuxValidationPkgs.git];
      text = ''
                export D3_AUTO_ACCEPTANCE=1
        exec ${linuxValidationPkgs.nodejs}/bin/node ${openCodeFixtures}/d3-auto.acceptance.mjs \
          ${openCodePackage}/bin/opencode \
          ${nixosHome.xdg.configFile."opencode/plugins/d3-auto.ts".source} \
          ${nixosHome.xdg.configFile."opencode/d3-selector/policy.ts".source} \
          ${nixosHome.xdg.configFile."opencode/d3-selector/transport.ts".source}
      '';
    };
    validators = forSupportedSystems (system: let
      pkgs = validationPkgs.${system};
    in
      pkgs.writeShellApplication {
        name = "validate";
        runtimeInputs = [pkgs.alejandra pkgs.coreutils pkgs.findutils pkgs.nix];
        text = ''
          if [[ ! -f flake.nix || ! -f flake.lock ]]; then
            printf 'Run validate from the repository root.\n' >&2
            exit 1
          fi

          status=0
          run_check() {
            local label="$1"
            shift
            printf '\n== %s ==\n' "$label"
            if ! "$@"; then
              printf 'FAILED: %s\n' "$label" >&2
              status=1
            fi
          }

          file_list=$(mktemp)
          trap 'rm -f -- "$file_list"' EXIT
          if ! find . -type d \
            \( -name .git -o -name .scratch -o -name .codegraph \
               -o -name generated -o -name vendor -o -name node_modules \
            \) -prune -o -type f -name '*.nix' -print0 > "$file_list"; then
            printf 'FAILED: Nix file enumeration\n' >&2
            exit 1
          fi
          mapfile -d "" -t files < "$file_list"
          run_check 'Nix formatting (non-mutating)' alejandra --check "''${files[@]}"
          run_check 'NixOS derivation evaluation' nix eval --raw --no-update-lock-file \
            .#nixosConfigurations.nixos.config.system.build.toplevel.drvPath
          run_check 'Darwin derivation evaluation' nix eval --raw --no-update-lock-file \
            .#darwinConfigurations.macos.system.drvPath
          run_check 'Native flake checks' nix flake check --no-update-lock-file
          exit "$status"
        '';
      });
  in {
    formatter = forSupportedSystems (system: validationPkgs.${system}.alejandra);
    packages = forSupportedSystems (system:
      {validate = validators.${system};}
      // nixpkgs.lib.optionalAttrs (system == hosts.nixos.system) {
        opencode-auto-e2e-runner = openCodeE2ERunner;
      });

    nixosConfigurations.nixos = nixosHost;

    checks.${hosts.nixos.system} = {
      herdr-app-mutable-config = nixosHome.private.herdrAppConfigCheck;
      hyprland-workspace-intent-generated-settings = hyprlandWorkspaceIntentCheck;
      hyprland-keybinding-intent = hyprlandKeybindingIntentCheck;
      hyprland-workspace-startup-lua = hyprlandWorkspaceStartupCheck;
      mcp-catalog-adapters = nixosHome.private.mcpCatalogAdaptersCheck;
      opencode-mutable-config-nixos = nixosHome.private.openCodeMutableConfigCheck;
      # Build the runner and its pinned OpenCode package, but run the loopback
      # fixture only from d3-release-gate.sh, outside the Nix builder.
      opencode-auto-e2e =
        linuxValidationPkgs.runCommand "opencode-auto-build-and-unit" {
          nativeBuildInputs = [linuxValidationPkgs.python3];
        } ''
          test -x ${openCodeE2ERunner}/bin/opencode-auto-e2e-runner
          test -d ${openCodePackage.localPluginsCheck}
          cd ${openCodeFixtures}/d3-server
          python3 -B -m unittest -v test_launcher
          touch "$out"
        '';
      rtk-global-integration = nixosHome.private.rtkCheck;
      zen-browser-config = nixosHome.private.zenBrowserCheck;
    };

    checks.${hosts.macos.system} = {
      herdr-app-mutable-config = darwinHome.private.herdrAppConfigCheck;
      mcp-catalog-adapters = darwinHome.private.mcpCatalogAdaptersCheck;
      opencode-mutable-config-darwin = darwinHome.private.openCodeMutableConfigCheck;
      rtk-global-integration = darwinHome.private.rtkCheck;
      zen-browser-config = darwinHome.private.zenBrowserCheck;
    };

    darwinConfigurations.macos = darwinHost;
  };
}
