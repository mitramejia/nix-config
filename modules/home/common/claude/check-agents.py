"""Check generated Claude definitions without launching Claude or activating a home."""

import json
from pathlib import Path
import re
import sys

import yaml


manifest = json.load(open(sys.argv[1]))
# Agents other config refers to by name: the default agent, commands, and the generated reviewer.
assert {"planner", "worker", "pr-reviewer"} <= set(manifest["agents"])
assert set(manifest["agents"]) == set(manifest["sources"])
for name, text in manifest["agents"].items():
    _, frontmatter, body = text.split("---\n", 2)
    meta = yaml.safe_load(frontmatter)
    read_only = manifest["sources"][name]["readOnly"]
    assert set(meta) == {"name", "description", "model", "permissionMode"} | (
        {"disallowedTools"} if read_only else set()
    ), name
    assert meta["name"] == name and re.fullmatch(r"[a-z][a-z0-9-]*", name)
    assert meta["description"] == manifest["sources"][name]["description"]
    assert isinstance(meta["description"], str) and meta["description"]
    assert meta["model"] == "inherit" and meta["permissionMode"] == "default"
    if read_only:
        assert meta["disallowedTools"] == ["Edit", "Write", "NotebookEdit"]
    original = manifest["sources"][name]
    _, header, source = original["original"].replace("\r\n", "\n").split("---\n", 2)
    parsed = yaml.safe_load(header)
    if original["format"] == "prompt":
        # Shared prompts carry only a description; Claude keeps them read-only.
        assert set(parsed) == {"description"} and read_only, name
    else:
        # The Nix line scan must agree with the real YAML declaration.
        key, _, value = manifest["readOnly"]["marker"].partition(": ")
        assert read_only == (parsed.get(key) == value), name
    assert meta["description"] == parsed["description"], name
    adapted = source.replace("@SKILL@", "/").replace("@SKILLS_DIR@", "~/.claude/skills")
    assert body == adapted, name
    assert "@SKILL" not in body, name
# Claude agent front matter cannot scope Bash by command, so the read-only
# agents' shell contract lives in the PreToolUse gate while OpenCode renders it
# as permission rules. Both must come from the one shared list, so that a change
# to it cannot reach one adapter and miss the other.
shared = manifest["readOnly"]
gate = manifest["bashGate"]
assert set(gate) == set(shared["agents"]) == set(shared["rules"])
for name, extra in shared["agents"].items():
    commands = shared["commands"] + extra
    assert commands and all(isinstance(c, str) and c and "*" not in c for c in commands), name
    assert manifest["sources"][name]["readOnly"], name
    # The Claude gate is the shared list plus this agent's documented extension.
    assert gate[name] == commands, (name, gate[name], commands)
    # The OpenCode profile allows the same commands, each also in its `rtk` form
    # because RTK rewrites a command before OpenCode asserts permissions.
    rules = shared["rules"][name]
    assert {"action": "edit", "resource": "*", "effect": "deny"} in rules, name
    assert {"action": "shell", "resource": "*", "effect": "ask"} in rules, name
    assert not any(r["action"] == "shell" and r["effect"] == "deny" for r in rules), name
    allowed = [r["resource"] for r in rules if r["action"] == "shell" and r["effect"] == "allow"]
    assert allowed == [r for c in commands for r in (c, f"{c} *")] + [
        r for c in commands for r in (f"rtk {c}", f"rtk {c} *")
    ], name
    # Every operator that can reach a resource OpenCode's scanner cannot split.
    asks = [r["resource"] for r in rules if r["action"] == "shell" and r["effect"] == "ask"]
    assert asks == ["*"] + [f"*{operator}*" for operator in shared["guards"] + shared["flags"]], name
# The generated policy the hook reads is built from this same guards/flags list.
assert shared["guards"] and shared["flags"] and len(set(shared["guards"])) == len(shared["guards"])
# The reviewer prompt is read-only and gated; the commit prompt needs git commit.
assert "pr-reviewer" in gate and "commit-staged" not in gate
reviewer = manifest["agents"]["pr-reviewer"]
assert "/pr-review-style" in reviewer
assert "~/.claude/skills/pr-review-style/SKILL.md" in reviewer
skill_ids = manifest["skillIds"]
flat_names = manifest["flatNames"]
assert len(skill_ids) == len(set(flat_names))
assert flat_names == [skill_id.rsplit("/", 1)[-1] for skill_id in skill_ids]
assert {"pr-review-style", "check-compiler-errors", "expo-upgrade"} <= set(flat_names)
assert any(skill_id.startswith("e2e/") for skill_id in skill_ids)
bundles = manifest["skillBundles"]
assert bundles["opencode"] == manifest["originalBundle"]
claude_bundle = Path(bundles["claude"])
assert {entry.name for entry in claude_bundle.iterdir()} == set(flat_names)
for skill_id, flat_name in zip(skill_ids, flat_names):
    deployed = (claude_bundle / flat_name / "SKILL.md").read_bytes()
    source = (Path(manifest["originalBundle"]) / skill_id / "SKILL.md").read_bytes()
    assert deployed == source, skill_id
print(f"Validated all {len(manifest['agents'])} Claude agents, source prompts, and permissions.")
print(f"Validated the read-only Bash gate for {len(gate)} agents.")
print(f"Validated flat Claude coverage for all {len(skill_ids)} selected skills.")
