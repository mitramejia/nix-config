# Local decision model server

`decision-model-server` is installed by shared Home Manager on Linux
and macOS; `opencode-decision-model-server` and `opencode-d3-server` remain
equivalent compatibility aliases.
Home Manager starts it at login with a hash-pinned snapshot and a nixpkgs
Python environment: on NixOS a systemd user service
(`modules/home/nixos/decision-model-server.nix`) runs it on CPU, and on macOS a
launchd agent (`modules/home/darwin/decision-model-server.nix`) runs it on MPS
with CPU fallback. Both start through `service.nix`, which mints the bearer key
in `$XDG_STATE_HOME/decision-model-server/api-key` (0600, 256 bits of kernel
randomness) if it is absent and passes the path to the launcher; the model
router client reads the same file. The key is generated at runtime, so no unit,
store path or file in this repository carries it. It never changes OpenCode's
model. The only
implementation today is the D3 adapter in `d3_adapter.py`; the neutral command
is not a general model selector. The classifier name is one setting,
`modules/home/common/opencode/model-router/classifier.json`. Nix reads it to
select the reviewed snapshot pinned in `snapshot.nix` (`vllm-sr/d3-lite` at
`6c01fba14e74f63b70e1ef442b0b6d1b934339d5`, the default) or in
`snapshot-d31-nano.nix` (`vllm-sr/d3.1-nano` at
`b7b1be1c6856c965d8ace1efee278669ac815599`, selectable by changing the setting
to `vllm-sr/d3.1-nano`; it becomes the default only after its measurement passes),
and passes it to
the launcher as `--model`. The adapter refuses a snapshot whose manifest or
sources do not match that name's pin. Provision the matching snapshot and an
appropriate Python environment separately. Obtain the snapshot by your own approved process; review its
executable code and verify provenance and files before running it. Its manifest
is not independent proof of provenance. Nothing here downloads dependencies
or weights.

Prepare a Python environment from a reviewed offline wheelhouse. The model
card specifies `transformers==5.17.0`, torch, torchvision, pillow,
opencv-python-headless, safetensors and accelerate. Select compatible wheels:

```sh
python3 -m venv /path/to/d3-venv
/path/to/d3-venv/bin/pip install --no-index --find-links /path/to/wheelhouse \
  'transformers==5.17.0' torch torchvision pillow opencv-python-headless safetensors accelerate
```

Both pinned snapshots load with the same launcher and need no launcher change.
Their model cards validate `transformers==5.17.0`; `python.nix` takes
`transformers` from the unstable package set (5.22.1 at the time of the d3.1-nano
check), and both d3-lite and d3.1-nano answered routing questions under it.
d3.1-nano's optional `flash-linear-attention` and `causal_conv1d` kernels were not
installed there, so its linear-attention layers use the slower PyTorch reference.

