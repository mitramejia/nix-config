#!/usr/bin/env python3
"""Pick the prompts to hand-label, from the collected prompt file.

Reads the cleaned collection (`harvest.py`'s output, kept outside this
repository under `~/.local/share/model-router/prompts/`) and writes a sample for
`label_prompts.py`. Deterministic: the same collection and seed give one fixed
draw order, and `--count N` takes its first N. A larger count with the same seed
is therefore a superset of a smaller one, and every id is a hash of the prompt
text rather than a position, so growing the sample keeps every id already
labelled.

    python3 build_sample.py --prompts prompts.clean.jsonl --out sample.jsonl \
        [--count 100] [--seed 0] [--router-cases router-cases.json]

Two things keep the sample honest:

**A floor on length, and a stop-list.** Many `later` messages are continuations
-- "okay continue", "do it for me", "try yourself" -- that carry no task signal
at all without the conversation before them. Labelling those produces noise, not
data, so they are dropped.

**A spread.** Prompts are grouped by project and by a crude guess at the kind of
work, and the draw takes turns across those groups, with one per-project cap
shared by `first` and `later` prompts. The kind-of-work guess is a keyword
heuristic used only to spread the draw: it is never written to the sample and
never influences a label.

`first` prompts are the majority, because the router only classifies first
prompts today.

No prompt text is read into or written from this repository: both paths are
arguments.
"""

from __future__ import annotations

import argparse
import hashlib
import json
import os
import random
import re
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence, TextIO

import benchmark_runner as bench

# A `first` prompt stands on its own, so a short one can still be labellable,
# and some of the hardest tasks are the shortest ("fix the race in the token
# cache", 31 characters). The floor only drops stubs; the continuation stop-list
# below catches the rest of the noise. A `later` one is read without the
# conversation before it, so it needs enough of its own context to judge.
MIN_CHARS = {"first": 12, "later": 60}

# The old `first` floor, kept only to report how many shorter prompts get in now.
SHORT_FIRST = 40

# Hex digits of the prompt's sha256 kept in its id.
ID_HEX = 12

# Whole-message continuations and acknowledgements. Matched against the entire
# message, so a prompt that merely starts with "yes" and then asks for something
# substantial is kept.
CONTINUATION = re.compile(
    r"""^(
     (ok(ay)?|yes|yep|yeah|sure|no|nope|nah|thanks|ty|done|good|great|perfect|cool|nice|right|correct|exactly|agreed)\b.{0,30}
    |(please\s+)?(continue|proceed|carry\s+on|go\s+ahead|go\s+on|keep\s+going|resume|next|retry|try\s+again|again)\b.{0,40}
    |(do|try|run|fix|check|review|implement|apply|use|handle|finish|complete|start)
       \s+(it|this|that|these|those|them|again|yourself|for\s+me|the\s+(next|rest|same))\b.{0,30}
    |.{0,40}\b(as\s+(you|we)\s+(said|discussed|planned)|like\s+(before|above))\b.{0,20}
    )[.!?]*$""",
    re.IGNORECASE | re.VERBOSE,
)

# The share of the sample `first` prompts must reach, counting the router cases.
FIRST_SHARE = 0.6
# No single project may take more than this share of the drawn prompts, `first`
# and `later` together, so nix-config (half the collection) cannot crowd
# everything else out. Checked at every prefix of the draw order, so a sample of
# any realistic --count respects it. Two exceptions: below four prompts one
# prompt is already over 30% (the cap never drops below one), and when every
# project with prompts left is at the cap (too few projects, or the small ones
# used up) the cap gives way rather than stop short.
PROJECT_CAP_SHARE = 0.3

# Why a prompt was dropped, in the order the reasons are tried, so each drop is
# attributed to one reason.
REASONS = ("too-long", "passthrough", "redacted", "continuation", "too-short")

# A crude guess at the kind of work, used only to spread the draw across the
# sample. First match wins; the order puts the narrower kinds first.
KINDS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("docs", re.compile(
        r"\b(readme|changelog|release notes|announcement|docs?/|documentation"
        r"|write[ -]up|guide|spec|ticket description|status update)\b", re.I)),
    ("review", re.compile(
        r"\b(review|critique|audit|look over|sanity check)\b", re.I)),
    ("debug", re.compile(
        r"\b(fails?|failing|failed|error|broken|crash|bug|stack trace|does ?n[o']t work"
        r"|never (works|applied|appears)|diagnose|why (is|does|are|do|cant|can't))\b", re.I)),
    ("question", re.compile(
        r"^(what|why|how|when|where|which|who|is|are|can|could|should|would|do|does|did)\b|\?\s*$", re.I)),
    ("ops", re.compile(
        r"\b(commit|push|rebase|merge|branch|deploy|switch|rebuild|garbage|install"
        r"|upgrade|bump|pin|flake|nix|systemd|service)\b", re.I)),
    ("build", re.compile(
        r"\b(add|create|implement|build|write|make|refactor|rename|move|extract|support)\b", re.I)),
)
OTHER_KIND = "other"


