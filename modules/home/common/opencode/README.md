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

The shared global default is `claude-agent/auto` (Claude Auto), reconciled for existing
mutable configs as well as new ones; activation replaces any global model value.
Project and session model selections can override it. The alias is available
only when Claude Agent is connected and has an eligible model; otherwise OpenCode falls back to another
available text model.
An independently selectable `openai/auto` (Codex Auto) is added when OpenAI is
active and has an eligible model. `claude-agent/auto` uses the Claude Agent
subscription; `anthropic` uses separate API credentials and is not routed.
Selecting either alias does not switch providers or inspect subscription quota.
Claude Auto remains the global default.
The server plugin sends the admitted user message text to the
fixed `127.0.0.1:18791/v1/systemone` D3 classifier and caches its selection for
that session's turn. It selects the newest standard release in each of Terra,
Sol, Luna and Astra and their supported reasoning efforts. An explicitly selected supported effort
takes precedence. Missing text, invalid model responses, errors and the bounded
5-second deadline fall back to the alias backing model (Terra, otherwise Sol,
Luna, then Astra); a failed effort selection keeps the model
without a selected effort. The supplied server launcher prewarms the classifier;
measured warmed
RX 9070 GPU decisions took 1.72–1.74 seconds with unoptimized kernels, so the
former 1.5-second deadline discarded successful GPU decisions. Prompt text is
sent to that local service; no credentials are read or sent by the plugin.
Loopback HTTP is plaintext: the
D3 service is an external process, not started or managed by this configuration.
The optional shared `decision-model-server` command starts the current
D3 implementation manually (`opencode-d3-server` remains an alias); see
[`decision-model-server/README.md`](../decision-model-server/README.md) for offline setup and GPU selection.
The router's classifier identity, port, and request limits are configured in
`model-router/config.ts`; its port must match the server. It does not send the
optional `DECISION_API_KEY`. Invalid responses, errors, and timeouts fall back
to the router's existing policy.

Routing applies only to primary requests explicitly using this alias, not
other models or auxiliary requests. A child session with an explicitly pinned
model bypasses it; a child that itself selects/inherits the alias can route
independently from its own prompt. This is not a guarantee that every child
inherits the parent selection. The alias is added to the active model inventory,
not provider configuration; the reconciler removes only its exact old managed alias.
If `openai/auto` already exists, it is left untouched and model routing is disabled.
The same ownership rule applies independently to `claude-agent/auto`. Its
classifier fallback is Sonnet, otherwise Opus, Haiku, then Fable. Moving family
aliases are preferred; otherwise the newest standard release is used, including
`[1m]` releases. Dated snapshots and fast variants are excluded. Only catalog
variants with an effort setting are routed as efforts.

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
compression enabled while preserving the streaming required by ChatGPT OAuth.

## Agents and routing

Home Manager installs every Markdown file in `agents/`; the install list is
derived from that directory. `planner` is the primary agent and the rest are
subagents. `mobile-plan` selects `planner`; `mobile-implement`, `mobile-test`,
and `mobile-check` select `worker`. Planner defaults narrow codebase and external
metrics lookups to the read-only scout, uses triage for unclear requests, and
routes implementation to a bounded worker. PR and branch-diff reviews, comments,
and replies default to `pr-reviewer`; its OpenCode profile is rendered from the
shared Codex prompt in `../codex/agents/pr-reviewer.toml`, adapting only the skill
reference for OpenCode. Requested or complementary mobile-platform reviews and
release-risk audits use `mobile-reviewer`. Appium E2E runs and repairs use
`worker` with the existing mobile E2E skills.

Agent files omit model selections so they do not pin a model. Their V2
frontmatter uses an ordered `permissions` list. Permissions stay open; only planner and
reviewer roles deny edits. Agents omit `temperature` because GPT-6.2 rejects it.

Following the updated upstream `implement-spec` practice, each implementation
ticket and review-fix pass gets a fresh child context. Independent read-only
lookups can run in parallel; discovery-dependent queries stay sequential.

These are source changes, not a deployment. Home Manager activation installs the
new agent files and removes the old managed links. Existing sessions keep their
selected agent until it is reselected or a new session is started. To validate
before staging new files, use `path:.` flake references so evaluation includes
untracked sources.

## Local V2 plugins

Home Manager supplies focused plugins under `plugins/`:

- `rtk.ts`: registers `ctx.tool.hook("execute.before")` and delegates shell
  command rewriting to RTK >= 0.23. It accepts rewrite exit codes 0 and 3
  (ask + rewrite), without bypassing OpenCode permission evaluation. Missing
  RTK, no-match, deny, timeout and other failures leave the command unchanged.
- `browserstack-env.ts`: registers a replayable `ctx.mcp.transform` that sets
  only BrowserStack's `disabled` flag when either process credential is absent.
  Both credentials leave the server's existing settings untouched.
- `github-gh-auth.ts`: when `GITHUB_PAT_TOKEN` is absent, uses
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
