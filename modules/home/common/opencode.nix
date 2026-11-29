{
  config,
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
  # Use an explicitly provisioned Python environment; never download model data.
  d3ServerLauncher = pkgs.writeShellApplication {
    name = "opencode-d3-server";
    text = ''
      exec "''${D3_PYTHON:-python3}" ${./opencode/d3-server/launcher.py} "$@"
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
  localPluginsCheck =
    pkgs.runCommand "opencode-local-plugins" {
      nativeBuildInputs = [unstablePkgs.bun config.private.rtkPackage];
    } ''
        cp -R ${./opencode/plugins} plugins
        cp -R ${./opencode/d3-selector} d3-selector
        cp ${./opencode/d3-selector.test.ts} d3-selector.test.ts
        cp ${./opencode/plugins.test.ts} plugins.test.ts
      bun test plugins.test.ts d3-selector.test.ts
      mkdir upstream
      cp -R ${upstreamPackage.src}/packages upstream/packages
      chmod -R u+w upstream/packages
      cp -R ${upstreamPackage.node_modules}/. upstream/
      cp -R ${./opencode/plugins} upstream/packages/plugin/check-plugins
      cp -R ${./opencode/d3-selector} upstream/packages/plugin/d3-selector
      cp ${pkgs.writeText "opencode-local-plugin-tsconfig.json" (builtins.toJSON {
        compilerOptions = {
          target = "ESNext";
          module = "ESNext";
          moduleResolution = "Bundler";
          customConditions = ["bun"];
          types = ["bun"];
          strict = true;
          skipLibCheck = true;
          noEmit = true;
        };
        include = ["check-plugins/**/*.ts" "d3-selector/**/*.ts"];
      })} upstream/packages/plugin/check-tsconfig.json
        set -- upstream/packages/plugin/node_modules/typescript/bin/tsc*
      test "$#" -eq 1
      bun "$1" -p upstream/packages/plugin/check-tsconfig.json
        mkdir "$out"
    '';
  json = pkgs.formats.json {};
  mcpServers = (import ./opencode-mcp-servers.nix {inherit lib;}).opencode;
  tuiPlugins = ["vimcode@git+https://github.com/oribarilan/vimcode.git#v0.19.1"];
  cliTheme = {
    name = "system";
    mode = "system";
  };
  platform = config.private.openCodeMutableConfigPlatform;
  d3Alias = {
    modelID = "gpt-6.1-terra";
    name = "D3 Auto";
  };
  openCodeSeed =
    {
      "$schema" = "https://opencode.ai/config.json";
      default_agent = "planner";
      model = "openai/auto";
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
      inherit d3Alias;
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
  reconcileMutableConfig = pkgs.writeText "opencode-reconcile-mutable-config.js" ''
    const fs = require("fs");
    const path = require("path");
    const [configDir, intentPath] = process.argv.slice(2);
    const intent = JSON.parse(fs.readFileSync(intentPath, "utf8"));
    const write = (configPath, value) => fs.writeFileSync(configPath, JSON.stringify(value, null, 2) + "\n", {mode: 0o644});
    // Reuse the pinned release's exact V1 command names, not guessed renames.
    const keybindSource = fs.readFileSync("${upstreamPackage.src}/packages/tui/src/config/v1/keybind.ts", "utf8");
    const commandMap = Object.fromEntries([...keybindSource.split("export const CommandMap = {")[1].split("} satisfies")[0].matchAll(/(\w+): "([^"]+)"/g)].map((match) => [match[1], match[2]]));
    const normalize = (plugin) => Array.isArray(plugin) && typeof plugin[0] === "string" && plugin.length === 2
      ? {package: plugin[0], options: plugin[1]} : plugin;
    const nameOf = (plugin) => typeof plugin === "string" ? plugin : plugin?.package;
    const appendAbsent = (current, plugins) => {
      const present = new Set(current.map((plugin) => nameOf(plugin)?.replace(/^-/, "")));
      for (const plugin of plugins) {
        const name = nameOf(plugin)?.replace(/^-/, "");
        if (name === undefined || !present.has(name)) current.push(plugin);
      }
    };
    const pluginsOf = (config) => {
      const current = (Array.isArray(config.plugins) ? config.plugins : []).map(normalize);
      appendAbsent(current, (Array.isArray(config.plugin) ? config.plugin : []).map(normalize));
      return current;
    };

    for (const entry of intent) {
      const configPath = path.join(configDir, entry.name);
      let stats;
      let previous;
      try {
        stats = fs.lstatSync(configPath);
      } catch (error) {
        if (error.code !== "ENOENT") throw error;
      }

      if (stats?.isSymbolicLink()) {
        const target = path.resolve(path.dirname(configPath), fs.readlinkSync(configPath));
        if (!target.startsWith("/nix/store/")) {
          console.error("Leaving user-managed OpenCode config symlink " + configPath + " unchanged");
          continue;
        }
        console.error("Replacing previous Home Manager symlink at " + configPath + " with a mutable file");
        if (fs.existsSync(configPath)) previous = JSON.parse(fs.readFileSync(configPath, "utf8"));
        fs.unlinkSync(configPath);
        stats = undefined;
      }

      const config = stats ? JSON.parse(fs.readFileSync(configPath, "utf8")) : previous ?? {...entry.seed};
      let current = stats || previous ? pluginsOf(config) : [];
      if (entry.name === "cli.json") {
        const legacyPath = path.join(configDir, "tui.json");
        if (fs.existsSync(legacyPath)) {
          const legacy = JSON.parse(fs.readFileSync(legacyPath, "utf8"));
          appendAbsent(current, [...pluginsOf(legacy), ...Object.entries(legacy.plugin_enabled ?? {}).map(([name, enabled]) => enabled ? name : "-" + name)]);
          // These are the file-backed preferences in upstream migrateV1;
          // state/kv.json remains owned by OpenCode, not Home Manager.
          const preferences = {
            ...Object.fromEntries(["mouse", "cursor", "attention"].filter((name) => name in legacy).map((name) => [name, legacy[name]])),
            ...(legacy.theme === undefined ? {} : {theme: typeof legacy.theme === "string" ? {name: legacy.theme} : legacy.theme}),
            ...(legacy.leader_timeout === undefined ? {} : {leader: {timeout: legacy.leader_timeout}}),
            ...(legacy.scroll_speed === undefined && legacy.scroll_acceleration?.enabled === undefined ? {} : {scroll: {
              ...(legacy.scroll_speed === undefined ? {} : {speed: legacy.scroll_speed}),
              ...(legacy.scroll_acceleration?.enabled === undefined ? {} : {acceleration: legacy.scroll_acceleration.enabled})
            }}),
            ...(legacy.diff_style !== "stacked" ? {} : {diffs: {view: "unified"}})
          };
          for (const [name, value] of Object.entries(preferences)) {
            if (config[name] === undefined) config[name] = value;
            else if (value && typeof value === "object" && !Array.isArray(value)) config[name] = {...value, ...config[name]};
          }
          const keybinds = Object.fromEntries(Object.entries(legacy.keybinds ?? {}).map(([name, value]) => [commandMap[name] ?? name, value]));
          config.keybinds = {...entry.seed.keybinds, ...keybinds, ...(stats || previous ? config.keybinds : {})};
          // Keep the legacy file untouched as a backup; CLI preferences win.
        }
      }
      config.$schema = entry.seed.$schema;
    Object.assign(config, entry.forceKeys ?? {});
       // Remove only the exact alias previously managed here; retain custom models
       // and provider settings, including the legacy singular provider shape.
       const openai = config.providers?.openai;
       const alias = openai?.models?.["d3-auto"];
       if (entry.d3Alias && alias && Object.keys(alias).length === 2 &&
           alias.modelID === entry.d3Alias.modelID && alias.name === entry.d3Alias.name) {
         delete openai.models["d3-auto"];
         if (!Object.keys(openai.models).length) delete openai.models;
         if (!Object.keys(openai).length) delete config.providers.openai;
         if (!Object.keys(config.providers).length) delete config.providers;
       }
      delete config.plugin;
      const removed = new Set(entry.removePlugins ?? []);
      const replacedPrefixes = entry.replacePluginPrefixes ?? [];
      const isReplaced = (plugin) => replacedPrefixes.some((prefix) => nameOf(plugin)?.replace(/^-/, "").startsWith(prefix));
      const currentMcp = config.mcp ?? {};
      const desiredMcp = entry.seed.mcp ?? {};

      const present = new Set();
      const retained = current.map((plugin) => {
        if (!isReplaced(plugin)) return plugin;
        const replacement = entry.plugins.find((desired) => replacedPrefixes.some((prefix) => nameOf(desired).startsWith(prefix)));
        if (!replacement) return plugin;
        const name = (nameOf(plugin).startsWith("-") ? "-" : "") + nameOf(replacement);
        return typeof plugin === "string" ? name : {...plugin, package: name};
      }).filter((plugin) => {
        const name = nameOf(plugin);
        if (removed.has(name?.replace(/^-/, ""))) return false;
        if (name === undefined) return true;
        // Collapse superseded VimCode pins only, not arbitrary user entries.
        if (isReplaced(plugin) && present.has(name.replace(/^-/, ""))) return false;
        present.add(name.replace(/^-/, ""));
        return true;
      });
      config.plugins = [...retained, ...entry.plugins.filter((plugin) => !present.has(nameOf(plugin)))];
      if (entry.seed.mcp) config.mcp = {...desiredMcp, ...currentMcp};
      for (const [name, server] of Object.entries(desiredMcp)) {
        if (server.type === "local" && currentMcp[name]?.type == null) {
          config.mcp[name] = {...server, ...currentMcp[name]};
        }
      }
      // Remove retired servers from both V1 and V2 shapes without touching
      // other servers, MCP preferences, or their authentication settings.
      for (const name of entry.removeMcpServers ?? []) {
        if (config.mcp) delete config.mcp[name];
        if (config.mcp?.servers) delete config.mcp.servers[name];
      }
      fs.mkdirSync(configDir, {recursive: true});
      write(configPath, config);
    }

    // Herdr V1 installed this server plugin imperatively. The V2 TUI
    // replacement lives in plugins/herdr-agent-state/tui.ts; leaving the old
    // file in the discovery directory causes missing-default-export errors.
    const legacyPlugin = path.join(configDir, "plugins/herdr-agent-state.js");
    let legacyStats;
    try {
      legacyStats = fs.lstatSync(legacyPlugin);
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    // Do not follow symlinks or retire custom files based on their name alone.
    if (legacyStats?.isFile() && /^\/\/ installed by herdr\r?\n(?:\/\/ managed by herdr; reinstalling or updating the integration overwrites this file\.\r?\n\/\/ add custom hooks\/plugins beside this file instead of editing it\.\r?\n)?\/\/ HERDR_INTEGRATION_ID=opencode\r?\n\/\/ HERDR_INTEGRATION_VERSION=\d+\r?\n/.test(fs.readFileSync(legacyPlugin, "utf8"))) {
      // A unique sibling directory is outside both plugin discovery roots and
      // never overwrites an earlier backup if Herdr installs the V1 file again.
      const backup = path.join(fs.mkdtempSync(path.join(configDir, "retired-herdr-agent-state-")), "herdr-agent-state.js");
      fs.renameSync(legacyPlugin, backup);
      console.error("Retired legacy Herdr OpenCode plugin to " + backup);
    }
  '';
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
    } ''
            fixture="$PWD/fixture"
            mkdir "$fixture"
            ${lib.getExe mutableConfigReconciler} "$fixture" ${mutableConfigIntentFile}
            node -e '
              const assert = require("assert");
              const fs = require("fs");
              const intent = JSON.parse(fs.readFileSync("${mutableConfigIntentFile}"));
              const opencode = JSON.parse(fs.readFileSync("fixture/opencode.json"));
              const tui = JSON.parse(fs.readFileSync("fixture/cli.json"));
              assert.deepEqual(opencode, intent[0].seed);
              assert.equal(opencode.providers, undefined);
              assert.equal(opencode.default_agent, "planner");
              assert.equal(opencode.model, "openai/auto");
               assert.deepEqual(tui, intent[1].seed);
               assert.deepEqual(tui.theme, intent[1].forceKeys.theme);
            '
            node -e '
              const fs = require("fs");
              fs.writeFileSync("fixture/opencode.json", JSON.stringify({
                model: "user-model",
                default_agent: "build",
                providers: {openai: {models: {"d3-auto": {name: "old"}, custom: {name: "keep"}}}, other: {keep: true}},
                permission: {"*": "ask"},
                 plugins: [{package: "object-plugin@1", options: {keep: true}}],
                 plugin: [["user-plugin@1", {keep: "tuple"}]],
                mcp: {
                  github: {type: "remote", url: "https://user.example/mcp"},
                  statsig: {type: "remote", url: "https://retired.example"},
                  openaiDeveloperDocs: {type: "remote", url: "https://retired.example"},
                  "sequential-thinking": {command: ["user-command"]},
                  "user-server": {type: "remote", url: "https://user.example"},
                  timeout: {startup: 45000},
                  servers: {
                    statsig: {type: "remote", url: "https://retired.example"},
                    openaiDeveloperDocs: {type: "remote", url: "https://retired.example"},
                    "sequential-thinking": {type: "local", command: ["user-command"]},
                    "user-server": {type: "remote", url: "https://user.example", headers: {Authorization: "keep"}}
                  }
                }
              }));
               fs.writeFileSync("fixture/cli.json", JSON.stringify({
                 theme: {name: "tokyonight", mode: "dark"},
                 keybinds: {leader: "comma", "session.new": "ctrl+n"},
                 terminal: {copy: "manual"},
                 scroll: {speed: 7},
                 plugin: [["cli-tuple@1", {keep: true}]],
                 plugins: [{package: "vimcode@git+https://github.com/oribarilan/vimcode.git#v0.15.3", options: {keep: "vimcode"}}]
               }));
               fs.writeFileSync("fixture/tui.json", JSON.stringify({
                 keybinds: {leader: "space", session_new: "ctrl+t", input_move_left: "ctrl+h"},
                 theme: "user-theme",
                 mouse: false,
                 leader_timeout: 1234,
                 scroll_speed: 2,
                 scroll_acceleration: {enabled: true},
                 diff_style: "stacked",
                plugin: [
                  "@leohenon/opencode-vim-plugin",
                  "vimcode@git+https://github.com/oribarilan/vimcode.git#v0.15.1",
                  "vimcode@git+https://github.com/oribarilan/vimcode.git#v0.14.0",
                  "user-plugin@1"
                ]
              }));
            '
            ${lib.getExe mutableConfigReconciler} "$fixture" ${mutableConfigIntentFile}
            node -e '
              const assert = require("assert");
              const fs = require("fs");
              const intent = JSON.parse(fs.readFileSync("${mutableConfigIntentFile}"));
              const opencode = JSON.parse(fs.readFileSync("fixture/opencode.json"));
               const tui = JSON.parse(fs.readFileSync("fixture/cli.json"));
              assert.equal(opencode.model, "openai/auto");
              assert.equal(opencode.default_agent, "planner");
              assert.deepEqual(opencode.providers.openai.models["d3-auto"], {name: "old"});
              assert.deepEqual(opencode.providers.openai.models.custom, {name: "keep"});
              assert.deepEqual(opencode.providers.other, {keep: true});
              assert.deepEqual(opencode.permission, {"*": "ask"});
               assert.deepEqual(opencode.plugins.find((p) => p.package === "user-plugin@1"), {package: "user-plugin@1", options: {keep: "tuple"}});
               assert.deepEqual(opencode.plugins.find((p) => p.package === "object-plugin@1"), {package: "object-plugin@1", options: {keep: true}});
               assert(!("plugin" in opencode));
               for (const plugin of intent[0].plugins) assert(opencode.plugins.includes(plugin));
              assert.equal(opencode.mcp.github.url, "https://user.example/mcp");
              assert.deepEqual(opencode.mcp["user-server"], {type: "remote", url: "https://user.example"});
               for (const name of intent[0].removeMcpServers) {
                 assert(!(name in opencode.mcp));
                 assert(!(name in opencode.mcp.servers));
                 assert(!(name in intent[0].seed.mcp));
               }
               assert.deepEqual(opencode.mcp.timeout, {startup: 45000});
               assert.deepEqual(opencode.mcp.servers, {"user-server": {type: "remote", url: "https://user.example", headers: {Authorization: "keep"}}});
              assert.deepEqual(opencode.mcp.figma, intent[0].seed.mcp.figma);
               assert.equal(tui.keybinds.leader, "comma");
               assert.equal(tui.keybinds["session.new"], "ctrl+n");
               assert.equal(tui.keybinds["input.move.left"], "ctrl+h");
               assert.deepEqual(tui.terminal, {copy: "manual"});
               assert.deepEqual(tui.theme, intent[1].forceKeys.theme);
               assert.equal(tui.mouse, false);
               assert.deepEqual(tui.leader, {timeout: 1234});
               assert.deepEqual(tui.scroll, {speed: 7, acceleration: true});
               assert.deepEqual(tui.diffs, {view: "unified"});
               assert.deepEqual(tui.plugins.find((p) => p.package === "cli-tuple@1"), {package: "cli-tuple@1", options: {keep: true}});
               assert(!("plugin" in tui));
               assert(tui.plugins.includes("user-plugin@1"));
               assert(!tui.plugins.includes("@leohenon/opencode-vim-plugin"));
               assert.deepEqual(tui.plugins.filter((plugin) => (plugin.package ?? plugin).startsWith("vimcode@git+https://github.com/oribarilan/vimcode.git")), [{package: "vimcode@git+https://github.com/oribarilan/vimcode.git#v0.19.1", options: {keep: "vimcode"}}]);
             '
            cp "$fixture/cli.json" before-cli.json
            cp "$fixture/opencode.json" before-opencode.json
            ${lib.getExe mutableConfigReconciler} "$fixture" ${mutableConfigIntentFile}
            cmp before-cli.json "$fixture/cli.json"
            cmp before-opencode.json "$fixture/opencode.json"
            mkdir "$fixture/existing-no-model"
            echo '{"agent":{"planner":{"model":"openai/custom"}},"instructions":["keep.md"]}' > "$fixture/existing-no-model/opencode.json"
            ${lib.getExe mutableConfigReconciler} "$fixture/existing-no-model" ${mutableConfigIntentFile}
            node -e '
              const assert = require("assert");
              const c = require("./fixture/existing-no-model/opencode.json");
              assert.equal(c.model, "openai/auto");
              assert.equal(c.agent.planner.model, "openai/custom");
              assert.deepEqual(c.instructions, ["keep.md"]);
            '
             mkdir "$fixture/legacy-model"
            echo '{"model":"gpt-5.4"}' > "$fixture/legacy-model/opencode.json"
            ${lib.getExe mutableConfigReconciler} "$fixture/legacy-model" ${mutableConfigIntentFile}
             node -e '
               const assert = require("assert");
               const opencode = require("./fixture/legacy-model/opencode.json");
               assert.equal(opencode.model, "openai/auto");
             '
             mkdir "$fixture/managed-alias"
             echo '{"providers":{"openai":{"models":{"d3-auto":{"modelID":"gpt-6.1-terra","name":"D3 Auto"}}}},"provider":{"openai":{"options":{"baseURL":"keep"},"models":{"legacy":{}}}}}' > "$fixture/managed-alias/opencode.json"
             ${lib.getExe mutableConfigReconciler} "$fixture/managed-alias" ${mutableConfigIntentFile}
             node -e '
               const assert = require("assert");
               const c = require("./fixture/managed-alias/opencode.json");
               assert.equal(c.providers, undefined);
               assert.deepEqual(c.provider.openai, {options: {baseURL: "keep"}, models: {legacy: {}}});
             '
            mkdir "$fixture/user-model"
            echo '{"model":"anthropic/claude-sonnet-5-5"}' > "$fixture/user-model/opencode.json"
            ${lib.getExe mutableConfigReconciler} "$fixture/user-model" ${mutableConfigIntentFile}
            node -e '
              const assert = require("assert");
              const opencode = require("./fixture/user-model/opencode.json");
              assert.equal(opencode.model, "openai/auto");
            '
            mkdir "$fixture/disabled"
            node -e '
              const fs = require("fs");
              fs.writeFileSync("fixture/disabled/cli.json", JSON.stringify({
                plugins: ["-vimcode@git+https://github.com/oribarilan/vimcode.git#v0.15.3", {package: "local-plugin", options: {enabled: false}}],
                mouse: false
              }));
            '
            ${lib.getExe mutableConfigReconciler} "$fixture/disabled" ${mutableConfigIntentFile}
            node -e '
              const assert = require("assert");
              const cli = require("./fixture/disabled/cli.json");
              assert.deepEqual(cli.plugins, ["-vimcode@git+https://github.com/oribarilan/vimcode.git#v0.19.1", {package: "local-plugin", options: {enabled: false}}]);
              assert.equal(cli.mouse, false);
            '
            rm "$fixture/cli.json"
            ${lib.getExe mutableConfigReconciler} "$fixture" ${mutableConfigIntentFile}
            node -e '
              const assert = require("assert");
              const intent = require("${mutableConfigIntentFile}");
              const c = require("./fixture/cli.json");
              assert.equal(c.keybinds["session.new"], "ctrl+t");
              assert.deepEqual(c.theme, intent[1].forceKeys.theme);
            '
            rm "$fixture/cli.json"
            ln -s ${json.generate "opencode-home-manager-cli" (builtins.elemAt mutableConfigIntent 1).seed} "$fixture/cli.json"
            ${lib.getExe mutableConfigReconciler} "$fixture" ${mutableConfigIntentFile}
            test ! -L "$fixture/cli.json"
            rm "$fixture/opencode.json"
            printf '%s\n' '{"user":"symlink"}' > "$fixture/user-opencode.json"
            ln -s "$fixture/user-opencode.json" "$fixture/opencode.json"
            ${lib.getExe mutableConfigReconciler} "$fixture" ${mutableConfigIntentFile}
            test -L "$fixture/opencode.json"
            test "$(cat "$fixture/user-opencode.json")" = '{"user":"symlink"}'
            rm "$fixture/cli.json"
            printf '%s\n' '{"plugins":["user-cli"],"keybinds":{"leader":"ctrl+x"}}' > "$fixture/user-cli.json"
            ln -s "$fixture/user-cli.json" "$fixture/cli.json"
            ${lib.getExe mutableConfigReconciler} "$fixture" ${mutableConfigIntentFile}
            test -L "$fixture/cli.json"
      test "$(cat "$fixture/user-cli.json")" = '{"plugins":["user-cli"],"keybinds":{"leader":"ctrl+x"}}'
            node -e '
              const fs = require("fs");
              const path = require("path");
              const managed = "// installed by herdr\n// managed by herdr; reinstalling or updating the integration overwrites this file.\n// add custom hooks/plugins beside this file instead of editing it.\n// HERDR_INTEGRATION_ID=opencode\n// HERDR_INTEGRATION_VERSION=9\nexport const HerdrAgentState = () => {};\n";
              for (const [name, source] of Object.entries({
                managed,
                custom: "export default {};\n",
                unmarked: "// HERDR_INTEGRATION_ID=opencode\nexport default {};\n",
                customHeader: managed.replace("// managed by herdr;", "// managed by user;"),
                other: managed.replace("ID=opencode", "ID=custom"),
                symlink: managed,
              })) {
                const dir = path.join("fixture", name, "plugins");
                fs.mkdirSync(path.join(dir, "herdr-agent-state"), {recursive: true});
                fs.writeFileSync(path.join(dir, "herdr-agent-state/tui.ts"), "keep V2 plugin");
                fs.writeFileSync(path.join(dir, "user.js"), "keep user plugin");
                const plugin = path.join(dir, "herdr-agent-state.js");
                if (name === "symlink") {
                  fs.writeFileSync(path.join("fixture", name, "user.js"), source);
                  fs.symlinkSync("../user.js", plugin);
                } else fs.writeFileSync(plugin, source);
              }
            '
            for scenario in managed custom unmarked customHeader other symlink; do
              cp -r "$fixture/$scenario/plugins" "$fixture/$scenario-original-plugins"
              ${lib.getExe mutableConfigReconciler} "$fixture/$scenario" ${mutableConfigIntentFile}
              cp -r "$fixture/$scenario" "$fixture/$scenario-before"
              ${lib.getExe mutableConfigReconciler} "$fixture/$scenario" ${mutableConfigIntentFile}
              diff -r "$fixture/$scenario-before" "$fixture/$scenario"
              if [ "$scenario" != managed ]; then
                diff -r --no-dereference "$fixture/$scenario-original-plugins" "$fixture/$scenario/plugins"
              fi
            done
            node -e '
              const assert = require("assert");
              const fs = require("fs");
              const path = require("path");
              const dir = "fixture/managed";
              assert(!fs.existsSync(path.join(dir, "plugins/herdr-agent-state.js")), "obsolete managed plugin must not be auto-discovered");
              const backups = fs.readdirSync(dir).filter((name) => name.startsWith("retired-herdr-agent-state-"));
              assert.equal(backups.length, 1);
              assert.equal(fs.readFileSync(path.join(dir, backups[0], "herdr-agent-state.js"), "utf8"),
                "// installed by herdr\n// managed by herdr; reinstalling or updating the integration overwrites this file.\n// add custom hooks/plugins beside this file instead of editing it.\n// HERDR_INTEGRATION_ID=opencode\n// HERDR_INTEGRATION_VERSION=9\nexport const HerdrAgentState = () => {};\n");
              for (const name of ["managed", "custom", "unmarked", "customHeader", "other", "symlink"]) {
                const plugins = path.join("fixture", name, "plugins");
                assert.equal(fs.readFileSync(path.join(plugins, "herdr-agent-state/tui.ts"), "utf8"), "keep V2 plugin");
                assert.equal(fs.readFileSync(path.join(plugins, "user.js"), "utf8"), "keep user plugin");
                if (name !== "managed") {
                  assert.equal(fs.readFileSync(path.join(plugins, "herdr-agent-state.js"), "utf8"),
                    fs.readFileSync(path.join("fixture", name + "-before", "plugins/herdr-agent-state.js"), "utf8"));
                  assert(!fs.readdirSync(path.join("fixture", name)).some((entry) => entry.startsWith("retired-herdr-agent-state-")));
                }
              }
              assert(fs.lstatSync("fixture/symlink/plugins/herdr-agent-state.js").isSymbolicLink());
            '
      mkdir -p "$out"
    '';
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
    home.packages = [launcher d3ServerLauncher];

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
          "plugins/d3-auto.ts" = "${./opencode}/plugins/d3-auto.ts";
          "d3-selector/policy.ts" = "${./opencode}/d3-selector/policy.ts";
          "d3-selector/transport.ts" = "${./opencode}/d3-selector/transport.ts";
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
