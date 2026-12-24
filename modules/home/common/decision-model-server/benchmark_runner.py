#!/usr/bin/env python3
"""Score a decision classifier against a hand-labelled set and print one report.

    python3 benchmark_runner.py --labels FILE --questions FILE --classifier SPEC
        [--seed N] [--model NAME] [--api-key-file FILE] [--frozen-only] [--format text|json]

SPEC is one of:
  d3=URL          the decision server's loopback HTTP contract (POST /v1/systemone);
                  the key comes from DECISION_API_KEY or --api-key-file;
  fake-position   always answers the first option (a classifier that ignores content);
  fake-random     a seeded random option.

The labelled-set and question-file formats are documented in labelled-set.md.
Prompts are sent only to the classifier named by SPEC and are never printed.
"""

from __future__ import annotations

import argparse
import ipaddress
import json
import math
import os
import random
import re
import statistics
import sys
import time
import urllib.error
import urllib.parse
import urllib.request
from dataclasses import dataclass
from pathlib import Path
from typing import Protocol, Sequence

# Mirrors services/D3.ts and config.ts in the model router, so a benchmark run sends a
# classifier what the router would send it: a prompt up to MAX_STATE_HEAD + MAX_STATE_TAIL
# characters whole, a longer one as its first MAX_STATE_HEAD, STATE_SEPARATOR and its last
# MAX_STATE_TAIL (cut_state; the numbers are in config.ts, MIT-178, MIT-212).
# test_benchmark_runner.py reads config.ts and the router's state-cut.fixture.json and fails
# if this cut drifts from the router's.
MAX_STATE_HEAD = 600
MAX_STATE_TAIL = 400
STATE_SEPARATOR = "\n…\n"
MAX_STATE = MAX_STATE_HEAD + MAX_STATE_TAIL
MAX_DESCRIPTION = 300
MAX_OPTIONS = 8
# The longest prompt the labelled set keeps (build_sample.py, label_prompts.py). It is
# above MAX_STATE on purpose, so a run can measure what cutting long prompts costs.
MAX_PROMPT = 4000
DEFAULT_MODEL = "vllm-sr/d3.1-nano"

DIFFICULTY = ("routine", "ordinary", "hard")
POSITIONS = ("first", "later")
LABEL_FIELDS = {
    "id": str,
    "prompt": str,
    "difficulty": str,
    "deliverable": bool,
    "position": str,
    "source": str,
    "self_labelled": bool,
    "frozen": bool,
}

# Sending a task to a weaker level than it needs costs this many times the gap;
# sending it to a stronger level costs the gap alone. An error counts as the
# weakest level, the same as the router's fallback would be unsafe on a hard task.
UNDER_ROUTING_WEIGHT = 2
# A classifier whose answer matches its own answer after reordering at least this
# often is reported as stable.
STABLE_AT = 0.9
CALIBRATION_BINS = 5
LOOPBACK = {"127.0.0.1", "localhost", "::1"}


class BenchmarkError(Exception):
    """A bad input or classifier spec. Messages carry line numbers and ids, never prompt text."""


@dataclass(frozen=True)
class Question:
    id: str
    field: str
    instructions: str
    # (label value, description) in the order the classifier is asked; for ordinal
    # questions this is weakest to strongest. Values may repeat on a nominal question.
    options: tuple[tuple[object, str], ...]
    ordinal: bool

    @property
    def values(self) -> list:
        return [value for value, _ in self.options]

    @property
    def descriptions(self) -> list[str]:
        return [text for _, text in self.options]


@dataclass(frozen=True)
class Answer:
    # Position in the descriptions the classifier was asked with; None when there
    # was no usable answer.
    index: int | None
    confidence: float | None
    elapsed_ms: float
    error: str | None = None


class Classifier(Protocol):
    name: str

    def ask(self, prompt: str, question: Question, descriptions: Sequence[str]) -> Answer: ...


