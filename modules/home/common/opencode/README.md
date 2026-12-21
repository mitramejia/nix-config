# Mutable OpenCode V2 configuration

Home Manager reconciles global `opencode.json` and `cli.json`; it does not create
project CLI settings. The internal `private.openCodeMutableConfigPlatform.tui`
alias now supplies CLI defaults, including Darwin's Ctrl+X leader.

The reconciler converts singular V1 `plugin` arrays and `[package, options]`
tuples to V2 `plugins` entries. It retains user settings, plugin options and MCP
overrides, upgrades legacy VimCode git pins to v0.19.1, and preserves disable
directives. Existing CLI keybindings win over migrated `tui.json` keybindings;
the pinned upstream command map supplies V1-to-V2 names. File-backed theme,
mouse, cursor, attention, leader timing, scroll and stacked-diff preferences
are migrated without overwriting CLI preferences. `tui.json` is left as a
migration backup; `state/kv.json` is not migrated by this reconciler.
Theme is an intentional exception: each activation sets `theme.name` and
`theme.mode` to `system`, overriding saved CLI and migrated V1 themes so OpenCode
inherits the terminal's foreground, background, ANSI palette and light/dark mode.
Other legacy server settings remain intact for upstream's
V1 compatibility normalizer. User-managed symlinks are never rewritten;
previous Nix-store links are replaced with mutable files, retaining their data.

## Model router

The shared global default is `claude-agent/auto` (Model Router), reconciled for
existing mutable configs as well as new ones; activation replaces any global
model value. Project and session selections can override it. The alias exists
only while Claude Agent is connected with an eligible model; otherwise OpenCode
falls back to another available text model. `anthropic` uses separate API
credentials and is not routed. An existing native `auto` is left untouched and
disables routing for that provider. The alias lives in the active model
inventory, not provider configuration.

The router classifies a session's first prompt through the local D3 classifier
at `127.0.0.1:18791/v1/systemone` (plaintext loopback; no credentials or
`DECISION_API_KEY` are sent). Claude Agent is the only routed provider, so an
expired login or outage marks it down but has no other provider to fail over
to; the failover mechanism is provider-neutral and takes effect once a second
provider is added. Port, classifier identity and
request limits are in `model-router/config.ts`; the port must match the server.
The classifier starts at login, as a systemd user service on NixOS and a launchd
agent on macOS; elsewhere start it with `decision-model-server` (see
[`decision-model-server/README.md`](../decision-model-server/README.md)). The
5-second deadline leaves room for warmed GPU decisions, measured at 1.72–1.74
seconds on an RX 9070. Routing, failover and notice policies, and how to add a
provider, are documented in [model-router/README.md](model-router/README.md).

## Shared unstable package

Both hosts use `unstablePkgs.opencode` from the existing `nixpkgs-unstable`
input; stable nixpkgs lags V2. `fu` updates that package
set through `tack update` before `nh`; ordinary builds and `fr` remain
reproducible from `.tack/pins.lock.json`. There is no separate OpenCode development
input, binary-release updater, dependency-hash override, or download-concurrency
patch.

The package retains opt-in `localPluginsCheck` and `sourceChecks.localPluginsCheck`
passthru attributes. The check uses the unstable package's `src` and
`node_modules`, with `unstablePkgs.bun`. Mutable configuration migration uses
the same source's V1 command map; both hosts retain their fixture checks.

## Headroom launcher

`oc` launches OpenCode through Headroom with `--auto` when called without
arguments. Arguments are passed to OpenCode as written, so `oc run …` and
`oc --auto --prompt …` work as well. Headroom is installed separately via uv.

The launcher in [opencode.nix](../opencode.nix) uses a dedicated proxy on
port 18788 with `HEADROOM_NO_CCR_RESPONSE_HANDLING=1`. This keeps request
compression enabled while preserving streamed responses: otherwise Headroom
buffers every stream for clients, such as OpenCode, that offer
`headroom_retrieve`.

## Local model providers

