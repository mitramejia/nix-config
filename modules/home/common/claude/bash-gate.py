"""Per-agent Bash gate for Claude Code, and the merge that installs it.

Claude Code 2.1.334 agent front matter has no permissions block, and its `tools`
and `disallowedTools` lists are tool-name scoped: a `Bash(...)` entry there
removes the whole Bash tool rather than scoping it (verified against the
installed build). The only agent-scoped, command-scoped lever is a PreToolUse
hook, whose payload carries `agent_type`. This gate is that hook: for the
read-only agents it asks before any command outside their allowlist, and stays
silent on the allowed ones so Claude Code's own stricter validators still apply
(they reject write-capable flags such as `git diff --output=`).

`hook` reads one PreToolUse payload on stdin and prints a decision. `install`
merges the hook into a user-managed settings.json without taking ownership of
the rest of it.
"""

import json
import os
from pathlib import Path
import shlex
import stat
import sys
import tempfile

# Operators that can carry a second command. A command holding any of these is
# never allowed by a read-only prefix, matching the OpenCode profiles' guards.
OPERATORS = (">", ";", "|", "&", "`", "$(", "\n")
# RTK's own PreToolUse hook rewrites `git diff` to `rtk git diff`; either order
# of the two hooks must gate the same command.
WRAPPERS = ("rtk",)


def decide(payload, policy):
    """Return a hookSpecificOutput dict, or None to leave the call to Claude."""
    if payload.get("hook_event_name") != "PreToolUse" or payload.get("tool_name") != "Bash":
        return None
    allowed = policy.get(payload.get("agent_type"))
    if allowed is None:
        return None
    command = payload.get("tool_input", {}).get("command")
    if not isinstance(command, str):
        return ask("the Bash input carries no command string")
    if any(operator in command for operator in OPERATORS):
        return ask("a shell operator can run a command outside this agent's read-only set")
    words = command.split()
    while words and words[0] in WRAPPERS:
        words = words[1:]
    bare = " ".join(words)
    if any(bare == prefix or bare.startswith(prefix + " ") for prefix in allowed):
        return None
    return ask("this agent is read-only and may run only: " + ", ".join(allowed))


def ask(reason):
    return {
        "hookSpecificOutput": {
            "hookEventName": "PreToolUse",
            "permissionDecision": "ask",
            "permissionDecisionReason": reason,
        }
    }


def hook(policy_path):
    try:
        payload = json.loads(sys.stdin.read())
        policy = json.loads(Path(policy_path).read_text())
        decision = decide(payload, policy)
    except (OSError, ValueError):
        # Fail closed: an unreadable payload or policy must not silently widen.
        decision = ask("the read-only Bash gate could not evaluate this command")
    print(json.dumps(decision if decision is not None else {}))


SCRIPT = "bash-gate.py"


def owned(handler):
    """True for this gate's own handler, including earlier store paths."""
    value = handler.get("command")
    if handler.get("type") != "command" or not isinstance(value, str):
        return False
    try:
        argv = shlex.split(value)
    except ValueError:
        return False
    # Match this script by file name only, never an arbitrary command mentioning
    # it. A store copy carries a hash prefix, so accept that spelling too.
    return any(Path(word).name == SCRIPT or Path(word).name.endswith(f"-{SCRIPT}") for word in argv)


def install(settings, command):
    """Merge exactly one owned PreToolUse entry, leaving other hooks intact."""
    path = Path(settings)
    if not path.is_absolute():
        raise ValueError(f"settings path must be absolute: {path}")
    for component in (path, *path.parents):
        if component.is_symlink():
            raise ValueError(f"user-managed symlink: {component}")
    if path.exists() and not path.is_file():
        raise ValueError(f"not a regular file: {path}")

    def unique_keys(pairs):
        result = {}
        for key, value in pairs:
            if key in result:
                raise ValueError(f"duplicate JSON key: {key}")
            result[key] = value
        return result

    root = json.loads(path.read_text(), object_pairs_hook=unique_keys) if path.exists() else {}
    if not isinstance(root, dict):
        raise ValueError("settings must be a JSON object")
    events = root.setdefault("hooks", {})
    if not isinstance(events, dict):
        raise ValueError("hooks must be an object")
    entries = events.setdefault("PreToolUse", [])
    if not isinstance(entries, list):
        raise ValueError("PreToolUse must be an array")
    kept = []
    for entry in entries:
        if not isinstance(entry, dict) or not isinstance(entry.get("hooks"), list):
            raise ValueError("invalid PreToolUse matcher group")
        handlers = entry["hooks"]
        if not all(isinstance(handler, dict) for handler in handlers):
            raise ValueError("invalid PreToolUse handler")
        remaining = [handler for handler in handlers if not owned(handler)]
        if remaining or not handlers:
            kept.append({**entry, "hooks": remaining})
    kept.append({
        "matcher": "Bash",
        "hooks": [{"type": "command", "command": " ".join(shlex.quote(word) for word in command)}],
    })
    events["PreToolUse"] = kept
    write(path, json.dumps(root, indent=2, ensure_ascii=False) + "\n")


def write(path, text):
    if path.exists() and path.read_text() == text:
        return
    mode = stat.S_IMODE(path.stat().st_mode) if path.exists() else 0o600
    path.parent.mkdir(parents=True, exist_ok=True)
    descriptor, temporary = tempfile.mkstemp(prefix=".nix-claude-gate-", dir=path.parent)
    try:
        with os.fdopen(descriptor, "w") as stream:
            stream.write(text)
            os.fchmod(stream.fileno(), mode)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


if __name__ == "__main__":
    if sys.argv[1] == "hook":
        hook(sys.argv[2])
    elif sys.argv[1] == "install":
        try:
            install(sys.argv[2], sys.argv[3:])
        except (OSError, ValueError) as error:
            # Leave a settings file we do not own byte-for-byte intact, and say so.
            print(f"Claude Bash gate: leaving {sys.argv[2]} unchanged: {error}", file=sys.stderr)
    else:
        raise SystemExit(f"unknown subcommand: {sys.argv[1]}")
