# Model router

An OpenCode server plugin that adds `openai/auto` (Codex Auto) and
`claude-agent/auto` (Claude Auto). A session on one of these aliases is pinned,
on its first real prompt, to a real model chosen by a local D3 classifier, and
moved to the other provider when its provider fails.

## Architecture

Dependencies point one way: domain → services → adapters → plugin.

- `domain/` is pure (no OpenCode, Effect or I/O): candidate eligibility
  (`catalog.ts`), effort choice (`effort.ts`), failure classification
  (`failure.ts`), login recovery (`recovery.ts`) and the routing policy
  (`policy.ts`).
- `services/` are Effect 4 services (supplied by OpenCode at runtime):
  `Classifier` (over the loopback D3 protocol in `D3.ts`), `ProviderHealth`,
  `SessionPins` (a bounded LRU of `RouteDecision`s), `Router` (decides routes and
  failovers from the policy) and `Host` (the OpenCode capabilities the router
  needs). `makeRouterLayer` provides all of them except `Host`.
- `adapters/` bind to OpenCode: `HostLive.ts` implements `Host`, `aliases.ts`
  injects the aliases, `session.ts` holds the prompt, retry and recovery handlers.
- `plugin.ts` builds one `ManagedRuntime`, registers the hooks and disposes the
  runtime on teardown. A failing hook is logged and leaves OpenCode's behaviour
  unchanged. `../plugins/model-router.ts` re-exports it, because OpenCode only
  discovers plugins there.
- `notice.ts` is dependency-free and shared with the TUI plugin in
  `../model-router-tui/`. `config.ts` holds local defaults and protocol bounds;
  no credentials belong there.
- `files.nix` lists the runtime sources (every `.ts` file except tests) that
  Home Manager installs and the release runner symlinks; `acceptance.mjs`
  derives the same list from this directory and checks they match. So every
  `.ts` file here not ending in `.test.ts` is deployed as runtime code: name
  test helpers `*.test.ts` or keep them outside this directory.

## Policies

`defaultPolicy` in `domain/policy.ts` holds the tunables.

