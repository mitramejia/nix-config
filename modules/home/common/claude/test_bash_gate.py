"""Check the Claude per-agent Bash gate and its settings merge, without Claude."""

import contextlib
import importlib.util
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest

SCRIPT = sys.argv[1] if len(sys.argv) > 1 else "bash-gate.py"
spec = importlib.util.spec_from_file_location("bash_gate", SCRIPT)
gate = importlib.util.module_from_spec(spec)
spec.loader.exec_module(gate)

POLICY = {
    "guards": [">", ";", "|", "&", "$(", "`", "\n", "<(", "=(", "(e:", "(+"],
    "flags": ["--pre", "--pre-glob", "--output", "--ext-diff", "--textconv", "--no-index"],
    "agents": {"scout": ["git status", "git diff", "git log", "git show", "rg"]},
}
# A store copy of the script carries a hash prefix; the merge must still see it
# as its own entry, or every activation would append another copy.
STORE_COMMAND = [
    "/nix/store/aaa-python3-env/bin/python3",
    "/nix/store/" + "b" * 32 + "-bash-gate.py",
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
            "rg x <(touch /tmp/pwn)",
            "rg x =(touch /tmp/pwn)",
            "rg x *(e:'touch /tmp/pwn':)",
            "rg x *(+evil)",
        ]:
            self.assertEqual(effect(command), "ask", command)

    def test_options_that_run_or_write_ask(self):
        for command in [
            "rg --pre x p .",
            "rg --pre=x p",
            "rg --pre-glob=*.x p",
            "rtk rg --pre x p",
            "git log --output=/tmp/x",
            "git show --output=x",
            "git show --output x",
            "git log --outp=x",
            "git diff --ext-diff",
            "git diff --textconv",
            "git diff --no-index a b",
        ]:
            self.assertEqual(effect(command), "ask", command)

    def test_similar_options_still_pass(self):
        for command in ["git log --pretty=oneline", "rg --preview x", "git diff --stat"]:
            self.assertEqual(effect(command), "pass", command)

    def test_other_agents_and_tools_are_untouched(self):
        self.assertEqual(effect("sed -i s/a/b/ f", agent="worker"), "pass")
        self.assertEqual(effect("sed -i s/a/b/ f", agent=None), "pass")
        self.assertEqual(effect("sed -i s/a/b/ f", tool="Read"), "pass")

    def test_a_missing_command_asks(self):
        broken = payload("x")
        broken["tool_input"] = {}
        self.assertEqual(gate.decide(broken, POLICY)["hookSpecificOutput"]["permissionDecision"], "ask")


class Hook(unittest.TestCase):
    def run_hook(self, stdin):
        with tempfile.TemporaryDirectory() as directory:
            policy = Path(directory) / "policy.json"
            policy.write_text(json.dumps(POLICY))
            out = io.StringIO()
            with contextlib.redirect_stdout(out):
                original, gate.sys.stdin = gate.sys.stdin, io.StringIO(stdin)
                try:
                    gate.hook(str(policy))
                finally:
                    gate.sys.stdin = original
            return json.loads(out.getvalue())

    def test_malformed_input_fails_closed_with_an_ask(self):
        good = payload("git status")
        for name, raw in {
            "array": "[]",
            "null": "null",
            "not json": "{",
            "string tool_input": json.dumps({**good, "tool_input": "git status"}),
            "list tool_input": json.dumps({**good, "tool_input": []}),
            "list agent_type": json.dumps({**good, "agent_type": ["scout"]}),
            "dict agent_type": json.dumps({**good, "agent_type": {}}),
        }.items():
            decision = self.run_hook(raw)
            self.assertEqual(decision["hookSpecificOutput"]["permissionDecision"], "ask", name)

    def test_a_missing_policy_fails_closed(self):
        out = io.StringIO()
        with contextlib.redirect_stdout(out):
            original, gate.sys.stdin = gate.sys.stdin, io.StringIO(json.dumps(payload("git status")))
            try:
                gate.hook("/nonexistent/policy.json")
            finally:
                gate.sys.stdin = original
        self.assertEqual(json.loads(out.getvalue())["hookSpecificOutput"]["permissionDecision"], "ask")

    def test_a_good_payload_still_passes(self):
        self.assertEqual(self.run_hook(json.dumps(payload("git status"))), {})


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
        self.assertIn("-bash-gate.py", entries[0]["hooks"][0]["command"])

    def test_keeps_foreign_hooks_and_replaces_stale_store_paths(self):
        before = {
            "permissions": {"allow": ["mcp__codegraph__*"]},
            "hooks": {
                "PreToolUse": [
                    {"matcher": "Bash", "hooks": [{"type": "command", "command": "/old/rtk hook claude"}]},
                    {
                        "matcher": "Bash",
                        "hooks": [
                            {"type": "command", "command": "/nix/store/" + "a" * 32 + "-python3 /nix/store/" + "o" * 32 + "-bash-gate.py hook /nix/store/old-p.json"}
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
        self.assertEqual(sum("-bash-gate.py" in command for command in commands), 1)
        self.assertIn("/nix/store/" + "b" * 32 + "-bash-gate.py", commands[-1])

    def test_is_idempotent(self):
        once = self.merge(None, STORE_COMMAND)
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.json"
            path.write_text(json.dumps(once))
            gate.install(str(path), STORE_COMMAND)
            gate.install(str(path), STORE_COMMAND)
            self.assertEqual(json.loads(path.read_text()), once)

    def test_does_not_claim_a_foreign_look_alike(self):
        foreign = "/usr/local/bin/my-bash-gate.py hook /x"
        before = {"hooks": {"PreToolUse": [{"matcher": "Bash", "hooks": [{"type": "command", "command": foreign}]}]}}
        commands = [h["command"] for e in self.merge(before, STORE_COMMAND)["hooks"]["PreToolUse"] for h in e["hooks"]]
        self.assertIn(foreign, commands)
        self.assertEqual(len(commands), 2)

    def test_refuses_a_symlinked_settings_file(self):
        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "real.json"
            target.write_text("{}")
            link = Path(directory) / "settings.json"
            link.symlink_to(target)
            with self.assertRaises(ValueError):
                gate.install(str(link), STORE_COMMAND)

    def test_the_cli_exits_non_zero_when_it_cannot_install(self):
        import subprocess

        with tempfile.TemporaryDirectory() as directory:
            target = Path(directory) / "real.json"
            target.write_text("{}")
            link = Path(directory) / "settings.json"
            link.symlink_to(target)
            result = subprocess.run(
                [sys.executable, str(SCRIPT), "install", str(link), *STORE_COMMAND],
                capture_output=True,
                text=True,
            )
            self.assertNotEqual(result.returncode, 0)
            self.assertIn("NOT installed", result.stderr)
            self.assertEqual(target.read_text(), "{}")

    def test_refuses_a_non_object_settings_file(self):
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "settings.json"
            path.write_text("[]")
            with self.assertRaises(ValueError):
                gate.install(str(path), STORE_COMMAND)


if __name__ == "__main__":
    unittest.main(argv=sys.argv[:1], verbosity=2)
