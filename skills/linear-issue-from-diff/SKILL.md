---
name: linear-issue-from-diff
description: Create a Linear issue from the current git changes (staged and/or unstaged), defaulting to Mobile Platform team, assignee mitra, and state In Progress. Use this when the user asks to open/create a Linear ticket based on the current branch diff.
---

# Linear Issue From Diff

## Overview
Use this skill to create one Linear issue from the current local git changes. It works with staged changes, unstaged changes, or both, and includes manual testing steps derived from the changed files and behavior.

## Defaults
- Team: `Mobile Platform`
- Assignee: `mitra`
- State: `In Progress`

Use these defaults unless the user explicitly overrides them.

## Workflow

### 1) Collect diff context
Run this skill's bundled script, relative to the skill directory:

```bash
scripts/collect_git_diff_context.sh
```

This returns:
- branch name
- staged file list
- unstaged file list
- staged and unstaged diffstat blocks
- staged diff block
- unstaged diff block

If there are no staged and no unstaged files, ask the user if they still want a generic issue before creating anything.

The diff blocks exclude secret-prone paths (`*.env*`, `*secrets*`, `*credentials*`, `*.pem`, `*.key`, `*.p12`, `*.keystore`, `*.p8`, `*.jks`, `*.pfx`, `*.mobileprovision`, `*id_rsa*`, `*id_ed25519*`), so such a file can appear in the file list and diffstat with no content shown. Describe those changes from the path and the user's intent; never paste their contents into the issue.

### 2) Draft the issue content
Create:
- A concise action-oriented title.
- Description with these sections:
  - `Context / Problem`
  - `Proposed Changes`
  - `Affected Files`
  - `Risks / Edge Cases`
  - `Manual Testing Steps`

For `Affected Files`, include only relevant file paths and why they matter.

For `Manual Testing Steps`, derive concrete checks from the actual diff:
- Preconditions/setup.
- Exact in-app navigation path.
- Numbered steps with explicit expected outcomes.
- Regression checks for nearby behavior.
- Platform-specific notes when needed (Android/iOS).

### 3) Resolve Linear entities
Use Linear tools to resolve defaults:
- Team: find `Mobile Platform` with `linear.list_teams` (or fallback query match).
- Assignee: find `mitra` with `linear.list_users`.
- State: find `In Progress` in team statuses with `linear.list_issue_statuses`.

If any default cannot be resolved, ask for confirmation before using a fallback.

### 4) Get approval before publishing
Show the user the full drafted title and description exactly as they will be sent, along with the resolved team, assignee, and state. Then ask for explicit approval to create the issue and wait for the answer.

Creating the issue publishes this text to teammates and to Linear, and an edit does not remove it from issue history. So treat approval as required every time, not only when a default cannot be resolved. Apply any requested changes and show the revised draft again before proceeding.

### 5) Create issue
Only after the user approves the draft, use `linear.create_issue` with:
- `team`: resolved Mobile Platform team
- `assignee`: resolved mitra user
- `state`: resolved In Progress status
- `title`: generated title
- `description`: generated markdown body

### 6) Report result
Return:
- created issue identifier and URL
- final team/assignee/state used
- final `Manual Testing Steps` section

## Notes
- Include both staged and unstaged work in one issue when both exist.
- Do not silently omit risky changes; call them out in `Risks / Edge Cases`.
- Keep description concise but specific enough for async handoff.
- Never quote credentials, tokens, or other secrets from the diff into the issue, even when they appear in an otherwise ordinary file.
