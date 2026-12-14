const fs = require("fs");
const path = require("path");
const [configDir, intentPath] = process.argv.slice(2);
const intent = JSON.parse(fs.readFileSync(intentPath, "utf8"));
// These configs carry MCP credentials and server URLs, like the mcp-secrets
// cache the launcher writes under umask 077. Write a 0600 temporary file in the
// same directory and rename it over the target, so the content is never visible
// at a looser mode, even briefly, and an existing loose file is replaced.
const write = (configPath, value) => {
  const temporary = configPath + "." + process.pid + ".tmp";
  const descriptor = fs.openSync(temporary, "wx", 0o600);
  try {
    fs.writeSync(descriptor, JSON.stringify(value, null, 2) + "\n");
    fs.fchmodSync(descriptor, 0o600);
  } catch (error) {
    fs.closeSync(descriptor);
    fs.unlinkSync(temporary);
    throw error;
  }
  fs.closeSync(descriptor);
  fs.renameSync(temporary, configPath);
};
// Reuse the pinned release's exact V1 command names, not guessed renames.
const keybindSource = fs.readFileSync("@UPSTREAM_SOURCE@/packages/tui/src/config/v1/keybind.ts", "utf8");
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

// V1 spelled these oauth keys in camelCase, and enabled:false became a
// disabled flag; V2 uses snake_case oauth keys and `disabled`.
const legacyOAuthKeys = {clientId: "client_id", clientSecret: "client_secret", callbackPort: "callback_port", redirectUri: "redirect_uri"};
const upgradeLegacyTimeout = (timeout) => typeof timeout === "number" ? {startup: timeout, catalog: timeout, execution: timeout} : timeout;
const upgradeLegacyServer = (server) => {
  if (typeof server !== "object" || server === null || Array.isArray(server)) return server;
  const {enabled, timeout, oauth, ...rest} = server;
  if (enabled === false) rest.disabled = true;
  if (timeout !== undefined) rest.timeout = upgradeLegacyTimeout(timeout);
  if (oauth && typeof oauth === "object") {
    rest.oauth = Object.fromEntries(Object.entries(oauth).map(([key, value]) => [legacyOAuthKeys[key] ?? key, value]));
  }
  return rest;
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
  // The platform owns only the provider IDs present in its seed. Models a
  // user adds to an owned provider are retained; seeded models win.
  if (entry.seed.providers) {
    const providers = {...config.providers};
    for (const [id, provider] of Object.entries(entry.seed.providers)) {
      const userModels = providers[id]?.models;
      providers[id] = userModels && typeof userModels === "object" && !Array.isArray(userModels)
        ? {...provider, models: {...userModels, ...provider.models}} : provider;
    }
    config.providers = providers;
  }
  delete config.plugin;
  const removed = new Set(entry.removePlugins ?? []);
  // Each migration names both the superseded prefix and its replacement, so a
  // replacement that shares no prefix with the entries it retires still applies.
  const replacements = entry.replacePluginPrefixes ?? [];
  const replacementFor = (plugin) => {
    const name = nameOf(plugin)?.replace(/^-/, "");
    return name === undefined ? undefined : replacements.find(({prefix}) => name.startsWith(prefix));
  };
  const present = new Set();
  const retained = [];
  for (const plugin of current) {
    const replacement = replacementFor(plugin);
    const migrated = replacement === undefined ? plugin
      : (() => {
        const name = (nameOf(plugin).startsWith("-") ? "-" : "") + replacement.replacement;
        return typeof plugin === "string" ? name : {...plugin, package: name};
      })();
    const name = nameOf(migrated);
    if (removed.has(name?.replace(/^-/, ""))) continue;
    if (name !== undefined) {
      // Collapse superseded VimCode pins only, not arbitrary user entries.
      if (replacement !== undefined && present.has(name.replace(/^-/, ""))) continue;
      present.add(name.replace(/^-/, ""));
    }
    retained.push(migrated);
  }
  config.plugins = [...retained, ...entry.plugins.filter((plugin) => !present.has(nameOf(plugin)))];
  // V2 keeps servers under mcp.servers and defaults under mcp.timeout. Legacy
  // V1 flat entries are upgraded in place; user values win over seeded ones.
  if (entry.seed.mcp || config.mcp) {
    const {timeout: mcpTimeout, servers: nativeServers, ...legacyServers} = config.mcp ?? {};
    const servers = {};
    for (const [name, server] of Object.entries(legacyServers)) servers[name] = upgradeLegacyServer(server);
    Object.assign(servers, nativeServers ?? {});
    for (const [name, server] of Object.entries(entry.seed.mcp?.servers ?? {})) {
      if (!(name in servers)) servers[name] = server;
    }
    for (const name of entry.removeMcpServers ?? []) delete servers[name];
    config.mcp = {...(mcpTimeout === undefined ? {} : {timeout: upgradeLegacyTimeout(mcpTimeout)}), servers};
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
