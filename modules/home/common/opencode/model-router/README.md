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
Opus, Sonnet, Haiku, Fable order. Moving family aliases are preferred; otherwise
the newest `claude-<family>-<major>[-<minor>]` release is used, including
the `[1m]` suffix. Dated snapshots and specialist suffixes are excluded. It only considers
Claude Agent models and their actual effort-setting variants; budget or
toggle variants are not treated as efforts. A native alias wins independently
for each provider. Routing never changes providers or reads subscription quota.

On each new admitted real user turn the plugin reads `ctx.model.list()` once and
captures candidates and their supported effort variants per provider for the whole turn.
Later catalog changes affect the next turn, not an in-flight decision. Explicit
effort overrides are checked against that snapshot; synthetic wakes, auxiliary
requests and explicit models bypass routing. Classification uses loopback D3,
a shared five-second deadline and a 4,000-character state cap. On classifier
failure, a primary request resolves to the alias's exact backing candidate when
it is still available; otherwise the alias is left unchanged. Model descriptions include catalog names, IDs,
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
transforms to replay, but does **not** itself fetch upstream. Thus a new turn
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
