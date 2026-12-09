# How OpenCode's registry sees OpenAI-compatible local models

Linear: MIT-111 (map MIT-109, Model Router). Researched 2026-12-09 against OpenCode V2 docs and the locally installed Unsloth Studio (2026.12.5).

## Answer

OpenCode auto-discovers models only for Ollama, LM Studio and vLLM. For any other OpenAI-compatible server, including MLX LM, oMLX and Unsloth Studio, the registry contains only the models that configuration or a plugin declares. There are two ways to declare them:

1. **Config.** Add `providers.<id>.models.<modelID>` entries. Each can set `name`, `modelID`, capabilities, `compatibility`, `variants`, `cost` (input, output and optional cache pricing per million tokens), `limit` (context, input and output tokens) and `disabled`. If a field is not set, it keeps the default from `Model.Info.default`, so cost is zero and limits are unknown.
2. **Plugin, as a source.** `ctx.provider.transform(editor => editor.add({ info, models }))` registers a provider (`Provider.Info.empty(id)` plus `package`, `settings.baseURL`, `activation`) together with immutable `Model.Info` entries. A plugin can fetch `/v1/models` before the synchronous callback, then call `ctx.provider.reload()` when that input changes. The docs' own example polls every 60 seconds.

A plugin can **read** the materialized registry with `ctx.model.list()`. This read reflects every registration so far, does not fetch upstream, and never changes a value it has already returned. A plugin can **filter or edit** models with `ctx.model.transform(editor => editor.list() / remove(...) ...)`. Model transforms run after provider transforms and availability resolution, so they see every candidate, including models a source just refreshed. Use `ctx.model.reload()` when only a model-transform input changes.

The model's cost, limits and capabilities come entirely from whatever declared the model. Neither MLX LM nor Unsloth's `/v1/models` reports price or context window in a form OpenCode reads. The router has to supply or infer them, for example zero cost with limits from a local table.

## Evidence

### OpenCode (V2 docs)

- Providers, [Runtimes](https://opencode.ai/docs/providers): "LM Studio and vLLM also have built-in local discovery… vLLM checks /health before reading /v1/models; its discovery cannot infer tool support, so discovered vLLM models start with tools disabled. **For another OpenAI-compatible runtime, use the custom provider recipe and list its models explicitly.**" Ollama is probed at `127.0.0.1:11434` through `/api/tags` and `/api/show`.
- Providers, Custom and Models: model fields are `capabilities`, `compatibility`, `variants`, `cost` ("Input, output, and optional cache pricing per million tokens"), `limit` ("Context, input, and output token limits") and `disabled`. `modelID` maps an alias key to the upstream ID.
- Providers, Errors: "Model unavailable… the model ID is absent or disabled, or dynamic discovery no longer returns it."
- [Plugins, server](https://opencode.ai/docs/build/plugins/server), Transforms:
  - "Sources contribute providers and immutable model definitions through `ctx.provider.transform`" (example: `editor.add({ info: {...Provider.Info.empty(id), activation: "enabled", package: "@opencode/ai/providers/openai-compatible", settings: { baseURL } }, models })`).
  - "Registry reads such as `ctx.model.list()` reflect every registration so far, including during plugin setup."
  - "Any registration, removal, or reload() marks the registry changed; the next read rebuilds it by replaying every active transform… Keep transforms cheap and repeatable."
  - "After provider transforms and availability are resolved, OpenCode materializes the active providers' models and replays every model transform in order." The example filters on `model.cost[].output`.
  - "Captured inputs are not watched automatically. Load external data before the synchronous callback, then call reload()."

### This repo

- `modules/home/darwin/opencode.nix` seeds `mlx` (`:8888/v1`) and `omlx` (`:8000/v1`, `{env:OMLX_API_KEY}`) as `openai-compatible` providers without any models. The comment there says the models must be added to `opencode.json` by hand.
- `modules/home/common/opencode/model-router/README.md`, "Discovery and freshness": the router reads candidates from `ctx.model.list()` and only edits models of an already active provider. It does not use `provider.transform` as a source today.

### Unsloth Studio (installed source, no models downloaded)

- `unsloth studio --help`: the default port is **8888**, which collides with the `mlx` baseURL. `unsloth studio run` loads a model and "print[s] an API key".
- `studio/backend/main.py:2361` mounts `inference_router` at the `/v1` prefix (tag `openai-compat`).
- `studio/backend/routes/inference.py:41978` serves `GET /v1/models` with the docstring "OpenAI-compatible model listing endpoint… Lists every model available on this server -- the loaded model(s) plus locally available (downloaded/cached) models… Each entry carries a clean public id and a `loaded` flag." It requires auth (`Depends(get_current_subject)`), so discovery needs the printed API key as a bearer token.
- `routes/llama_compat.py` also exposes llama-server-style `/models`, `/models/load` and `/models/unload`.

## Implications for the router

- To make local models appear without hand edits, add a plugin source: fetch `/v1/models` (MLX LM, or Unsloth with its key), `editor.add` the models with zero cost and known limits, and call `ctx.provider.reload()` on a timer or a health signal. Then `ctx.model.list()` and the router see them.
- Keep cost and limit data in the router (adapters/aliases), because local servers do not publish it.
- Unsloth should be given its own provider ID and port, so it does not take over `mlx` on 8888.
- For Unsloth, filter out entries with `loaded: false`, or the router could pick a cached model that is not resident in memory.
