# Model router installed-binary fixture

Run the Linux x86-64 release gate from the repository root, without activating
the configuration:

```sh
bash modules/home/common/opencode/model-router/release-gate.sh
```

CI runs this same command. It must pass both phases in order:

1. `nix build --no-link --no-update-lock-file -L .#checks.x86_64-linux.opencode-auto-e2e`
   builds the pinned OpenCode runner and checks the local plugins, router and
   launcher under normal Nix sandboxing. Despite the check's historical name,
   a successful build (including via `nix flake check`) does not run the fixture.
2. `nix run --no-update-lock-file .#opencode-auto-e2e-runner` runs the bundled
   fixture with the same pinned OpenCode package and Node, outside the Nix
   builder. The fixture needs access to loopback; no sandbox setting changes
   are required.

For manual debugging against a different installed OpenCode binary:

```sh
MODEL_ROUTER_ACCEPTANCE=1 node modules/home/common/opencode/model-router/acceptance.mjs "$(command -v opencode)"
```

The release runner first installs the actual Home Manager source paths as
symlinks in a disposable config (failing if they differ from the router's
sources in this directory) and checks that the model catalog contains
`openai/auto`. It then loads a writable copy of the plugin and injects a
synthetic classifier on an ephemeral loopback port. The manual command above
only runs the latter routing checks.
The production plugin still uses `127.0.0.1:18791`; the fixture neither contacts
nor stops an existing service there.
A synthetic OpenAI endpoint records the actual outbound model and prompt, then
intentionally rejects inference. The fixture checks catalog selection of Luna with high reasoning effort, malformed
classifier identity → Terra, direct Terra → classifier bypass, synthetic wakes and later turns staying
unclassified, and a new `openai/auto` session pinned by its first prompt (the
`model-switched` entry precedes that prompt, which the pinned model answers).
Last, the OpenAI endpoint rejects the login with 401: a new `openai/auto`
session routed to Luna must fail over within the same turn to Claude Auto's
backing model (context: `model-switched`, `user`, `model-switched`, an
error-free assistant answer from the Claude endpoint, `idle`), and the server
must publish the `rpc.local.model-router.notice` event. With OpenAI now marked
down, a further new `openai/auto` session must be diverted to Claude's `sonnet`
before its first request (context: `model-switched`, `user`, assistant answer,
`idle`; no classifier request, no OpenAI dispatch) with its own notice. The Claude Agent SDK is
not available in the fixture, so `claude-agent` is configured as an Anthropic
Messages provider with one `sonnet` model on a second loopback endpoint; Claude
Auto classification and the TUI toast are covered by unit tests. It uses no
real credentials or model inference and does not validate real D3 weights or
provider responses. The synthetic classifier exercises the router's decision
server HTTP contract, not the local D3 adapter or its launcher. Temporary files
are removed on normal exit.
