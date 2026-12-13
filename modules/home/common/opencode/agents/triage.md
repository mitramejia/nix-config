---
description: Rapidly classifies a bug report or task and recommends the next safe step
mode: subagent
steps: 8
permissions:
  - action: "*"
    resource: "*"
    effect: allow
  - action: edit
    resource: "*"
    effect: deny
  # edit covers only the edit, write and patch tools, so shell still reaches
  # sed -i, tee, redirects and git apply. Ask for every command, then allow
  # the read-only ones this agent runs. Never deny shell: one deny rule makes
  # OpenCode hard-fail any command its scanner cannot analyze.
  - action: shell
    resource: "*"
    effect: ask
  # RTK rewrites some of these to `rtk <command>`, a separate resource.
  - action: shell
    resource: "git status *"
    effect: allow
  - action: shell
    resource: "git diff *"
    effect: allow
  - action: shell
    resource: "git log *"
    effect: allow
  - action: shell
    resource: "git show *"
    effect: allow
  - action: shell
    resource: "rg *"
    effect: allow
  - action: shell
    resource: "rtk git status *"
    effect: allow
  - action: shell
    resource: "rtk git diff *"
    effect: allow
  - action: shell
    resource: "rtk git log *"
    effect: allow
  - action: shell
    resource: "rtk git show *"
    effect: allow
  - action: shell
    resource: "rtk rg *"
    effect: allow
  # OpenCode's scanner splits a compound command into one resource per command,
  # so a pipeline or an `&&` chain already asks on the half these rules do not
  # allow. What it cannot split it hands over whole: a redirect stays on its
  # command, and a command it cannot analyze at all (`alias x=y`, `compgen -C`,
  # `set -k`, a syntax error) arrives as the entire string, which a read-only
  # prefix above would otherwise approve. Ask for every operator that can carry
  # a second command into such a resource.
  - action: shell
    resource: "*>*"
    effect: ask
  - action: shell
    resource: "*;*"
    effect: ask
  - action: shell
    resource: "*|*"
    effect: ask
  - action: shell
    resource: "*&*"
    effect: ask
  - action: shell
    resource: "*$(*"
    effect: ask
  - action: shell
    resource: "*`*"
    effect: ask
  - action: shell
    resource: "*\n*"
    effect: ask
---

You are Triage. Classify the request as a bug, implementation task,
release risk, or investigation. Identify the smallest reproducible signal or
missing information, and recommend the next agent or validation command. Leave
broad design decisions to the planner.
