# Global RTK

The shared Home Manager module selects RTK 1.3.0 from the existing unstable
lock on Linux and Darwin. Stable still provides 0.41.0. Runtime and OpenCode
plugin checks use the same package; no flake input is updated.

Release evidence: [v1.3.0](https://github.com/rtk-ai/rtk/releases/tag/v1.3.0).
Integration contracts are exercised by `rtk-global-integration` against the
selected binary. Earlier source review targeted the tagged
`src/hooks/constants.rs`, `src/hooks/hook_cmd.rs`, and
`docs/guide/getting-started/supported-agents.md`.

Activation merges a `PreToolUse`/`Bash` hook into Claude's `settings.json`,
using the immutable RTK executable path. It reconciles a small marked
instruction block in Claude's and OpenCode's global instructions. Existing
settings, permissions, non-RTK hooks, and instructions are retained.
Known native RTK hooks and Claude's legacy `rtk-rewrite.sh` registration are
replaced rather than duplicated; obsolete scripts are left on disk but unregistered.
Malformed files and symlinked files/directories are skipped with a warning.

A `CLAUDE_CONFIG_DIR` override in the activation environment is respected;
OpenCode uses Home Manager's XDG config directory. Re-activate with the same
override used to launch Claude.

OpenCode retains the existing V2 `execute.before` plugin rather than installing
upstream's generated plugin. It continues to use RTK's rewrite registry.

## First launch

Restart the agents after activation. Claude requires hooks to be enabled in
the running client. This module intentionally does not bypass hook trust or
change approval policy. Explicitly disabled hooks or administrator policy remain
authoritative. The shared instructions provide manual RTK usage even without
the hook.

The full upstream binary links the BUSL-1.1 engine as well as the Apache-2.0
CLI; see the tagged upstream `Cargo.toml` and `engine/LICENSE`.

## Checks

`checks.<system>.rtk-global-integration` exercises fresh/existing/repeated
activation, migration, malformed-file and symlink safety, and the selected
binary's version, rewrite, and native hook contracts. The OpenCode package's
`localPluginsCheck` tests the V2 plugin against that same binary.
