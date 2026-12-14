{lib}: let
  readOnlyPermissions = import ../opencode/agents/read-only-permissions.nix {inherit lib;};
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
  in
    assert builtins.head lines == "---" && end != null;
    assert builtins.length descriptions == 1; {
      original = builtins.readFile path;
      format = "markdown";
      description = lib.removePrefix "description: " (builtins.head descriptions);
      body = lib.concatStringsSep "\n" (lib.drop (end + 1) rest);
      # A profile carries the shared rule set as one declaration, which
      # ../opencode/agents/read-only-permissions.nix expands for OpenCode.
      readOnly = builtins.elem readOnlyPermissions.marker header;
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
  # in ./bash-gate.py, from the same command list the OpenCode profiles render;
  # `disallowedTools` below still covers the editing tools. Commands named here
  # are left to Claude Code's own validators, which reject write-capable flags
  # such as `git diff --output=`.
  bashGate = lib.mapAttrs (name: _: readOnlyPermissions.commandsFor name) readOnlyPermissions.agents;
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
    # Both adapters' view of the shared rule set, for the agent check.
    readOnly = {
      inherit (readOnlyPermissions) commands guards flags agents marker;
      rules = lib.mapAttrs (name: _: readOnlyPermissions.rulesFor name) readOnlyPermissions.agents;
    };
  }