class SampleError(Exception):
    """A bad collection file or an impossible request. Never carries prompt text."""


@dataclass(frozen=True)
class Candidate:
    text: str
    position: str
    project: str
    kind: str

    @property
    def id(self) -> str:
        """Stable at any --count: the project and a hash of the prompt, never a position."""
        return f"{self.project}-{hashlib.sha256(normalise(self.text).encode('utf-8')).hexdigest()[:ID_HEX]}"


def normalise(text: str) -> str:
    """The prompt as identity sees it: outer and repeated whitespace do not count."""
    return " ".join(text.split())


def slug(project: str) -> str:
    """A short project label with no path in it.

    The collection records a project directory, differently encoded per source
    ('/home/USER/nix-config' and '-home-USER-nix-config' are one project). Only
    the leaf survives, so the sample carries a name, not a location.
    """
    cleaned = project.strip().replace("<BLOB>", "").strip("/-")
    parts = [part for part in re.split(r"[/\-]+", cleaned) if part]
    for drop in ("home", "USER", "Users", "Documents", "WebstormProjects", "projects", "tmp"):
        while parts and parts[0] == drop:
            parts.pop(0)
    if not parts:
        return "unknown"
    return re.sub(r"[^a-z0-9]+", "-", "-".join(parts[-2:]).lower()).strip("-") or "unknown"


def kind_of(text: str) -> str:
    for name, pattern in KINDS:
        if pattern.search(text):
            return name
    return OTHER_KIND


def rejection(row: dict) -> str | None:
    """The one reason this prompt is unlabellable, or None to keep it."""
    text = row["text"].strip()
    reasons = set()
    if len(text) > bench.MAX_PROMPT:
        reasons.add("too-long")
    if len(text) < MIN_CHARS[row["position"]]:
        reasons.add("too-short")
    if CONTINUATION.match(text):
        reasons.add("continuation")
    if text.startswith("!") or text.startswith("/"):
        reasons.add("passthrough")  # a shell escape or a slash command, not a task
    if text.count("<BLOB>") * len("<BLOB>") > len(text) * 0.3:
        reasons.add("redacted")  # mostly a redaction placeholder
    return next((reason for reason in REASONS if reason in reasons), None)


def read_collection(path: Path) -> tuple[list[Candidate], Counter]:
    kept: list[Candidate] = []
    dropped: Counter = Counter()
    seen: set[str] = set()
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            raise SampleError(f"{path.name}:{number}: not valid JSON") from None
        if not isinstance(row, dict) or not {"text", "position", "project"} <= set(row):
            raise SampleError(f"{path.name}:{number}: needs text, position and project")
        if row["position"] not in bench.POSITIONS:
            raise SampleError(f"{path.name}:{number}: position must be first or later")
        reason = rejection(row)
        if reason is not None:
            dropped[reason] += 1
            continue
        text = row["text"].strip()
        key = normalise(text)
        if key in seen:
            dropped["duplicate"] += 1
            continue
        seen.add(key)
        kept.append(Candidate(text=text, position=row["position"], project=slug(row["project"]), kind=kind_of(text)))
    if not kept:
        raise SampleError(f"{path.name}: nothing survived the filter")
    return kept, dropped


def project_cap(drawn: int) -> int:
    """The most prompts one project may hold once `drawn` prompts are drawn."""
    return max(1, int(drawn * PROJECT_CAP_SHARE + 1e-9))


def queues(candidates: Sequence[Candidate], seed: int) -> dict[tuple[str, str], list[Candidate]]:
    """Each (position, project)'s prompts in a fixed order that takes turns over kinds.

    Within a project the rarest kind goes first, so a project whose prompts are
    nearly all commits still contributes its one review or its one document.
    The order depends on the collection and the seed only, never on --count.
    """
    rng = random.Random(seed)
    grouped: dict[tuple[str, str], dict[str, list[Candidate]]] = defaultdict(lambda: defaultdict(list))
    # Sorted, so the shuffles below see the groups in one order whatever the file order.
    for candidate in sorted(candidates, key=lambda c: (c.position, c.project, c.kind, c.id)):
        grouped[(candidate.position, candidate.project)][candidate.kind].append(candidate)
    ordered: dict[tuple[str, str], list[Candidate]] = {}
    for key in sorted(grouped):
        kinds = grouped[key]
        for kind in sorted(kinds):
            rng.shuffle(kinds[kind])
        turn = sorted(kinds, key=lambda kind: (len(kinds[kind]), kind))
        queue: list[Candidate] = []
        depth = 0
        while len(queue) < sum(len(members) for members in kinds.values()):
            queue.extend(kinds[kind][depth] for kind in turn if depth < len(kinds[kind]))
            depth += 1
        ordered[key] = queue
    return ordered


