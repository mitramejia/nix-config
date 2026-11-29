#!/usr/bin/env bash
set -euo pipefail

printf '== Sandboxed OpenCode build and unit checks ==\n'
nix build --no-link --no-update-lock-file -L .#checks.x86_64-linux.opencode-auto-e2e

printf '\n== Installed OpenCode loopback fixture (outside the builder) ==\n'
exec nix run --no-update-lock-file .#opencode-auto-e2e-runner