**Routing scope: own provider.** On a session's first real prompt (non-empty,
no earlier `user` message), when its effective model (stored model, else its
agent's model, else the configured default) is an owned alias, the classifier
picks among the alias's own provider's candidates only: Codex Auto among OpenAI
models, Claude Auto among Claude Agent models. The session is pinned to that
model and a supported effort. An explicit effort on the alias is passed to the
classifier and kept only if the chosen model supports it. Routing is per
session: later turns, synthetic and idle wakes, auxiliary requests and sessions
that already have user history (e.g. after a restart) are never classified.
Concurrent first prompts share one decision. If a client re-commits the alias,
the earlier pin is re-applied without reclassifying. A pin belongs to the alias
it was decided under: a session moved to the other provider's alias gets a new
decision (with history, `Skipped`, so it stays on that alias's backing model)
instead of returning to the first alias's pin.

**Classifier failure.** On an unreachable classifier, the 5-second deadline, an
invalid answer, or an answer naming a model outside the candidates, the session
is pinned to the alias's backing model in its own provider (keeping a supported
explicit effort). If that model is gone, the alias is left unchanged. A failed
effort question keeps the chosen model without an effort.

**Failure classification** (`domain/failure.ts`), applied to a failed request.
OpenCode's error type is trusted when it is specific: a 403 it types as
`provider.content-filter`, `provider.quota` or `provider.chatgpt-limit` stays
`Other`. Status and body are read only when the type is `provider.unknown`,
`provider.internal` or absent.

The router fails over only when the provider answered with an error. A
connection that failed or stalled before an answer (refused, DNS, no route,
reset, timeout) says nothing about the provider and is usually this machine's
network, where the other provider is just as unreachable; it is `Other`, and
OpenCode keeps retrying it. So a `provider.transport` or `provider.timeout`
failure is `Unavailable` only when it carries a 5xx status. Headroom answers
for an upstream it could not reach with its own 502, but its body names the
cause with a fixed code (`upstream_unreachable`, `upstream_timeout`,
`upstream_tls_error` or `upstream_protocol_error`), and that body is `Other`
too. An error body without one of these codes is the provider's own answer.
One limitation remains: Headroom's catch-all for a failed non-streaming request
is a 502 reading "An error occurred while processing your request" with no
code, which can't be told apart from a provider fault and stays `Unavailable`.

| Kind          | Specific type         | Unknown, internal or untyped                                                                                                                                     |
| ------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AuthExpired` | `provider.auth`       | status 401 or 403; a 5xx or `provider.internal` whose message or body says `Upstream returned 401/403`, `token has expired`, `authentication` or `unauthorized` (Headroom reports an upstream 401 as its own 500) |
| `RateLimited` | `provider.rate-limit` | status 429                                                                                                                                                       |
| `Unavailable` | `provider.transport` or `provider.timeout` with a 5xx status | any other 5xx; `provider.internal`                                                                                     |
| `Other`       | `provider.transport` or `provider.timeout` without a 5xx status; every other type (bad requests, content filters, quota, tool errors) | a body with a Headroom connection code; anything else                 |

**Provider health.** A failover-worthy failure marks its provider down:
`AuthExpired` for 10 minutes, `Unavailable` for 1 minute. `RateLimited` and
`Other` never do. A provider recovers early only when its login is fixed
(`domain/recovery.ts`); the integration and credential IDs are the provider
IDs. On `credential.switched`, its provider recovers if the newly active
credential is its active connection and does not need sign-in. On
`integration.updated`, which names no integration, each provider whose active
connection was last seen as `needs_auth` and no longer is recovers. A removed
credential, a renamed one (`credential.updated` is not watched), or a
connection newly needing sign-in recovers nothing; the cooldown applies. `claude
auth login` emits no credential event, so Claude recovers when OpenCode clears
its sign-in request, else at the end of the cooldown. Recovery is per provider
and drops the `FailedOver` and `Diverted` pins that moved away from it, so a
failover is sticky until the provider recovers: re-selecting the original alias
after a re-login routes normally instead of returning to the failover target. A
session still on its failover model after recovery is no longer the router's
(see Ownership).

**Failover.** The router's `retry` hook (unscoped; local hooks run after
OpenCode's built-ins, so its decision wins) fails over at once on
`AuthExpired`, and on `Unavailable` once three requests have failed
(`unavailableFailuresBeforeFailover`; OpenCode's retry attempt n follows n − 1
failed requests). `RateLimited` and `Other` leave OpenCode's retry decision
untouched. The target is the other provider, if
healthy, at the same tier — Opus↔Terra, Sonnet↔Sol, Haiku↔Luna, Fable↔Astra —
else that provider's alias backing model, keeping the effort where supported.
The retry runs immediately on the new model in the same turn, and the session
stays pinned to it. A session fails over at most once per turn and never to a
provider that is down, so it cannot ping-pong.

Compaction requests go through the same `retry` hook with the same payload
(the session's agent and model), so the router cannot tell them apart. OpenCode
retries a failed compaction with the request it already prepared, without
reloading the model: a failover there marks the provider down and switches the
session, but the compaction retry still goes to the failing provider once more,
and the turn's one failover is spent.

**Pre-emptive divert.** A new session whose alias's provider is already down
skips classification and starts on the failover target of the alias's backing
model (e.g. Claude Auto backed by Sonnet → Sol), recorded as `Diverted`. This
avoids spending its first request on a known failure. It counts as that turn's
failover. With no healthy alternative, the classifier-failure fallback applies
(logged as "alias provider down, no healthy alternative").

**Notices.** Each failover or divert publishes the RPC event
`rpc.local.model-router.notice` (a server plugin has no toast API); the TUI
plugin shows it as a warning toast: "Claude login expired — switched to GPT-6.1
Terra" after a failed request, "Claude login expired — using GPT-6.1 Sol" for a
divert.

**Ownership.** The router acts only on sessions it owns: on an owned alias, or
on the model it pinned. Manually switching to any other model opts the session
out, including a switch made while classification runs.

## Aliases and candidates

Codex Auto considers one enabled, active, text/tool chat release per family:
Terra, Sol, Luna, Astra. IDs must match `gpt-<numeric version>-<family>`;
snapshots, previews, specialist and fast/flex/pro suffixes are excluded, and
versions compare numerically. The first available family backs the alias.
Claude Auto considers Claude Agent subscription models in Opus, Sonnet, Haiku,
Fable order, preferring moving family aliases, else the newest
`claude-<family>-<major>[-<minor>]` release (including `[1m]`); dated snapshots
are excluded. Sonnet backs the alias when available, else the first family.
Only variants with an effort setting count as efforts. A native `auto` wins,
independently per provider. The router never reads subscription quota.

Model descriptions sent to the classifier include names, IDs, tool support and
untiered prices when known; prices are not quality claims. Prompt text (capped
at 4,000 characters) goes only to the loopback classifier.

## Discovery and freshness

Candidates come from `ctx.model.list()`, which reads OpenCode's model registry
without fetching upstream. A new session sees catalog changes already published
to the runtime (by OpenCode's own bounded background fetch), not necessarily a
release just published upstream. The plugin does not reload or poll; see
https://opencode.ai/docs/build/plugins/server. It only edits models of an
already active provider.

## TUI plugin

`../model-router-tui/` shows router notices as toasts and the model recorded on
the latest assistant message of the current turn in the sidebar (`unknown`
before a response, `auto (not routed)` when the alias was not switched). On
Linux, where the classifier runs as a systemd user service, it polls
`GET /health` every 20 seconds and warns once per outage after about a minute,
then confirms recovery.

## Tests and validation

Tests need OpenCode's pinned dependencies (`effect`) on the resolution path:

```sh
modules/home/common/opencode/model-router/test.sh            # router unit tests; extra args go to bun test
nix run .#model-router-test -- modules/home/common/opencode/model-router-tui
bash modules/home/common/opencode/model-router/release-gate.sh   # sandboxed check + installed-binary fixture
```

The `opencode-local-plugins` Nix check runs both suites and the type check. See
[FIXTURE.md](FIXTURE.md) for the release gate.
