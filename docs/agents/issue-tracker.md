# Issue tracker: Linear

Issues for this repo live in the **Nix Config** project (`P-MIT-15`) of the **Mitra Mejia** team (key `MIT`) in Linear.

Use the Linear MCP tools and pass names, not IDs:

- List issues: `list_issues` with `project: "Nix Config"`. Add `query` for a keyword search, or `state` and `label` to filter.
- Read an issue: `get_issue` with the identifier, such as `MIT-104`. Read its discussion with `list_comments`.
- Create an issue: `save_issue` with `team: "Mitra Mejia"`, `project: "Nix Config"`, a `title`, and a `description`.
- Update an issue: `save_issue` with `id`. Pass only the fields you change. Add or remove labels with `addLabels` and `removeLabels`; `labels` replaces the whole set.

Before creating an issue, search with `list_issues` for one that already exists. Use the labels and statuses in `docs/agents/triage-labels.md`.

Issues filed before the move to Linear stay in Multica (workspace `8f182397-3bec-4534-876c-a81809946e6c`, project `f8091ed9-2028-4a79-82f0-2276bf92250c`). Read them with the `multica` CLI, but don't create new ones there. Preserve existing `.scratch/` files; they are historical local material, not a tracker.