def load_labels(path: Path) -> list[dict]:
    records: list[dict] = []
    seen: set[str] = set()
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        where = f"{path.name}:{number}"
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            raise BenchmarkError(f"{where}: not valid JSON") from None
        if not isinstance(row, dict) or set(row) != set(LABEL_FIELDS):
            raise BenchmarkError(f"{where}: a record must have exactly the fields {', '.join(LABEL_FIELDS)}")
        for field, kind in LABEL_FIELDS.items():
            value = row[field]
            if kind is str and (not isinstance(value, str) or not value.strip()):
                raise BenchmarkError(f"{where}: {field} must be a non-empty string")
            if kind is bool and not isinstance(value, bool):
                raise BenchmarkError(f"{where}: {field} must be true or false")
        if row["difficulty"] not in DIFFICULTY:
            raise BenchmarkError(f"{where}: difficulty must be one of {', '.join(DIFFICULTY)}")
        if row["position"] not in POSITIONS:
            raise BenchmarkError(f"{where}: position must be first or later")
        if row["id"] in seen:
            raise BenchmarkError(f"{where}: duplicate id {row['id']}")
        seen.add(row["id"])
        records.append(row)
    if not records:
        raise BenchmarkError(f"{path.name}: no records")
    return records


def load_questions(path: Path) -> list[Question]:
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
    except json.JSONDecodeError:
        raise BenchmarkError(f"{path.name}: not valid JSON") from None
    items = data.get("questions") if isinstance(data, dict) else None
    if not isinstance(items, list) or not items:
        raise BenchmarkError(f"{path.name}: needs a non-empty questions list")
    questions: list[Question] = []
    ids: set[str] = set()
    for item in items:
        if not isinstance(item, dict):
            raise BenchmarkError(f"{path.name}: each question must be an object")
        qid = item.get("id")
        field = item.get("field")
        instructions = item.get("instructions")
        options = item.get("options")
        ordinal = item.get("ordinal", False)
        valid = (
            isinstance(qid, str) and qid.strip() != ""
            and isinstance(field, str) and field in LABEL_FIELDS
            and isinstance(instructions, str) and instructions.strip() != ""
            and isinstance(options, list) and isinstance(ordinal, bool)
        )
        if not valid:
            raise BenchmarkError(f"{path.name}: question {qid!r} needs id, field, instructions, options and ordinal")
        if not 2 <= len(options) <= MAX_OPTIONS:
            raise BenchmarkError(f"{path.name}: question {qid} needs 2 to {MAX_OPTIONS} options")
        for option in options:
            if not isinstance(option, dict) or set(option) != {"value", "description"}:
                raise BenchmarkError(f"{path.name}: question {qid} options need exactly value and description")
            if not (isinstance(option["value"], (str, bool)) and (option["value"] != "" if isinstance(option["value"], str) else True)):
                raise BenchmarkError(f"{path.name}: question {qid} option values must be non-empty strings or booleans")
            if not isinstance(option["description"], str) or not option["description"].strip():
                raise BenchmarkError(f"{path.name}: question {qid} has an empty option description")
        values = [option["value"] for option in options]
        if ordinal and len(set(values)) != len(values):
            raise BenchmarkError(f"{path.name}: ordinal question {qid} needs distinct option values")
        if qid in ids:
            raise BenchmarkError(f"{path.name}: duplicate question {qid}")
        ids.add(qid)
        questions.append(Question(
            id=qid,
            field=field,
            instructions=instructions,
            options=tuple((option["value"], option["description"][:MAX_DESCRIPTION]) for option in options),
            ordinal=ordinal,
        ))
    return questions


def permutation(seed: int, record_id: str, question_id: str, size: int) -> list[int]:
    order = list(range(size))
    random.Random(f"{seed}\x1f{record_id}\x1f{question_id}").shuffle(order)
    return order


def parse_d3_answer(raw: bytes, model: str, keys: Sequence[str], elapsed_ms: float) -> Answer:
    try:
        data = json.loads(raw)
    except ValueError:
        return Answer(None, None, elapsed_ms, "malformed reply")
    if not isinstance(data, dict) or data.get("model") != model:
        return Answer(None, None, elapsed_ms, "reply names another model")
    answers = data.get("answers")
    route = answers.get("route") if isinstance(answers, dict) else None
    if not isinstance(route, dict) or route.get("type") != "choice" or route.get("choice") not in keys:
        return Answer(None, None, elapsed_ms, "reply has no usable choice")
    confidence = route.get("confidence")
    if isinstance(confidence, bool) or not isinstance(confidence, (int, float)) or not 0 <= confidence <= 1:
        confidence = None
    return Answer(keys.index(route["choice"]), None if confidence is None else float(confidence), elapsed_ms)



def cut_state(prompt: str) -> str:
    """What the router's classifier reads of a prompt (cutState in services/D3.ts)."""
    if len(prompt) <= MAX_STATE:
        return prompt
    return prompt[:MAX_STATE_HEAD] + STATE_SEPARATOR + prompt[len(prompt) - MAX_STATE_TAIL:]


