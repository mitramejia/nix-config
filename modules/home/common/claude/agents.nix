{lib}: let
  # Each agent is one file: OpenCode Markdown agents plus the shared prompts in ../agents/prompts.
  agentFiles = dir: suffix:
    lib.mapAttrs' (file: _: lib.nameValuePair (lib.removeSuffix suffix file) (dir + "/${file}"))
    (lib.filterAttrs (file: type: type == "regular" && lib.hasSuffix suffix file) (builtins.readDir dir));
  # Stop at the first closing delimiter, not a later Markdown horizontal rule.
  fromMarkdown = path: let
    lines = lib.splitString "\n" (lib.replaceStrings ["\r\n"] ["\n"] (builtins.readFile path));
    rest = builtins.tail lines;
    end = lib.lists.findFirstIndex (line: builtins.elem line ["---" "..."]) null rest;
    header = lib.take end rest;
    descriptions = builtins.filter (lib.hasPrefix "description: ") header;
    # A V2 rule's fields follow its "  - action:" line until the next rule.
    ruleFields = start: let
      following = lib.drop (start + 1) header;
    in
      lib.take (lib.lists.findFirstIndex (lib.hasPrefix "  - ") (builtins.length following) following) following;
  in
    assert builtins.head lines == "---" && end != null;
    assert builtins.length descriptions == 1; {
      original = builtins.readFile path;
      format = "markdown";
      description = lib.removePrefix "description: " (builtins.head descriptions);
      body = lib.concatStringsSep "\n" (lib.drop (end + 1) rest);
      readOnly = lib.any (i: builtins.elemAt header i == "  - action: edit" && builtins.elem "    effect: deny" (ruleFields i)) (lib.range 0 (end - 1));
    };
  # Vendor-neutral prompts commit or review; Claude never lets them edit files.
  fromPrompt = path:
    fromMarkdown path
    // {
      format = "prompt";
      readOnly = true;
    };
  # Claude Code 2.1.334 agent front matter cannot scope Bash by command: there is
  # no permissions block, and a `Bash(...)` entry in `tools` or `disallowedTools`
  # is read as the bare tool name, so it removes the shell outright. The
  # read-only agents' shell contract is therefore enforced by the PreToolUse gate
  # in ./bash-gate.py, which reads this list; `disallowedTools` below still
  # covers the editing tools. Commands named here are left to Claude Code's own
  # validators, which reject write-capable flags such as `git diff --output=`.
  readOnlyCommands = ["git status" "git diff" "git log" "git show" "rg"];
  # The reviewer compares against a base and reads the pull request it reviews.
  reviewerCommands = readOnlyCommands ++ ["git merge-base" "git rev-parse" "gh pr view" "gh pr diff"];
  bashGate = {
    scout = readOnlyCommands;
    planner = readOnlyCommands;
    triage = readOnlyCommands;
    nix-reviewer = readOnlyCommands;
    mobile-reviewer = readOnlyCommands;
    pr-reviewer = reviewerCommands;
  };
  sources =
    lib.mapAttrs (_: fromMarkdown) (agentFiles ../opencode/agents ".md")
    // lib.mapAttrs (_: fromPrompt) (agentFiles ../agents/prompts ".md");
  adaptBody =
    lib.replaceStrings
    ["@SKILL@" "@SKILLS_DIR@"]
    ["/" "~/.claude/skills"];
  render = name: agent: ''
    ---
    name: ${builtins.toJSON name}
    description: ${builtins.toJSON agent.description}
    model: inherit
    permissionMode: default
    ${lib.optionalString agent.readOnly "disallowedTools: [Edit, Write, NotebookEdit]"}
    ---
    ${adaptBody agent.body}'';
in
  assert lib.assertMsg (lib.all (name: (sources.${name} or null) != null && sources.${name}.readOnly) (builtins.attrNames bashGate))
  "The Bash gate must name only read-only agents."; {
    inherit sources agentFiles bashGate;
    agents = lib.mapAttrs render sources;
  }