def draw_order(
    candidates: Sequence[Candidate],
    seed: int,
    case_firsts: int = 0,
    cases: int = 0,
    limit: int | None = None,
) -> list[Candidate]:
    """The one order prompts are drawn in; a sample of any size is a prefix of it.

    Each step picks a position, then a project, then that project's next prompt:

    - the position is `first` while firsts (router cases included) are under
      FIRST_SHARE of the sample so far, `later` otherwise;
    - the project is the one furthest behind its share, where shares follow the
      *square root* of each project's size (the Sainte-Lague divisor rule, which
      never takes a slot away when the sample grows). Proportional would hand the
      largest project two fifths of the sample; equal would make a project with a
      dozen prompts as loud as one with six hundred;
    - no project may pass PROJECT_CAP_SHARE of the prompts drawn so far, firsts
      and laters counted together, though the cap is never below one prompt (so
      the first three draws are over 30% by arithmetic). Only when every project
      with prompts left is at the cap (too few projects, or the smaller ones
      used up) does the cap give way.

    Every rule reads only what has been drawn so far, so the order does not
    depend on how many prompts are wanted.
    """
    pools = queues(candidates, seed)
    sizes: Counter = Counter(candidate.project for candidate in candidates)
    taken: Counter = Counter()
    cursor: Counter = Counter()
    firsts = 0
    order: list[Candidate] = []
    total = len(candidates) if limit is None else min(limit, len(candidates))
    while len(order) < total:
        drawn = len(order) + 1
        want_first = firsts + case_firsts < round(FIRST_SHARE * (drawn + cases))
        positions = ("first", "later") if want_first else ("later", "first")
        cap = project_cap(drawn)

        def open_projects(position: str, capped: bool) -> list[str]:
            return [
                project for (where, project), queue in pools.items()
                if where == position and cursor[(where, project)] < len(queue)
                and (not capped or taken[project] < cap)
            ]

        choice = None
        for capped in (True, False):
            for position in positions:
                projects = open_projects(position, capped)
                if projects:
                    project = min(projects, key=lambda p: ((taken[p] + 0.5) / sizes[p] ** 0.5, p))
                    choice = (position, project)
                    break
            if choice is not None:
                break
        if choice is None:
            break
        candidate = pools[choice][cursor[choice]]
        cursor[choice] += 1
        taken[choice[1]] += 1
        firsts += choice[0] == "first"
        order.append(candidate)
    return order


def load_router_cases(path: Path) -> list[dict]:
    """The ten cases the router's questions were first measured against.

    They live outside this repository because they are prompt text with labels we
    wrote ourselves. They are carried into the sample already labelled and
    flagged `self_labelled`, so the runner can exclude them from a blind score.
    """
    try:
        rows = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        raise SampleError(f"{path.name}: not valid JSON") from None
    if not isinstance(rows, list):
        raise SampleError(f"{path.name}: expected a list of cases")
    records = []
    for number, row in enumerate(rows, start=1):
        where = f"{path.name}:{number}"
        if not isinstance(row, dict) or not {"id", "prompt", "difficulty", "deliverable"} <= set(row):
            raise SampleError(f"{where}: needs id, prompt, difficulty and deliverable")
        if row["difficulty"] not in bench.DIFFICULTY:
            raise SampleError(f"{where}: difficulty must be one of {', '.join(bench.DIFFICULTY)}")
        if not isinstance(row["deliverable"], bool):
            raise SampleError(f"{where}: deliverable must be true or false")
        records.append(
            {
                "id": row["id"],
                "prompt": row["prompt"],
                "position": row.get("position", "first"),
                "source": row.get("source", "router-cases"),
                "self_labelled": True,
                "difficulty": row["difficulty"],
                "deliverable": row["deliverable"],
            }
        )
    return records


