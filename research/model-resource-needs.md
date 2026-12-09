# Where a model's resource needs come from

Linear: MIT-119 (map MIT-109, project Model Router). Researched 2026-12-09.

## Question

A router must decide whether a machine can run a local LLM. Where should the model's
memory requirement come from?

- (a) declared per model in Nix config
- (b) reported by the serving server
- (c) estimated from parameter count, quantization, KV cache, and MoE layout

## Short answer

Use **(c) to produce a number and (a) to pin it**. A small evaluation-time helper reads the
model's Hugging Face metadata (file sizes plus `config.json`). It computes
`weights + KV(context) + fixed overhead`, and Nix stores the result as a declared
`memoryGiB` per model. A manual override stays possible. Use (b) only as a runtime check
after load, not as the source of truth. A server can report memory only for a model it has
already loaded, which is too late to decide whether to load it.

## Options compared

| Source | Accuracy | Effort | Available before load? |
|---|---|---|---|
| (a) Declared in Nix | As good as whoever writes it; drifts when the quant or context changes | Low per model, manual | Yes |
| (b) Server reported | Exact for the resident model | Differs per server; some report nothing | No, only after load |
| (c) Estimated | About ±10% if based on real file sizes, worse if based on parameter count × bits | One helper, then automatic | Yes |

### (b) What servers expose

- **Ollama**: `GET /api/ps` lists loaded models with `size` and `size_vram` in bytes.
  `POST /api/show` returns `model_info` (architecture keys such as block count,
  head counts, and context length) but no memory figure for unloaded models
  ([Ollama API docs](https://github.com/ollama/ollama/blob/main/docs/api.md)). Ollama
  computes its own fit estimate internally when it schedules a load. It does not expose
  that estimate through the API.
- **llama.cpp `llama-server`**: `GET /props` (generation settings, `n_ctx`, model path)
  and `GET /slots` (per-slot state) do not give a byte count for weights or KV. The
  memory breakdown appears only in startup logs
  ([server README](https://github.com/ggml-org/llama.cpp/blob/master/tools/server/README.md)).
  Unsloth Studio wraps llama.cpp, so it inherits this behavior. I did not find a
  separate documented memory endpoint for Studio (not verified).
- **MLX LM server** (`mlx_lm.server`): an OpenAI-compatible `/v1/models` and
  `/v1/chat/completions` that return model ids only, with no memory figures
  ([mlx-lm SERVER.md](https://github.com/ml-explore/mlx-lm/blob/main/mlx_lm/SERVER.md)).
  MLX can report peak memory inside the process (`mx.get_peak_memory()`), but the
  server does not expose it.

Conclusion: (b) is inconsistent across the three backends, and it is post-hoc on every
backend. It is useful for checking the declared number and for "already loaded, keep
using it" decisions.

### (c) How to estimate

```
need = weights_on_disk
     + kv_bytes_per_token × context_length
     + fixed recurrent state (hybrid/linear-attention models)
     + runtime overhead (~1–2 GiB: activations, compute buffers, framework)
```

- **Weights**: use the sum of the `*.safetensors` / `*.gguf` sizes from the HF API
  (`/api/models/<id>?blobs=true`). Do not use `params × bits / 8`. Mixed-precision
  quants (embeddings, attention, and shared experts kept at 8 bits), quantization
  scales, and extra towers (vision, MTP) make parameter-count estimates wrong.
- **KV per token** = `2 × n_full_attention_layers × n_kv_heads × head_dim × bytes`.
  GQA and hybrid attention make this far smaller than a naive `layers × hidden_size`
  calculation.
- **MoE**: memory follows **total** parameters, because every expert must be resident.
  Active parameters (the "A3B") determine speed and bandwidth per token, not memory.
  Expert offloading to CPU or SSD (llama.cpp `--n-cpu-moe` / `-ot`) moves cost to RAM,
  but MLX on unified memory gains nothing from it. On Apple Silicon, also compare the
  result against the GPU wired-memory limit (about 65–75% of RAM by default, raisable
  with `iogpu.wired_limit_mb`), not against total RAM.

## Worked estimate: `unsloth/Qwen4-35B-A3B-MLX-4bit`

Source: HF API `api/models/unsloth/Qwen4-35B-A3B-MLX-4bit?blobs=true` and `config.json`
(revision `ee9d210`), fetched 2026-12-09.

Files:

- Text weights: 7 shards totaling 34.03 GB.
- `model-vision.safetensors`: 0.89 GB.
- `model-mtp.safetensors`: 0.54 GB.
- Repo total: **35.46 GB (≈ 33.0 GiB)**.
- The HF safetensors parameter count of 62.3 B counts packed U32 words, not real
  parameters. This is another reason not to multiply parameters by bits.

Quantization is mixed: experts at 4 bits (with `down_proj` at 5 bits), and embeddings,
attention, and shared experts at 8 bits, all with group size 64. This explains why the
weights take about 33 GiB instead of the ~17.5 GB a naive `35B × 4 bit` estimate gives.

Architecture (text config):

- 40 layers with `full_attention_interval: 4`, which gives **10 full-attention layers**
  and 30 linear-attention layers.
- `num_key_value_heads: 2`, `head_dim: 256`.
- 256 experts with 8 routed per token, plus a shared expert.
- `max_position_embeddings`: 1,048,576.

KV cache (fp16): `2 × 10 × 2 × 256 × 2 B` = **20 KiB/token**.

| Context | KV cache |
|---|---|
| 32k | 0.63 GiB |
| 128k | 2.5 GiB |
| 256k | 5 GiB |
| 1M | 20 GiB |

Linear-attention state is constant in context length: 30 layers × 32 value heads ×
128 × 128 × 4 B ≈ 60 MiB, plus a small conv state.

| Context | Estimate (weights 33 GiB + KV + ~1.5 GiB overhead) |
|---|---|
| 32k | **~35 GiB** |
| 128k | **~37 GiB** |
| 256k | **~40 GiB** |

What this means in practice: the model does not fit a 32 GB Mac. A 48 GB Mac is marginal
under the default ~36 GiB wired limit and needs a raised `iogpu.wired_limit_mb` or a short
context. A 64 GB or larger machine fits it comfortably. The "3B active" figure does not
reduce any of this. It only makes decoding fast once the model fits. Dropping the vision
and MTP towers, if the server does not load them, saves about 1.3 GiB.

## Recommendation

1. Per model, Nix declares `memoryGiB` (and `contextLength`). The value comes from a
   small `estimate-model-memory` helper that uses the formula above with HF file sizes
   and `config.json`. The helper is run at authoring time and its output is checked in,
   so evaluation stays pure.
2. Per host, Nix declares a usable model budget (wired limit minus headroom), not raw
   RAM.
3. The router admits a model when `memoryGiB ≤ budget − already-resident`. It may
   read `/api/ps` (Ollama) or process RSS after load to log drift against the declared
   value.
