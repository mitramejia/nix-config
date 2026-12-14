"""Check the Claude per-agent Bash gate and its settings merge, without Claude."""

import importlib.util
import json
from pathlib import Path
import sys
import tempfile
import unittest

spec = importlib.util.spec_from_file_location("bash_gate", sys.argv[1] if len(sys.argv) > 1 else "bash-gate.py")
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

POLICY = {"scout": ["git status", "git diff", "git log", "git show", "rg"]}
# A store copy of the script carries a hash prefix; the merge must still see it
# as its own entry, or every activation would append another copy.
STORE_COMMAND = [
    "/nix/store/aaa-python3-env/bin/python3",
    "/nix/store/bbb-bash-gate.py",
    "hook",
    "/nix/store/ccc-claude-bash-gate-policy.json",
]


def payload(command, agent="scout", tool="Bash"):
    return {
        "hook_event_name": "PreToolUse",
        "tool_name": tool,
        "agent_type": agent,
        "tool_input": {"command": command},
    }


def effect(command, **kwargs):
    decision = gate.decide(payload(command, **kwargs), POLICY)
    if decision is None:
        return "pass"
    return decision["hookSpecificOutput"]["permissionDecision"]


class Decide(unittest.TestCase):
    def test_allowed_commands_are_left_to_claude(self):
        # Staying silent keeps Claude's own validators, which reject --output=.
        for command in [
            "git status",
            "git status --porcelain",
            "git diff HEAD~1 -- a/b",
            "git log --oneline -20",
            "git show HEAD",
            "rg -n pattern path",
            "rtk git diff",
            "rtk rg pattern",
        ]:
            self.assertEqual(effect(command), "pass", command)

    def test_write_capable_commands_ask(self):
        for command in [
            "sed -i s/a/b/ file",
            "tee out",
            "git apply patch",
            "cp a b",
            "python -c pass",
            "gitx diff",
            "git difftool",
        ]:
            self.assertEqual(effect(command), "ask", command)

    def test_operators_ask_even_on_an_allowed_prefix(self):
        for command in [
            "git diff > out",
            "git diff >> out",
            "git diff 2>&1",
            "rg x | tee /etc/x",
            "rg x && rm -rf y",
            "rg x || rm -rf y",
            "rg x ; rm -rf y",
            "rg x & rm -rf y",
            "rg $(rm -rf y)",
            "rg `rm -rf y`",
            "rg x\nrm -rf y",
            "rg x; alias rmm='rm -rf y'",
        ]:
            self.assertEqual(effect(command), "ask", command)

    def test_other_agents_and_tools_are_untouched(self):
        self.assertEqual(effect("sed -i s/a/b/ f", agent="worker"), "pass")
        self.assertEqual(effect("sed -i s/a/b/ f", agent=None), "pass")
        self.assertEqual(effect("sed -i s/a/b/ f", tool="Read"), "pass")

    def test_a_missing_command_asks(self):
        broken = payload("x")
        broken["tool_input"] = {}
        self.assertEqual(gate.decide(broken, POLICY)["hookSpecificOutput"]["permissionDecision"], "ask")


class Install(unittest.TestCase):
    def merge(self, before, command):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.json"
            if before is not None:
                path.write_text(json.dumps(before))
            gate.install(str(path), command)
            return json.loads(path.read_text())

    def test_creates_the_entry(self):
        merged = self.merge(None, STORE_COMMAND)
        entries = merged["hooks"]["PreToolUse"]
        self.assertEqual(len(entries), 1)
        self.assertEqual(entries[0]["matcher"], "Bash")
        self.assertIn("bash-gate.py", entries[0]["hooks"][0]["command"])

    def test_keeps_foreign_hooks_and_replaces_stale_store_paths(self):
        before = {
            "permissions": {"allow": ["mcp__codegraph__*"]},
            "hooks": {
                "PreToolUse": [
                    {"matcher": "Bash", "hooks": [{"type": "command", "command": "/old/rtk hook claude"}]},
                    {
                        "matcher": "Bash",
                        "hooks": [
                            {"type": "command", "command": "/nix/store/old-python3 /nix/store/old-bash-gate.py hook /nix/store/old-p.json"}
                        ],
                    },
                ]
            },
        }
        merged = self.merge(before, STORE_COMMAND)
        entries = merged["hooks"]["PreToolUse"]
        commands = [handler["command"] for entry in entries for handler in entry["hooks"]]
        self.assertEqual(merged["permissions"], {"allow": ["mcp__codegraph__*"]})
        self.assertIn("/old/rtk hook claude", commands)
        self.assertEqual(sum("bash-gate.py" in command for command in commands), 1)
        self.assertIn("/nix/store/bbb-bash-gate.py", commands[-1])

    def test_is_idempotent(self):
        once = self.merge(None, STORE_COMMAND)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.json"
            path.write_text(json.dumps(once))
            gate.install(str(path), STORE_COMMAND)
            gate.install(str(path), STORE_COMMAND)
            self.assertEqual(json.loads(path.read_text()), once)

    def test_refuses_a_non_object_settings_file(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.json"
            path.write_text("[]")
            with self.assertRaises(ValueError):
                gate.install(str(path), STORE_COMMAND)


if __name__ == "__main__":
    unittest.main(argv=sys.argv[:1], verbosity=2)
