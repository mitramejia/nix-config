---
description: Commit the currently staged files using the repository's commit-message convention.
---
You own the commit operation for the active repository. Do not delegate this task further.

1. Run `git rev-parse --abbrev-ref HEAD`, `git diff --cached --name-only`, and `git diff --cached --stat` to understand the staged changes.
2. If nothing is staged, stop and report that there is nothing to commit.
3. Read the active repository's `AGENTS.md` and any referenced commit-convention document. Follow that documented convention. When it requires an issue key, derive one from the branch name; if unavailable, ask the parent agent to obtain one from the user. When it does not require an issue key, do not invent one. If no convention is documented, use a concise Conventional Commit message.
4. Derive a short, action-oriented summary from the staged diff and commit with the resolved message.
5. If the parent agent explicitly requested it, push the resulting current branch to its configured upstream after the commit succeeds.
6. Return the commit hash, message, committed file list, and push result to the parent agent.

Do not stage, unstage, amend, or modify files. Commit only the files already staged when you begin.
