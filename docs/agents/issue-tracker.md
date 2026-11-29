# Issue tracker: Multica

Issues for this repo live in the Nix Config project in the Mitra Mejia workspace.

- Workspace ID: `8f182397-3bec-4534-876c-a81809946e6c`
- Project ID: `f8091ed9-2028-4a79-82f0-2276bf92250c`

Use the `multica` CLI with the workspace explicitly selected:

- List issues: `multica --workspace-id 8f182397-3bec-4534-876c-a81809946e6c issue list --project f8091ed9-2028-4a79-82f0-2276bf92250c --output json`
- Read an issue: `multica --workspace-id 8f182397-3bec-4534-876c-a81809946e6c issue get <id> --output json`
- Create an issue: `multica --workspace-id 8f182397-3bec-4534-876c-a81809946e6c issue create --title "Title" --project f8091ed9-2028-4a79-82f0-2276bf92250c`
- Update an issue: `multica --workspace-id 8f182397-3bec-4534-876c-a81809946e6c issue update <id>`

Consult `multica issue <command> --help` for supported fields and flags.
Check for an existing issue before creating one. Preserve existing `.scratch/`
files; they are historical local material, not the default tracker for new work.
