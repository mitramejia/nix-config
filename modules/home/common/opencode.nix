{
  config,
  inputs,
  lib,
  pkgs,
  unstablePkgs,
  ...
}: let
  prReviewer = builtins.fromTOML (builtins.readFile ./codex/agents/pr-reviewer.toml);
  prReviewerAgent = pkgs.writeText "opencode-pr-reviewer.md" ''
    ---
    description: ${builtins.toJSON prReviewer.description}
    mode: subagent
    permissions:
      - action: "*"
        resource: "*"
        effect: allow
      - action: edit
        resource: "*"
        effect: deny
    ---

    ${builtins.replaceStrings
      ["$pr-review-style" "~/.codex/skills/pr-review-style/SKILL.md"]
      ["pr-review-style" "~/.config/opencode/skills/pr-review-style/SKILL.md"]
      prReviewer.developer_instructions}
  '';
  upstreamPackage = unstablePkgs.opencode;
  launcher = pkgs.writeShellApplication {
    name = "oc";
    runtimeInputs = [opencodePackage];
    text = ''
      if [ "$#" -eq 0 ]; then
        set -- --auto
      fi

      # ChatGPT OAuth requires streaming. Use a dedicated proxy so the
      # buffering override only applies to OpenCode.
      export HEADROOM_NO_CCR_RESPONSE_HANDLING=1
      exec headroom wrap opencode --port 18788 -- "$@"
    '';
  };
  opencodePackage = upstreamPackage.overrideAttrs (old: {
    passthru =
      (old.passthru or {})
      // {
        inherit localPluginsCheck;
        sourceChecks = {inherit localPluginsCheck;};
      };
  });
  localPluginsCheck = import ./opencode/local-plugins-check.nix {inherit pkgs unstablePkgs config upstreamPackage;};
  json = pkgs.formats.json {};
  mcpServers = (import ./opencode-mcp-servers.nix {inherit lib;}).opencode;
  tuiPlugins = [
    "vimcode@git+https://github.com/oribarilan/vimcode.git#${inputs.vimcode.tag}"
    "${config.xdg.configHome}/opencode/model-router-tui"
  ];
  cliTheme = {
    name = "system";
    mode = "system";
  };
  platform = config.private.openCodeMutableConfigPlatform;
  legacyRouterAlias = {
    modelID = "gpt-6.1-terra";
    name = "D3 Auto";
  };
  openCodeSeed =
    {
      "$schema" = "https://opencode.ai/config.json";
      default_agent = "planner";
      model = "claude-agent/auto";
      plugins = platform.opencode.plugins;
      mcp = mcpServers;
    }
    // {
      permission."*" = "allow";
    }
    // platform.opencode.seed;
  mutableConfigIntent = [
    {
      name = "opencode.json";
      plugins = platform.opencode.plugins;
      # Reconcile shared defaults for existing configs as well as new seeds.
      forceKeys = {inherit (openCodeSeed) default_agent model;};
      removeMcpServers = ["statsig" "openaiDeveloperDocs" "sequential-thinking"];
      seed = openCodeSeed;
      inherit legacyRouterAlias;
    }
    {
      name = "cli.json";
      forceKeys = {theme = cliTheme;};
      plugins = tuiPlugins ++ platform.tui.plugins;
      removePlugins = ["@leohenon/opencode-vim-plugin"];
      replacePluginPrefixes = ["vimcode@git+https://github.com/oribarilan/vimcode.git"];
      seed =
        {
          "$schema" = "https://opencode.ai/v2/cli.json";
          theme = cliTheme;
          plugins = tuiPlugins ++ platform.tui.plugins;
        }
        // platform.tui.seed;
    }
  ];
  reconcileMutableConfig = pkgs.writeText "opencode-reconcile-mutable-config.js" (builtins.replaceStrings
    ["@UPSTREAM_SOURCE@"]
    ["${upstreamPackage.src}"]
    (builtins.readFile ./opencode/reconcile-mutable-config.js));
  mutableConfigReconciler = pkgs.writeShellApplication {
    name = "opencode-reconcile-mutable-config";
    runtimeInputs = [pkgs.nodejs];
    text = ''
      exec node ${reconcileMutableConfig} "$@"
    '';
  };
  mutableConfigIntentFile = json.generate "opencode-mutable-config-intent.json" mutableConfigIntent;
  mutableConfigCheck =
    pkgs.runCommand "opencode-mutable-config" {
      nativeBuildInputs = [pkgs.nodejs pkgs.coreutils pkgs.diffutils];
      passthru = {
        reconciler = mutableConfigReconciler;
        intentFile = mutableConfigIntentFile;
      };
    } (builtins.replaceStrings
      ["@RECONCILER@" "@INTENT_FILE@" "@HOME_MANAGER_CLI@"]
      [
        (lib.getExe mutableConfigReconciler)
        "${mutableConfigIntentFile}"
        "${json.generate "opencode-home-manager-cli" (builtins.elemAt mutableConfigIntent 1).seed}"
      ]
      (builtins.readFile ./opencode/mutable-config.test.sh));
