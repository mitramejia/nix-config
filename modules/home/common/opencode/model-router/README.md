# Model router

An OpenCode server plugin that adds `claude-agent/auto` (Model Router). A session
on the alias is pinned, on its first real prompt, to a real model chosen by a
local D3 classifier. Claude Agent is currently the only routed provider. The
code stays provider-neutral: every owned provider gets its own `auto` alias,
and a session can fail over between providers, so adding one (for example an
open-model server over the OpenAI-compatible protocol) is a table entry, not a
rewrite (see [Adding a provider](#adding-a-provider)). With one provider,
failover and divert have no target and do nothing.

## Architecture

Dependencies point one way: domain → services → adapters → plugin.

- `domain/` is pure (no OpenCode, Effect or I/O): the owned providers
  (`provider.ts`), their catalog rules and candidate eligibility
  (`catalog.ts`), effort choice (`effort.ts`), failure classification
  (`failure.ts`), login recovery (`recovery.ts`) and the routing policy
  (`policy.ts`).
- `services/` are Effect 4 services (supplied by OpenCode at runtime):
  `Classifier` (over the loopback D3 protocol in `D3.ts`), `ProviderHealth`,
  `SessionPins` (a bounded LRU of `RouteDecision`s), `Router` (decides routes and
  failovers from the policy), `DecisionLog` (one line per decided session, see
  [Decision log](#decision-log)) and `Host` (the OpenCode capabilities the router
  needs). `makeRouterLayer` provides all of them except `Host`.
- `adapters/` bind to OpenCode: `HostLive.ts` implements `Host`, `aliases.ts`
  injects the aliases, `session.ts` holds the prompt, retry and recovery handlers.
  The alias transform also appends the version an ID carries to a display
  name that has no number (`claude-fable-5-2[1m]` "Fable" → "Fable 5.2").
- `plugin.ts` builds one `ManagedRuntime`, registers the hooks and disposes the
  runtime on teardown. A failing hook is logged and leaves OpenCode's behaviour
  unchanged. `../plugins/model-router.ts` re-exports it, because OpenCode only
  discovers plugins there.
- `notice.ts` is dependency-free and shared with the TUI plugin in
  `../model-router-tui/`. `config.ts` holds local defaults and protocol bounds,
  including where the classifier's bearer key is read from at runtime; no
  credentials belong there.
- `classifier.json` is the one setting for the classifier's name (`classifier`).
  The default is `vllm-sr/d3.1-nano` (MIT-182): on a provisional, model-labelled
  run it beat d3-lite on every difficulty measure (MIT-178). `vllm-sr/d3-lite`
  stays selectable here as the way back.
  `config.ts` and `acceptance.mjs` read it here, and the classifier service reads
  it through its Nix module, which also selects the matching reviewed snapshot.
  A reply naming any other model is rejected and the session falls back to Sonnet,
  so change the name only together with its snapshot.
- `files.nix` lists the runtime sources (every `.ts` file except tests, and
  `classifier.json`) that Home Manager installs and the release runner symlinks; `acceptance.mjs`
  derives the same list from this directory and checks they match. So every
  `.ts` file here not ending in `.test.ts` is deployed as runtime code: name
  test helpers `*.test.ts` or keep them outside this directory.

## Policies

`defaultPolicy` in `domain/policy.ts` holds the tunables.

**Routing scope: own provider.** On a session's first real prompt (non-empty,
no earlier `user` message), when its effective model (stored model, else its
agent's model, else the configured default) is an owned alias, the classifier
picks among the alias's own provider's candidates only (Model Router among
Claude Agent models). The session is pinned to that
model and a supported effort. An explicit effort on the alias is passed to the
classifier and kept only if the chosen model supports it. Routing is per
session: later turns, synthetic and idle wakes, auxiliary requests and sessions
that already have user history (e.g. after a restart) are never classified.
Concurrent first prompts share one decision. If a client re-commits the alias,
the earlier pin is re-applied without reclassifying. A pin belongs to the alias
it was decided under: a session moved to another provider's alias gets a new
decision (with history, `Skipped`, so it stays on that alias's backing model)
instead of returning to the first alias's pin.

**Classifier failure.** On an unreachable classifier, the 5-second deadline, an
invalid answer, or an answer naming a model outside the candidates, the session
is pinned to the alias's backing model in its own provider (keeping a supported
explicit effort). If that model is gone, the alias is left unchanged. A failed
deliverable question keeps the difficulty band's model and effort.

**Failure classification** (`domain/failure.ts`), applied to a failed request.
OpenCode's error type is trusted when it is specific: a 403 it types as
`provider.content-filter`, `provider.quota` or another specific type stays
`Other`. Status and body are read only when the type is `provider.unknown`,
`provider.internal` or absent.

The router fails over only when the provider answered with an error. A
connection that failed or stalled before an answer (refused, DNS, no route,
reset, timeout) says nothing about the provider and is usually this machine's
network, where any other provider is just as unreachable; it is `Other`, and
OpenCode keeps retrying it. So a `provider.transport` or `provider.timeout`
failure is `Unavailable` only when it carries a 5xx status. Headroom answers
for an upstream it could not reach with its own 502, but its body names the
cause with a fixed code (`upstream_unreachable`, `upstream_timeout`,
`upstream_tls_error` or `upstream_protocol_error`), and that body is `Other`
too. An error body without one of these codes is the provider's own answer.
One limitation remains: Headroom's catch-all for a failed non-streaming request
is a 502 reading "An error occurred while processing your request" with no
code, which can't be told apart from a provider fault and stays `Unavailable`.

| Kind          | Specific type         | Unknown, internal or untyped                                                                                                                                     |
| ------------- | --------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `AuthExpired` | `provider.auth`       | status 401 or 403; a 5xx or `provider.internal` whose message or body says `Upstream returned 401/403`, `token has expired`, `authentication` or `unauthorized` (Headroom reports an upstream 401 as its own 500) |
| `RateLimited` | `provider.rate-limit` | status 429                                                                                                                                                       |
| `Unavailable` | `provider.transport` or `provider.timeout` with a 5xx status | any other 5xx; `provider.internal`                                                                                     |
| `Other`       | `provider.transport` or `provider.timeout` without a 5xx status; every other type (bad requests, content filters, quota, tool errors) | a body with a Headroom connection code; anything else                 |

**Provider health.** A failover-worthy failure marks its provider down:
`AuthExpired` for 10 minutes, `Unavailable` for 1 minute. `RateLimited` and
`Other` never do. A provider recovers early only when its login is fixed
(`domain/recovery.ts`); the integration and credential IDs are the provider
IDs. On `credential.switched`, its provider recovers if the newly active
credential is its active connection and does not need sign-in. On
`integration.updated`, which names no integration, each provider whose active
connection was last seen as `needs_auth` and no longer is recovers. A removed
credential, a renamed one (`credential.updated` is not watched), or a
connection newly needing sign-in recovers nothing; the cooldown applies. `claude
auth login` emits no credential event, so Claude recovers when OpenCode clears
its sign-in request, else at the end of the cooldown. Recovery is per provider
and drops the `FailedOver` and `Diverted` pins that moved away from it, so a
failover is sticky until the provider recovers: re-selecting the original alias
after a re-login routes normally instead of returning to the failover target. A
session still on its failover model after recovery is no longer the router's
(see Ownership).

**Failover.** The router's `retry` hook (unscoped; local hooks run after
OpenCode's built-ins, so its decision wins) reports the provider down and fails
over at once on `AuthExpired`, and on `Unavailable` once three requests have
failed (`unavailableFailuresBeforeFailover`; OpenCode's retry attempt n follows
n − 1 failed requests). `RateLimited` and `Other` leave OpenCode's retry
decision untouched. The target is the first other healthy provider's model at
the same tier (the same position in each provider's family order), else that
provider's alias backing model, keeping the effort where supported. The retry
runs immediately on the new model in the same turn, and the session stays
pinned to it. A session fails over at most once per turn and never to a
provider that is down, so it cannot ping-pong. With Claude Agent as the only
provider there is no target: the provider is still marked down, and OpenCode's
own retry decision stands.

Compaction requests go through the same `retry` hook with the same payload
(the session's agent and model), so the router cannot tell them apart. OpenCode
retries a failed compaction with the request it already prepared, without
reloading the model: a failover there marks the provider down and switches the
session, but the compaction retry still goes to the failing provider once more,
and the turn's one failover is spent.

**Pre-emptive divert.** A new session whose alias's provider is already down
skips classification and starts on the failover target of the alias's backing
model (Model Router backed by Sonnet → the other provider's second tier),
recorded as `Diverted`. This
avoids spending its first request on a known failure. It counts as that turn's
failover. With no healthy alternative, which is always the case with one provider, the
classifier-failure fallback applies without asking the classifier (logged as
"alias provider down, no healthy alternative"): the session starts on the
alias's backing model.

**Notices.** Each failover or divert publishes the RPC event
`rpc.local.model-router.notice` (a server plugin has no toast API); the TUI
plugin shows it as a warning toast, e.g. "Claude login expired — switched to
<model>" after a failed request, "Claude login expired — using <model>" for a
divert. Providers without a label in `notice.ts` are named by their ID.

**Ownership.** The router acts only on sessions it owns: on an owned alias, or
on the model it pinned. Manually switching to any other model opts the session
out, including a switch made while classification runs.

## Restrictions

`private.modelRouter.disabledModels` and `private.modelRouter.disabledEfforts` (Home Manager, in `modules/home/common/opencode.nix`) are written to `model-router/restrictions.json` on rebuild and read at plugin setup. They apply after the classifier answers, so the classifier is not retrained and does not know about them. A disabled model is never routed: the strongest allowed model below it in tier order is used instead, or the strongest allowed model overall when none is below. The substitution is logged as "disabled model replaced by the strongest allowed model below it". A disabled effort is dropped from the routed request, including an effort the user named on the model. A missing file disables nothing; a malformed one fails plugin setup.

## Decision log

Every session `Router.route` decided for appends one JSON line to
`$XDG_STATE_HOME/model-router/decisions.jsonl` (0600, created on first use).
The log lives outside this repository and is never committed: this directory is
public, and the prompts, labels and logs stay on the machine that made them.

```json
{
  "schema": 1,
  "at": "2026-12-24T09:15:02.441Z",
  "sessionID": "ses_...",
  "classifier": { "name": "vllm-sr/d3.1-nano" },
  "prompt": { "fingerprint": "sha256:5f2c…", "length": 412 },
  "questions": [
    { "question": "difficulty", "index": 0, "percentages": [0.82, 0.12, 0.06], "confidence": 0.82, "ms": 820 },
    { "question": "deliverable", "index": 1, "ms": 640 }
  ],
  "why": "Routed",
  "chosen": { "providerID": "claude-agent", "id": "haiku", "variant": "low" },
  "ms": 1310
}
```

- **`why` is the `RouteDecision` tag**, not a second vocabulary: `Routed` (the
  classifier answered), `Fallback` (it failed, so the alias's backing model), or
  `Diverted` (its provider was already down). `cause` carries the reason — the
  classifier error tag, `NoCandidates`, the failure kind, or the skip reason.
  `Skipped` records a routing attempt that found no model to fall back to.
  Failovers are not logged: they are a later turn's event, not the session's
  decision. The line is written when the decision is made, before it is
  applied, so a model the user picks by hand while the router is still deciding
  wins but the line still says `Routed`. That window is the classifier's
  latency; the join sees such a session answered by a model other than
  `chosen` with no switch away from it.
- **`classifier` is an object** so a snapshot revision can join the name without
  a schema bump. The pinned name is the version, because it must change together
  with its reviewed snapshot (see `classifier.json` above).
- **`questions` is one entry per question asked**, in order: the
  `Classifier.Reading` the reply produced (the question's name, the zero-based
  `index` of the option answered, the share it gave each option in the order they
  were asked, and its confidence) plus `ms`, measured around the request. A share
  or confidence the classifier did not report is an **absent key**, not a null, so
  a reader must treat it as absent rather than as a zero; a classifier that
  reports neither still logs its line, and a decision that asked nothing logs an
  empty list. Nothing branches on any of it: the route follows the top answer
  alone, and the log is where a confidence cutoff would later be measured from.
- **The prompt is a salted digest and a length, never the text.** The salt is 32
  random bytes in `fingerprint-salt` beside the log, 0600, minted once, and never
  in the repo; without it the log would be a dictionary anyone could confirm a
  guess against. The same prompt keeps one fingerprint across restarts. A new
  salt is written to a private temporary file and linked into place, so the file
  only ever appears whole and two routers starting together agree on one; an
  empty salt (left by an interrupted older router) is replaced rather than
  disabling the log.
  `MODEL_ROUTER_LOG_PROMPTS=1` also stores the text. It is off by default and
  stays local.
- **Writes are append-only and crash-safe.** The whole line is built before it is
  handed to the kernel, so a crash can cut the last line short but cannot corrupt
  an earlier one; the next write closes a torn line first, and readers skip lines
  they cannot parse.
- **A failed write never breaks routing.** `record` cannot fail: a broken or
  read-only state directory is logged as "decision log write failed" and the
  route is returned unchanged.
- `MODEL_ROUTER_DECISION_LOG` moves the log (and its salt, as `<file>.salt`).
  The test runners (`test.sh`'s `model-router-test` and the Nix plugin check)
  set it, and `TMPDIR`, to a directory of the run's own, so no test file can
  append to the operator's own log or leave temporary directories behind.

### How a session turned out

`outcomes/outcome_join.py` joins the log to OpenCode's own database by session
ID. It is **read-only**: the database is only ever opened with SQLite's
read-only URI mode, and by default its rows are taken as one consistent
snapshot with SQLite's online backup into a temporary file, which is removed
on exit, failure or Ctrl-C. OpenCode is usually running and can checkpoint its
write-ahead log at any moment, so the `-wal` and `-shm` files are never copied
by hand. `--no-copy` queries the read-only handle directly instead. A database
`--backward` cannot read (the original schema) is never copied.

```sh
python3 modules/home/common/opencode/model-router/outcomes/outcome_join.py              # join the log
python3 modules/home/common/opencode/model-router/outcomes/outcome_join.py --backward   # the one-off backward count
python3 -m unittest discover -s modules/home/common/opencode/model-router/outcomes      # also a flake check
```

Both OpenCode schemas are read: the current one (`session_v2`, `session_message`,
`session_part`, with `model-switched` events) and the original one (`session`,
`message` with a role, `part` with patches), where the model chosen on a user
message stands in for the missing switch event.

Signals, strongest to weakest: a switch away from the chosen model (with its
direction on the Haiku → Sonnet → Opus ladder; Fable is prose, so a move to or
from it is sideways), a tool failure rate at or above 20% over at least five
calls, a repeated or restated user message, a last user message that was never
answered, and, last and dormant for now, no code change. **These mean something went wrong in the
session, not that the model choice was wrong.** They find sessions worth
labelling by hand; they do not label.

**No code change is dormant for now.** The current schema records no patch
part, and `summary_additions`, `summary_deletions` and `summary_files` are set
on only 29 sessions here (all zero, none of them routed), so a code change is
read from a completed `edit`, `write` or `patch` call — in the session or in any
child session under it (`session_v2.parent_id`), since subagents edit in their
own sessions. A session that only used `shell` or `execute` is reported as
**undetermined**, not as "no code change": counting those as unchanged would
raise the signal on nearly all of them and mean nothing. Even following child
sessions, of the 101 routed sessions counted below 79 are undetermined, 11
changed code and 11 did not (2026-12-24), so the signal is listed last and
should not be read until edits stop going through the shell.

### Looking backward

Asked once, before the log existed (MIT-179, MIT-170 open question 3). The
router's pick is read from the switch only the router makes, `claude-agent/auto`
to a concrete Claude Agent model; a later switch off that model is an override.
Counted on 2026-12-24, **101 sessions on this machine were routed to a Claude
model and 18 of them were overridden** (18%); the count grows with the
database, so rerun `--backward` for today's. Twelve moved up the ladder and 6
sideways. Haiku was moved off most often: to Sonnet 6 times and to Opus 6
times (5 to `claude-opus-5`, 1 to `opus`). Eighteen is enough to say overrides
happen and usually move upward; it is too few to compare models or set a
threshold on.
The older database uses the original schema, which records no switch events, so
a router pick cannot be told from a manual one there and it is not counted.
Logging forward is where this pays off.

## Aliases and candidates

Each provider's rules live in `providerCatalogs` (`domain/catalog.ts`). An
alias considers one enabled, active, text/tool chat release per family, in the
provider's family order; versions compare numerically. Model Router considers
Claude Agent subscription models in Opus, Sonnet, Haiku, Fable order,
preferring moving family aliases, else the newest
`claude-<family>-<major>[-<minor>]` release (including `[1m]`); dated snapshots
and suffixed specialist IDs are excluded. Sonnet backs the alias when
available, else the first family. Only variants with the provider's effort
setting (`effort` for Claude) count as efforts. A native `auto` wins,
independently per provider. The router never reads subscription quota.

**What the classifier is asked.** Two choice questions about the task, never
about the models: how difficult it is for an experienced software engineer
(routine, ordinary or hard) and what it will produce (code or configuration, an
answer or explanation, or a document for people to read). The difficulty band
selects the family (routine → Haiku, ordinary → Sonnet, hard → Opus) and the
effort (low, medium, high); a document deliverable replaces the family with the
provider's prose family (Fable) and keeps the band's effort. Asking which model
to use instead scored 3/10 agreement against hand-labelled routes on a 10-case
set, because candidate descriptions carry no capability information; these
questions reach 9–10/10 and the derived effort 7/10, so the option wording in
`Classifier.ts` is measured, not decorative. The second question is skipped
when no prose candidate is available or it is already the band's choice, and
both are skipped when one candidate and a settled effort leave nothing to
decide. A family the alias has no candidate for resolves to the nearest
available band, escalating on a tie. Prompt text goes only to the loopback
classifier.

**The prompt cut.** A prompt of up to 1,000 characters reaches the classifier
unchanged. A longer one reaches it as its first 600 characters, a `\n…\n`
separator and its last 400 (`maxStateHead`, `maxStateTail` and `stateSeparator`
in `config.ts`, applied by `cutState` in `services/D3.ts`), so a question asked
after a pasted log or spec is kept. Latency follows tokens, not characters: the
first 2,000 characters of dense log text took d3-lite 3.1 s for one question,
about 6.4 s for the router's two, against 1.2 s for prose, and a missed 5-second
budget means the session waits 5 s and then falls back to the backing model. On
three synthetic paste-then-ask prompts (expected hard, document and ordinary),
the first 2,000 characters got 1 of 3 right in 6.4 s, the first 1,000 1 of 3 in
2.4 s, and 600 plus 400 all 3 in 2.4 s (MIT-212). Over 60 real first prompts, a
1,000-character cap gave a p95 decision of 1.9 s on d3-lite and 2.6 s on
d3.1-nano (MIT-178). Three prompts show the cut can keep the ask, not what any
cut costs in accuracy; that is still to be measured on the blind labelled set
(MIT-177, MIT-178). Its benchmark runner sends the same cut, and both test
suites assert one shared fixture (`services/state-cut.fixture.json`) so the two
cannot drift.

**What the classifier reports back.** A choice answer may also carry
`probabilities`, one share per option it was asked with, and `confidence`, the
classifier's own certainty. Both are kept: `Classifier.choose` returns a
`readings` entry per question asked, naming the question (`difficulty`,
`deliverable`) with the zero-based `index` of the option answered, the
percentages in the order the options were asked, and the confidence, for a
decision log to record; a number the classifier did not report is absent. Nothing acts on them — routing
follows the top answer alone, and a confidence cutoff waits on a measurement of
whether confidence tracks accuracy. A reply that omits either field is still a
usable answer, since a classifier need not report them; a reply that carries a
confidence or a share outside 0–1, a non-number, or shares over anything but
the options asked, is rejected as an invalid answer like any other bad reply,
and the session falls back to the alias's backing model.

Every classifier request carries `Authorization: Bearer <key>`, which the
classifier requires: loopback alone does not authorize a request, since a web
page in the owner's browser can reach the port too. The key comes from
`DECISION_API_KEY`, else the 0600 file the classifier's own service mints at
`$XDG_STATE_HOME/decision-model-server/api-key`. Without it the classifier is
reported unavailable and the session keeps its backing model.

## Adding a provider

1. Add its OpenCode provider ID to `providers` in `domain/provider.ts`.
2. Add its entry to `providerCatalogs` in `domain/catalog.ts`: its families in
   tier order (the same position as a Claude family is that family's failover
   equivalent), the family that backs its alias, the family each difficulty
   band routes to and the one prose routes to, the variant setting that names
   an effort (`reasoningEffort` for most OpenAI-compatible servers), and a
   `release` parser that accepts only its standard model IDs. IDs must not
   parse for two providers. TypeScript rejects a provider without an entry.
3. Name its alias in `adapters/aliases.ts` and its notice label in `notice.ts`.
4. Add it to the catalog and plugin tests and the acceptance fixture. Failover
   and divert need no code: they start working between the providers, and
   `domain/policy.test.ts` already covers them with a synthetic second provider.

Recovery assumes the provider's OpenCode integration shares its ID; a provider
whose login emits no credential event recovers at the end of its cooldown.

## Discovery and freshness

Candidates come from `ctx.model.list()`, which reads OpenCode's model registry
without fetching upstream. A new session sees catalog changes already published
to the runtime (by OpenCode's own bounded background fetch), not necessarily a
release just published upstream. The plugin does not reload or poll; see
https://opencode.ai/docs/build/plugins/server. It only edits models of an
already active provider.

## TUI plugin

`../model-router-tui/` shows router notices as toasts and the model recorded on
the latest assistant message of the current turn in the sidebar (`unknown`
before a response, `auto (not routed)` when the alias was not switched). Where
the classifier runs as a managed service (a systemd user service on NixOS, a
launchd agent on macOS), it polls `GET /health` every 20 seconds and warns once per outage after about a minute,
then confirms recovery.

## Tests and validation

Tests need OpenCode's pinned dependencies (`effect`) on the resolution path:

```sh
modules/home/common/opencode/model-router/test.sh            # router unit tests; extra args go to bun test
nix run .#model-router-test -- modules/home/common/opencode/model-router-tui
bash modules/home/common/opencode/model-router/release-gate.sh   # sandboxed check + installed-binary fixture
```

The `opencode-local-plugins` Nix check runs both suites and the type check. See
[FIXTURE.md](FIXTURE.md) for the release gate.
