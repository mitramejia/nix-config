# CLI framework for the agent-friendly CLI

Research for [MIT-128](https://linear.app/mitra-mejia/issue/MIT-128) (Model Router, map [MIT-109](https://linear.app/mitra-mejia/issue/MIT-109)). Researched 2026-12-09.

**Question:** which framework should `packages/cli` use to meet the agent-friendly contract in [Backend seam](https://linear.app/mitra-mejia/issue/MIT-112) with the least machinery: oclif, `effect/cli` (Effect 4), or a small parser (citty or commander)?

**Verdict: use `effect/cli` from the exact-pinned Effect 4.2.1, with commander 15 as the named fallback.** Effect's CLI is the only option where the framework itself gives structured suggestions, a presenter that keeps stdout clean, and no ANSI on a pipe. It adds no dependency beyond the Effect that the core already needs. The main risk is that every `effect/cli` declaration is marked `@stability unstable`. See [Verdict](#4-verdict).

## 1. What was checked

| | oclif (`@oclif/core` 5.1.17) | `effect/cli` (Effect 4.2.1) | commander 15.1.0 | citty 0.2.2 |
|---|---|---|---|---|
| Latest publish (npm `modified`) | 2026-12-09 | 2026-12-06 (effect) | 2026-11-09 | 2026-08-20 |
| Node engine | >=22 | none declared | >=22.12 | none declared |
| Runtime deps | 18 direct | 0 for `effect` | 0 | 0 |
| Installed size (`du`, scratch) | 916 KB (core only) | 87 MB (full package, incl. all modules and source maps) | 232 KB | 52 KB |
| Stability | stable | every `Command`/`Flag`/`CliOutput` declaration is `@stability unstable` (74 in `Command.d.ts`) | stable | 0.x |
| Ran under Bun 1.4.4 | yes (dev mode, see below) | yes | yes | yes |
| Ran under Node 24.22.3 | not tested | yes (`@effect/platform-node` 4.2.1) | yes (type-stripped `.ts`) | not tested |

`@effect/cli` (0.77.2) is the Effect 3 line: its peer dependency is `effect@^3.22.2`. It is not usable next to Effect 4. The Effect 4 CLI lives at `effect/cli` inside the `effect` package, so the rest of this note means that.

## 2. Evidence by contract item

Legend: **T** = run in a scratch project under Bun 1.4.4 (macOS arm64); **S** = read in the package source or types; **-** = not checked.

| Contract item | oclif | `effect/cli` | commander | citty |
|---|---|---|---|---|
| Valid JSON on stdout for success in `--json` | T: handler return value printed as-is with `enableJsonFlag` | T: plain `Console.log` | T | T |
| Valid JSON on stdout for usage errors | T: only after overriding `catch()`. Without the override, stdout gets an oclif error dump that includes the full config object (paths, home dir) | T: after a silent `CliOutput.layerPresenter` and a `runWith` catch. Without the presenter, help text goes to stdout (T) | T: after `exitOverride()` and a `catch` | - Not possible: no error hook; unknown command prints colored usage to stdout (T) |
| Stderr for diagnostics | Partly: `Warning:` lines from the dev loader go to stderr; the typo-flag message does too (T) | T: presenter splits help from errors; the host decides the stream (`CliOutput`, S) | T: `configureOutput({writeErr})` (S, used in test) | - Not split (T: usage on stdout) |
| No ANSI without a TTY | - Not checked | T: help piped to a file has 0 escape codes | - Not checked (commander does not color by default, S) | **Fails** (T): piped output contains `\x1b[90m`. `NO_COLOR=1` removes it (T) |
| Documented exit codes | T: parse errors exit 2 (`err.oclif.exit`) | S: `CliError.js:633` sets exit 1 for usage errors. The host must remap to 2 (T) | T: `exitOverride` gives 1 for errors; host remaps to 2 | T: unknown command exits 1; unknown flag exits 0 (silently ignored) |
| "Did you mean" on unknown flag | **No** (T): `Nonexistent flag: --jsn` only. Command typos need `@oclif/plugin-not-found` (S, not run) | **Yes** (T): `suggestions: ["--json"]` as a structured field | Yes (T): text `(Did you mean --json?)`, only inside the message string | **No** (T) |
| "Did you mean" on unknown subcommand | No (T): `command docter not found` on stderr; plugin needed | Yes (T): `suggestions: ["doctor"]` | Yes (T): `(Did you mean doctor?)` in the message | No (T) |
| `schema --json` from Effect Schema | Not part of the framework; core-owned | T: `Schema.toJsonSchemaDocument(Envelope).schema` returned a JSON Schema (same library, no bridge) | Not part of the framework | Not part of the framework |
| Bun build (`bun build --target=bun --minify`) | T: builds; **not self-contained**. Commands are still loaded from `src/commands` at run time (dev loader). A real package needs compiled JS plus an oclif manifest, not tested | T: 295 KB minified (demo only, not the real CLI) | T: 41 KB | T: 9 KB |
| Startup (10 runs, wall time, includes Bun start) | not measured for the bundle | 23 ms | 13 ms | 12 ms |

Method notes:

- Scratch project: `/private/tmp/claude-501/-Users-mitramejia-nix-config/a497d9d7-be89-40c8-a476-67af47ca6dbe/scratchpad/cli-framework/`. Files: `src/effect-demo.ts`, `src/effect-demo-node.ts`, `src/commander-demo.ts`, `src/citty-demo.ts`, and `oclif-app/`. These were not committed. Nothing in the nix-config repo's tracked files was changed by the tests.
- Each demo has the same surface: `doctor [--json]` returns the envelope, and `schema --json` prints a JSON Schema.
- Bun is 1.4.4, from `nixpkgs#bun`. The startup numbers are rough, 10 runs each, not `hyperfine`.

## 3. Findings that change the decision

1. **The framework does not give the contract for free.** Every option needs a host wrapper for the error envelope, exit codes, and a silent presenter or equivalent. The wrapper is about 20 lines in `effect/cli` and commander, and oclif needs a `catch()` override. citty has no hook, so the envelope cannot be guaranteed on usage errors.
2. **Effect is the only option where suggestions are structured data.** `UnrecognizedOption` and `UnknownSubcommand` both carry a `suggestions` array (T). The `--json` error envelope can expose it as a field. Commander has the same suggestion, but only as text in `message`.
3. **oclif's JSON error mode is not usable as-is.** The error object includes the full oclif config (T). Overriding `catch()` fixes it. The command-not-found path is not reached by the command-level override and was not tested with `--json`.
4. **citty fails two contract items** (no ANSI on a pipe, no unknown-flag errors) and has no error hook. It is the smallest, but the wrapper would have to re-implement parsing checks.
5. **Installed size is not the cost that matters.** The 87 MB `effect` directory is mostly typings and source maps. The bundle is what ships: 295 KB minified for the demo, and the real CLI will be larger. The core already needs Effect, so `effect/cli` adds no new runtime.

## 4. Verdict

Use **`effect/cli` from `effect@4.2.1`, pinned exactly**, because the core already uses Effect (Schema, and the orchestration pin in the TypeScript CI ADR). That gives one error model, one schema source for `schema --json`, and the framework's own suggestions and presenter. The CLI needs about 40 lines of host code: a silent presenter, a `runWith` catch that writes the envelope, and an exit-code map.

Risks to accept:

- The `effect/cli` API is `@stability unstable`. Pin the exact version and keep the host glue in one file, so a rewrite touches only that file.
- Effect's startup and bundle size are larger than citty's. The measured demo was still 23 ms.

Fallback: **commander 15** if `effect/cli` churns before v1 of the CLI. Commander has the same behavior as far as tested (suggestions, `exitOverride`, `configureOutput`). Its suggestions come only as message text, so the envelope would parse them out of the string.

Not recommended: oclif (no flag suggestions in core, JSON error dump needs an override, and bundling needs a manifest). citty (no error hook, colored output on a pipe, unknown flags ignored).

## 5. What was not verified

- Node for oclif and citty.
- oclif's compiled, self-contained bundle with an oclif manifest, and `@oclif/plugin-not-found` suggestions (only read from dependency lists).
- Commander's ANSI behavior when piped (not measured).
- Agent auto-detection (`AGENT`, `CLAUDECODE`, `CI`, non-TTY). It is host logic in every option. None of the frameworks does it, and none was tested.
- Long-term maintenance beyond publish dates and version numbers. No issue-tracker or release-cadence review.
- `effect/cli` with a real Schema-backed envelope type. The demo used a hand-written envelope and only checked that `Schema.toJsonSchemaDocument` runs.
- Effect's `@effect/cli` 0.77 on Effect 3, not installed or run.

## 6. Sources

- npm registry metadata: `@oclif/core`, `oclif`, `effect`, `@effect/cli`, `@effect/platform-bun`, `@effect/platform-node`, `commander`, `citty` (fetched 2026-12-09).
- `effect@4.2.1` published files: `dist/cli/Command.d.ts`, `dist/cli/CliError.js` (`ShowHelp`, `UnrecognizedOption`, `UnknownSubcommand`, `suggestions`), `dist/cli/internal/auto-suggest.js` (Levenshtein distance ≤2), `dist/cli/CliOutput.d.ts` (`Presenter`, `layerPresenter`), `dist/JsonSchema.d.ts`, `dist/Schema.d.ts` (`toJsonSchemaDocument`).
- `@oclif/core@5.1.17`: `lib/command.js` (`catch`, exit codes), `lib/errors/errors/cli.js` (`suggestions`), `lib/errors/errors/pretty-print.js`.
- `commander@15.1.0`: `lib/command.js` (`showSuggestionAfterError`, `exitOverride`, `configureOutput`), `lib/suggestSimilar.js`.
- `citty@0.2.2`: `dist/*.mjs` (no suggestion or error hook found).
- Project repos: https://github.com/oclif/core, https://github.com/tj/commander.js, https://github.com/unjs/citty, https://github.com/Effect-TS/effect-smol (Effect 4 source, as cited in the TypeScript CI research).
