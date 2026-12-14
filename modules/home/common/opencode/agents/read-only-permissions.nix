# One source of truth for the read-only agent profiles' shell contract.
#
# Six OpenCode profiles and their Claude Code renderings all grant the same
# read-only command set. Each profile declares `permissions: read-only` in its
# front matter and `opencode.nix` expands that line from `yamlFor`, so a change
# here reaches every adapter at once instead of five stale copies.
{lib}: let
  # Commands every read-only agent may run without approval.
  commands = [
    "git status"
    "git diff"
    "git log"
    "git show"
    "rg"
  ];
  # Documented per-agent extensions of `commands`, so intentional divergence is
  # distinguishable from drift. An empty list means the shared set verbatim.
  agents = {
    scout = [];
    planner = [];
    triage = [];
    nix-reviewer = [];
    mobile-reviewer = [];
    # The reviewer resolves the base it compares against and reads the pull
    # request under review.
    pr-reviewer = [
      "git merge-base"
      "git rev-parse"
      "gh pr view"
      "gh pr diff"
    ];
  };
  # OpenCode 2.4.4 splits a compound command into one resource per command, so a
  # pipeline or an `&&` chain already asks on the half the allowlist does not
  # cover. What its scanner cannot split it hands over whole: a redirect stays
  # on its command, and a command it cannot analyze at all (`alias x=y`,
  # `compgen -C`, `set -k`, a syntax error) arrives as the entire string, which a
  # read-only prefix would otherwise approve. Ask for every operator that can
  # carry a second command into such a resource.
  guards = [
    ">"
    ";"
    "|"
    "&"
    "$("
    "`"
    "\n"
    # Process substitution and zsh glob qualifiers run a command inside an
    # argument: `rg x <(touch f)`, `rg x =(touch f)`, `rg x *(e:cmd:)`.
    "<("
    "=("
    "(e:"
    "(+"
  ];
  # Options that make an allowed command run a program or write a file, though
  # no shell operator appears: `rg --pre cmd`, `git log --output=file`,
  # `git diff --ext-diff`. Matched as a substring here, so `--pretty` also asks.
  flags = [
    "--pre"
    "--pre-glob"
    "--output"
    "--ext-diff"
    "--textconv"
    "--no-index"
  ];
  commandsFor = name: commands ++ agents.${name};
  rule = action: resource: effect: {inherit action resource effect;};
  inherit (lib) concatMap;
  rulesFor = name: let
    allowed = commandsFor name;
  in
    [
      (rule "*" "*" "allow")
      (rule "edit" "*" "deny")
      (rule "shell" "*" "ask")
    ]
    # The bare command is its own resource: `rg *` does not match plain `rg`.
    ++ concatMap (command: [(rule "shell" command "allow") (rule "shell" "${command} *" "allow")]) allowed
    # RTK rewrites a command before the shell tool asserts permissions, so
    # `git diff` arrives as `rtk git diff`: a separate resource needing its own
    # rule, or every allowed command would prompt.
    ++ concatMap (command: [(rule "shell" "rtk ${command}" "allow") (rule "shell" "rtk ${command} *" "allow")]) allowed
    # Last match wins, so these follow every allow.
    ++ map (operator: rule "shell" "*${operator}*" "ask") guards
    ++ map (flag: rule "shell" "*${flag}*" "ask") flags;
  comment = text: lib.concatMapStringsSep "\n" (line: "  # ${line}") (lib.splitString "\n" text);
  renderRule = item: ''
    ${"  "}- action: ${builtins.toJSON item.action}
        resource: ${builtins.toJSON item.resource}
        effect: ${item.effect}'';
  # Comments keyed by the resource of the rule they introduce.
  notes = {
    "*" = ''
      edit covers only the edit, write and patch tools, so shell still reaches
      sed -i, tee, redirects and git apply. Ask for every command, then allow
      the read-only ones this agent runs. Never deny shell: one deny rule makes
      OpenCode hard-fail any command its scanner cannot analyze.'';
    "git status" = "RTK rewrites each of these to `rtk <command>`, a separate resource.";
    "*>*" = ''
      OpenCode splits a compound command into one resource per command, so a
      pipeline or an `&&` chain already asks on the half the rules above do not
      allow. What it cannot split it hands over whole: a redirect stays on its
      command, and a command it cannot analyze at all arrives as the entire
      string. Ask for every operator that can carry a second command.'';
  };
  yamlFor = name:
    lib.concatStringsSep "\n" ([
        "permissions:"
      ]
      ++ lib.concatMap (item:
        lib.optional (item.action == "shell" && notes ? ${item.resource}) (comment notes.${item.resource})
        ++ [(renderRule item)]) (rulesFor name));
in {
  inherit
    agents
    commands
    commandsFor
    flags
    guards
    rulesFor
    yamlFor
    ;
  # The one line a profile's front matter carries in place of the rule set.
  marker = "permissions: read-only";
}
