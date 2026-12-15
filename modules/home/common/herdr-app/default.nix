{
  config,
  lib,
  pkgs,
  unstablePkgs,
  ...
}: let
  json = pkgs.formats.json {};
  # GPUI represents prefix sequences as space-separated keystrokes.
  prefix = lib.replaceStrings ["+"] ["-"] config.programs.herdr.settings.keys.prefix;
  defaults = {
    "settings.json".theme = {
      dark = "nix-catppuccin-mocha";
      light = "paper";
    };
    "layouts/main.json".terminal_padding = [16 14];
    "keys.json".global =
      lib.listToAttrs (map (n: {
        name = "${prefix} alt-${toString n}";
        value = "agent.select:${toString n}";
      }) (lib.range 1 9))
      // {
        "${prefix} ," = "app.settings";
        "${prefix} d" = "window.close";
        "${prefix} c" = "tab.new";
        "${prefix} -" = "pane.split:down";
        "${prefix} shift-|" = "pane.split:right";
        "${prefix} h" = "pane.go:left";
        "${prefix} j" = "pane.go:down";
        "${prefix} k" = "pane.go:up";
        "${prefix} l" = "pane.go:right";
        "${prefix} shift-:" = "app.palette";
        "${prefix} x" = "pane.close";
        "${prefix} s" = "mod.open:picker";
        "${prefix} [" = "terminal.search";
        "${prefix} t" = "terminal.open";
        "${prefix} shift-r" = "app.restart";
        "${prefix} shift-h" = "pane.resize:left";
        "${prefix} shift-j" = "pane.resize:down";
        "${prefix} shift-k" = "pane.resize:up";
        "${prefix} shift-l" = "pane.resize:right";
      };
    "themes/nix-catppuccin-mocha.json" = {
      background = "#1e1e2e";
      foreground = "#cdd6f4";
      selection = "#585b70";
      cursor = "#f5e0dc";
      ansi = [
        "#45475a"
        "#f38ba8"
        "#a6e3a1"
        "#f9e2af"
        "#89b4fa"
        "#f5c2e7"
        "#94e2d5"
        "#bac2de"
        "#585b70"
        "#f38ba8"
        "#a6e3a1"
        "#f9e2af"
        "#89b4fa"
        "#f5c2e7"
        "#94e2d5"
        "#a6adc8"
      ];
    };
  };
  defaultsFile = json.generate "herdr-app-defaults.json" defaults;
  shipped = "${unstablePkgs.herdr-desktop.src}/defaults";
  # A config file the app has not created yet starts from its shipped default.
  seedsFile = json.generate "herdr-app-seeds.json" {
    "keys.json" = "${shipped}/keys${lib.optionalString pkgs.stdenv.hostPlatform.isDarwin ".macos"}.json";
    "layouts/main.json" = "${shipped}/layouts/main.json";
  };
  reconcile = pkgs.writeShellApplication {
    name = "reconcile-herdr-app";
    runtimeInputs = [pkgs.python3];
    text = ''
      exec python3 ${./reconcile.py} "$@"
    '';
  };
  check = pkgs.runCommand "herdr-app-mutable-config" {} ''
    export HERDR_APP_DEFAULTS=${defaultsFile}
    export HERDR_APP_SEEDS=${seedsFile}
    ${pkgs.python3}/bin/python3 -B -m unittest discover -s ${./.} -v
    mkdir -p "$out"
  '';
in {
  options.private.herdrAppConfigCheck = lib.mkOption {
    type = lib.types.package;
    internal = true;
    readOnly = true;
    description = "Regression checks for writable Herdr desktop preferences.";
  };

  config = {
    private.herdrAppConfigCheck = check;
    # Do not use xdg.configFile: the app must be able to save these files.
    home.activation.reconcileHerdrApp = lib.hm.dag.entryAfter ["writeBoundary"] ''
      run ${lib.getExe reconcile} \
        ${lib.escapeShellArg "${config.xdg.configHome}/herdr-app"} \
        ${lib.escapeShellArg "${config.xdg.stateHome}/herdr-app/home-manager-defaults.json"} \
        ${defaultsFile} \
        ${seedsFile}
    '';
  };
}
