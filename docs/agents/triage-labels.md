# Triage Labels

The skills speak in terms of five canonical triage roles. This file maps each role to the Linear status or label used in this repo's tracker.

| Role in mattpocock/skills | In Linear | Meaning |
| --- | --- | --- |
| `needs-triage` | `Backlog` status | Maintainer needs to evaluate this issue |
| `needs-info` | `waiting` label | Waiting on someone else for more information; note who and when to follow up |
| `ready-for-agent` | `ready-for-agent` label | Fully specified, ready for an AFK agent |
| `ready-for-human` | `ready-for-human` label | Requires human implementation |
| `wontfix` | `Canceled` status | Will not be actioned |

When a skill mentions a role, apply the matching status or label from this table. Set statuses with `save_issue`'s `state`, and labels with `addLabels` and `removeLabels`. Linear label names use lowercase words joined by dashes.
