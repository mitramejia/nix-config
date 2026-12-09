# Competitive landscape: open-source LLM routers

Research for [MIT-121](https://linear.app/mitra-mejia/issue/MIT-121) (map [MIT-109](https://linear.app/mitra-mejia/issue/MIT-109), project Model Router). Gathered 2026-12-09. Star counts, licenses and last-push dates come from the GitHub REST API (`/repos/{owner}/{repo}`) on that date. Feature claims come from each project's README unless noted. Where a README was not read in full, the claim is marked *(README excerpt)*.

## Short answer

Routing is crowded, but no project combines all four of these: **in-agent (OpenCode plugin)**, **local and cloud Backends in one candidate set**, **admission based on the machine's live free memory**, and **per-session pinning with cross-Backend failover**. Projects split into three groups:

1. **Gateways and proxies** (LiteLLM, Portkey, Bifrost, Plano, vLLM Semantic Router, Claude Code Router). They have mature failover and config, but run as a separate process and ignore the host's memory.
2. **Local-fleet routers** (llama-swap, OllamaRouter, SmarterRouter, ollama-agent-router, locallm-router). They are VRAM-aware, but they *manage* model servers (load, evict, swap), which our design rules out. Most route only locally, and none plugs into the agent.
3. **OpenCode plugins** (vimtor `opencode-auto-model`, 96Ems `opencode-model-router`, opencode-autopilot, opencode-auto-jev, opencode-copilot-auto, s-berdia `Opencode_router`). They are the same shape as ours (a virtual `auto` model, routing on the first prompt, then switching the session's model). All are tiny (≤45 stars). They route only across OpenCode's catalog, use an LLM call or a heuristic as the classifier, and ignore hardware.

The closest single competitor is **ypollak2/llm-router** (135★, MIT, active). It has local plus cloud, a RAM-sized local profile on macOS, and circuit-breaker fallback, across many coding hosts. But it works through hooks and MCP, its local sizing is a one-time setup step (`setup-local`) rather than a per-route admission check, and it supports only Apple silicon.

## Comparison matrix

Legend: ✅ yes · ◐ partial · ❌ no · ? not verified.

| Project | ★ / license / last push | What it routes | Where it runs | Local + cloud | Routing method | Hardware-aware | Failover | Per-session pin | Config | Coding-agent integration |
|---|---|---|---|---|---|---|---|---|---|---|
| **Ours (Model Router)** | — | Session → (Backend, model, effort) | OpenCode plugin | ✅ | Local classifier (D3) | ✅ live memory admission (planned) | ✅ cross-Backend, cooldown, recovery | ✅ | Declarative; Nix generator | Native OpenCode |
| [lm-sys/RouteLLM](https://github.com/lm-sys/RouteLLM) | 5.8k / Apache-2.0 / 2024-08 (stale) | Strong vs weak model, per request | Python lib + OpenAI-compatible server | ◐ (any 2 models) | Trained routers (matrix factorization, BERT, similarity-weighted, causal LLM) | ❌ | ❌ | ❌ | Python/CLI | ❌ |
| [ulab-uiuc/LLMRouter](https://github.com/ulab-uiuc/LLMRouter) | 3.1k / MIT / 2026-12 | Query → model | Python lib/CLI | ◐ | 16+ learned routers (KNN, SVM, MLP, MF, Elo, graph, BERT…) | ❌ | ❌ | ◐ multi-round routers | Python/YAML | ❌ |
| [withmartian/routerbench](https://github.com/withmartian/routerbench) | 194 / MIT / 2024-06 | Benchmark, not a router | — | — | — | — | — | — | — | — |
| [Not-Diamond/notdiamond-python](https://github.com/Not-Diamond/notdiamond-python) | 91 / ? / **archived** | SDK for hosted router | Client SDK → SaaS | ❌ (SaaS decides) | Hosted model | ❌ | ? | ❌ | Python | ❌ |
| [BerriAI/litellm](https://github.com/BerriAI/litellm) Router | 64.8k / custom ("NOASSERTION": MIT core plus enterprise dir) / 2026-12 | Request → deployment | Python SDK or proxy | ✅ (Ollama, vLLM, any OpenAI-compatible endpoint) | Rules: shuffle, least-busy, latency, cost, usage; plugin `CustomRoutingStrategy` | ❌ | ✅ fallbacks, cooldowns, retries | ❌ | YAML | ◐ as a base URL |
| [aurelio-labs/semantic-router](https://github.com/aurelio-labs/semantic-router) | 4.1k / MIT / 2026-12 | Utterance → route (intent) | Python lib | n/a (a decision layer, not a model gateway) | Embedding similarity | ❌ | ❌ | ❌ | Python | ❌ |
| [vllm-project/semantic-router](https://github.com/vllm-project/semantic-router) | 6.7k / Apache-2.0 / 2026-12 | Call → model/backend | Gateway (Envoy ext-proc / standalone) | ✅ "local, private, and cloud compute" | Built-in decision model (runs on CPU) + policy | ◐ chooses among configured compute; no live host-memory admission found | ? | ? | YAML | ✅ `vllm-sr connect` for coding agents |
| [katanemo/plano](https://github.com/katanemo/plano) (formerly archgw) | 7.1k / Apache-2.0 / 2026-12 | Request → model or agent | Envoy-based proxy | ✅ | Preference-aligned router model + aliases | ❌ | ✅ | ❌ | YAML | ◐ base URL |
| [Portkey-AI/gateway](https://github.com/Portkey-AI/gateway) | 13.5k / MIT / 2026-11 | Request → provider | Proxy | ✅ | Rules: conditional, load-balance, fallback | ❌ | ✅ | ❌ | JSON configs | ◐ base URL |
| [maximhq/bifrost](https://github.com/maximhq/bifrost) | 10.3k / Apache-2.0 / 2026-12 | Request → provider | Go proxy | ✅ | Rules, weights | ❌ | ✅ | ❌ | JSON/UI | ◐ base URL |
| [tensorzero/tensorzero](https://github.com/tensorzero/tensorzero) | 11.7k / Apache-2.0 / **archived** | Function → variant | Rust gateway | ✅ | Experiments/bandits | ❌ | ✅ | ◐ episodes | TOML | ❌ |
| [theagentrouter/agent-router](https://github.com/theagentrouter/agent-router) (formerly envoyproxy/ai-gateway) | 2.5k / Apache-2.0 / 2026-12 | Request → provider | Envoy Gateway on Kubernetes | ✅ | Rules | ❌ | ✅ | ❌ | K8s CRDs | ❌ |
| [NVIDIA-AI-Blueprints/llm-router](https://github.com/NVIDIA-AI-Blueprints/llm-router) | 362 / Apache-2.0 / 2026-11 | Prompt → model | Rust proxy + Triton | ✅ | Trained task/complexity classifier | ❌ (needs a GPU) | ? | ❌ | YAML | ❌ |
| [musistudio/claude-code-router](https://github.com/musistudio/claude-code-router) | 38.5k / MIT / 2026-11 | Agent request → provider/model | Local gateway (:3456) + desktop app | ✅ | Rules on headers/body, ordered fallbacks | ❌ | ✅ retries, credential pools, fallbacks | ❌ | UI / JSON | ✅ many agents, **including OpenCode** |
| [starbaser/ccproxy](https://github.com/starbaser/ccproxy) | 360 / custom / 2026-08 | Claude Code request → model | LiteLLM-based proxy | ✅ | Rules/hooks | ❌ | ◐ | ❌ | YAML | Claude Code |
| [ypollak2/llm-router](https://github.com/ypollak2/llm-router) | 135 / MIT / 2026-12 | Prompt → free/local draft, then paid | Hooks + MCP server + proxy | ✅ | Regex heuristic → free-first chain | ◐ RAM-sized model picked once at setup; macOS arm64 only | ✅ circuit breakers | ? | CLI | ✅ Claude Code, Cursor, Codex, Gemini CLI… (OpenCode not confirmed) |
| [mostlygeek/llama-swap](https://github.com/mostlygeek/llama-swap) | 6.4k / MIT / 2026-12 | Model name → local server | Proxy that **starts and stops** servers | ❌ local only | Exact model name | ◐ swap groups | ❌ | ❌ | YAML | ◐ base URL |
| [peva3/SmarterRouter](https://github.com/peva3/SmarterRouter) | 165 / MIT / 2026-05 | Prompt → model | Proxy | ◐ local-first, plus external | Category/complexity + profiling + benchmarks | ✅ GPU detection (NVIDIA/AMD/Intel/Apple), unloads models | ✅ | ❌ | Env/YAML | ◐ base URL |
| [jetelain/OllamaRouter](https://github.com/jetelain/OllamaRouter) | 1 / MIT / 2026-12 | Request → Ollama node / ollama.com cloud | .NET proxy | ✅ (cloud overflow) | Context fit + busy state | ✅ VRAM probes incl. `rocm-smi` and macOS `sysctl`/`vm_stat` | ✅ overflow | ❌ | appsettings | ◐ base URL |
| [ExeconOne/ollama-agent-router](https://github.com/ExeconOne/ollama-agent-router) | 0 / MIT / 2026-05 | Task → local model | Proxy | ❌ | Heuristic + scoring | ✅ VRAM headroom, `gpu_only` block | ◐ | ❌ | YAML | ◐ |
| [DaniilBabanin/fleet-router](https://github.com/DaniilBabanin/fleet-router) | 0 / none / 2026-07 | Request → node with model warm | LiteLLM plugin | ❌ | Residency (where the model is already loaded) | ✅ | ✅ | ❌ | YAML | ❌ |
| [vimtor/opencode-plugins](https://github.com/vimtor/opencode-plugins) `opencode-auto-model` | 45 / MIT / 2026-11 | Session → model + variant | **OpenCode plugin** | ◐ anything in the catalog | LLM decider (Jev or a cheap chat model) + descriptions | ❌ | ◐ static `fallback` | ✅ once per session | opencode.json options | ✅ OpenCode V2 |
| [96Ems/opencode-model-router](https://github.com/96Ems/opencode-model-router) | 0 / none / 2026-10 | Session → model, re-routed on a turn budget | OpenCode plugin | ◐ | LLM router call | ❌ | ❌ | ◐ budgeted | JSON/env | ✅ |
| [yagneshempyreal-dotcom/opencode-autopilot](https://github.com/yagneshempyreal-dotcom/opencode-autopilot) | 3 / MIT / 2026-05 | Prompt → model | OpenCode plugin | ◐ | Heuristic + goal matrix | ❌ | ✅ marks a model down for ~5 min | ❌ per prompt | JSON | ✅ |
| [jorgefspereira/opencode-auto-jev](https://github.com/jorgefspereira/opencode-auto-jev) | 9 / MIT / 2026-09 | Turn → model | OpenCode plugin | ◐ | Hosted Jev (TypeSafe) | ❌ | ◐ fallback, fails closed | ❌ per turn | options | ✅ |
| [OpeOginni/opencode-copilot-auto](https://github.com/OpeOginni/opencode-copilot-auto) | 6 / MIT / 2026-10 | Prompt → Copilot model | OpenCode plugin | ❌ cloud only | Copilot's hosted router | ❌ | ❌ | ◐ `sticky` | options | ✅ |
| [s-berdia/Opencode_router](https://github.com/s-berdia/Opencode_router) | 2 / MIT / 2026-10 | Agent → model chain | OpenCode plugin | ❌ OpenCode Go plans | Scorecard + quota | ❌ | ✅ quota failover chains | ✅ per agent | options | ✅ |
| RageLtd, emmdim, MSR806, indi131 OpenCode plugins | ≤1★ each | Prompt → model | OpenCode plugins | ◐ | Keywords / Jev / `@key` tags | ❌ | ❌ | ◐ | options | ✅ |
| Ollama, LM Studio, LocalAI | 190k / 51k | Serve models | Inference servers | — | No cross-model prompt routing found | ◐ (memory checks when loading their own models) | — | — | — | Backends for us, not competitors |
| OpenRouter Auto, Martian, Requesty, NotDiamond SaaS | closed | Prompt → model | Hosted | ❌ cloud only | Proprietary | ❌ | ✅ | ❌ | — | Reference only |

## Gaps nobody fills

1. **Admission based on live host memory, made inside the agent.** Every VRAM-aware project is a proxy that also *manages* servers (loads, evicts, swaps). None checks "does this machine have room for this already-declared local model right now?" and leaves lifecycle to the user. Linux AMD (ROCm) and macOS unified memory are covered only by OllamaRouter (1★) and SmarterRouter.
2. **Local and cloud in one candidate set, with per-session pinning.** Gateways route per request; that wrecks the prompt cache and puts one agent session on mixed models. Only the OpenCode plugins pin per session, and they don't treat local servers as first-class Backends.
3. **Subscription-auth failover.** Gateways fail over on HTTP errors and API-key quotas. Nobody handles "my Claude subscription login expired" with recovery and cooldown, except `Opencode_router`'s narrow Go-plan quota handling.
4. **Declarative, reproducible config (Nix).** Every project uses JSON, YAML or a UI. None ships a Nix module or a typed generator.
5. **A small local classifier that needs no extra LLM call.** The OpenCode plugins all spend one model call (Jev, Copilot, or a cheap chat model) to route. Offline-capable learned routers (RouteLLM, LLMRouter) exist only as libraries and aren't wired into any agent.

## Differentiation factors (ranked)

1. **Hardware-aware admission for local Backends, without managing their lifecycle.** This is the clearest gap: it is exactly where gateways (blind to memory) and fleet routers (which own the servers) both fall short. It matters most for the three target machines (Mac unified memory, AMD on NixOS, small CPU-only VMs). Main risk: memory estimates. Reuse the probe ideas from OllamaRouter and SmarterRouter (`vm_stat`/`sysctl`, `rocm-smi`, `/proc/meminfo`).
2. **One `auto` model across subscription cloud and local servers, pinned per session, with auth-aware failover.** Existing OpenCode plugins pin but don't fail over across Backends; gateways fail over but don't pin. Pinning preserves the prompt cache and keeps a session's behaviour stable. Recovering from an expired subscription login is unique.
3. **Offline routing in about a millisecond, with no LLM call for the decision.** It works with no network, costs nothing, and is private. Two OpenCode plugins (auto-jev, copilot-auto) depend on hosted deciders. Weaker as a headline because vLLM SR also runs a CPU decision model.
4. **Nix-first declarative Backends.** A real advantage for the Nix audience and reproducible setups, but too niche to drive adoption alone. Present it as "one generator among many" over a plain config format.

## Implications for the map's open decisions

- **Proxy vs plugin → stay a plugin.** The proxy space is saturated (LiteLLM, Portkey, Bifrost, Plano, vLLM SR, CCR with 38k★, which already supports OpenCode). A plugin can do what no proxy can: pin the session, switch the session's model, show notices in the TUI, and leave OpenCode's own provider auth in charge of requests. If someone wants a proxy, document "point a Backend at LiteLLM or CCR" instead of building one.
- **Backend seam → the OpenAI-compatible protocol plus a health/admission probe.** Every local engine (MLX LM, llama.cpp, Ollama, LM Studio, LocalAI, llama-swap) speaks that protocol. Model the seam on LiteLLM's model-list shape (`model`, `api_base`, metadata) so users already familiar with LiteLLM can map their config. Keep lifecycle out of scope and recommend llama-swap to users who want swapping; a llama-swap Backend then just looks like one more local endpoint.
- **Tiers.** Copilot (efficiency/balance/intelligence), Portkey and opencode-autopilot (cost/balance/quality) all expose three preference levels. Adopt the same three-level vocabulary as variants on the `auto` model; users already know it.
- **Routing bias, local vs best.** Local-first routers (llm-router, SmarterRouter) target saving cost and quota. Gateways and OpenCode plugins target "cheapest capable" model. Recommendation: make the default "best admitted," with a local-first tier. Saving subscription quota is the selling point for local, but don't silently downgrade quality.
- **Admission rule.** Prior art: llm-router admits a model if "measured peak + margin ≤ ¾ RAM" (macOS); ollama-agent-router uses `sizeGb` against free VRAM; OllamaRouter probes ROCm and macOS. Adopt a declared footprint per Backend (`memoryGiB`) checked against live free memory plus a margin. Treat a model that is already loaded as admitted (fleet-router's residency signal).
- **Config/Nix.** Keep one plain JSON or TS schema as the source of truth, with Nix as one generator (already decided). There is no Nix competition to align with.
- **Open-source destination.** Publish as a standalone npm OpenCode plugin (the community convention: vimtor, auto-jev, copilot-auto are all on npm), MIT-licensed like the ecosystem. Consider contributing the plugin to, or coordinating with, **vimtor/opencode-plugins**. It has the most-adopted OpenCode router plugin (45★, active) with the same "route once per session" model; a shared `auto` UX would avoid two competing virtual models.

## Build on or contribute to instead?

- **vimtor `opencode-auto-model`.** Same plugin shape and session pinning. It lacks local Backends, hardware admission, a local classifier, and cross-Backend failover. Worth opening an issue there before publishing. Most likely outcome: publish separately, since our scope (admission, failover, auth recovery) is bigger than a candidate list plus an LLM decider.
- **LiteLLM `CustomRoutingStrategy`.** fleet-router shows that hardware-aware routing fits as a thin LiteLLM plugin. That is only relevant if the proxy path is ever reopened.
- **RouteLLM / LLMRouter.** Possible sources of trained classifiers, or baselines to evaluate the D3 classifier against. RouteLLM has been stale since 2024-08; LLMRouter is active and MIT.
- No project makes ours redundant.

## Not verified

Martian and Requesty have no open-source router repos (searched; none found). NotDiamond's OSS SDK is archived. OpenRouter Auto is closed; used only as a reference. Failover and pinning details for vLLM SR were not confirmed past the README intro.