The server must be trusted: loopback and its reported model name do not attest
which weights are loaded or prevent a local process forwarding requests.
See the [pinned model card](https://huggingface.co/vllm-sr/d3-lite/blob/6c01fba14e74f63b70e1ef442b0b6d1b934339d5/README.md)
and [server source](https://huggingface.co/vllm-sr/d3-lite/blob/6c01fba14e74f63b70e1ef442b0b6d1b934339d5/d3_server.py).

For example:

```sh
D3_PYTHON=/path/to/d3-venv/bin/python decision-model-server \
  --snapshot /path/to/reviewed-snapshot --model vllm-sr/d3-lite --api-key-file /path/to/api-key
# Diagnose GPU compatibility without CPU fallback:
D3_PYTHON=/path/to/d3-venv/bin/python decision-model-server \
  --snapshot /path/to/reviewed-snapshot --model vllm-sr/d3-lite --strict-gpu
# Select another visible PyTorch CUDA/ROCm device, or explicitly use cpu/mps:
D3_PYTHON=/path/to/d3-venv/bin/python decision-model-server \
  --snapshot /path/to/reviewed-snapshot --model vllm-sr/d3-lite --device cuda:1 --strict-gpu
```

Auto chooses PyTorch CUDA (including ROCm) first, then native macOS MPS, then
CPU, and logs the choice. CUDA numbering follows PyTorch visibility settings;
`--device` can select `cuda:N`, `cuda`, `mps`, or `cpu`. No Docker is used.
Server defaults live in `config.py`: automatic device selection, port 18791,
and non-strict GPU operation. `--snapshot` is required; `--device`, `--port`
and `--strict-gpu` override those defaults. `D3_PYTHON` selects the provisioned
interpreter in the shell launcher. A bearer key is required: `--api-key-file`
names a file holding it, otherwise `DECISION_API_KEY` supplies it (never put
either value in config). Clients must configure a matching port, key and model
identity.
Loopback binding, offline environment settings, snapshot pins and verification,
and the response contract are security/protocol invariants, not tunable defaults.
The launcher loads and runs a small text inference before binding. Recognized
GPU failures at startup cause a diagnostic and CPU retry; `--strict-gpu`
prevents this, including when no GPU is available. Unrecognized exceptions,
configuration and bind errors fail instead. Later request failures are reported
by the upstream HTTP server and do not trigger fallback. The launcher disables
PyTorch's silent MPS per-operation fallback; strict mode helps find unsupported
operations, but one warmup does not exercise every possible input.

The pinned runtime loads the backbone in bfloat16 on all devices and uses its
ROCm-specific fast path only when applicable; MPS uses the plain path. MPS
bfloat16 support and individual operations depend on macOS/PyTorch/hardware;
the macOS agent's MPS path has been exercised on one Apple Silicon host only
(0.14–0.59 s per routing decision, against 3–21 s on CPU). CPU fallback may be
slow and requires a compatible environment; GPU-only optional kernels can prevent it.
The command uses full upstream manifest verification and checks pinned source
and manifest hashes before importing. Independently review provenance and all
executable code: these checks and offline environment variables are not a
sandbox. For strong offline guarantees use network isolation. The server binds
only `127.0.0.1` (default port 18791, override with `--port`) and requires a
bearer key: the launcher refuses to start without one, because upstream answers
every request when no key is configured, including requests a web page in the
owner's browser makes to loopback. `GET /v1/models` and `POST /v1/systemone`
then need `Authorization: Bearer <key>`; `/health` stays open for probes.
`--allow-unauthenticated` serves openly for manual development only and logs
that it did. Prompts sent to the server are plaintext on loopback.

## Order check

`--permutation-average` turns on the snapshot's built-in order check
(`D3.from_pretrained(..., permutation_average=True)`, off by default upstream).
Each choice question with two or more options is also scored with its options
in reversed order, and the answer is the per-option mean of both readings.
Both pinned runtimes, d3-lite and d3.1-nano, take this option. The launcher
refuses to start with the flag if a snapshot's runtime lacks the option, or if
the loaded model doesn't report it on. It never ignores the flag silently.
`GET /health` reports `"permutation_average": true` or `false`, read from the
loaded model, so a client or the benchmark runner can tell which mode it is
talking to.

When pinning a new snapshot, check that its `d3_server.py` still builds the
health reply in `Decider.health(self, authentication)` reached through
`SystemOneServer.decider`: the adapter extends that reply on every start,
whether or not the order check is on, so a renamed method fails startup.

In Home Manager the switch is `private.decisionModelServer.orderCheck`, default
`false`. When it is `true`, `service.nix` adds the flag to the start wrapper for
both the NixOS service and the macOS agent.

Measured on NixOS CPU, 60 prompts, on a loaded machine (MIT-178): the
difficulty answer stayed the same after reordering for 0.850 of prompts on
d3-lite and 0.833 on d3.1-nano. With the order check on, both reached 0.967.
The cost is +45% median latency and roughly double the p95 on d3-lite, and +17%
at the median with no measurable p95 change on d3.1-nano. Higher stability does
not yet show higher accuracy. The option stays off until a measurement on the
hand-labelled set (MIT-177) shows accuracy improves by more than the test's
noise, and until the whole decision still fits the router's 5-second limit on
both hosts (MIT-181).

Offline tests: `python3 -m unittest discover -s modules/home/common/decision-model-server -v`.
They mock device availability and failures; they do not prove GPU inference.

## Measuring a classifier

`build_sample.py`, `label_prompts.py` and `benchmark_runner.py` turn "is this
classifier better?" into a number: pick prompts, label them by hand without
seeing any guess, then score a classifier against those labels. See
`labelled-set.md` for the file formats and the commands, and
`labelling-rubric.md` for what each label means. Prompts and labels stay under
`~/.local/share/model-router/`, never in this repository.

The runner cuts each prompt as the router does (`cut_state`, mirroring
`cutState` in the router's `services/D3.ts`): up to 1,000 characters it is sent
whole, and a longer one as its first 600 characters, `\n…\n` and its last 400.
Latency follows tokens, not characters: 2,000 characters of dense log text took
d3-lite 3.1 s for one question, past the router's 5 s budget for its two, and
on three paste-then-ask prompts 600 plus 400 got all three right in 2.4 s where
the first 2,000 got one in 6.4 s (MIT-212). A 1,000-character cap had a p95 of
1.9 s on d3-lite and 2.6 s on d3.1-nano over real first prompts (MIT-178). The
labelled set keeps prompts up to 4,000 characters, so a run can measure what the
cut costs in accuracy, which is still unmeasured (MIT-177, MIT-178). Tests check
the runner's numbers against `config.ts` and its output against the router's
`state-cut.fixture.json`.

## Client contract

For choice requests, clients can send JSON to `POST /v1/systemone` on loopback
with `model`, `state`, and a `questions.route` choice question containing
option criteria. A successful response identifies the model and includes
`answers.route` with `type: "choice"` and an offered option key. The model
identity is the `--model` name (`vllm-sr/d3-lite` by default, from
`classifier.json`; `vllm-sr/d3.1-nano` when that setting names it). This describes the supported integration subset,
not all of the upstream D3 API; the launcher does not select arbitrary models.
