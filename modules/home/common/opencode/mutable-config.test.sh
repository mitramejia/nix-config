      fixture="$PWD/fixture"
      mkdir "$fixture"
      @RECONCILER@ "$fixture" @INTENT_FILE@
      node -e '
        const assert = require("assert");
        const fs = require("fs");
        const intent = JSON.parse(fs.readFileSync("@INTENT_FILE@"));
        const opencode = JSON.parse(fs.readFileSync("fixture/opencode.json"));
        const tui = JSON.parse(fs.readFileSync("fixture/cli.json"));
        assert.deepEqual(opencode, intent[0].seed);
        assert.equal(opencode.default_agent, "planner");
        assert.equal(opencode.model, "claude-agent/auto");
         assert.deepEqual(tui, intent[1].seed);
         assert.deepEqual(tui.theme, intent[1].forceKeys.theme);
      '
      # Seeded configs hold MCP credentials, so they stay owner-only.
      test "$(stat -c %a "$fixture/opencode.json")" = 600
      test "$(stat -c %a "$fixture/cli.json")" = 600
      node -e '
        const fs = require("fs");
        const seeded = Object.keys(JSON.parse(fs.readFileSync("@INTENT_FILE@"))[0].seed.providers ?? {});
        fs.writeFileSync("fixture/opencode.json", JSON.stringify({
          model: "user-model",
          default_agent: "build",
          providers: {other: {keep: true}, ...Object.fromEntries(seeded.map((id) => [id, {name: "user", models: {"user-added": {name: "keep"}}}]))},
          permission: {"*": "ask"},
           plugins: [{package: "object-plugin@1", options: {keep: true}}],
           plugin: [["user-plugin@1", {keep: "tuple"}]],
          mcp: {
            github: {type: "remote", url: "https://user.example/mcp"},
            statsig: {type: "remote", url: "https://retired.example"},
            "sequential-thinking": {command: ["user-command"]},
            "user-server": {type: "remote", url: "https://user.example"},
            "legacy-off": {type: "remote", url: "https://off.example", enabled: false, oauth: {clientId: "id", redirectUri: "http://127.0.0.1:19876/callback"}},
            timeout: {startup: 45000},
            servers: {
              statsig: {type: "remote", url: "https://retired.example"},
              "sequential-thinking": {type: "local", command: ["user-command"]},
              "user-server": {type: "remote", url: "https://user.example", headers: {Authorization: "keep"}}
            }
          }
        }));
         const vimEntries = JSON.parse(fs.readFileSync("@INTENT_FILE@"))[1].replacePluginPrefixes.map(({prefix}) => prefix);
         fs.writeFileSync("fixture/cli.json", JSON.stringify({
           theme: {name: "tokyonight", mode: "dark"},
           keybinds: {leader: "comma", "session.new": "ctrl+n"},
           terminal: {copy: "manual"},
           scroll: {speed: 7},
           plugin: [["cli-tuple@1", {keep: true}]],
           plugins: [{package: "@leohenon/opencode-vim-plugin@0.0.1", options: {keep: "vim"}}]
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
            ...vimEntries,
            "@leohenon/opencode-vim-plugin@0.0.1",
            "user-plugin@1"
          ]
        }));
      '
      @RECONCILER@ "$fixture" @INTENT_FILE@
      node -e '
        const assert = require("assert");
        const fs = require("fs");
        const intent = JSON.parse(fs.readFileSync("@INTENT_FILE@"));
        const opencode = JSON.parse(fs.readFileSync("fixture/opencode.json"));
         const tui = JSON.parse(fs.readFileSync("fixture/cli.json"));
        assert.equal(opencode.model, "claude-agent/auto");
        assert.equal(opencode.default_agent, "planner");
        assert.deepEqual(opencode.providers.other, {keep: true});
        // Seeded providers win, but models a user added to them are retained.
        for (const [id, {models, ...provider}] of Object.entries(intent[0].seed.providers ?? {})) {
          const {models: actual, ...rest} = opencode.providers[id];
          assert.deepEqual(rest, provider);
          assert.deepEqual(actual, {"user-added": {name: "keep"}, ...models});
        }
        assert.deepEqual(opencode.permission, {"*": "ask"});
         assert.deepEqual(opencode.plugins.find((p) => p.package === "user-plugin@1"), {package: "user-plugin@1", options: {keep: "tuple"}});
         assert.deepEqual(opencode.plugins.find((p) => p.package === "object-plugin@1"), {package: "object-plugin@1", options: {keep: true}});
         assert(!("plugin" in opencode));
         for (const plugin of intent[0].plugins) assert(opencode.plugins.includes(plugin));
        // Legacy V1 flat entries move under mcp.servers; native V2 entries win.
        assert.deepEqual(Object.keys(opencode.mcp).sort(), ["servers", "timeout"]);
        assert.deepEqual(opencode.mcp.timeout, {startup: 45000});
        assert.equal(opencode.mcp.servers.github.url, "https://user.example/mcp");
        assert.deepEqual(opencode.mcp.servers["user-server"], {type: "remote", url: "https://user.example", headers: {Authorization: "keep"}});
        assert.deepEqual(opencode.mcp.servers["legacy-off"], {type: "remote", url: "https://off.example", disabled: true, oauth: {client_id: "id", redirect_uri: "http://127.0.0.1:19876/callback"}});
        for (const name of intent[0].removeMcpServers) {
          assert(!(name in opencode.mcp.servers));
          assert(!(name in intent[0].seed.mcp.servers));
        }
        assert.deepEqual(opencode.mcp.servers.figma, intent[0].seed.mcp.servers.figma);
        assert.deepEqual(intent[0].seed.permissions, [{action: "*", resource: "*", effect: "allow"}]);
        assert(!("permission" in intent[0].seed));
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
         // Every superseded Vim entry (npm, git pin, local copy) collapses into
         // the single pinned spec, retaining user options.
         const [vim] = intent[1].replacePluginPrefixes;
         assert(intent[1].plugins.includes(vim.replacement));
         const nameOf = (plugin) => (plugin.package ?? plugin).replace(/^-/, "");
         for (const {prefix, replacement} of intent[1].replacePluginPrefixes) {
           assert(!tui.plugins.some((plugin) => nameOf(plugin).startsWith(prefix) && nameOf(plugin) !== replacement), prefix);
         }
         assert.deepEqual(tui.plugins.filter((plugin) => nameOf(plugin) === vim.replacement), [{package: vim.replacement, options: {keep: "vim"}}]);
       '
      cp "$fixture/cli.json" before-cli.json
      cp "$fixture/opencode.json" before-opencode.json
      @RECONCILER@ "$fixture" @INTENT_FILE@
      cmp before-cli.json "$fixture/cli.json"
      cmp before-opencode.json "$fixture/opencode.json"
      mkdir "$fixture/existing-no-model"
      echo '{"agent":{"planner":{"model":"user-provider/custom"}},"instructions":["keep.md"]}' > "$fixture/existing-no-model/opencode.json"
      @RECONCILER@ "$fixture/existing-no-model" @INTENT_FILE@
      node -e '
        const assert = require("assert");
        const c = require("./fixture/existing-no-model/opencode.json");
        assert.equal(c.model, "claude-agent/auto");
        assert.equal(c.agent.planner.model, "user-provider/custom");
        assert.deepEqual(c.instructions, ["keep.md"]);
      '
      mkdir "$fixture/loose-mode"
      printf '%s\n' '{"model":"user-model","mcp":{"servers":{"user":{"type":"remote","url":"https://user.example","headers":{"Authorization":"secret"}}}}}' > "$fixture/loose-mode/opencode.json"
      chmod 644 "$fixture/loose-mode/opencode.json"
      @RECONCILER@ "$fixture/loose-mode" @INTENT_FILE@
      # Rewriting an existing config tightens a world-readable mode.
      test "$(stat -c %a "$fixture/loose-mode/opencode.json")" = 600
      node -e '
        const assert = require("assert");
        const opencode = require("./fixture/loose-mode/opencode.json");
        assert.deepEqual(opencode.mcp.servers.user.headers, {Authorization: "secret"});
      '
      mkdir "$fixture/user-model"
      echo '{"model":"anthropic/claude-sonnet-5-5"}' > "$fixture/user-model/opencode.json"
      @RECONCILER@ "$fixture/user-model" @INTENT_FILE@
      node -e '
        const assert = require("assert");
        const opencode = require("./fixture/user-model/opencode.json");
        assert.equal(opencode.model, "claude-agent/auto");
      '
      mkdir "$fixture/disabled"
      node -e '
        const fs = require("fs");
        fs.writeFileSync("fixture/disabled/cli.json", JSON.stringify({
          plugins: ["-@leohenon/opencode-vim-plugin@0.0.1", {package: "local-plugin", options: {enabled: false}}],
          mouse: false
        }));
      '
      @RECONCILER@ "$fixture/disabled" @INTENT_FILE@
      node -e '
        const assert = require("assert");
        const intent = require("@INTENT_FILE@");
        const cli = require("./fixture/disabled/cli.json");
        const [vim] = intent[1].replacePluginPrefixes;
        const otherManagedPlugins = intent[1].plugins.filter((plugin) => plugin !== vim.replacement);
        assert.deepEqual(cli.plugins, ["-" + vim.replacement, {package: "local-plugin", options: {enabled: false}}, ...otherManagedPlugins]);
        assert.equal(cli.mouse, false);
      '
      mkdir "$fixture/boundary"
      echo '{"plugins":["@leohenon/opencode-vim-plugin-other@1",{"package":"@leohenon/opencode-vim-plugin@0.1.0","options":{"keep":"old"}}]}' > "$fixture/boundary/cli.json"
      @RECONCILER@ "$fixture/boundary" @INTENT_FILE@
      node -e '
        const assert = require("assert");
        const intent = require("@INTENT_FILE@");
        const cli = require("./fixture/boundary/cli.json");
        const [{replacement}] = intent[1].replacePluginPrefixes;
        // Sibling names are not migrated; an older pin moves to the current one.
        assert(cli.plugins.includes("@leohenon/opencode-vim-plugin-other@1"));
        assert.deepEqual(cli.plugins.filter((p) => (p.package ?? p) === replacement), [{package: replacement, options: {keep: "old"}}]);
        assert(!cli.plugins.some((p) => (p.package ?? p) === "@leohenon/opencode-vim-plugin@0.1.0"));
      '
      rm "$fixture/cli.json"
      @RECONCILER@ "$fixture" @INTENT_FILE@
      node -e '
        const assert = require("assert");
        const intent = require("@INTENT_FILE@");
        const c = require("./fixture/cli.json");
        assert.equal(c.keybinds["session.new"], "ctrl+t");
        assert.deepEqual(c.theme, intent[1].forceKeys.theme);
      '
      rm "$fixture/cli.json"
      ln -s @HOME_MANAGER_CLI@ "$fixture/cli.json"
      @RECONCILER@ "$fixture" @INTENT_FILE@
      test ! -L "$fixture/cli.json"
      rm "$fixture/opencode.json"
      printf '%s\n' '{"user":"symlink"}' > "$fixture/user-opencode.json"
      ln -s "$fixture/user-opencode.json" "$fixture/opencode.json"
      @RECONCILER@ "$fixture" @INTENT_FILE@
      test -L "$fixture/opencode.json"
      test "$(cat "$fixture/user-opencode.json")" = '{"user":"symlink"}'
      rm "$fixture/cli.json"
      printf '%s\n' '{"plugins":["user-cli"],"keybinds":{"leader":"ctrl+x"}}' > "$fixture/user-cli.json"
      ln -s "$fixture/user-cli.json" "$fixture/cli.json"
      @RECONCILER@ "$fixture" @INTENT_FILE@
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
        @RECONCILER@ "$fixture/$scenario" @INTENT_FILE@
        cp -r "$fixture/$scenario" "$fixture/$scenario-before"
        @RECONCILER@ "$fixture/$scenario" @INTENT_FILE@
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