class D3Classifier:
    """The decision server's contract, as services/D3.ts speaks it."""

    def __init__(self, url: str, model: str, api_key: str | None, timeout: float = 30.0) -> None:
        self.name = f"d3 {model}"
        self.endpoint = url.rstrip("/") + "/v1/systemone"
        self.model = model
        self.api_key = api_key
        self.timeout = timeout

    def ask(self, prompt: str, question: Question, descriptions: Sequence[str]) -> Answer:
        keys = [f"o{index}" for index in range(1, len(descriptions) + 1)]
        body = json.dumps({
            "model": self.model,
            "state": cut_state(prompt),
            "questions": {"route": {
                "type": "choice",
                "instructions": question.instructions,
                "criteria": dict(zip(keys, descriptions)),
            }},
        }).encode("utf-8")
        headers = {"Content-Type": "application/json"}
        if self.api_key:
            headers["Authorization"] = f"Bearer {self.api_key}"
        request = urllib.request.Request(self.endpoint, data=body, headers=headers, method="POST")
        start = time.perf_counter()
        try:
            with urllib.request.urlopen(request, timeout=self.timeout) as response:
                raw = response.read()
        except (urllib.error.URLError, OSError) as error:
            elapsed = (time.perf_counter() - start) * 1000
            return Answer(None, None, elapsed, f"request failed: {type(error).__name__}")
        elapsed = (time.perf_counter() - start) * 1000
        return parse_d3_answer(raw, self.model, keys, elapsed)


class FakePosition:
    """Answers by option position: always the first option."""

    name = "fake-position"

    def ask(self, prompt: str, question: Question, descriptions: Sequence[str]) -> Answer:
        return Answer(0, None, 0.0)


class FakeRandom:
    name = "fake-random"

    def __init__(self, seed: int) -> None:
        self.seed = seed

    def ask(self, prompt: str, question: Question, descriptions: Sequence[str]) -> Answer:
        rng = random.Random(f"{self.seed}\x1f{prompt}\x1f{question.id}\x1f" + "\x1f".join(descriptions))
        return Answer(rng.randrange(len(descriptions)), None, 0.0)


def read_key(api_key_file: str | None) -> str | None:
    key = os.environ.get("DECISION_API_KEY", "").strip()
    if key:
        return key
    if api_key_file:
        try:
            return Path(api_key_file).expanduser().read_text(encoding="utf-8").strip() or None
        except OSError:
            raise BenchmarkError("cannot read the API key file") from None
    return None


def make_classifier(spec: str, *, model: str, seed: int, api_key_file: str | None) -> Classifier:
    if spec == "fake-position":
        return FakePosition()
    if spec == "fake-random":
        return FakeRandom(seed)
    if spec.startswith("d3="):
        url = spec[3:]
        host = urllib.parse.urlsplit(url).hostname
        if urllib.parse.urlsplit(url).scheme not in ("http", "https") or host is None:
            raise BenchmarkError("d3= needs an http or https URL")
        if host not in LOOPBACK and not _is_loopback_ip(host):
            # Prompts are labelled personal material; only loopback may receive them.
            raise BenchmarkError("d3= must point at loopback, so prompts stay on this machine")
        return D3Classifier(url, model=model, api_key=read_key(api_key_file))
    raise BenchmarkError(f"unknown classifier {spec!r}; use d3=URL, fake-position or fake-random")


def _is_loopback_ip(host: str) -> bool:
    try:
        return ipaddress.ip_address(host).is_loopback
    except ValueError:
        return False


def share(flags) -> float | None:
    values = list(flags)
    return round(sum(1 for value in values if value) / len(values), 4) if values else None