On both hosts the reconciler owns one OpenAI-compatible provider, `unsloth`,
for the Unsloth Studio API that the desktop app starts on `127.0.0.1:8888/v1`
(key from `UNSLOTH_API_KEY`). Studio's models are not discovered, so add their
IDs under `providers.unsloth.models` in `opencode.json`; activation retains
user-added models and resets the rest of the provider.

On NixOS, `oc-unsloth` runs `unsloth start opencode` with `oc` as the OpenCode
binary. Unsloth supplies the `unsloth-studio` provider, API key, model and
context length for that session only, and the session defaults to the loaded
model; `oc-unsloth --as-subagent` keeps the usual default model and only adds
the local model to the picker and as `@unsloth`. Extra arguments go to Unsloth,
then OpenCode: `oc-unsloth unsloth/Qwen4-35B-A3B-GGUF:UD-IQ2_XS` loads a model
when Studio is not running. Headroom replaces Unsloth's inline
`OPENCODE_CONFIG_CONTENT`, so only settings in Unsloth's session file apply. A
stale `UNSLOTH_API_KEY` in the environment overrides the automatic key and is
rejected, so leave it unset for a local server.

## Agents and routing

Home Manager installs every Markdown file in `agents/`; the install list is
derived from that directory. `planner` is the primary agent and the rest are
subagents. `mobile-plan` selects `planner`; `mobile-implement`, `mobile-test`,
and `mobile-check` select `worker`. Planner defaults narrow codebase and external
metrics lookups to the read-only scout, uses triage for unclear requests, and
routes implementation to a bounded worker. PR and branch-diff reviews, comments,
and replies default to `pr-reviewer`; its OpenCode profile is rendered from the
shared prompt in `../agents/prompts/pr-reviewer.md`, adapting only the skill
reference for OpenCode. Requested or complementary mobile-platform reviews and
release-risk audits use `mobile-reviewer`. Appium E2E runs and repairs use
`worker` with the existing mobile E2E skills.

Agent files omit model selections so they do not pin a model. Their V2
frontmatter uses an ordered `permissions` list. Permissions stay open; only planner and
reviewer roles deny edits. Agents omit `temperature` so each model keeps its
own default.

Following the updated upstream `implement-spec` practice, each implementation
ticket and review-fix pass gets a fresh child context. Independent read-only
lookups can run in parallel; discovery-dependent queries stay sequential.

These are source changes, not a deployment. Home Manager activation installs the
new agent files and removes the old managed links. Existing sessions keep their
selected agent until it is reselected or a new session is started. To validate
before staging new files, use `path:.` flake references so evaluation includes
untracked sources.

## MCP config shape

MCP servers are seeded under V2 `mcp.servers`; `mcp.timeout` holds defaults.
Home Manager's MCP integration is off because it wrote V1 flat `mcp` entries.
The reconciler upgrades legacy flat entries in place (`enabled: false` becomes
`disabled: true`, camelCase OAuth keys become snake_case) and keeps user values
over seeded ones. Seeded permissions use the V2 `permissions` ruleset. User
`permission` objects are left alone, and OpenCode still reads them through its
V1 normalizer.

## Gmail MCP

The `gmail` server uses Google's remote Gmail MCP endpoint
(`https://gmailmcp.googleapis.com/mcp/v1`) and authenticates with a
pre-registered OAuth client. Credentials come from the environment and never
enter the repo.

One-time setup in the Google account that owns the mailbox:

1. Open <https://console.cloud.google.com/auth/overview/personal?apis=ws,wsmcp,tasksmcp&clientType=web&isAgent=true>,
   pick or create a project, and accept the API terms. This should enable the
   Gmail and Gmail MCP APIs (check in step 5).
2. Use the Web application client it creates. Add the redirect URI
   `http://127.0.0.1:19876/callback` and keep **Use this client for an
   AI-powered agent** selected.
