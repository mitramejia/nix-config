# Catalog selector

Auto considers one enabled, active, text/tool chat release per family, ordered
Terra, Sol, Luna, Astra. IDs must match `gpt-<numeric version>-<family>` exactly;
snapshots, previews, specialist and fast/flex/pro suffixes, aliases and unrelated
families are excluded. Versions compare numerically, not lexically. If Terra is
missing the first remaining family in that order backs the alias; with no eligible
model or an existing native `openai/auto`, the plugin does not create one.

On each new admitted real user turn the plugin reads `ctx.model.list()` once and
captures candidates and their supported effort variants for the whole turn.
Later catalog changes affect the next turn, not an in-flight decision. Explicit
effort overrides are checked against that snapshot; synthetic wakes, auxiliary
requests and explicit models bypass routing. Classification uses loopback D3,
a shared five-second deadline and a 4,000-character state cap. Failure leaves
the alias backing model in place. Model descriptions include catalog names, IDs,
text/tool support and untiered input/output prices when available; prices are not
quality claims and do not account for caching or long-context pricing. Effort
descriptions express approximate complexity and resource tradeoffs.

## Discovery and freshness

The installed OpenCode 2.3.0 binary's ModelsDev implementation populates from a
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