def summarise(question: Question, rows: list[dict]) -> dict:
    ranks = {value: index for index, value in enumerate(question.values)}
    count = len(rows)

    def correct(row: dict) -> bool:
        return row["pred"] == row["gold"]

    def within_one(row: dict) -> bool:
        return row["pred"] is not None and abs(ranks[row["pred"]] - ranks[row["gold"]]) <= 1

    def under_routed(row: dict) -> bool:
        return row["pred"] is None or ranks[row["pred"]] < ranks[row["gold"]]

    def penalty(row: dict) -> int:
        if row["pred"] is None:
            return UNDER_ROUTING_WEIGHT * ranks[row["gold"]]
        gap = ranks[row["pred"]] - ranks[row["gold"]]
        return UNDER_ROUTING_WEIGHT * -gap if gap < 0 else gap

    summary: dict = {
        "items": count,
        "errors": sum(1 for row in rows if row["pred"] is None),
        "exact": share(correct(row) for row in rows),
    }
    if question.ordinal:
        summary["within_one"] = share(within_one(row) for row in rows)
        summary["penalty_mean"] = round(sum(penalty(row) for row in rows) / count, 4)
        summary["under_routed"] = share(under_routed(row) for row in rows)
        hardest = question.values[-1]
        hardest_rows = [row for row in rows if row["gold"] == hardest]
        summary["hardest_under_routed"] = {
            "items": len(hardest_rows),
            "under_routed": sum(1 for row in hardest_rows if under_routed(row)),
        }
    else:
        summary["within_one"] = None
        summary["penalty_mean"] = None
        summary["under_routed"] = None
        summary["hardest_under_routed"] = None

    summary["by_position"] = {}
    for position in POSITIONS:
        subset = [row for row in rows if row["position"] == position]
        if subset:
            entry = {"items": len(subset), "exact": share(correct(row) for row in subset)}
            if question.ordinal:
                entry["within_one"] = share(within_one(row) for row in subset)
            summary["by_position"][position] = entry

    comparable = [row for row in rows if row["pred"] is not None and row["shuffled"] is not None]
    same = share(row["pred"] == row["shuffled"] for row in comparable)
    summary["stability"] = {
        "comparable": len(comparable),
        "same_answer": same,
        "verdict": "n/a" if same is None else ("stable" if same >= STABLE_AT else "UNSTABLE"),
    }

    scored = [row for row in rows if row["pred"] is not None and row["confidence"] is not None]
    if not scored:
        summary["calibration"] = None
    else:
        bins: list[list[dict]] = [[] for _ in range(CALIBRATION_BINS)]
        for row in scored:
            bins[min(int(row["confidence"] * CALIBRATION_BINS), CALIBRATION_BINS - 1)].append(row)
        table = []
        expected_error = 0.0
        for index, members in enumerate(bins):
            label = f"{index / CALIBRATION_BINS:.1f}-{(index + 1) / CALIBRATION_BINS:.1f}"
            if not members:
                table.append({"bin": label, "items": 0, "mean_confidence": None, "accuracy": None})
                continue
            mean_confidence = sum(row["confidence"] for row in members) / len(members)
            accuracy = share(correct(row) for row in members)
            expected_error += len(members) / len(scored) * abs(accuracy - mean_confidence)
            table.append({
                "bin": label,
                "items": len(members),
                "mean_confidence": round(mean_confidence, 4),
                "accuracy": accuracy,
            })
        summary["calibration"] = {
            "items": len(scored),
            "bins": table,
            "expected_error": round(expected_error, 4),
        }
    return summary


def speed(decision_ms: dict[str, float]) -> dict:
    values = sorted(decision_ms.values())
    p95 = values[max(0, math.ceil(0.95 * len(values)) - 1)]
    return {"decisions": len(values), "median_ms": round(statistics.median(values), 1), "p95_ms": round(p95, 1)}


def evaluate(records: list[dict], questions: list[Question], classifier: Classifier, seed: int) -> dict:
    decision_ms = {record["id"]: 0.0 for record in records}
    per_question: dict[str, dict] = {}
    for question in questions:
        rows: list[dict] = []
        for record in records:
            gold = record[question.field]
            if gold not in question.values:
                raise BenchmarkError(f"record {record['id']}: {question.field} is not an option of question {question.id}")
            first = classifier.ask(record["prompt"], question, question.descriptions)
            decision_ms[record["id"]] += first.elapsed_ms
            order = permutation(seed, record["id"], question.id, len(question.options))
            again = classifier.ask(record["prompt"], question, [question.descriptions[i] for i in order])
            rows.append({
                "gold": gold,
                "pred": question.values[first.index] if first.index is not None else None,
                "shuffled": question.values[order[again.index]] if again.index is not None else None,
                "confidence": first.confidence if first.index is not None else None,
                "position": record["position"],
            })
        per_question[question.id] = summarise(question, rows)
    return {"questions": per_question, "speed": speed(decision_ms)}