def check_unique_ids(records: Sequence[dict]) -> None:
    """Refuse two records with one id, naming both and what to change."""
    seen: dict[str, dict] = {}
    for record in records:
        earlier = seen.setdefault(record["id"], record)
        if earlier is record:
            continue
        pair = f"a {earlier['source']} record and a {record['source']} record share the id {record['id']}"
        if earlier["self_labelled"] or record["self_labelled"]:
            advice = "give the router case a different id in --router-cases"
        else:
            # Normalised duplicates are dropped on reading, so two drawn prompts
            # can only meet here through a collision in the truncated hash.
            advice = f"two different prompts collide in {ID_HEX} hex digits; raise ID_HEX (this changes every drawn id)"
        raise SampleError(f"{pair}; {advice}")


def build(
    collection: Path,
    out: Path,
    count: int,
    seed: int,
    source: str,
    router_cases: Path | None,
    report: TextIO,
) -> int:
    candidates, dropped = read_collection(collection)
    cases = load_router_cases(router_cases) if router_cases is not None else []
    if len(cases) >= count:
        raise SampleError(f"--count {count} leaves no room for {len(cases)} router case(s)")

    wanted = count - len(cases)
    drawn = draw_order(
        candidates,
        seed,
        case_firsts=sum(1 for case in cases if case["position"] == "first"),
        cases=len(cases),
        limit=wanted,
    )
    if len(drawn) < wanted:
        report.write(f"warning: only {len(drawn)} of {wanted} prompts survived the filter\n")

    records = list(cases)
    for candidate in drawn:
        records.append(
            {
                "id": candidate.id,
                "prompt": candidate.text,
                "position": candidate.position,
                "source": source,
                "self_labelled": False,
            }
        )
    check_unique_ids(records)
    # One deterministic labelling order, so projects and kinds interleave rather
    # than arriving in blocks. Keyed on the id, so growing the sample slots the
    # new records in among the old ones without reordering the old ones.
    records.sort(key=lambda record: hashlib.sha256(f"{seed}:{record['id']}".encode("utf-8")).hexdigest())

    out.parent.mkdir(parents=True, exist_ok=True)
    descriptor = os.open(out, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    os.fchmod(descriptor, 0o600)  # prompt text: private even when the file existed
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        for record in records:
            handle.write(json.dumps(record, ensure_ascii=False) + "\n")

    total_dropped = sum(dropped.values())
    report.write(f"{out}: {len(records)} record(s)\n")
    report.write(f"  from {collection.name}: {len(candidates)} labellable, {total_dropped} dropped\n")
    for reason, number in dropped.most_common():
        report.write(f"    {reason}: {number}\n")
    positions = Counter(record["position"] for record in records)
    report.write("  position: " + ", ".join(f"{name} {positions[name]}" for name in bench.POSITIONS) + "\n")
    report.write(f"  self-labelled: {sum(1 for r in records if r['self_labelled'])}\n")
    report.write(f"  projects ({len(set(c.project for c in drawn))}): ")
    report.write(", ".join(f"{name} {number}" for name, number in Counter(c.project for c in drawn).most_common()) + "\n")
    shares = Counter(c.project for c in drawn)
    if drawn:
        report.write(f"  largest project share: {max(shares.values()) / len(drawn):.0%} of drawn\n")
    short = sum(1 for c in drawn if c.position == "first" and len(c.text) < SHORT_FIRST)
    report.write(f"  first prompts under {SHORT_FIRST} characters: {short} drawn\n")
    report.write("  kinds (selection heuristic, not a label): ")
    report.write(", ".join(f"{name} {number}" for name, number in Counter(c.kind for c in drawn).most_common()) + "\n")
    return 0


def main(argv: Sequence[str] | None = None, report: TextIO | None = None) -> int:
    report = sys.stdout if report is None else report
    parser = argparse.ArgumentParser(
        prog="build_sample.py",
        description="Pick the prompts to hand-label from the collected prompt file.",
    )
    parser.add_argument("--prompts", required=True, type=Path, help="cleaned collection JSONL (harvest.py output)")
    parser.add_argument("--out", required=True, type=Path, help="sample JSONL to write")
    parser.add_argument("--count", type=int, default=100, help="records in the sample, router cases included")
    parser.add_argument("--seed", type=int, default=0, help="selection seed; the same seed gives the same sample")
    parser.add_argument("--source", default="collected", help="source label written to every drawn record; no paths")
    parser.add_argument("--router-cases", type=Path, help="JSON list of the already-labelled router cases")
    args = parser.parse_args(argv)
    if args.count < 2:
        raise SampleError("--count must be at least 2")
    if "/" in args.source:
        raise SampleError("--source must not contain a path")
    return build(args.prompts, args.out, args.count, args.seed, args.source, args.router_cases, report)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (SampleError, bench.BenchmarkError) as error:
        print(f"build_sample.py: {error}", file=sys.stderr)
        sys.exit(2)
