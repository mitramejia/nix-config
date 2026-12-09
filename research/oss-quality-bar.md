# What does a top-rated open-source repo need?

Linear: MIT-123 (map MIT-109). Researched 2026-12-09 against the primary sources linked inline.

## Question

What does it take for the Model Router repo to be rated top-tier as open source? The repo holds an agent-neutral
**Router core**, an OpenCode **Agent adapter**, npm packages under MIT, and a Home Manager module exported from a
flake. The question covers OpenSSF Scorecard, the OpenSSF Best Practices badge, community files, CI, release
automation, npm provenance, docs, and OpenCode and Nix conventions. Which items are v1 must-haves?

## Short answer

"Top-tier" has two measurable parts: an **OpenSSF Scorecard of about 8/10** and a **Best Practices "passing"
badge**. The rest is the GitHub community profile plus ecosystem conventions. Well-regarded npm repos score 7.9 to
8.4 today: fastify 8.4, sigstore-js 8.1, changesets 7.9. Popular solo-maintained libraries score far lower: zod 5.5,
ky 4.4 ([Scorecard API](https://api.securityscorecards.dev), 2026-11/12 scans).

A solo maintainer can reach about **7.5 to 8** in roughly **2 to 3 days** of setup. Most of the work is cheap
configuration:

- least-privilege workflow tokens
- SHA-pinned actions
- Renovate
- CodeQL
- SECURITY.md
- a branch ruleset
- fast-check property tests, which count as fuzzing
- npm trusted publishing
- the passing badge

Three checks stay structurally low for one person: **Code-Review**, **Contributors**, and the top tiers of
**Branch-Protection**. Accept that; don't fake reviews.

## 1. OpenSSF Scorecard: check by check

Source: [Scorecard checks.md](https://github.com/ossf/scorecard/blob/main/docs/checks.md). Publish results with
[`ossf/scorecard-action`](https://github.com/ossf/scorecard-action) using `publish_results: true`. This needs
`id-token: write` and `security-events: write` on the job, and it enables the README badge.

| Check | Risk | What scores | Solo-realistic? | Plan |
|---|---|---|---|---|
| Dangerous-Workflow | Critical | No `pull_request_target`/`workflow_run` with a PR checkout; no untrusted `${{ github.event.* }}` in `run:` | **Yes, 10** | Never use `pull_request_target`; pass context through `env:` |
| Token-Permissions | High | Top-level `permissions: contents: read` (or `read-all`); writes only at job level | **Yes, 10** | Read-only at the top of every workflow; `id-token: write` only on the publish job |
| Pinned-Dependencies | Medium | Actions pinned by full SHA (or immutable-release tags); no unpinned `curl \| sh`/`npm install` in scripts; lockfile committed | **Yes, 9–10** | SHA-pin actions; Renovate keeps them fresh; `bun.lock`/`package-lock.json` plus `flake.lock` committed; use `npm ci` |
| Dependency-Update-Tool | High | Dependabot or Renovate config present | **Yes, 10** | `renovate.json`. One tool covers npm, Actions *and* Nix flake inputs |
| SAST | Medium | CodeQL (`github/codeql-action`) or SonarCloud on recent merged PRs | **Yes, ~7–10** | CodeQL workflow on push + PR. The score depends on CodeQL running on *merged PRs*, so merge through PRs |
| Security-Policy | Medium | SECURITY.md with email/URL (6), free text (3), "vulnerability"/"disclosure"/day counts (1) | **Yes, 10** | SECURITY.md pointing at GitHub private vulnerability reporting, with response and disclosure timelines in days |
| License | Low | Top-level LICENSE, OSI license | **Yes, 10** | MIT `LICENSE` |
| Binary-Artifacts | High | No compiled binaries or minified JS committed | **Yes, 10** | Keep `dist/` out of git |
| Vulnerabilities | High | No open OSV advisories in deps | **Yes, 10** (ongoing) | Renovate plus `osv-scanner`/`npm audit` in CI |
| Fuzzing | Medium | OSS-Fuzz, ClusterFuzzLite, **or fast-check property tests in TS** | **Yes, 10** | Property tests on the router's scoring/selection functions; they also catch real bugs |
| CI-Tests | Low | CI checks on recent PR commits (name contains "test", "github-actions", …) | **Yes** | One required CI workflow |
| CII-Best-Practices | Low | Passing 5, silver 7, gold 10, in-progress 2 | **Passing = 5** | See §2 |
| Branch-Protection | High | Tiered: T1 no force-push/delete (3); T2 ≥1 required reviewer, PR required, … (6); T3 ≥1 required status check (8); T4 2 reviewers + CODEOWNERS (9); T5 dismiss stale + enforce admins (10). A tier must be fully met before the next counts | **3 honestly**; 8 only with a required-review rule the owner bypasses | Ruleset on `main`: block force-push and deletion, require PR + status check. Required approval with owner bypass is a judgment call: it scores but adds no real review |
| Signed-Releases | High | Signature files (`.sig`, `.sigstore.json`, `.asc`, …) on each of the last releases' **GitHub release assets** (8); `*.intoto.jsonl` SLSA provenance (10) | **Later** | npm provenance does **not** count; the check reads GitHub release assets. To score it, attach the `npm pack` tarball plus its Sigstore bundle or SLSA `.intoto.jsonl` to each GitHub release. Until there are releases it is `-1` (ignored) |
| Packaging | Medium | Publishing workflow detected | Usually `-1` (not detected) even for fastify and zod | Nothing to do beyond a publish workflow |
| SBOM | Medium | SBOM in repo (5) / as release asset (10) | Later | `npm sbom --sbom-format cyclonedx` attached to releases |
| Code-Review | High | Approved or implicitly reviewed changes in the last ~30 commits; bot or AI reviews don't count | **No** (0 for solo) | Accept. Recruit a co-maintainer later |
| Contributors | Low | ≥3 orgs with ≥5 commits each in the last 30 | **No** | Accept |
| Maintained | High | ≥1 commit/week for 90 days; repo must be >90 days old | Automatic after 90 days | Renovate PRs keep this up |
| Webhooks | Critical | Webhooks have secrets | Yes (none configured) | — |

**Realistic solo target:** about 7.5 with honest branch protection, about 8 if the owner-bypass review rule is used.
That matches sigstore-js and changesets.

## 2. OpenSSF Best Practices badge: passing level

Source: [criteria](https://www.bestpractices.dev/criteria/0)
([repo copy](https://github.com/coreinfrastructure/best-practices-badge/blob/main/docs/criteria.md)). It is
self-certified at bestpractices.dev. About 2 hours of form-filling once the repo items below exist. The MUST items
that apply here:

- **Basics:** the site describes what the software does, how to get it, how to give feedback and how to contribute
  (`description_good`, `interact`, `contribution`). FLOSS license in a standard location. Basic docs and
  **reference docs for the external interface** (`documentation_interface`): the config schema and public API.
- **Change control:** public git repo with interim commits; a unique version per release (SemVer suggested, git tags
  suggested). **Release notes for each release** (`release_notes`) that list fixed CVEs.
- **Reporting:** issue tracker; acknowledge most bug reports within 2–12 months. A **published vulnerability-report
  process** with a private channel; first response within **14 days**.
- **Quality:** working automated build. An automated FLOSS test suite with documented invocation. **A written policy
  that new functionality gets tests, with evidence** (`test_policy`, `tests_are_added`). A linter or strict compiler
  mode with warnings addressed (`warnings`).
- **Security:** a primary developer who knows secure design and common errors (self-attested). Delivery over HTTPS.
  No unpatched medium+ vulnerabilities older than 60 days. **No leaked credentials** in the repo.
- **Analysis:** at least one **static analysis tool on every major release** (`static_analysis`); CodeQL covers it.
  Dynamic analysis is only SUGGESTED.

Everything in §6 v1 satisfies passing. Silver and gold need things like two-person review and a bus factor ≥2. Skip
those.

## 3. Community files (GitHub community profile)

Source: [About community profiles](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/about-community-profiles-for-public-repositories).
The checklist looks for README, CODE_OF_CONDUCT, LICENSE, CONTRIBUTING, SECURITY, and issue and PR templates. Issue
templates only count when they live in `.github/ISSUE_TEMPLATE/`. Each needs `name` + `about` frontmatter (`.md`) or
`name` + `description` (`.yml` issue forms).

- **README:** one-sentence pitch; badges (CI, npm version, Scorecard, Best Practices); a 60-second quick start for
  OpenCode via npm *and* via the Home Manager flake; how it works (Router core → Agent adapter → Backends, using
  GLOSSARY terms); a configuration reference or link; compatibility (OpenCode version range, Bun/Node, Nix systems);
  limitations; contributing and security links; license.
- **CONTRIBUTING.md:** dev setup (`nix develop` or `bun install`), how to run tests, lint and typecheck, commit
  convention (Conventional Commits, which drive the changelog), the **"new features need tests" policy** (badge
  requirement), and the PR process.
- **CODE_OF_CONDUCT.md:** Contributor Covenant, with a contact.
- **SECURITY.md:** supported versions; report via GitHub private vulnerability reporting (turn it on in repo
  settings); acknowledgment within 14 days; coordinated disclosure within 90 days.
- **Templates:** `bug_report.yml` (asks for OpenCode, adapter and backend versions plus a redacted config),
  `feature_request.yml`, `config.yml` that points questions to Discussions, and `pull_request_template.md`.
- **CHANGELOG.md:** generated by the release tool.
- Optional: CODEOWNERS (needed only for Branch-Protection tier 4), FUNDING.yml, `.editorconfig`.

Comparable repos: zod ships CODE_OF_CONDUCT, CONTRIBUTING and SECURITY. Among OpenCode plugins,
`numman-ali/opencode-openai-codex-auth` ships CONTRIBUTING, SECURITY, CHANGELOG, AGENTS.md and issue templates, while
`Tarquinen/opencode-dynamic-context-pruning` (≈4.6k★) ships only CONTRIBUTING and issue templates. Having all six
files already puts this repo above most OpenCode plugins.

## 4. CI

| Job | Runs on | Notes |
|---|---|---|
| `lint` | ubuntu | ESLint (typescript-eslint strict) or Biome, plus Prettier/Biome format check. Badge `warnings` |
| `typecheck` | ubuntu | `tsc --noEmit`, `strict: true` |
| `test` | **ubuntu + macos** × **Bun** (+ Node LTS for the core) | OpenCode runs plugins on Bun; the agent-neutral core should also pass on Node, since other adapters may run there |
| `package` | ubuntu | Build, `npm pack`, install the **tarball** into a fixture project, and load the plugin. The OpenCode docs say to "test the installed package, not only a workspace-linked copy" ([plugins overview](https://opencode.ai/docs/build/plugins)). Also run `publint` and `@arethetypeswrong/cli` on the core |
| `nix` | **ubuntu-latest (x86_64-linux), macos-latest (aarch64-darwin)** | `nix flake check`, which builds `checks.<system>`, including a Home Manager eval test of the module. catppuccin/nix runs flake checks on macOS, x86_64-linux and aarch64-linux runners ([ci.yml](https://github.com/catppuccin/nix/blob/main/.github/workflows/ci.yml)) |
| `codeql` | ubuntu | `javascript-typescript`, on push to main + PRs + weekly |
| `scorecard` | ubuntu | Weekly + on push to main, `publish_results: true` |

Every workflow: top-level `permissions: contents: read`, SHA-pinned actions, no `pull_request_target`. Make
`ci-gate`, an aggregate job like catppuccin's "Release Gate", the one required status check.

## 5. Release automation and npm

**npm trusted publishing (OIDC)** ([npm docs](https://docs.npmjs.com/trusted-publishers)):

- Configure it per package on npmjs.com: owner, repo, **workflow filename**, and an optional GitHub environment.
  Needs npm CLI ≥ 11.5.1 and Node ≥ 22.14, on GitHub-hosted runners. The job needs `id-token: write`.
- **Provenance attestations are generated automatically** for public packages published from public repos. No
  `--provenance` flag needed.
- `package.json` `repository.url` must exactly match the GitHub repo.
- A new trusted-publisher config must complete its first publish within 2 days or it expires.
- Configuration lives on the package's settings page, so the first version of each package name probably has to be
  published another way (inference, not stated in the docs).
- Then set publishing access to **"Require two-factor authentication and disallow tokens"** and revoke old tokens.
- Strongest option: **staged publishing**. The trusted publisher may only `npm stage publish`, and the maintainer
  approves each version with 2FA on npmjs.com. zod's
  [release.yml](https://github.com/colinhacks/zod/blob/main/.github/workflows/release.yml) uses dispatch-only
  releases + a GitHub environment approval + staged publishing. Its comments cite a 2026-09 compromise where a stolen
  push credential cut tags and published 18 packages.

**Changesets vs release-please.** Both handle a two-package repo (core + adapter) with SemVer, changelogs and GitHub
releases.

- [release-please](https://github.com/googleapis/release-please) derives versions and CHANGELOG from **Conventional
  Commits** (already this author's habit) through a Release PR. Manifest mode covers monorepos.
- [changesets](https://github.com/changesets/changesets) needs a hand-written changeset file per change. Its action
  supports trusted publishing (`id-token: write`) and recommends the individual sub-actions to tighten publish
  permissions ([changesets/action](https://github.com/changesets/action)).

**Recommendation:** release-please in manifest mode. Merging the Release PR tags and creates the GitHub release; a
separate `publish.yml` triggered by that release runs `npm publish` via OIDC inside a protected `npm` environment.
Start at 0.x, and declare 1.0 once the config schema and the adapter contract are stable.

**OpenCode packaging conventions** ([plugins overview](https://opencode.ai/docs/build/plugins)):

- A plugin is one npm package whose `exports` map parts: `.` or `./server`, `./tui`, `./gui-experimental`, `./rpc`.
- The SDK comes from the single `@opencode/plugin` dependency.
- Users load the plugin by package name or `name@version` in `opencode.json(c)` `plugins`, with options via
  `{ package, options }`.
- "Use versions compatible with the OpenCode release you target … Publish a compatible plugin update when you adopt
  a newer API contract."

So:

- The adapter declares a tested `@opencode/plugin` range and states the supported OpenCode versions in its README.
- Keywords include `opencode` and `opencode-plugin`. The DCP plugin does this.
- Ship a JSON Schema for the options. DCP ships `dcp.schema.json`.
- The core ships compiled ESM + `.d.ts` so it works on both Node and Bun. The adapter may follow OpenCode's
  TS-source example, but building it the same way is simpler.
- After 1.0, list the plugin in [awesome-opencode](https://github.com/awesome-opencode/awesome-opencode).

## 6. Nix flake and Home Manager conventions

- **Output name: `homeModules`, not `homeManagerModules`.** Home Manager's own flake-parts module defines
  `flake.homeModules` as `lazyAttrsOf deferredModule`, stamping `_class = "homeManager"` and `_file`
  ([flake-module.nix](https://github.com/nix-community/home-manager/blob/master/flake-module.nix)). catppuccin/nix
  renamed `homeManagerModules` → `homeModules` and kept a `lib.warn` alias
  ([flake.nix](https://github.com/catppuccin/nix/blob/main/flake.nix)). Export `homeModules.default` and
  `homeModules.<project>`. This corrects the working assumption on MIT-109.
- **flake-parts: optional.** One module + packages + checks is easy in a plain flake, as catppuccin and home-manager
  do. Use flake-parts only if you want `home-manager.flakeModules.home-manager` to type-check the `homeModules`
  output.
- **Systems:** `packages`/`homeModules` for `x86_64-linux`, `aarch64-linux` and `aarch64-darwin`. Test in CI on
  x86_64-linux and aarch64-darwin. Home Manager itself uses those two for CI (`forCI`).
- **Module style:** camelCase options, `enable = lib.mkEnableOption`, `package = lib.mkPackageOption`, and a
  freeform `settings` rendered with `pkgs.formats.json` (nixpkgs RFC 42 style). Use `backends` as
  `attrsOf (submodule …)`, `adapters.opencode.enable`, and `meta.maintainers`. Validate with `assertions`.
- **checks.<system>:**
  1. A **Home Manager eval/build test**: `home-manager.lib.homeManagerConfiguration` with the module enabled, then
     assert on the generated `opencode.json` and plugin path. catppuccin's `dev/flake.nix` builds a test
     `homeConfiguration` per system ([dev/flake.nix](https://github.com/catppuccin/nix/blob/main/dev/flake.nix)).
  2. The npm package built with Nix (`buildNpmPackage` or similar), so the module's default `package` is
     reproducible.
  3. A formatter check (`nixfmt`/treefmt). `formatter.<system>` lets users run `nix fmt`.
  4. Later, Linux only: a `pkgs.testers.runNixOSTest` with Home Manager that boots a VM and starts the router.
     Home Manager's own integration tests are Linux-only.
- Provide `devShells.default` with Bun, Node, TypeScript and nixfmt, and commit `flake.lock`; Renovate updates it.

## 7. Docs site?

**Not for v1.** The badge needs basic docs plus an external-interface reference; README + `docs/*.md` + a JSON Schema
+ TSDoc on the core's public types covers that. A site (Astro/Starlight, plus Home Manager option docs generated from
the module, as catppuccin and nixvim do) pays off once there are several adapters or many Backend types.

## Prioritized checklist

Effort assumes one maintainer familiar with the stack. S ≤ 1 h, M ≈ 2–4 h, L ≈ 1 day.

### v1 must-haves (≈ 2.5–3 days total)

1. **S** MIT `LICENSE`; `package.json` `license`, `repository.url` (exact), `bugs`, `homepage`, `keywords`.
2. **M** README with the structure in §3, plus a config reference and compatibility matrix.
3. **S** CONTRIBUTING (including the test policy), CODE_OF_CONDUCT, SECURITY.md (private vulnerability reporting
   turned on, 14-day acknowledgment, 90-day disclosure).
4. **S** Issue forms + `config.yml` + PR template.
5. **M** CI workflow: lint, typecheck, test on ubuntu + macOS (Bun; Node for the core), package smoke test from the
   `npm pack` tarball. One aggregate required check.
6. **M** Nix: `homeModules.default`, `packages`, `formatter`, `devShells`; `checks` with the Home Manager eval test;
   `nix flake check` in CI on x86_64-linux + aarch64-darwin.
7. **S** Workflow hardening: top-level read-only `permissions`, SHA-pinned actions, no `pull_request_target`.
8. **S** Renovate (npm + github-actions + nix), with automerge for pins and digests.
9. **S** CodeQL workflow.
10. **S** fast-check property tests on routing decisions. They count for the Fuzzing check and are worth having
    anyway.
11. **M** release-please (manifest, two packages) + `publish.yml` with npm trusted publishing (auto provenance) in a
    protected `npm` environment. Then set npm to "disallow tokens".
12. **S** Ruleset on `main`: block force-push and deletion, require a PR + the CI status check; tag protection for
    `v*`.
13. **S** Scorecard action with `publish_results: true` + README badge.
14. **M** Best Practices badge at passing, filled in at bestpractices.dev, + README badge.

### Later

- **M** Signed GitHub release assets: attach the `npm pack` tarball + Sigstore bundle or SLSA `.intoto.jsonl`
  (Signed-Releases 8→10) and a CycloneDX SBOM (`npm sbom`). Adds about 1 point.
- **S** npm **staged publishing** (trusted publisher limited to `npm stage publish`, with a 2FA approval per
  version), as zod does.
- **L** Docs site (Starlight) + generated Home Manager option reference.
- **L** NixOS VM test with Home Manager (Linux) that runs the router end to end.
- **S** CODEOWNERS + a second maintainer. This is the only real path to Code-Review, Contributors and
  Branch-Protection above tier 1–3, and to Best Practices silver.
- **S** Listing in awesome-opencode; `opencode-plugin` topic on GitHub.
- **S** `osv-scanner` in CI (the Vulnerabilities check works without it, but it catches regressions on PRs).

## Comparable repos examined

| Repo | Why | Notable |
|---|---|---|
| [Tarquinen/opencode-dynamic-context-pruning](https://github.com/Tarquinen/opencode-dynamic-context-pruning) | Top TS OpenCode plugin (~4.6k★) | Publishes with `--provenance` via OIDC on push to master; PR checks: format, typecheck, build, test, `npm audit`; `verify-package` script; JSON Schema for options. No SECURITY, CoC or CHANGELOG; actions not SHA-pinned |
| [numman-ali/opencode-openai-codex-auth](https://github.com/numman-ali/opencode-openai-codex-auth) | OpenCode plugin | CONTRIBUTING, SECURITY, CHANGELOG, AGENTS.md, issue templates; CI on a Node 20/22 matrix |
| [colinhacks/zod](https://github.com/colinhacks/zod) | Top TS npm lib | Scorecard 5.5 (Code-Review 0, Token-Permissions 0) even with dispatch-only staged publishing. Shows that popularity ≠ Scorecard score |
| [catppuccin/nix](https://github.com/catppuccin/nix) | Flake exporting Home Manager, NixOS and darwin modules | `homeModules` rename, dev flake with per-system Home Manager/NixOS/darwin eval checks, CI matrix on macOS + Linux x86/arm, SHA-pinned actions, Renovate, release gate |
| [nix-community/home-manager](https://github.com/nix-community/home-manager) | The convention owner | `flake-module.nix` defines `homeModules`; CI on aarch64-darwin + x86_64-linux; integration tests Linux-only |
| fastify (8.4), sigstore-js (8.1), changesets (7.9) | Scorecard benchmarks | What "top-tier" looks like numerically |
