# Can a plugin register a virtual `model-router` provider?

Linear: MIT-110 (map MIT-109). OpenCode 2.4.1 (`/nix/store/…-opencode-2.4.1`), researched 2026-12-09.

## Question

Can an OpenCode server plugin register a provider (`model-router`) whose `auto` model has no real endpoint, and
have sessions on it re-pinned to a real Backend model before any request is sent? If not, what is the closest
supported mechanism?

## Answer

**Yes, with caveats.** Registration and cross-provider re-pinning are both supported APIs. But the one hook that runs
on *every* request, `experimental.model.resolve`, cannot move to another provider. So the re-pin covers only prompt
admission. Any request on `model-router/auto` that never passes through a `prompt` hook would reach the fake endpoint
and fail.

### 1. Registering the provider: supported

`ctx.provider.transform(editor => editor.add({ info, models }))` adds a provider and its model definitions. The docs
example builds `info` from `Provider.Info.empty(id)` with `activation: "enabled"`, a `package`
(`@opencode/ai/providers/openai-compatible`) and `settings.baseURL`. Source: [Server plugins → Transforms /
Providers](https://opencode.ai/docs/build/plugins/server).

- `ProviderEditor.add(input: { info: Provider.Info; models: readonly Model.Info[]; sourceConnection?: ConnectionInfo })`
- Models come from `Model.Info.default(providerID, Model.ID.make("auto"))`.

A "virtual" provider still has to name a `package` and settings. Pointing it at an unroutable `baseURL` is harmless
as long as no request is sent. The docs say nothing about a provider with no endpoint at all. Model transforms run
only "after provider transforms and availability are resolved", over "the active providers' models", so the provider
must count as active (`activation: "enabled"`). That this works without a credential is **unverified**.

### 2. Re-pinning before the first request: supported, but only through the prompt hook

- `ctx.session.hook("prompt", …)` runs "before attachment and skill resolution and durable inbox admission". The docs
  also note that "provider scoping is unavailable because model resolution happens after admission". That is the
  right moment to call `ctx.session.switchModel({ sessionID, model: { providerID: "claude-agent", id } })`, which
  "change[s] the agent or model used by subsequent requests" and is not limited to one provider. The current router
  already does this (`modules/home/common/opencode/model-router/adapters/session.ts`, `onPrompt`).
- `ctx.session.hook("experimental.model.resolve", …)` runs "whenever a Session resolves the model for a request,
  before anything is built for it". It can swap `event.model` "with another model from the same provider", but "a
  model from another provider fails as unavailable". So it **cannot** turn `model-router/auto` into
  `claude-agent/<id>`.

### Caveats: paths that skip the prompt hook

The docs say prompt hooks do not run for "synthetic messages, shell messages, compaction controls, and move controls".
`ctx.session.generate` and title requests have their own `generate`/`title` hooks. A session still on
`model-router/auto` that reaches any of those paths, or one restored before the plugin loaded, would dispatch to the
fake endpoint. A `model-router` provider would also need its own login, failover and retry scoping; the retry hook
sees the already re-pinned real model.

## Closest fully supported mechanism

Keep the alias **inside the real provider**, as the plugin does today. `adapters/aliases.ts` uses
`ctx.model.transform` to add `claude-agent/auto` as a clone of a real model. A missed re-pin then degrades to the
backing model instead of failing. Next, `experimental.model.resolve` (scoped `{ providerID: "claude-agent" }`) can
route *every* request kind, including compaction and title, without changing the session's selection. A separate
`model-router` provider becomes safe only if OpenCode lets that hook return a model from another provider.

## Sources

- https://opencode.ai/docs/build/plugins/server: Transforms, Providers (`ProviderEditor`), Models (`ModelEditor`),
  Sessions (`switchModel`), Hooks → Prompt admission, Model resolve, Session reference (`SessionModelResolveHook`).
- Local: `modules/home/common/opencode/model-router/{plugin.ts,adapters/aliases.ts,adapters/session.ts}`.
- Not checked: OpenCode core source for credential-less provider activation. No `@opencode/plugin` `.d.ts` is
  installed locally (the binary is a compiled Nix build), so the API shapes above come from the docs' reference blocks.
