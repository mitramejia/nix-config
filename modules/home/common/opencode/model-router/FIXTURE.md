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
`claude-agent/auto`. It then loads a writable copy of the plugin and injects a
synthetic classifier on an ephemeral loopback port. The manual command above
only runs the latter routing checks.
The production plugin still uses `127.0.0.1:18791`; the fixture neither contacts
nor stops an existing service there.
The Claude Agent SDK is not available in the fixture, so `claude-agent` is
configured as an Anthropic Messages provider with `opus`, `sonnet` and `haiku`
on a second loopback endpoint, which records the actual outbound model and
prompt and answers with a fixed text. The fixture checks catalog selection of
Haiku with low effort (the routine difficulty band), malformed classifier
identity → Sonnet (the alias's backing model), direct Opus → classifier
bypass, synthetic wakes and later
turns staying unclassified, a new `claude-agent/auto` session pinned by its
first prompt (the `model-switched` entry precedes that prompt, which the pinned
model answers) and the classifier-failure fallback. Last, the endpoint rejects
the login with 401: the routed session stays on its model (there is no other
provider to fail over to), and a further new `claude-agent/auto` session, with
the login fixed but Claude still marked down, skips the classifier and starts
on `sonnet` (context: `model-switched`, `user`, an error-free assistant answer,
`idle`). Cross-provider failover, divert and the TUI toast are covered by unit
tests. The fixture uses no real credentials or model inference and does not
validate real D3 weights or provider responses. The synthetic classifier
exercises the router's decision server HTTP contract, not the local D3 adapter
or its launcher. Temporary files are removed on normal exit.
