# CI logic in TypeScript instead of Bash

Research for [MIT-125](https://linear.app/mitra-mejia/issue/MIT-125) (Model Router, map [MIT-109](https://linear.app/mitra-mejia/issue/MIT-109)). Researched 2026-12-09.

**Proposed ADR:** "No Bash in CI. All CI logic lives in `ci/scripts/*.ts`, run with Bun. Workflow YAML only checks out the repo, enters the Nix CI devShell and calls a script."

**Verdict: accept, with amendments.** Use Bun Shell (`Bun.$`) with `node:util` `parseArgs` and a small in-repo `ci/lib/gha.ts` helper. Adopt no third-party shell library. Effect 4 is allowed for orchestration-heavy scripts such as release, but it is not the default. See [Verdict](#5-verdict).

## 1. Libraries

| | Bun Shell `$` | zx | execa | dax | Effect `effect/process` + `effect/cli` | Dagger TS SDK | `@actions/core` |
|---|---|---|---|---|---|---|---|
| Version checked | Bun 1.4.4 | 8.8.5 | 10.2.1 | 0.50.2 | effect 4.2.1 | 0.21.12 | 3.0.1 |
| Runtime deps | 0 (built into Bun) | 0 (bundled) | 12 | 3 | 0 for `effect`; `@effect/platform-bun` adds 1 | 20 (gRPC, OTel, graphql, execa, …) | 2 |
| Model | Bash-like shell interpreter in Bun (Rust lexer, parser and interpreter) | Spawns a real shell (bash) | Spawns the file directly; no shell by default | Own cross-platform shell (deno_task_shell parser) | Typed `ChildProcess` values run by a `ChildProcessSpawner` service | Containers on a Dagger engine | GitHub workflow-command helpers only, no process API |
| Escaping | Interpolations are single literal arguments | Quotes interpolations | Template args become argv entries | Escapes interpolations | argv arrays; no shell | n/a | n/a |
| Exit codes | Non-zero exit throws `ShellError` (has `exitCode`, `stdout`, `stderr`); `.nothrow()` turns this off | Throws; `nothrow` returns `ProcessOutput` with `exitCode` | Throws; `{reject: false}` returns `exitCode` | Throws; `.noThrow()` | Typed error channel; `handle.exitCode` | Engine errors | n/a |
| Streaming | Prints output by default; `.quiet()` buffers it; `.lines()` streams | `verbose` echoes commands and output | `verbose` option; streams and iterables | Streams | `handle.all` is a `Stream` of bytes | Engine logs | n/a |
| Startup* | **10.6 ms** | 37.0 ms | 26.9 ms | not measured | 84.7 ms (process), 90.4 ms (+cli) | Starts an engine container | n/a |

\*Startup was measured with `hyperfine -N --warmup 3 -r 20` running `bun <script>.ts`. Each script runs `git --version` once. Machine: macOS arm64, Bun 1.4.4 from nixpkgs. A bare `git --version` takes 3.8 ms. The scripts are in this session's scratchpad and were not committed. Every library adds less than 100 ms. Entering a Nix devShell costs seconds, so startup time does not decide the choice.

Sources:

- Bun Shell [docs](https://github.com/oven-sh/bun/blob/main/docs/runtime/shell.mdx) and [`src/js/builtins/shell.ts`](https://github.com/oven-sh/bun/blob/main/src/js/builtins/shell.ts). The docs say Bun Shell "escapes all strings by default, preventing shell injection attacks" and implements builtins (`ls`, `cd`, `rm`, …) "for cross-platform compatibility". They also warn about two cases it does not cover: `bash -c "${userInput}"`, and **argument injection**, where a value such as `--upload-pack=…` is still passed as one argument to the program.
- zx [docs/process-promise.md](https://github.com/google/zx/blob/main/docs/process-promise.md) and [docs/api.md](https://github.com/google/zx/blob/main/docs/api.md).
- execa [docs/bash.md](https://github.com/sindresorhus/execa/blob/main/docs/bash.md) and [docs/debugging.md](https://github.com/sindresorhus/execa/blob/main/docs/debugging.md).
- dax [README](https://github.com/dsherret/dax): "Cross-platform shell tools for Deno and Node.js", published on JSR `@david/dax` and npm `dax`.
- Effect [`ai-docs/src/60_child-process/10_working-with-child-processes.ts`](https://github.com/Effect-TS/effect-smol/blob/main/ai-docs/src/60_child-process/10_working-with-child-processes.ts).
- `@actions/core` [README](https://github.com/actions/toolkit/blob/main/packages/core/README.md).
- Dependency counts come from `registry.npmjs.org/<pkg>/latest`.

Notes:

- **Cross-platform behavior (ubuntu and macOS).** Bun Shell builtins behave the same on both OSes. This avoids GNU vs BSD `sed`/`ls` differences, but only for builtins. Other commands come from `PATH`. In this setup Nix supplies them in the CI devShell, so they are the same on both runners. zx needs a POSIX shell. Effect and execa run no shell, so pipes are built in code (for example `ChildProcess.pipeTo`).
- **Typed arguments.** Bun and Node ship `util.parseArgs`; opencode's [`script/release.ts`](https://github.com/anomalyco/opencode/blob/dev/script/release.ts) uses it with Bun `$`. `effect/cli` gives typed flags, help text and completions. Two gotchas observed while testing 4.2.1:
  - The constructors are PascalCase (`Flag.Boolean`). Older examples using `Flag.boolean` fail at runtime.
  - A `Flag.Boolean` is *required* unless you wrap it with `Flag.optional` or `withDefault`.
- **GitHub log groups and annotations.** No process library emits these; they are plain stdout lines (`::group::`, `::error file=…,line=…::`, `::add-mask::`) or writes to the `$GITHUB_OUTPUT` and `$GITHUB_STEP_SUMMARY` files ([workflow commands](https://github.com/github/docs/blob/main/content/actions/reference/workflows-and-actions/workflow-commands.md)). `@actions/core` wraps them and works outside an action because it only writes stdout and files. It still brings `@actions/exec` and `@actions/http-client` with it. About 40 lines of `ci/lib/gha.ts` cover the same ground with no dependencies.
- **Testability.** All of these can be tested if the logic lives in pure functions and scripts stay thin, which is what commy does (below). Effect is the only one that lets you swap the process spawner itself: provide a fake `ChildProcessSpawner` layer.
- **Dependencies and Scorecard.** Bun Shell adds no dependency. Nix pins Bun through `flake.lock`, and Renovate's nix manager can update it. Dagger is ruled out: it brings a second toolchain (an engine container) that duplicates what the Nix devShell provides, plus 20 runtime deps.

## 2. Real examples (each verified on GitHub)

| Repo | What it shows |
|---|---|
| [CodeForBreakfast/commy](https://github.com/CodeForBreakfast/commy) | **The closest match.** Bun workspaces, Effect, Nix `.#ci` devShell, npm trusted publishing. [`ci.yml`](https://github.com/CodeForBreakfast/commy/blob/main/.github/workflows/ci.yml) is: checkout and `DeterminateSystems/nix-installer-action` (both SHA-pinned), then one `nix develop .#ci --command … bun run check`. Release logic lives in [`scripts/release-detection.ts`](https://github.com/CodeForBreakfast/commy/blob/main/scripts/release-detection.ts) with [`release-detection.test.ts`](https://github.com/CodeForBreakfast/commy/blob/main/scripts/release-detection.test.ts). The scripts use plain `node:fs`, not Effect, even though the project uses Effect. [`release.yml`](https://github.com/CodeForBreakfast/commy/blob/main/.github/workflows/release.yml) notes that npm's trusted publisher is bound to the **workflow filename**, so the publish step must stay in that file. |
| [anomalyco/opencode](https://github.com/anomalyco/opencode) (formerly sst/opencode) | Bun with a `flake.nix`. CI and release logic is in `script/*.ts` using `import { $ } from "bun"` ([`script/release.ts`](https://github.com/anomalyco/opencode/blob/dev/script/release.ts)). [`release.yml`](https://github.com/anomalyco/opencode/blob/dev/.github/workflows/release.yml) separates build jobs (repo code, no secrets, no `id-token`) from sign and publish jobs. The sign and publish jobs check out only `.github/release/` and treat the built artifacts as data. Its Nix check workflow is still inline Bash ([`check-nix.yml`](https://github.com/anomalyco/opencode/blob/dev/.github/workflows/check-nix.yml)). |
| [oven-sh/bun](https://github.com/oven-sh/bun) | Its CI pipeline is generated by TS: [`.buildkite/ci.ts`](https://github.com/oven-sh/bun/blob/main/.buildkite/ci.ts) with helpers in [`scripts/buildkite.ts`](https://github.com/oven-sh/bun/blob/main/scripts/buildkite.ts) (`startGroup`, `getSecret`, `uploadArtifact`). Build and test logic is in [`scripts/build.ts`](https://github.com/oven-sh/bun/blob/main/scripts/build.ts) and `scripts/runner.node.mjs`. |
| [denoland/deno](https://github.com/denoland/deno) | Workflows are *written* in TS and generated to YAML: [`.github/workflows/ci.ts`](https://github.com/denoland/deno/blob/main/.github/workflows/ci.ts) produces `ci.generated.yml`. This is the opposite approach: TS generates the YAML instead of keeping it thin. |
| [vitejs/vite](https://github.com/vitejs/vite) | Release logic is in [`scripts/*.ts`](https://github.com/vitejs/vite/tree/main/scripts) (`detect-release.ts`, `publishCI.ts`). [`publish.yml`](https://github.com/vitejs/vite/blob/main/.github/workflows/publish.yml) runs `node scripts/detect-release.ts … >> "$GITHUB_OUTPUT"` and keeps `permissions`, `environment: Release` and `id-token: write` in YAML. It also runs `zizmor.yml`. |
| [ugreen-nas-control/ugreen-nas-control](https://github.com/ugreen-nas-control/ugreen-nas-control) | `nix develop .#release -c bun scripts/release….ts`. [`scripts/workflows-policy.ts`](https://github.com/ugreen-nas-control/ugreen-nas-control/blob/main/scripts/workflows-policy.ts) is a tested TS lint that enforces workflow rules (top-level `permissions: {}`, untrusted text only through `env:`) on top of actionlint and zizmor. |
| [Hogeyama/nix-agent-sandbox](https://github.com/Hogeyama/nix-agent-sandbox) | `nix develop -c bun scripts/release.ts prepare …`, with tested `scripts/*.ts`. |
| [Effect-TS/effect](https://github.com/Effect-TS/effect) (v4; formerly effect-smol) | Has a [`flake.nix`](https://github.com/Effect-TS/effect/blob/main/flake.nix) devShell, but CI does **not** use it: [`check.yml`](https://github.com/Effect-TS/effect/blob/main/.github/workflows/check.yml) uses a composite `./.github/actions/setup` with `pnpm …`. Its scripts are `.mjs` and `.sh` (`scripts/`), not Effect programs. Inline Bash remains in `run:` blocks (for example the dprint upload in `release.yml`). Effect's own repo is therefore **not** an example of Effect-based CI. |

A related pattern: some repos set `defaults.run.shell: nix develop .#ci -c bash -euo pipefail {0}` once per workflow (for example zeabur-oss/zeabur and superfluid-org/protocol-monorepo). GitHub's [custom `shell`](https://github.com/github/docs/blob/main/content/actions/reference/workflows-and-actions/workflow-syntax.md) template replaces `{0}` with the step's script file.

## 3. Effect fit

Status, from primary sources:

- `effect` 4.0.0 shipped on 2026-10-01; 4.2.1 is `latest` (npm registry).
- In v4 the `unstable/` path segment was dropped. CLI and process APIs are imported from `effect/cli` and `effect/process`.
- Those modules are still documented as `@stability unstable`, as are all packages other than `effect`, including `@effect/platform-bun`. Per the [README](https://github.com/Effect-TS/effect/blob/main/README.md), unstable APIs "may change in minor releases" ([MIGRATION.md](https://github.com/Effect-TS/effect/blob/main/MIGRATION.md)).

**Benefits**

- Typed errors (`Schema.TaggedErrorClass`) instead of "exit 1 somewhere".
- `Effect.retry` with `Schedule` for flaky network steps such as registry propagation checks.
- `Scope` kills child processes on interrupt.
- Structured concurrency for parallel checks.
- `effect/cli` gives help text and typed flags.
- A fake `ChildProcessSpawner` layer makes scripts testable without spawning anything.
- When a CI script calls router-core code that is already Effect, no adapter is needed.

**Costs**

- About 85–90 ms startup (measured above), which is negligible.
- Unstable APIs in `process` and `cli` (minor-release churn) and a steep learning curve for contributors.
- More code per command than `` await $`bun test` ``.
- `effect` is 79 MB unpacked; it costs nothing extra if the workspace already depends on it.
- **Evidence:** even an Effect-heavy project (commy) and Effect's own repo write their CI scripts without Effect.

**Fit:** good for one or two orchestration scripts (release: detect, then verify, then publish, with retries and cleanup). It is overkill for "run these five commands in order".

## 4. Best practices and pitfalls

1. **Keep YAML thin, but keep GitHub-native controls in YAML.** These cannot move to a script:
   - triggers
   - `permissions` (top-level `{}`, per-job grants; `id-token: write` only on the publish job)
   - `concurrency`, `strategy.matrix`, `environment` (deployment protection)
   - `timeout-minutes`, artifacts and caches
   - third-party actions: checkout, the Nix installer, release-please, CodeQL, Scorecard, `actions/attest-build-provenance`, SLSA reusable workflows
2. **Bash is still unavoidable** in three places:
   - Bootstrapping Nix. Use a SHA-pinned installer action, never `curl … | sh`. Scorecard's Pinned-Dependencies parser flags download-then-execute pipes ([`shell_download_validate.go`](https://github.com/ossf/scorecard/blob/main/checks/raw/shell_download_validate.go)).
   - The single `run:` line that enters the shell.
   - Any `shellHook` in the flake.
3. **Fail fast.** Bun `$` throws on non-zero exit by default, which matches `set -e`. Don't reach for `.nothrow()` casually. Call `process.exitCode = 1` and rethrow from `main`. GitHub's default `bash` adds `-eo pipefail` ([workflow syntax](https://github.com/github/docs/blob/main/content/actions/reference/workflows-and-actions/workflow-syntax.md)), but the one-liner barely needs it.
4. **Untrusted input.** Never put `${{ github.event.* }}` inside `run:`. Pass it through `env:` and read `process.env` in the script. This is the mitigation GitHub and Scorecard's Dangerous-Workflow check recommend ([checks.md](https://github.com/ossf/scorecard/blob/main/docs/checks.md#dangerous-workflow)). Bun's argument-injection caveat still applies, so validate refs, tags and versions with a regex or schema before passing them on.
5. **Secrets.**
   - Scope secrets to the step's `env:`.
   - `::add-mask::` any derived secret before printing it.
   - Don't enable zx or execa `verbose` command echoing around secrets. Bun `$` does not echo commands.
   - Prefer OIDC (npm trusted publishing) to stored tokens.
6. **Trusted publishing.** It needs npm CLI ≥ 11.5.1 and Node ≥ 22.14.0 on GitHub-hosted runners, plus `id-token: write` ([npm docs](https://github.com/npm/documentation/blob/main/content/packages-and-modules/securing-your-code/trusted-publishers.mdx)). Put `nodejs` and a recent `npm` in the CI devShell and publish with `npm publish` from the script. The trusted publisher is bound to the workflow file, so renaming the file breaks publishing (commy). I did not verify OIDC support in `bun publish`.
7. **Scorecard implications.**
   - Pinned-Dependencies only parses workflows, Dockerfiles and shell scripts. Installs run from TS are invisible to it. That doesn't gain points; it removes an audit signal. Keep installs to `bun install --frozen-lockfile` (or `npm ci`) and Nix-pinned tools.
   - Token-Permissions and Dangerous-Workflow are judged only from YAML.
   - Add actionlint and [zizmor](https://github.com/zizmorcore/zizmor) to the CI devShell, as Vite and ugreen-nas-control do.
8. **Run locally exactly as CI does.** `nix develop .#ci -c bun ci/scripts/<x>.ts` must work on a laptop. Detect GitHub with `GITHUB_ACTIONS === "true"` only to emit annotations or groups and write `$GITHUB_OUTPUT`; never to change behavior.
9. **Build vs publish split** (opencode). Jobs that run repo code get no secrets and no `id-token`. Publish and sign jobs run a minimal script on the built artifacts.
10. **Bootstrap order.** If `ci/scripts` import third-party packages, `bun install` must run first. Prefer builtins (`bun`, `node:*`) and workspace packages so `check.ts` can do the install itself.

## 5. Verdict

**Accept with amendments:**

1. **Restate the rule.** No logic in workflow `run:` blocks or `*.sh` files; CI logic lives in `ci/scripts/*.ts`. A `run:` step is exactly one command, either `nix develop .#ci -c bun ci/scripts/<name>.ts [args]`, or a script path under `defaults.run.shell: nix develop .#ci -c bash -eo pipefail {0}`. Permitted non-TS exceptions: SHA-pinned third-party actions (checkout, Nix installer and cache, release-please, CodeQL, Scorecard, attest and SLSA), and the flake's own shell code.
2. **GitHub-native controls stay in YAML:** triggers, `permissions` (top-level `{}`), `concurrency`, matrices, `environment`, timeouts, caches and artifacts, attestations, `id-token`.
3. **Untrusted GitHub context reaches scripts only through `env:`.** Scripts validate every external value before passing it as an argument.
4. **Default library: Bun Shell + `util.parseArgs` + `ci/lib/gha.ts`.** No zx, execa, dax or Dagger. Effect 4 (`effect/process`, `effect/cli`) is allowed only for orchestration scripts that need retries, cleanup or concurrency, or that call router-core code. Pin it exactly, because those modules are `@stability unstable`.
5. **Scripts stay thin.** Logic lives in `ci/lib/*` as pure functions covered by `bun test`, and CI runs those tests.
6. **Publish and sign jobs run no repo build code.** They only operate on artifacts from earlier jobs, with `id-token: write` scoped to that job and a protected `environment`.
7. **actionlint and zizmor** run in the CI devShell as a `ci/scripts/lint-workflows.ts` check.

### Sketch

```
ci/
  lib/
    gha.ts        # group(), annotate(), setOutput(), mask(), summary(); no-ops locally
    env.ts        # typed, validated process.env reads (CI_REF, TAG, …)
    run.ts        # wraps Bun.$: logs the command in a group, throws with context
    release.ts    # pure: detect release, compute tags/versions
  scripts/
    check.ts      # bun install --frozen-lockfile, typecheck, lint, test
    build.ts      # build packages, emit artifacts and SBOM
    pack.ts       # npm pack → tarballs + checksums
    publish.ts    # npm publish (OIDC) of verified tarballs only
    lint-workflows.ts  # actionlint + zizmor
  test/
    release.test.ts
    gha.test.ts
```

```yaml
permissions: {}
jobs:
  check:
    runs-on: ${{ matrix.os }}
    strategy: { matrix: { os: [ubuntu-latest, macos-latest] } }
    permissions: { contents: read }
    steps:
      - uses: actions/checkout@<sha> # vX
        with: { persist-credentials: false }
      - uses: DeterminateSystems/nix-installer-action@<sha> # vX
      - run: nix develop .#ci -c bun ci/scripts/check.ts
```
