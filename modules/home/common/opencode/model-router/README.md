# Model router

The discovery entrypoint in `../plugins/model-router.ts` is a thin re-export;
OpenCode discovers plugins there. The implementation in `plugin.ts` imports the
public interface in `index.ts`. Catalog eligibility and
decisions live in `policy.ts`, routing descriptions in `routing.ts`, and the
loopback D3 protocol in `transport.ts`. Local defaults and protocol bounds are
in `config.ts`; no credentials belong there.

Codex Auto (`openai/auto`) considers one enabled, active, text/tool chat release per family, ordered
Terra, Sol, Luna, Astra. IDs must match `gpt-<numeric version>-<family>` exactly;
snapshots, previews, specialist and fast/flex/pro suffixes, aliases and unrelated
families are excluded. Versions compare numerically, not lexically. If Terra is
missing the first remaining family in that order backs the alias; with no eligible
model or an existing native `openai/auto`, the plugin does not create one.
Separately, Claude Auto (`claude-agent/auto`) uses active Claude Agent subscription models in
Opus, Sonnet, Haiku, Fable order for classification; Sonnet backs the alias when the classifier is unavailable. Moving family aliases are preferred; otherwise
the newest `claude-<family>-<major>[-<minor>]` release is used, including
the `[1m]` suffix. Dated snapshots and specialist suffixes are excluded. It only considers
Claude Agent models and their actual effort-setting variants; budget or
toggle variants are not treated as efforts. A native alias wins independently
for each provider. The router never reads subscription quota.

Routing is per session, not per message. The `prompt` session hook runs before
OpenCode admits a prompt and before the runner selects a model, so a
`ctx.session.switchModel` call there applies to that same message. When a
session's effective model (stored model, else its agent's model, else the
configured default) is an alias this plugin owns, and the prompt is that
session's first real user prompt (non-empty, no earlier `user` message in its
history), the plugin classifies once across the eligible models of **both**
families: OpenAI (`openai/auto` candidates) and Claude Agent
(`claude-agent/auto` candidates). It then pins the session to the chosen real model
and a supported effort variant. Only providers present in the live
`ctx.model.list()` inventory contribute candidates. An explicit effort on the
alias is passed to the classifier and kept only if the chosen model supports it.

After pinning, the session is on a real model and the router does nothing
further: later turns, synthetic and idle wakes, auxiliary requests and manually
chosen models are never routed. A session on an alias that already has user
history (for example after a restart) is not classified either; it runs on the
alias's backing model. If a client switches the session back to the alias (the
TUI may re-commit a remembered selection before each prompt), the plugin
re-applies the session's earlier pin without reclassifying. Child and subagent
sessions follow the same rule; they inherit the parent's pinned model, so they
are routed only while their own model is still an alias. Concurrent first
prompts share one decision, and a manual model change made during
classification wins.

Classification uses loopback D3, a five-second deadline and a 4,000-character
state cap. On classifier failure, timeout or an invalid answer, the session is
pinned to the alias's exact backing model in its own provider when that model is
still available; otherwise the alias is left unchanged. Model descriptions include catalog names, IDs,
text/tool support and untiered input/output prices when available; prices are not
quality claims and do not account for caching or long-context pricing. Effort
descriptions express approximate complexity and resource tradeoffs.

The TUI sidebar reports the model recorded on the latest assistant message for
the current turn, not the prompt's selected alias. It shows `unknown` before
an assistant message exists or when the recorded model is an unresolved `auto`
alias. This is the model recorded by OpenCode, not independent evidence of
which model a remote provider ultimately served.

## Discovery and freshness

The pinned OpenCode binary's ModelsDev implementation populates from a
configured file, cached catalog or bundled snapshot, and runs a background
conditional fetch on a bounded schedule when model fetching is enabled. Its
fetch uses ETags, a 10-second timeout and retries; changed data invalidates the
native registry. `ctx.model.list()` reads that registry and causes invalidated
transforms to replay, but does **not** itself fetch upstream. Thus a new session
sees changes already published to the runtime, not necessarily a release just
published upstream. Offline operation, disabled fetching, failed fetches, and
provider/account availability can delay or prevent discovery. The fixture disables
network model fetching. No provider is activated by this plugin: it only edits
models of an active provider.

The supported `ctx.model.reload()` and `ctx.provider.reload()` replay transforms;
they are not documented upstream discovery operations, so calling them per turn
would not improve freshness and could disrupt cached ownership. No speculative
reload or extra polling is performed. See the OpenCode server plugin transform
and model API documentation: https://opencode.ai/docs/build/plugins/server

## Classifier health

On Linux, where the classifier runs as a systemd user service, the TUI plugin
polls `GET /health` on the classifier port every 20 seconds. After about a minute
of consecutive failures (a grace period for service startup) it shows one warning
toast per outage, and a confirmation when the classifier returns.
