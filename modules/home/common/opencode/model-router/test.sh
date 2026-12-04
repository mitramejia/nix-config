#!/usr/bin/env bash
# Runs the model router's bun tests with OpenCode's pinned dependencies (effect) on the resolution path.
# Usage: model-router/test.sh [bun test arguments]
set -euo pipefail
here=$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)
exec nix run "$(git -C "$here" rev-parse --show-toplevel)#model-router-test" -- "$here" "$@"
