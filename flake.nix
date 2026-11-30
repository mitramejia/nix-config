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
    aiToolsCheck = host: home: let
      pkgs = validationPkgs.${host.system};
      unstable = mkUnstablePkgs host.system;
      opencode = home.programs.opencode.package;
      hasPackage = package: builtins.any (installed: installed.drvPath == package.drvPath) home.home.packages;
    in
      assert nixpkgs.lib.assertMsg (hasPackage unstable.claude-code) "Claude Code must come from unstable";
      assert nixpkgs.lib.assertMsg (hasPackage unstable.codex) "Codex must come from unstable";
      assert nixpkgs.lib.assertMsg (home.programs.opencode.enable && opencode.drvPath == unstable.opencode.drvPath && opencode.src == unstable.opencode.src && opencode.node_modules.drvPath == unstable.opencode.node_modules.drvPath) "OpenCode must use the unstable source and dependencies";
      assert nixpkgs.lib.assertMsg (opencode.localPluginsCheck.drvPath == opencode.sourceChecks.localPluginsCheck.drvPath) "OpenCode source checks must expose the local plugin check";
        pkgs.runCommand "ai-tools-source-check" {} "touch $out";
    validators = forSupportedSystems (system: let
      pkgs = validationPkgs.${system};
    in
      pkgs.writeShellApplication {
        name = "validate";
        runtimeInputs = [pkgs.alejandra pkgs.coreutils pkgs.findutils pkgs.nix];
        text = ''
          if [[ ! -f flake.nix || ! -f .tack/pins.lock.json ]]; then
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
            \( -name .git -o -name .tack -o -name .scratch -o -name .codegraph \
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
      }
      // nixpkgs.lib.optionalAttrs (system == hosts.macos.system) {
        darwin-rebuild = darwin.packages.${system}.darwin-rebuild;
      });
    apps.${hosts.macos.system}.darwin-rebuild = {
      type = "app";
      program = "${darwin.packages.${hosts.macos.system}.darwin-rebuild}/bin/darwin-rebuild";
    };

    nixosConfigurations.nixos = nixosHost;

    checks.${hosts.nixos.system} = {
      ai-tools-source = aiToolsCheck hosts.nixos nixosHome;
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
      ai-tools-source = aiToolsCheck hosts.macos darwinHome;
      herdr-app-mutable-config = darwinHome.private.herdrAppConfigCheck;
      mcp-catalog-adapters = darwinHome.private.mcpCatalogAdaptersCheck;
      opencode-mutable-config-darwin = darwinHome.private.openCodeMutableConfigCheck;
      rtk-global-integration = darwinHome.private.rtkCheck;
      zen-browser-config = darwinHome.private.zenBrowserCheck;
    };

    darwinConfigurations.macos = darwinHost;
  };
}
