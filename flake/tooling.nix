{
  nixpkgs,
  darwin,
  hosts,
  nixosHome,
  darwinHome,
  mkUnstablePkgs,
}: let
  hyprlandWorkspaceIntentCheck = nixosHome.private.hyprlandWorkspaceIntent.check;
  hyprlandKeybindingIntentCheck = nixosHome.private.hyprlandKeybindingIntent.check;
  hyprlandWorkspaceStartupCheck = nixosHome.private.hyprlandExecOnce.workspaceStartupCheck;
  forSupportedSystems = nixpkgs.lib.genAttrs [hosts.nixos.system hosts.macos.system];
  validationPkgs = forSupportedSystems (system: import nixpkgs {inherit system;});
  linuxValidationPkgs = validationPkgs.${hosts.nixos.system};
  openCodePackage = nixosHome.programs.opencode.package;
  openCodeFixtures = ../modules/home/common/opencode;
  # `destination=source` pairs for every installed router file, so the fixture can run the managed symlinks.
  managedRouterSources = nixpkgs.lib.concatMapStringsSep " " (destination:
    nixpkgs.lib.escapeShellArg "${destination}=${nixosHome.xdg.configFile."opencode/${destination}".source}")
  (["plugins/model-router.ts"] ++ map (file: "model-router/${file}") (import (openCodeFixtures + "/model-router/files.nix")));
  openCodeE2ERunner = linuxValidationPkgs.writeShellApplication {
    name = "opencode-auto-e2e-runner";
    runtimeInputs = [linuxValidationPkgs.git];
    text = ''
      export MODEL_ROUTER_ACCEPTANCE=1
      exec ${linuxValidationPkgs.nodejs}/bin/node ${openCodeFixtures}/model-router/acceptance.mjs \
        ${openCodePackage}/bin/opencode \
        ${managedRouterSources}
    '';
  };
  # Runs the bun tests of model-router or model-router-tui (which imports its sibling) against
  # OpenCode's own dependencies (effect), laid out like the local plugin check so imports resolve the same way.
  modelRouterTest = host: home:
    validationPkgs.${host.system}.writeShellApplication {
      name = "model-router-test";
      runtimeInputs = [(mkUnstablePkgs host.system).bun];
      text = ''
        source=$(realpath "''${1:?usage: model-router-test <model-router or model-router-tui directory> [bun test arguments]}")
        shift
        work=$(mktemp -d)
        trap 'rm -rf "$work"' EXIT
        # Whatever a test writes lands in this run's own directory and goes with it: temporary
        # directories, and the decision log even for a test that forgets to move it off the
        # operator's XDG state.
        mkdir -p "$work/tmp"
        export TMPDIR="$work/tmp"
        export MODEL_ROUTER_DECISION_LOG="$work/state/model-router/decisions.jsonl"
        mkdir -p "$work/packages/plugin"
        ln -s ${home.programs.opencode.package.pluginNodeModules}/packages/plugin/node_modules "$work/packages/plugin/node_modules"
        for package in model-router model-router-tui; do
          cp -R "$(dirname "$source")/$package" "$work/packages/plugin/$package"
          chmod -R u+w "$work/packages/plugin/$package"
        done
        cd "$work/packages/plugin/$(basename "$source")"
        bun test "$@"
      '';
    };
  aiToolsCheck = host: home: let
    pkgs = validationPkgs.${host.system};
    unstable = mkUnstablePkgs host.system;
    opencode = home.programs.opencode.package;
    hasPackage = package: builtins.any (installed: installed.drvPath == package.drvPath) home.home.packages;
  in
    assert nixpkgs.lib.assertMsg (hasPackage unstable.claude-code) "Claude Code must come from unstable";
    # 2.5.0 renamed the dependency derivation from `node_modules` (an installed
    # tree) to `bunDeps` (the `bun pm fetch` cache it installs from), so pin that
    # instead, plus the source the plugin tree is reinstalled from.
    assert nixpkgs.lib.assertMsg (home.programs.opencode.enable && opencode.drvPath == unstable.opencode.drvPath && opencode.src == unstable.opencode.src && opencode.bunDeps.drvPath == unstable.opencode.bunDeps.drvPath && opencode.pluginNodeModules.src == unstable.opencode.src) "OpenCode must use the unstable source and dependencies";
    assert nixpkgs.lib.assertMsg (opencode.localPluginsCheck.drvPath == opencode.sourceChecks.localPluginsCheck.drvPath) "OpenCode source checks must expose the local plugin check";
      pkgs.runCommand "ai-tools-source-check" {} "touch $out";
  tackCheck = host: home: let
    pkgs = validationPkgs.${host.system};
    tack = (mkUnstablePkgs host.system).tack;
  in
    assert nixpkgs.lib.assertMsg (nixpkgs.lib.versions.major tack.version == "2") "fu requires Tack 2.x";
    assert nixpkgs.lib.assertMsg (builtins.any (installed: (installed.unwrapped or installed).drvPath == tack.drvPath) home.home.packages) "Tack must be installed in the Home Manager profile";
      pkgs.runCommand "tack-config-check" {} "touch $out";
  commonChecks = host: home: {
    ai-tools-source = aiToolsCheck host home;
    tack-config = tackCheck host home;
    herdr-app-mutable-config = home.private.herdrAppConfigCheck;
    mcp-catalog-adapters = home.private.mcpCatalogAdaptersCheck;
    rtk-global-integration = home.private.rtkCheck;
    zen-browser-config = home.private.zenBrowserCheck;
    decision-model-server-unit = let
      pkgs = validationPkgs.${host.system};
      # The router's config.ts and prompt-cut fixture come along so tests can check the runner's mirrored cut against them.
      source = nixpkgs.lib.fileset.toSource {
        root = ../modules/home/common;
        fileset = nixpkgs.lib.fileset.unions [
          ../modules/home/common/decision-model-server
          ../modules/home/common/opencode/model-router/config.ts
          ../modules/home/common/opencode/model-router/services/state-cut.fixture.json
        ];
      };
    in
      pkgs.runCommand "decision-model-server-unit" {nativeBuildInputs = [pkgs.python3];} ''
        cd ${source}/decision-model-server
        # Discover every test module, not only the launcher's: the benchmark runner and
        # labelling tool tests live here too and must gate the flake.
        python3 -B -m unittest discover -v -s . -p 'test_*.py'
        touch "$out"
      '';
    # The decision log's outcome join, against the synthetic fixture databases its tests build.
    model-router-outcomes-unit = let
      pkgs = validationPkgs.${host.system};
    in
      pkgs.runCommand "model-router-outcomes-unit" {nativeBuildInputs = [pkgs.python3];} ''
        cd ${../modules/home/common/opencode/model-router/outcomes}
        python3 -B -m unittest discover -v -s . -p 'test_*.py'
        touch "$out"
      '';
  };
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
    {
      validate = validators.${system};
      model-router-test =
        if system == hosts.nixos.system
        then modelRouterTest hosts.nixos nixosHome
        else modelRouterTest hosts.macos darwinHome;
    }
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

  checks.${hosts.nixos.system} =
    commonChecks hosts.nixos nixosHome
    // {
      hyprland-workspace-intent-generated-settings = hyprlandWorkspaceIntentCheck;
      hyprland-keybinding-intent = hyprlandKeybindingIntentCheck;
      hyprland-workspace-startup-lua = hyprlandWorkspaceStartupCheck;
      opencode-mutable-config-nixos = nixosHome.private.openCodeMutableConfigCheck;
      # Build the runner and its pinned OpenCode package, but run the loopback
      # fixture only from model-router/release-gate.sh, outside the Nix builder.
      opencode-auto-e2e =
        linuxValidationPkgs.runCommand "opencode-auto-build-and-unit" {
        } ''
          test -x ${openCodeE2ERunner}/bin/opencode-auto-e2e-runner
          test -d ${openCodePackage.localPluginsCheck}
          touch "$out"
        '';
    };

  checks.${hosts.macos.system} =
    commonChecks hosts.macos darwinHome
    // {
      opencode-mutable-config-darwin = darwinHome.private.openCodeMutableConfigCheck;
    };
}