in {
  options.private.openCodeMcpServers = lib.mkOption {
    type = lib.types.attrs;
    internal = true;
    readOnly = true;
    description = "OpenCode MCP servers rendered from the shared catalog.";
  };

  options.private.openCodeMutableConfigPlatform = {
    opencode = {
      plugins = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [];
        internal = true;
        description = "Platform OpenCode plugins to reconcile.";
      };
      seed = lib.mkOption {
        type = lib.types.attrs;
        default = {};
        internal = true;
        description = "Platform OpenCode seed additions.";
      };
    };
    tui = {
      plugins = lib.mkOption {
        type = lib.types.listOf lib.types.str;
        default = [];
        internal = true;
        description = "Platform CLI plugins to reconcile (legacy private.tui alias).";
      };
      seed = lib.mkOption {
        type = lib.types.attrs;
        default = {};
        internal = true;
        description = "Platform CLI seed additions (legacy private.tui alias).";
      };
    };
  };

  options.private.openCodeMutableConfigCheck = lib.mkOption {
    type = lib.types.package;
    internal = true;
    description = "Focused OpenCode mutable configuration fixture check.";
  };

  options.private.openCodeMutableConfigIntent = lib.mkOption {
    type = lib.types.listOf lib.types.attrs;
    internal = true;
    readOnly = true;
    description = "Shared mutable OpenCode configuration intent.";
  };

  config = {
    assertions = [
      {
        assertion =
          config.programs.opencode.settings
          == {}
          && config.programs.opencode.tui == {}
          && !(builtins.hasAttr "opencode/opencode.json" config.xdg.configFile)
          && !(builtins.hasAttr "opencode/tui.json" config.xdg.configFile)
          && !(builtins.hasAttr "opencode/cli.json" config.xdg.configFile)
          && builtins.hasAttr "ensureMutableOpenCodeConfig" config.home.activation;
        message = "The shared mutable OpenCode reconciler must be the sole configuration owner.";
      }
      {
        assertion =
          (builtins.elemAt mutableConfigIntent 0).seed.mcp
          == mcpServers
          && (builtins.elemAt mutableConfigIntent 1).plugins == tuiPlugins ++ platform.tui.plugins;
        message = "OpenCode must retain shared MCP settings and the VimCode plugin.";
      }
    ];

    # Stable nixpkgs lags V2; use the shared unstable package on both hosts.
    programs.opencode = {
      enable = true;
      package = opencodePackage;
      enableMcpIntegration = true;
    };
    home.packages = [launcher];

    xdg.configFile =
      lib.mapAttrs' (name: source: lib.nameValuePair "opencode/${name}" {inherit source;})
      (lib.mapAttrs' (file: _: lib.nameValuePair "agents/${file}" (./opencode/agents + "/${file}"))
        (lib.filterAttrs (file: type: type == "regular" && lib.hasSuffix ".md" file) (builtins.readDir ./opencode/agents))
        // {
          "agents/pr-reviewer.md" = prReviewerAgent;
          "commands/mobile-implement.md" = ./opencode/commands/mobile-implement.md;
          "commands/mobile-plan.md" = ./opencode/commands/mobile-plan.md;
          "commands/mobile-review.md" = ./opencode/commands/mobile-review.md;
          "commands/mobile-check.md" = ./opencode/commands/mobile-check.md;
          "commands/mobile-test.md" = ./opencode/commands/mobile-test.md;
          "commands/mobile-release-audit.md" = ./opencode/commands/mobile-release-audit.md;
          "plugins/rtk.ts" = ./opencode/plugins/rtk.ts;
          "plugins/browserstack-env.ts" = ./opencode/plugins/browserstack-env.ts;
          "plugins/github-gh-auth.ts" = ./opencode/plugins/github-gh-auth.ts;
          # Keep the entrypoint and its relative imports in one store tree:
          # Bun resolves imports from the symlink's real path.
          "plugins/model-router.ts" = "${./opencode}/plugins/model-router.ts";
          "model-router/config.ts" = "${./opencode}/model-router/config.ts";
          "model-router/index.ts" = "${./opencode}/model-router/index.ts";
          "model-router/plugin.ts" = "${./opencode}/model-router/plugin.ts";
          "model-router/policy.ts" = "${./opencode}/model-router/policy.ts";
          "model-router/routing.ts" = "${./opencode}/model-router/routing.ts";
          "model-router/transport.ts" = "${./opencode}/model-router/transport.ts";
          "model-router-tui/tui.tsx" = "${./opencode}/model-router-tui/tui.tsx";
          "model-router-tui/model.ts" = "${./opencode}/model-router-tui/model.ts";
          "model-router-tui/health.ts" = "${./opencode}/model-router-tui/health.ts";
          "plugins/herdr-agent-state/tui.ts" = ./opencode/plugins/herdr-agent-state/tui.ts;
        });

    # OpenCode rewrites both files at runtime: Headroom edits opencode.json, and
    # the vim mode toggle persists to V2 cli.json. This reconciler is their sole
    # writer: it seeds missing files, adds absent plugins and MCP servers, and
    # applies explicit plugin migrations while retaining user-managed state.
    home.activation.ensureMutableOpenCodeConfig = lib.hm.dag.entryAfter ["writeBoundary"] ''
      run ${lib.getExe mutableConfigReconciler} ${lib.escapeShellArg "${config.xdg.configHome}/opencode"} ${mutableConfigIntentFile}
    '';

    private.openCodeMutableConfigCheck = mutableConfigCheck;
    private.openCodeMutableConfigIntent = mutableConfigIntent;
    private.openCodeMcpServers = mcpServers;
  };
}