def run(records: list[dict], questions: list[Question], classifier: Classifier, seed: int, labels_name: str) -> dict:
    result = evaluate(records, questions, classifier, seed)
    return {
        "classifier": classifier.name,
        "seed": seed,
        "labels": {
            "file": labels_name,
            "records": len(records),
            "frozen": sum(1 for record in records if record["frozen"]),
            "self_labelled": sum(1 for record in records if record["self_labelled"]),
        },
        "questions": result["questions"],
        "speed": result["speed"],
    }


def format_text(report: dict) -> str:
    def fmt(value, digits: int = 3) -> str:
        return "n/a" if value is None else f"{value:.{digits}f}"

    labels = report["labels"]
    lines = [
        f"classifier: {report['classifier']}   seed: {report['seed']}",
        f"labels: {labels['file']}   records: {labels['records']}   frozen: {labels['frozen']}"
        f"   self-labelled: {labels['self_labelled']}",
    ]
    for qid, q in report["questions"].items():
        lines += ["", f"question {qid}   items: {q['items']}   errors: {q['errors']}"]
        lines.append(f"  exact:               {fmt(q['exact'])}")
        if q["within_one"] is None:
            lines.append("  within one:          n/a (nominal question)")
            lines.append("  under-routing:       n/a (nominal question)")
        else:
            hardest = q["hardest_under_routed"]
            lines.append(f"  within one:          {fmt(q['within_one'])}")
            lines.append(f"  penalty (mean):      {fmt(q['penalty_mean'], 4)}   (under-routing counts {UNDER_ROUTING_WEIGHT}x the gap)")
            lines.append(f"  under-routed:        {fmt(q['under_routed'])}")
            lines.append(f"  hardest under-routed: {hardest['under_routed']} of {hardest['items']}")
        for position, entry in q["by_position"].items():
            within = "" if "within_one" not in entry else f"   within one {fmt(entry['within_one'])}"
            lines.append(f"  {position} prompts:        {entry['items']} items   exact {fmt(entry['exact'])}{within}")
        stability = q["stability"]
        lines.append(
            f"  stability:           {fmt(stability['same_answer'])} same answer after reordering "
            f"({stability['comparable']} compared)   {stability['verdict']}"
        )
        calibration = q["calibration"]
        if calibration is None:
            lines.append("  calibration:         n/a (classifier gave no confidence)")
        else:
            lines.append(f"  calibration:         expected error {fmt(calibration['expected_error'], 4)} over {calibration['items']} items")
            for row in calibration["bins"]:
                if row["items"]:
                    lines.append(
                        f"    confidence {row['bin']}: {row['items']} items, mean {fmt(row['mean_confidence'])}, "
                        f"accuracy {fmt(row['accuracy'])}"
                    )
    speed_report = report["speed"]
    lines += [
        "",
        f"speed (wall clock, two questions per decision): median {speed_report['median_ms']} ms, "
        f"p95 {speed_report['p95_ms']} ms over {speed_report['decisions']} decisions",
    ]
    return "\n".join(lines)


def main(argv: list[str] | None = None) -> int:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--labels", required=True, type=Path, help="labelled-set JSONL file")
    parser.add_argument("--questions", required=True, type=Path, help="question spec JSON file")
    parser.add_argument("--classifier", required=True, help="d3=URL, fake-position or fake-random")
    parser.add_argument("--seed", type=int, default=0, help="seeds option reordering and random guessers")
    parser.add_argument("--model", default=DEFAULT_MODEL, help="model name the d3 server must answer with")
    parser.add_argument("--api-key-file", help="bearer key file for d3=; DECISION_API_KEY is preferred")
    parser.add_argument("--frozen-only", action="store_true", help="score only records marked frozen")
    parser.add_argument("--format", choices=("text", "json"), default="text")
    args = parser.parse_args(argv)
    try:
        records = load_labels(args.labels)
        if args.frozen_only:
            records = [record for record in records if record["frozen"]]
            if not records:
                raise BenchmarkError("no frozen records")
        questions = load_questions(args.questions)
        classifier = make_classifier(args.classifier, model=args.model, seed=args.seed, api_key_file=args.api_key_file)
        report = run(records, questions, classifier, args.seed, args.labels.name)
    except BenchmarkError as error:
        print(f"error: {error}", file=sys.stderr)
        return 2
    print(format_text(report) if args.format == "text" else json.dumps(report, indent=2, sort_keys=True))
    return 0


if __name__ == "__main__":
    sys.exit(main())