3. Store the OAuth client secret as `GMAIL_MCP_CLIENT_SECRET` in a 1Password
   Environment (needs `op` 2.41+). Put its ID in `opEnvironmentId` in
   `modules/home/common/opencode.nix`. `oc` loads the secret from it;
   see [MCP secrets](#mcp-secrets). The client ID is public and is already
   checked into `opencode-mcp-servers.nix`; it does not need to be stored.
4. Rebuild, open OpenCode, run `/mcps`, select `gmail`, and sign in. Check
   with `opencode mcp list`.
5. Make sure the Gmail MCP API (`gmailmcp.googleapis.com`) is enabled in the
   client's project. Step 1 doesn't always enable it; without it, Google
   answers every authenticated request with HTTP 403.

Scopes are read, compose, and modify (`gmail.readonly`, `gmail.compose`,
`gmail.modify`). Filter management (`gmail.settings.basic`) is not requested.
Sending mail stays with the account owner's review: the MCP server's own
approval prompts apply.

## Unsloth Studio MCP

The `unsloth-studio` server exposes the Unsloth Studio desktop app's own MCP
endpoint (`http://127.0.0.1:8888/mcp/`), beside the OpenAI-compatible provider
in [Local model providers](#local-model-providers). It authenticates with the
same `UNSLOTH_API_KEY` the provider uses, loaded from the 1Password environment,
so the key never enters the repo. Studio must be running for the server to
connect.

## MCP secrets

`oc` loads `GMAIL_MCP_CLIENT_SECRET` and `UNSLOTH_API_KEY` from the 1Password
Environment in `opEnvironmentId` and passes them to OpenCode.

On NixOS the first launch asks 1Password and keeps both values in
`$XDG_RUNTIME_DIR/opencode-mcp-secrets.env` (mode 0600). Later launches, from any
terminal, read that file and don't call `op`. The file is in RAM only. It is
used for 3 days from the fetch (`mcpSecretsCacheDays`). A reboot clears it
sooner, and so does a full logout unless lingering is enabled for your user
(`loginctl show-user "$USER" -p Linger`). An expired file is ignored but stays
until the next successful fetch replaces it. While the file exists, any process
running as your user can read it. After rotating a secret, delete it so the next `oc` fetches the new value:

```sh
rm "$XDG_RUNTIME_DIR/opencode-mcp-secrets.env"
```

Without `XDG_RUNTIME_DIR`, as on macOS, `oc` runs under `op run` on every launch
and writes nothing.

If 1Password is locked, denies the request or takes over 60 seconds, `oc` prints
a warning and starts OpenCode without the secrets.

A bare `opencode` does not get the secret; export the variables yourself when
running it directly. The OAuth client ID is public and lives in
`opencode-mcp-servers.nix`. The GitHub token comes from `gh auth token` through
the `github-gh-auth` plugin.

## Local V2 plugins

Home Manager supplies focused plugins under `plugins/`:

- `rtk.ts`: registers `ctx.tool.hook("execute.before")` and delegates shell
  command rewriting to RTK >= 0.23. It accepts rewrite exit codes 0 and 3
  (ask + rewrite), without bypassing OpenCode permission evaluation. Missing
  RTK, no-match, deny, timeout and other failures leave the command unchanged.
- `browserstack-env.ts`: registers a replayable `ctx.mcp.transform` that sets
  only BrowserStack's `disabled` flag when either process credential is absent.
  Both credentials leave the server's existing settings untouched.
- `github-gh-auth.ts`: when `GITHUB_PAT_TOKEN` is absent (plain `opencode`, or
  no PAT in 1Password), uses
  `gh auth token --hostname github.com` in memory for the managed GitHub server's
  empty Bearer header. Explicit credentials, custom URLs/authorization, OAuth
  settings and disabled servers are unchanged. Missing/failed `gh` leaves
  configuration untouched; no token is logged or persisted. Reload the plugin
  after changing the CLI login.
- `herdr-agent-state/tui.ts`: a terminal-local CLI plugin, not a server plugin.
  It captures that terminal's Herdr socket/pane environment, observes the selected
  route and its root-session family, and uses V2 `event.data` execution,
  permission and form events. Child requests project blocked/working state onto
  the root; unrelated roots cannot report to the pane. Cleanup unsubscribes,
  unregisters the app observer and destroys in-flight sockets.

Do not reinstall Herdr's V1 integration as a fix. Herdr v0.8.0 owns
`plugins/herdr-agent-state.js` and may recreate it on integration reinstall.
The V2 directory is separately owned by nix-config and is not overwritten by
that installer. Archive any regenerated V1 file outside plugin discovery; do
not run both integrations. The authorized live port archived the original V1
file in its timestamped backup before removing it from discovery.

No plugin SDK dependency is installed into the user's config. OpenCode resolves
`@opencode/plugin` and `/tui` at runtime. The unrelated V1 image plugin and its
`@opencode-ai/plugin` dependency are intentionally left untouched.

## Checks (no activation)

For the model router Linux release gate (sandboxed checks and the pinned binary's
loopback fixture), see [model-router/FIXTURE.md](model-router/FIXTURE.md).

```sh
nix build --no-link --impure --expr '(builtins.getFlake (toString ./.)).darwinConfigurations.macos.config.home-manager.users.mitramejia.private.openCodeMutableConfigCheck'
nix build --no-link --impure --expr '(builtins.getFlake (toString ./.)).darwinConfigurations.macos.config.home-manager.users.mitramejia.programs.opencode.package.localPluginsCheck'
```

The local-plugin check uses the pinned public API types, real RTK subprocesses
and a fixture Unix socket, with mocked hook/transform/TUI registration hosts.
For real RTK/BrowserStack V2 setup and MCP transform acceptance, run:

```sh
node modules/home/common/opencode/plugins.acceptance.mjs /path/to/opencode /path/to/temp-parent
```

This owns isolated `serve --stdio` child processes with fake credentials and
separate config/data/state. It never contacts or restarts a shared service.
It does not instantiate the TUI; the parent performed the separate pane checks
recorded below.

### Validation recorded 2026-10-13

- The parent reran headless acceptance, `loaderCheck`, `localPluginsCheck`,
  `openCodeMutableConfigCheck`, and `nix flake check` successfully. Regression
  coverage includes real RTK subprocesses, the pinned public API type check,
  root/child isolation and in-flight socket cleanup with a mocked TUI host.
- In a fresh Herdr pane using the patched current binary with `--standalone`,
  no plugin-failure indicator appeared. `/plugins` showed VimCode and
  `local.herdr-agent-state` active; `/vim` and `hello`, Escape, `dd` worked.
  Herdr received the root session and working-to-done transitions
  (`state_change_seq` 1592 to 1596), with full lifecycle-hook authority and
  screen detection skipped.
- Two real, read-only model shell turns (`git status --short` and `git status`)
  succeeded. Stored tool input retained the original pre-hook command, so these
  runs prove successful tool execution, **not** the rewritten command actually
  executed. RTK rewrite behavior remains directly proven by subprocess-backed
  regression tests.
- `/mcps` showed BrowserStack disabled without credentials. Statsig's remaining
  “Sign in required” state is an authentication issue, not a plugin failure.

Ordinary Git-backed flake evaluation requires the new implementation files to
be Git-visible; intent-to-add (`git add -N`) is sufficient during review and
does not stage their contents. Verify without activation:

```sh
nix eval --raw .#darwinConfigurations.macos.config.home-manager.users.mitramejia.programs.opencode.package.outPath
nix flake check --no-update-lock-file
git diff --check
```

These checks do not replace the default `/etc/profiles` OpenCode, which still
runs 2.0.26, or change shared services. Linux builds and legacy `state/kv.json`
migration remain outside this validation.

## Apply only the reconciler (explicit approval required)

This changes live configuration without a system switch. Back up the files
first; do not execute it as part of a validation task.

```sh
reconciler=$(nix build --no-link --print-out-paths --impure --expr '(builtins.getFlake (toString ./.)).darwinConfigurations.macos.config.home-manager.users.mitramejia.private.openCodeMutableConfigCheck.reconciler')
intent=$(nix build --no-link --print-out-paths --impure --expr '(builtins.getFlake (toString ./.)).darwinConfigurations.macos.config.home-manager.users.mitramejia.private.openCodeMutableConfigCheck.intentFile')
"$reconciler/bin/opencode-reconcile-mutable-config" "${XDG_CONFIG_HOME:-$HOME/.config}/opencode" "$intent"
```

This does not install the patched executable or deploy plugin sources. Those
are separate deployment steps; a full system switch is not required for a
backed-up, explicitly approved live plugin copy.
