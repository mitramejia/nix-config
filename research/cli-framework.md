# CLI framework for the agent-friendly CLI

Research for [MIT-128](https://linear.app/mitra-mejia/issue/MIT-128) (Model Router, map [MIT-109](https://linear.app/mitra-mejia/issue/MIT-109)). Researched 2026-12-09.

**Question:** which framework should `packages/cli` use to meet the agent-friendly contract in [Backend seam](https://linear.app/mitra-mejia/issue/MIT-112) with the least machinery: oclif, `effect/cli` (Effect 4), or a small parser (citty or commander)?

**Verdict: use `effect/cli` from the exact-pinned Effect 4.2.1.** Effect's CLI is the only option where the framework itself gives structured suggestions, a presenter that keeps stdout clean, and no ANSI on a pipe. It adds no dependency beyond the Effect that the core already needs. The main risk is that every `effect/cli` declaration is marked `@stability unstable`. See [Verdict](#4-verdict).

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

Not recommended: oclif (no flag suggestions in core, JSON error dump needs an override, and bundling needs a manifest). citty (no error hook, colored output on a pipe, unknown flags ignored).

## 5. What was not verified

- Node for oclif and citty.
- oclif's compiled, self-contained bundle with an oclif manifest, and `@oclif/plugin-not-found` suggestions (only read from dependency lists).
- Commander's ANSI behavior when piped (not measured).
- Agent auto-detection. The env-var survey, the TTY behavior, and a Bun run of the decided rule are in [section 7](#7-agent-auto-detection). Only `effect/cli` was run for it. Nothing was run for citty, commander or oclif.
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

## 7. Agent auto-detection

Question: how should `modelmatch` detect that an AI agent or CI is driving it, and default to the JSON envelope with no color or spinners? This section tests the decided rule. It does not reopen it.

**Decided rule:** `AGENT`, `CLAUDECODE` or `CI` is set, or stdout is not a TTY, then default to JSON. `--json` forces JSON. `--output text` (or `--no-json`) forces human output. `NO_COLOR` strips color.

### 7.1 Recommendation

1. **Keep the rule.** Check it in this order: `--output` > `--json` / `--no-json` > env markers > stdout TTY. Put it in one pure function in the host, and call it from both the handler and the presenter.
2. **Add `AI_AGENT` to the env markers.** It is the only variable that both Claude Code and OpenCode set live (section 7.2), and it is the closest thing to a standard (section 7.3). This is an addition to the decided rule, not a change to it.
3. **Define "set" as non-empty and not `0`, `false`, `no` or `off`.** This stops `CI=0` from switching the output format. The decided text leaves this open.
4. **Do not drive the default from a flag default or a `Config`.** The TTY check is not a config source, and the presenter needs the format before parsing finishes. Compute the default in `resolveMode`. A separate `MODELMATCH_OUTPUT` override can use `Flag.withFallbackConfig` (verified, section 7.5), but it is optional and not part of the decided rule.
5. **Put the rule in `--help` and in `schema --json`.** Help must match the chosen format. In JSON mode it is the envelope's `data.usage` string (verified, 7.5). `schema --json` should carry the same rule as data so agents can read it without parsing help. This is a recommendation and was not implemented.

```ts
// From the proof: src/modelmatch.ts (scratch, not committed)
export const detectDefault = ({ env, stdoutIsTTY }: Detect): Mode =>
  isSet(env.AGENT) || isSet(env.CLAUDECODE) || isSet(env.CI) || !stdoutIsTTY ? "json" : "text"

export const resolveMode = (flags: Flags, detect: Detect): Mode => {
  if (Option.isSome(flags.output)) return flags.output.value
  if (Option.isSome(flags.json)) return flags.json.value ? "json" : "text"
  return detectDefault(detect)
}
```

### 7.2 Which variables agents set

Verified means I read it at runtime. Source means I read the package or repo code that sets it, but did not run the agent. Third-party means only a secondary post or library claims it.

| Agent (version checked) | Variables | Status | How |
|---|---|---|---|
| Claude Code 2.1.334 (local `claude`) | `CLAUDECODE=1`, `AI_AGENT=claude-code_2-1-334_agent`, `CLAUDE_CODE_ENTRYPOINT=sdk-cli`. `AGENT` is unset. Bash tool stdin and stdout are not TTYs. | **Verified** | Ran `claude -p --model haiku` with the Bash tool and an env dump (names and non-secret values only). Vendor docs: `CLAUDECODE` is "set to `1` in subprocesses Claude Code spawns (Bash and PowerShell tools …)" (https://code.claude.com/docs/en/env-vars). |
| OpenCode 2.4.4 (local Nix build) | `AGENT=1`, `OPENCODE=1`, `OPENCODE_TERMINAL=1` (PTY), `AI_AGENT=opencode`, `OPENCODE_SESSION_ID`. Shell stdout is not a TTY. | **Verified** in this session's shell. Source: npm `opencode-ai` 1.19.6 sets `process.env.AGENT="1"`, `process.env.OPENCODE="1"`, `OPENCODE_PID` at CLI startup, and sets `OPENCODE_TERMINAL=1` in its PTY spawn. | Live `env` in the shell tool. `OPENCODE_PID` did not appear live, so it may be version-specific. |
| Codex CLI 0.175.0 | `CODEX_SANDBOX=seatbelt`, `CODEX_SANDBOX_NETWORK_DISABLED=1` (inside the macOS sandbox). Codex does not set `AI_AGENT`. | **Verified** via `codex sandbox env` (no account needed). The agent's own shell tool was **not** run. | Third-party only: `CODEX_THREAD_ID` (`@vercel/detect-agent`, `std-env`). |
| Gemini CLI 0.73.0 | `GEMINI_CLI=1` on `run_shell_command`. | **Source + docs.** The bundle sets constant `GEMINI_CLI_IDENTIFICATION_ENV_VAR = "1"`. Its `docs/tools/shell.md` says it sets `GEMINI_CLI=1` in the subprocess environment. Not run (not installed, needs auth). | `@google/gemini-cli` npm tarball. |
| Goose (block/goose, `1e8021b`, 2026-12-09) | `AGENT=goose`, `GOOSE_TERMINAL=1`, `AGENT_SESSION_ID=<id>`. | **Source.** `crates/goose/src/agents/platform_extensions/developer/shell.rs:706` and `apply_session_environment` apply these to shell commands. Not run. | Clone, depth 1. |
| Cursor | `CURSOR_AGENT` | **Vendor doc only.** It says `CURSOR_AGENT` is set in the agent terminal. The page now describes a different product ("Grok Build"), so the claim may be stale. Not run. | https://cursor.com/docs/agent/terminal (fetched 2026-12-09). |
| GitHub Copilot CLI 1.0.124 | `COPILOT_CLI` appears in the binary. | **Partial.** I did not confirm that it is set on shell subprocesses. Third-party: `COPILOT_AGENT`, `COPILOT_CLI`. | `@github/copilot-darwin-arm64` binary grep. |
| Aider 0.86.2 | None found. | **Source grep:** no code sets an agent variable. Third-party: it passes the environment through unchanged. Not run. | `aider-chat` wheel from PyPI. |
| Amp `@ampcode/cli` | None found. | **Not verifiable.** No `AMP_` strings in the published `amp.exe`. Amp's docs name only user-set variables. Third-party: `AMP_CURRENT_THREAD_ID`. | npm tarball and docs. |
| Cline, Devin, Replit, Junie, Kiro, Augment | Listed by third parties only (`CLINE_ACTIVE`, `/opt/.devin`, `REPL_ID`, `JUNIE_DATA`, `TERM_PROGRAM=kiro`, `AUGMENT_AGENT`). | **Third-party only.** Not verified. | `std-env`, `@vercel/detect-agent`, the `mattpocock/cookout` issue #110 comment. |

### 7.3 Standards

- **`AI_AGENT` is the emerging standard, but it is not ratified.** `@vercel/detect-agent` 1.2.7 promotes it (README, "The AI_AGENT Standard"). The `agentsmd/agents.md` issue #136 proposes it. That issue is open (created 2026-01-08, updated 2026-11-20) (https://github.com/agentsmd/agents.md/issues/136). I read `std-env` 4.3.0 and `@vercel/detect-agent` 1.2.7 and both honor `AI_AGENT` first.
- **`AGENT` is a de facto convention, not a standard.** OpenCode sets `AGENT=1` and Goose sets `AGENT=goose`. `std-env` does **not** read `AGENT`. It reads `AI_AGENT` and per-vendor names. The `jehiah/agentdetection` table calls `AGENT` a "Standard" (third-party claim, not checked).
- **`CI`** is the long-standing convention. `is-ci` 4.1.0 is a wrapper around `ci-info`, which reads `CI` plus many vendor variables. I did not check the vendor list.

### 7.4 TTY detection under Bun and Node

Verified with a probe that prints `process.stdout.isTTY` and `process.stdin.isTTY`:

| Runtime | Piped or redirected | Under a pty (`script -q /dev/null`) |
|---|---|---|
| Node 24.22.3 | `undefined` | `true` |
| Bun 1.4.4 | `undefined` | `true` |

- Agent tool shells are non-TTY: Claude Code's Bash tool and OpenCode's shell tool both showed `stdout_tty=n` (verified).
- **PTY-allocating agents look human.** Only env markers catch them. OpenCode's PTY (`opencode-pty` daemon) sets `OPENCODE_TERMINAL=1` (source). Its daemon process has no `AGENT` or `OPENCODE` (verified by `ps eww`). The env of a PTY child was **not** verified.
- Node 22 was **not** tested. Bun was run as `bun <file>.ts`, not as a compiled binary.

### 7.5 Proof: `effect/cli` 4.2.1 under Bun 1.4.4

Scratch project, outside the repo: `/private/tmp/claude-501/-Users-mitramejia-nix-config/5572da82-e1a1-4643-b490-82739a62a7db/scratchpad/agent-detect-proof/`. Files: `src/modelmatch.ts` (the CLI), `src/fallback-check.ts` (env default check), `run-modes.sh` (runs every case under `env -i`, so no inherited agent variable leaks in), `run-modes.out` (captured output). Run with `bash run-modes.sh`. Nothing was committed.

The four required modes (`stdout`, then exit code):

| # | Mode | Result |
|---|---|---|
| 1 | TTY (pty), no agent env | `doctor: ok (proof, no backends checked)`, exit 0 (human text) |
| 2 | piped, no agent env | `{"schemaVersion":1,"ok":true,"command":"doctor","data":{"backends":[]}}`, exit 0 (JSON) |
| 3 | piped, `AGENT=1` | same JSON, exit 0 |
| 4 | piped, `AGENT=1` + `--output text` | `doctor: ok (proof, no backends checked)`, exit 0 (human text) |

Other cases, all verified:

- **False positive:** pty, `CI=true` → JSON on a TTY (case 5). The rule works as decided, but a human with `CI` set gets JSON.
- **Usage error:** piped, `AGENT=1`, `doctor --jsn` → envelope on stdout, `"tag":"UnrecognizedOption"`, `"suggestions":["--json"]`, exit 2 (case 7). Pty, no env, same flag → text on stderr, exit 2 (case 8).
- **No subcommand:** piped, no env → JSON help envelope with `"ok":false`, `"error":{"code":"usage",…}`, exit 2 (case 12).
- **Flags win:** pty + `--no-json` → text (case 10). Piped + `--json` → JSON (case 11).
- **Color:** the JSON envelope has zero ANSI bytes, even on a pty with `AGENT=1` (case 9). The control run (pty, text, no `NO_COLOR`) has 11 ANSI lines, and `NO_COLOR=1` removes all of them.
- **Env default with a fallback:** `Flag.Literals("output", …).pipe(Flag.withFallbackConfig(Config.Literals(…, "MODELMATCH_OUTPUT")), Flag.optional)`. Unset → `none`. `MODELMATCH_OUTPUT=json` → `json`. Plus `--output text` → `text` (flag wins). `MODELMATCH_OUTPUT=bogus` → usage error, exit 2. The order matters: `optional` before `withFallbackConfig` never reads the config (verified and documented in `Flag.d.ts`).

Framework behaviors the host has to handle. Each one was reproduced:

1. **`renderErrors: false` hides parse errors.** An unknown flag then arrives as an implicit `Help` with exit 0, and the error details are lost. Keep the default `renderErrors` and let the presenter print `InvalidInvocation`. This was the first bug in the proof.
2. **`runWith` resolves usage errors as success.** A parse error arrives as a `ShowHelp` that carries `errors`, and the framework treats every `ShowHelp` as success. The host cannot read the exit code from the failure. The presenter sees `InvalidInvocation` (and `Help` with `reason: "Implicit"` for a missing subcommand), so the presenter records the exit code 2.
3. **A no-op root handler exits 0 silently** for a bare `modelmatch`. The proof fails the root with an implicit `ShowHelp` instead, which prints help and exits 2.
4. **Stream split is the host's job.** The proof's text presenter writes help and version to stdout and usage errors to stderr. I did not measure which stream `CliOutput.defaultPresenter` uses for errors, so the host should not rely on it.

### 7.6 Risks

- **False positives.** A human with `CI` (or `AGENT`) exported in their shell gets JSON on a terminal. Mitigation: `--output text`, and document that the variables are in effect. Expected, not measured.
- **False negatives.** A PTY-driven agent with no markers gets human output. Mitigation: `AI_AGENT`, and tell agents in `AGENTS.md` to pass `--json`.
- **Output varies by environment.** The same command can print JSON in CI and text on a laptop. A human piping to `less` gets JSON. Mitigation: help and `schema --json` state the rule (7.1). Tests must set the environment explicitly (`env -i`), as `run-modes.sh` does.
- **Generic names collide.** `AGENT` is not namespaced, so an unrelated tool could set it. Prefer `AI_AGENT`, which carries the agent's name.
- **Duplicated parsing drifts.** `prescan` reimplements flag parsing to choose the format before the framework parses. Cases tested: `--json`, `--no-json`, `--output text|json`, `--output=…`. Not tested: `--`, a flag value that looks like `--json`, `--json=false`. A two-pass parse would remove the duplication, but it costs more code.
- **Framework stability.** Every `effect/cli` declaration is `@stability unstable` (section 1). The proof uses `Command.runWith`, `CliOutput.layerPresenter`, `CliOutput.defaultFormatter`, `Flag.*`, `CliError.isCliError`. Pin `effect@4.2.1` exactly.

### 7.7 What was not verified

- A live agent run for Gemini, Goose, Cursor, Copilot, Aider, Amp, or Codex's own shell tool. Each has a source or vendor-doc claim only (7.2).
- PTY children of OpenCode, and whether they carry `AGENT`.
- Node 22 (only Node 24.22.3 was run) and a compiled Bun binary.
- `schema --json` and the rule in `--help`. The proof prints help in both formats but does not document the rule in help or in `schema`. That is a recommendation.
- Real frequency of human false positives with `CI` set.
