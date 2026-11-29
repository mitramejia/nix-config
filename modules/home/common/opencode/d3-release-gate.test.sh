#!/usr/bin/env bash
set -euo pipefail

gate="$(dirname "${BASH_SOURCE[0]}")/d3-release-gate.sh"
tmp=$(mktemp -d)
trap 'rm -rf -- "$tmp"' EXIT

cat > "$tmp/nix" <<'EOF'
#!/usr/bin/env bash
set -eu
case "$*" in
  'build --no-link --no-update-lock-file -L .#checks.x86_64-linux.opencode-auto-e2e')
    echo build >> "$GATE_TRACE"
    exit "$BUILD_STATUS"
    ;;
  'run --no-update-lock-file .#opencode-auto-e2e-runner')
    echo fixture >> "$GATE_TRACE"
    exit "$FIXTURE_STATUS"
    ;;
  *)
    printf 'Unexpected Nix command: %s\n' "$*" >&2
    exit 99
    ;;
esac
EOF
chmod +x "$tmp/nix"

run_gate() {
  local actual=0
  : > "$tmp/trace"
  PATH="$tmp:$PATH" GATE_TRACE="$tmp/trace" BUILD_STATUS="$1" FIXTURE_STATUS="$2" \
    bash "$gate" || actual=$?
  if [[ "$actual" != "$3" || $(cat "$tmp/trace") != "$4" ]]; then
    printf 'Expected status %s and trace:\n%s\nGot status %s and trace:\n%s\n' \
      "$3" "$4" "$actual" "$(cat "$tmp/trace")" >&2
    exit 1
  fi
}

run_gate 0 0 0 $'build\nfixture'
run_gate 17 0 17 build
run_gate 0 29 29 $'build\nfixture'
echo 'PASS release gate order and failure propagation'
