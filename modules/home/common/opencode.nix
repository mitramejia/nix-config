{
  config,
  inputs,
  lib,
  pkgs,
  unstablePkgs,
  ...
}: let
  prReviewer = (import ./claude/agents.nix {inherit lib;}).sources.pr-reviewer;
  readOnlyPermissions = import ./opencode/agents/read-only-permissions.nix {inherit lib;};
  # The reviewer has no profile of its own: its prompt is shared with Claude, so
  # its front matter is assembled here from the same rule set as the others.
  prReviewerAgent = pkgs.writeText "opencode-pr-reviewer.md" ''
    ---
    description: ${builtins.toJSON prReviewer.description}
    mode: subagent
    ${readOnlyPermissions.yamlFor "pr-reviewer"}
    ---

    ${builtins.replaceStrings
      ["@SKILL@" "@SKILLS_DIR@"]
      ["" "~/.config/opencode/skills"]
      prReviewer.body}
  '';
  # A checked-in profile carries one `permissions: read-only` line; expand it
  # here so the six read-only profiles cannot drift from the shared rule set.
  expandReadOnlyAgent = name: let
    source = builtins.readFile (./opencode/agents + "/${name}.md");
  in
    assert lib.assertMsg (lib.hasInfix "\n${readOnlyPermissions.marker}\n" source)
    "The ${name} profile must declare `${readOnlyPermissions.marker}`.";
      pkgs.writeText "opencode-${name}.md" (builtins.replaceStrings
        [readOnlyPermissions.marker]
        [(readOnlyPermissions.yamlFor name)]
        source);
  agentFile = file: let
    name = lib.removeSuffix ".md" file;
  in
    if readOnlyPermissions.agents ? ${name} && name != "pr-reviewer"
    then expandReadOnlyAgent name
    else ./opencode/agents + "/${file}";
  upstreamPackage = unstablePkgs.opencode;
  routerFiles = import ./opencode/model-router/files.nix;
  # ID of the 1Password "Production" Environment holding the Gmail MCP OAuth
  # client and the Unsloth Studio API key. `op run --environment` takes an ID,
  # not a name. Empty disables it.
  opEnvironmentId = "daoxqqnewmomp3yzataoul5jq4";
  # Days a fetched secret stays usable, counted from the fetch and not from use.
  mcpSecretsCacheDays = 3;
  # Starts a command with the Google OAuth client secret and the Unsloth key from
  # 1Password. OpenCode resolves `{env:...}` while loading its config, so the
  # variables have to exist before the process starts. 1Password authorizes `op`
  # per terminal, so every new pane would prompt; a file in XDG_RUNTIME_DIR
  # (per-user tmpfs, so RAM only) carries the values between launches instead.
  # Its mtime is the fetch time. Without that directory, as on macOS, `op run`
  # injects them per launch and nothing is written. The GitHub token does not
  # need this; the github-gh-auth plugin supplies it. If 1Password is missing,
  # locked or denied, OpenCode still starts, only without the secrets.
  withMcpSecrets = pkgs.writeShellScript "with-mcp-secrets" (
    if opEnvironmentId == ""
    then ''exec "$@"''
    else ''
      op_run() {
        ${pkgs.coreutils}/bin/timeout 60 op run --environment ${opEnvironmentId} --no-masking -- "$@" >/dev/null 2>&1
      }
      warn() {
        echo "opencode: could not load MCP secrets from 1Password; Google MCP servers will not sign in." >&2
      }
      cache_is_fresh() {
        [ -n "$(${pkgs.findutils}/bin/find "$mcp_cache" -maxdepth 0 -type f -user "$UID" -mtime -${toString mcpSecretsCacheDays} 2>/dev/null)" ]
      }
      # A subshell, so the umask, trap and unset stay out of the started command.
      # Inherited values are unset so that only what 1Password returns is cached.
      fetch_cache() (
        umask 077
        unset GMAIL_MCP_CLIENT_SECRET UNSLOTH_API_KEY
        tmp="$(${pkgs.coreutils}/bin/mktemp "$mcp_cache.XXXXXX")" || exit 1
        trap '${pkgs.coreutils}/bin/rm -f "$tmp"' EXIT
        op_run ${pkgs.bash}/bin/bash -c '
          [ -n "$GMAIL_MCP_CLIENT_SECRET" ] || exit 1
          {

            printf "GMAIL_MCP_CLIENT_SECRET=%q\n" "$GMAIL_MCP_CLIENT_SECRET"
            [ -z "$UNSLOTH_API_KEY" ] || printf "UNSLOTH_API_KEY=%q\n" "$UNSLOTH_API_KEY"
          } >"$1"
        ' _ "$tmp" && ${pkgs.coreutils}/bin/mv -fT "$tmp" "$mcp_cache"
      )

      if [ -z "''${OPENCODE_MCP_SECRETS:-}" ]; then
        if [ -n "''${XDG_RUNTIME_DIR:-}" ] && [ -d "$XDG_RUNTIME_DIR" ] && [ -O "$XDG_RUNTIME_DIR" ]; then
          mcp_cache="$XDG_RUNTIME_DIR/opencode-mcp-secrets.env"
          if ! cache_is_fresh && command -v op >/dev/null 2>&1; then
            fetch_cache || warn
          fi
          if cache_is_fresh; then
            set -a
            . "$mcp_cache"
            set +a
            export OPENCODE_MCP_SECRETS=1
          fi
        elif command -v op >/dev/null 2>&1; then
          if op_run true; then
            export OPENCODE_MCP_SECRETS=1
            exec op run --environment ${opEnvironmentId} --no-masking -- "$@"
          fi
          warn
        fi
      fi
      exec "$@"
    ''
  );
  launcher = pkgs.writeShellApplication {
    name = "oc";
    runtimeInputs = [opencodePackage];
    text = ''
      if [ "$#" -eq 0 ]; then
        set -- --auto
      fi

      # Headroom buffers streamed responses for clients that offer
      # headroom_retrieve, as OpenCode does. Keep streaming on a dedicated
      # proxy so the override only applies to OpenCode.
      export HEADROOM_NO_CCR_RESPONSE_HANDLING=1
      exec ${withMcpSecrets} headroom wrap opencode --port 18788 -- "$@"
    '';
  };
  opencodePackage = upstreamPackage.overrideAttrs (old: {
    passthru =
      (old.passthru or {})
      // {
        inherit localPluginsCheck pluginNodeModules;
        sourceChecks = {inherit localPluginsCheck;};
      };
  });
  # Upstream 2.5.0 dropped the installed `node_modules` tree for the `bunDeps`
  # cache; the plugin checks rebuild the tree from it. See node-modules.nix.
  pluginNodeModules = import ./opencode/node-modules.nix {inherit pkgs unstablePkgs upstreamPackage;};
  localPluginsCheck = import ./opencode/local-plugins-check.nix {inherit pkgs unstablePkgs config upstreamPackage pluginNodeModules;};
  json = pkgs.formats.json {};
  # Read at plugin setup from the router's config directory (model-router/config.ts).
  modelRouterRestrictions = json.generate "model-router-restrictions.json" {
    inherit (config.private.modelRouter) disabledModels disabledEfforts;
  };
  mcp = import ./mcp-servers.nix;
  mcpServers =
    (import ./opencode-mcp-servers.nix {
      inherit lib;
    })
    .opencode;
  mcpCatalogAdaptersCheck = assert lib.assertMsg (mcpServers.aws
    == {
      type = "remote";
      url = "https://aws-mcp.us-east-2.api.aws/mcp?oauth=initialize";
    }) "AWS MCP must use the OAuth endpoint without configured credentials.";
  assert lib.assertMsg (lib.hasSuffix ".apps.googleusercontent.com" mcpServers.gmail.oauth.client_id && mcpServers.gmail.oauth.client_secret == "{env:GMAIL_MCP_CLIENT_SECRET}") "Gmail MCP must use a literal client ID and an environment-provided secret.";
  assert lib.assertMsg (mcpServers.drive.oauth.client_id == mcpServers.gmail.oauth.client_id && mcpServers.sheets.oauth.client_secret == "{env:GMAIL_MCP_CLIENT_SECRET}") "Drive and Sheets MCP must share the Workspace OAuth client.";
  assert lib.assertMsg (mcpServers.github.oauth == false && mcpServers.github.headers.Authorization == "Bearer {env:GITHUB_PAT_TOKEN}" && mcpServers.context7.headers.CONTEXT7_API_KEY == "{env:CONTEXT7_API_KEY}") "MCP adapters must retain GitHub and Context7 authentication.";
  assert lib.assertMsg (builtins.all (servers: !(servers ? statsig) && !(servers ? sequential-thinking)) [mcp.catalog mcpServers]) "Removed MCP servers must remain absent from the catalog and adapters.";
    pkgs.runCommand "mcp-catalog-adapters" {} "mkdir -p $out";
  # Vim mode comes from the npm plugin. The exact version limits exposure to
  # newly published releases, but is weaker than the Tack lock it replaces.
  # Bumps are manual: no updater owns this string.
  vimPluginName = "@leohenon/opencode-vim-plugin";
  vimPlugin = "${vimPluginName}@0.2.1";
  # Earlier setups loaded VimCode from a git pin, then from a Tack-locked copy
  # at this directory (no longer installed); mutable configs may still list them.
  vimcodeGitPrefix = "vimcode@git+https://github.com/oribarilan/vimcode.git";
  vimcodeLocalDir = "${config.xdg.configHome}/opencode/vimcode";
  tuiPlugins = [
    vimPlugin
    "${config.xdg.configHome}/opencode/model-router-tui"
  ];
  cliTheme = {
    name = "system";
    mode = "system";
  };
  cliTabs = {mode = "off";};
  platform = config.private.openCodeMutableConfigPlatform;
  openCodeSeed =
    lib.recursiveUpdate (
      {
        "$schema" = "https://opencode.ai/config.json";
        default_agent = "planner";
        model = "claude-agent/auto";
        plugins = platform.opencode.plugins;
        mcp.servers = mcpServers;
        # Unsloth Studio's OpenAI-compatible API, the only local model runtime.
        # The desktop app starts it on 127.0.0.1:8888 on both hosts; requests
        # need an sk-unsloth- key from Settings > API. Its models are not
        # discovered, so add model IDs to this provider in opencode.json; the
        # reconciler keeps them.
        providers.unsloth = {
          name = "Unsloth Studio";
          package = "@opencode/ai/providers/openai-compatible";
          settings = {
            baseURL = "http://127.0.0.1:8888/v1";
            apiKey = "{env:UNSLOTH_API_KEY}";
          };
        };
      }
      // {
        permissions = [
          {
            action = "*";
            resource = "*";
            effect = "allow";
          }
        ];
      }
    )
    platform.opencode.seed;
  mutableConfigIntent = [
    {
      name = "opencode.json";
      plugins = platform.opencode.plugins;
      # Reconcile shared defaults for existing configs as well as new seeds.
      forceKeys = {inherit (openCodeSeed) default_agent model;};
      removeMcpServers = ["statsig" "sequential-thinking" "aws-mcp" "serena" "quickbooks"];
      seed = openCodeSeed;
    }
    {
      name = "cli.json";
      forceKeys = {
        theme = cliTheme;
        tabs = cliTabs;
      };
      plugins = tuiPlugins ++ platform.tui.plugins;
      # Every earlier Vim plugin entry migrates to the pinned spec, keeping its
      # options and disabled state.
      replacePluginPrefixes = map (prefix: {
        inherit prefix;
        replacement = vimPlugin;
      }) [vimPluginName vimcodeGitPrefix vimcodeLocalDir];
      seed =
        {
          "$schema" = "https://opencode.ai/v2/cli.json";
          theme = cliTheme;
          tabs = cliTabs;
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
  # Read by the model router after the classifier answers; the classifier itself is not retrained.
  options.private.modelRouter = {
    disabledModels = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [];
      example = ["opus"];
      description = "Model IDs as OpenCode lists them, which the model router never routes to. A disabled pick is replaced by the strongest allowed model below it.";
    };
    disabledEfforts = lib.mkOption {
      type = lib.types.listOf lib.types.str;
      default = [];
      example = ["max"];
      description = "Reasoning efforts the model router never requests.";
    };
  };

  options.private.mcpCatalogAdaptersCheck = lib.mkOption {
    type = lib.types.package;
    internal = true;
    readOnly = true;
    description = "Focused MCP catalog and adapter check.";
  };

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
          builtins.removeAttrs (builtins.elemAt mutableConfigIntent 0).seed.mcp.servers ["1password"]
          == mcpServers
          && (builtins.elemAt mutableConfigIntent 1).plugins == tuiPlugins ++ platform.tui.plugins;
        message = "OpenCode must retain shared MCP settings and the pinned Vim plugin.";
      }
    ];

    # Stable nixpkgs lags V2; use the shared unstable package on both hosts.
    programs.opencode = {
      enable = true;
      package = opencodePackage;
      # The shared reconciler owns MCP config; HM's integration writes V1 flat entries.
      enableMcpIntegration = false;
    };
    home.packages = [launcher];

    xdg.configFile =
      lib.mapAttrs' (name: source: lib.nameValuePair "opencode/${name}" {inherit source;})
      (lib.mapAttrs' (file: _: lib.nameValuePair "agents/${file}" (agentFile file))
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
          "model-router-tui/tui.tsx" = "${./opencode}/model-router-tui/tui.tsx";
          "model-router-tui/model.ts" = "${./opencode}/model-router-tui/model.ts";
          "model-router-tui/health.ts" = "${./opencode}/model-router-tui/health.ts";
          "model-router-tui/notices.ts" = "${./opencode}/model-router-tui/notices.ts";
          "plugins/herdr-agent-state/tui.ts" = ./opencode/plugins/herdr-agent-state/tui.ts;
        }
        // lib.listToAttrs (map (file: lib.nameValuePair "model-router/${file}" "${./opencode}/model-router/${file}") routerFiles)
        // {"model-router/restrictions.json" = modelRouterRestrictions;});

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
    private.mcpCatalogAdaptersCheck = mcpCatalogAdaptersCheck;
  };
}
