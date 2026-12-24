#!/usr/bin/env python3
"""Pick the prompts to hand-label, from the collected prompt file.

Reads the cleaned collection (`harvest.py`'s output, kept outside this
repository under `~/.local/share/model-router/prompts/`) and writes a sample for
`label_prompts.py`. Deterministic: the same collection, count and seed give the
same sample, so the set can be grown later without reshuffling what is already
labelled.

    python3 build_sample.py --prompts prompts.clean.jsonl --out sample.jsonl \
        [--count 100] [--seed 0] [--router-cases router-cases.json]

Two things keep the sample honest:

**A floor on length, and a stop-list.** Many `later` messages are continuations
-- "okay continue", "do it for me", "try yourself" -- that carry no task signal
at all without the conversation before them. Labelling those produces noise, not
data, so they are dropped.

**A spread.** Prompts are grouped by project and by a crude guess at the kind of
work, and the sample is drawn round-robin across those groups, capped per
project. The kind-of-work guess is a keyword heuristic used only to spread the
draw: it is never written to the sample and never influences a label.

`first` prompts are the majority, because the router only classifies first
prompts today.

No prompt text is read into or written from this repository: both paths are
arguments.
"""

from __future__ import annotations

import argparse
import json
import random
import re
import sys
from collections import Counter, defaultdict
from dataclasses import dataclass
from pathlib import Path
from typing import Sequence, TextIO

import benchmark_runner as bench

# A `first` prompt stands on its own, so a short one can still be labellable
# ("add ripgrep-all to my user packages"). A `later` one is read without the
# conversation before it, so it needs enough of its own context to judge.
MIN_CHARS = {"first": 40, "later": 60}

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
# No single project may take more than this share of the drawn prompts, so
# nix-config (half the collection) cannot crowd everything else out.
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
    if len(text) > bench.MAX_STATE:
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
        if text in seen:
            dropped["duplicate"] += 1
            continue
        seen.add(text)
        kept.append(Candidate(text=text, position=row["position"], project=slug(row["project"]), kind=kind_of(text)))
    if not kept:
        raise SampleError(f"{path.name}: nothing survived the filter")
    return kept, dropped


def allocate(sizes: dict[str, int], wanted: int, cap: int) -> dict[str, int]:
    """Split `wanted` slots between projects, by the square root of their size.

    Proportional allocation would hand nix-config (two fifths of the collection)
    two fifths of the sample and leave the smaller projects with nothing; equal
    shares would make a project with a dozen prompts as loud as one with six
    hundred. The square root sits between the two: a project four times larger
    gets twice the slots. A project with anything to offer gets at least one,
    and none gets more than `cap`.
    """
    roots = {project: size**0.5 for project, size in sizes.items() if size}
    if not roots:
        return {}
    total = sum(roots.values())
    exact = {project: wanted * root / total for project, root in roots.items()}
    share = {project: min(sizes[project], cap, max(1, int(value))) for project, value in exact.items()}
    # Largest remainder first, so the project the rounding shortchanged grows first
    # and, when the one-each floor overshoots a small `wanted`, shrinks last.
    order = sorted(roots, key=lambda project: (-(exact[project] - int(exact[project])), project))
    while sum(share.values()) > wanted:
        shrinkable = next((project for project in reversed(order) if share[project] > 0), None)
        if shrinkable is None:
            break
        share[shrinkable] -= 1
    while sum(share.values()) < wanted:
        grew = False
        for project in order:
            if sum(share.values()) >= wanted:
                break
            if share[project] < min(sizes[project], cap):
                share[project] += 1
                grew = True
        if not grew:
            break  # the cap or the supply stopped us; report the shortfall upstream
    return {project: number for project, number in share.items() if number}


def draw(candidates: Sequence[Candidate], wanted: int, seed: int, cap: int) -> list[Candidate]:
    """Fill each project's allocation by taking turns over kinds of work.

    Within a project, the rarest kind goes first, so a project whose prompts are
    nearly all commits still contributes its one review or its one document.
    """
    rng = random.Random(seed)
    by_project: dict[str, dict[str, list[Candidate]]] = defaultdict(lambda: defaultdict(list))
    sizes: Counter = Counter()
    for candidate in candidates:
        by_project[candidate.project][candidate.kind].append(candidate)
        sizes[candidate.project] += 1
    for kinds in by_project.values():
        for members in kinds.values():
            rng.shuffle(members)

    picked: list[Candidate] = []
    for project, allowance in sorted(allocate(dict(sizes), wanted, cap).items()):
        kinds = by_project[project]
        order = sorted(kinds, key=lambda kind: (len(kinds[kind]), kind))
        taken = 0
        while taken < allowance:
            progressed = False
            for kind in order:
                if taken >= allowance:
                    break
                if kinds[kind]:
                    picked.append(kinds[kind].pop())
                    taken += 1
                    progressed = True
            if not progressed:
                break
    return picked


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
    first_target = max(0, round(count * FIRST_SHARE) - sum(1 for case in cases if case["position"] == "first"))
    first_target = min(first_target, wanted)
    cap = max(1, round(wanted * PROJECT_CAP_SHARE))
    firsts = draw([c for c in candidates if c.position == "first"], first_target, seed, cap)
    laters = draw([c for c in candidates if c.position == "later"], wanted - len(firsts), seed + 1, cap)
    drawn = firsts + laters
    if len(drawn) < wanted:
        report.write(f"warning: only {len(drawn)} of {wanted} prompts survived the filter and the per-project cap\n")

    width = len(str(len(drawn)))
    records = list(cases)
    for number, candidate in enumerate(drawn, start=1):
        records.append(
            {
                "id": f"{candidate.project}-{number:0{width}d}",
                "prompt": candidate.text,
                "position": candidate.position,
                "source": source,
                "self_labelled": False,
            }
        )
    # One deterministic order for labelling, so projects and kinds interleave
    # rather than arriving in blocks.
    random.Random(seed + 2).shuffle(records)

    out.parent.mkdir(parents=True, exist_ok=True)
    with out.open("w", encoding="utf-8") as handle:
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
