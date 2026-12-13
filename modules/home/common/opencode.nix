{
  config,
  inputs,
  lib,
  pkgs,
  unstablePkgs,
  ...
}: let
  prReviewer = (import ./claude/agents.nix {inherit lib;}).sources.pr-reviewer;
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
      # edit covers only the edit, write and patch tools, so shell still reaches
      # sed -i, tee, redirects and git apply. Ask for every command, then allow
      # the read-only ones a review runs. Never deny shell: one deny rule makes
      # OpenCode hard-fail any command its scanner cannot analyze.
      - action: shell
        resource: "*"
        effect: ask
      # RTK rewrites some of these to `rtk <command>`, a separate resource.
      - action: shell
        resource: "git status *"
        effect: allow
      - action: shell
        resource: "git diff *"
        effect: allow
      - action: shell
        resource: "git log *"
        effect: allow
      - action: shell
        resource: "git show *"
        effect: allow
      - action: shell
        resource: "git merge-base *"
        effect: allow
      - action: shell
        resource: "git rev-parse *"
        effect: allow
      - action: shell
        resource: "rg *"
        effect: allow
      - action: shell
        resource: "gh pr view *"
        effect: allow
      - action: shell
        resource: "gh pr diff *"
        effect: allow
      - action: shell
        resource: "rtk git status *"
        effect: allow
      - action: shell
        resource: "rtk git diff *"
        effect: allow
      - action: shell
        resource: "rtk git log *"
        effect: allow
      - action: shell
        resource: "rtk git show *"
        effect: allow
      - action: shell
        resource: "rtk rg *"
        effect: allow
      - action: shell
        resource: "rtk gh pr view *"
        effect: allow
      - action: shell
        resource: "rtk gh pr diff *"
        effect: allow
      # OpenCode's scanner splits a compound command into one resource per
      # command, so a pipeline or an `&&` chain already asks on the half these
      # rules do not allow. What it cannot split it hands over whole: a redirect
      # stays on its command, and a command it cannot analyze at all (`alias
      # x=y`, `compgen -C`, `set -k`, a syntax error) arrives as the entire
      # string, which a read-only prefix above would otherwise approve. Ask for
      # every operator that can carry a second command into such a resource.
      - action: shell
        resource: "*>*"
        effect: ask
      - action: shell
        resource: "*;*"
        effect: ask
      - action: shell
        resource: "*|*"
        effect: ask
      - action: shell
        resource: "*&*"
        effect: ask
      - action: shell
        resource: "*$(*"
        effect: ask
      - action: shell
        resource: "*`*"
        effect: ask
      - action: shell
        resource: "*\n*"
        effect: ask
    ---

    ${builtins.replaceStrings
      ["@SKILL@" "@SKILLS_DIR@"]
      ["" "~/.config/opencode/skills"]
      prReviewer.body}
  '';
  upstreamPackage = unstablePkgs.opencode;
  routerFiles = import ./opencode/model-router/files.nix;
  # ID of the 1Password "Production" Environment holding the Gmail MCP OAuth
  # client. `op run --environment` takes an ID, not a name. Empty disables it.
  opEnvironmentId = "daoxqqnewmomp3yzataoul5jq4";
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
      ${lib.optionalString (opEnvironmentId != "") ''
        # MCP secrets live in 1Password: the Gmail OAuth client
        # (GMAIL_MCP_CLIENT_ID, GMAIL_MCP_CLIENT_SECRET) in an Environment, and
        # the GitHub PAT (GITHUB_PAT_TOKEN) in the item the 1Password `gh` shell
        # plugin uses. Copy them once into a private cache so oc never needs
        # 1Password afterwards. Only a missing cache triggers op, which may ask
        # to unlock 1Password; whatever it can't fetch is left out.
        mcp_env="''${XDG_CONFIG_HOME:-$HOME/.config}/opencode/mcp-secrets.env"
        if [ ! -s "$mcp_env" ] && command -v op >/dev/null 2>&1; then
          mkdir -p "$(dirname "$mcp_env")"
          mcp_tmp="$(umask 077 && mktemp "$mcp_env.XXXXXX")"
          # shellcheck disable=SC2016
          op run --environment ${opEnvironmentId} --no-masking -- bash -c '
            [ -n "''${GMAIL_MCP_CLIENT_ID:-}" ] && [ -n "''${GMAIL_MCP_CLIENT_SECRET:-}" ] &&
              printf "GMAIL_MCP_CLIENT_ID=%q\nGMAIL_MCP_CLIENT_SECRET=%q\n" \
                "$GMAIL_MCP_CLIENT_ID" "$GMAIL_MCP_CLIENT_SECRET"
          ' >>"$mcp_tmp" 2>/dev/null || true
          if github_pat="$(op plugin run -- gh auth token 2>/dev/null)" && [ -n "$github_pat" ]; then
            printf "GITHUB_PAT_TOKEN=%q\n" "$github_pat" >>"$mcp_tmp"
          fi
          unset github_pat
          if [ -s "$mcp_tmp" ]; then
            mv "$mcp_tmp" "$mcp_env"
          else
            rm -f "$mcp_tmp"
          fi
        fi
        if [ -s "$mcp_env" ]; then
          set -a
          # shellcheck source=/dev/null
          . "$mcp_env"
          set +a
        fi
      ''}      exec headroom wrap opencode --port 18788 -- "$@"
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
  mcp = import ./mcp-servers.nix;
  mcpServers = (import ./opencode-mcp-servers.nix {inherit lib;}).opencode;
  mcpCatalogAdaptersCheck = assert lib.assertMsg (mcpServers.figma.type == "remote" && mcpServers.figma.url == mcp.catalog.figma.url) "MCP adapters must render representative remote servers.";
  assert lib.assertMsg (mcpServers.aws
    == {
      type = "remote";
      url = "https://aws-mcp.us-east-2.api.aws/mcp?oauth=initialize";
    }) "AWS MCP must use the OAuth endpoint without configured credentials.";
  assert lib.assertMsg (mcpServers.gmail.url == mcp.catalog.gmail.url && mcpServers.gmail.oauth.client_id == "{env:GMAIL_MCP_CLIENT_ID}" && mcpServers.gmail.oauth.client_secret == "{env:GMAIL_MCP_CLIENT_SECRET}") "Gmail MCP must use Google's endpoint with environment-provided OAuth client credentials.";
  assert lib.assertMsg (mcpServers.github.oauth == false && mcpServers.github.headers.Authorization == "Bearer {env:GITHUB_PAT_TOKEN}" && mcpServers.context7.headers.CONTEXT7_API_KEY == "{env:CONTEXT7_API_KEY}") "MCP adapters must retain GitHub and Context7 authentication.";
  assert lib.assertMsg (builtins.all (servers: !(servers ? statsig) && !(servers ? sequential-thinking)) [mcp.catalog mcpServers]) "Removed MCP servers must remain absent from the catalog and adapters.";
    pkgs.runCommand "mcp-catalog-adapters" {} "mkdir -p $out";
  # A git+https pin on the tag refetches whatever the tag points at, so a moved
  # tag or a hijacked account would change the code the TUI runs. Install the
  # Tack-locked tree as a local directory plugin instead: OpenCode resolves its
  # `tui` entrypoint through the package's own exports, with no run-time fetch.
  # The config-home path stays stable across pin bumps, unlike a store path.
  vimcodePlugin = "${config.xdg.configHome}/opencode/vimcode";
  # Legacy mutable configs still carry the git pins this replaces.
  vimcodeGitPrefix = "vimcode@git+https://github.com/oribarilan/vimcode.git";
  tuiPlugins = [
    vimcodePlugin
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
      removeMcpServers = ["statsig" "sequential-thinking" "aws-mcp"];
      seed = openCodeSeed;
    }
    {
      name = "cli.json";
      forceKeys = {
        theme = cliTheme;
        tabs = cliTabs;
      };
      plugins = tuiPlugins ++ platform.tui.plugins;
      removePlugins = ["@leohenon/opencode-vim-plugin"];
      replacePluginPrefixes = [
        {
          prefix = vimcodeGitPrefix;
          replacement = vimcodePlugin;
        }
      ];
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
        message = "OpenCode must retain shared MCP settings and the VimCode plugin.";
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
          # Not under plugins/, so only the explicit CLI plugin entry loads it.
          "vimcode" = "${inputs.vimcode}";
          "model-router-tui/tui.tsx" = "${./opencode}/model-router-tui/tui.tsx";
          "model-router-tui/model.ts" = "${./opencode}/model-router-tui/model.ts";
          "model-router-tui/health.ts" = "${./opencode}/model-router-tui/health.ts";
          "model-router-tui/notices.ts" = "${./opencode}/model-router-tui/notices.ts";
          "plugins/herdr-agent-state/tui.ts" = ./opencode/plugins/herdr-agent-state/tui.ts;
        }
        // lib.listToAttrs (map (file: lib.nameValuePair "model-router/${file}" "${./opencode}/model-router/${file}") routerFiles));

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
