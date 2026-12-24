#!/usr/bin/env python3
"""Label prompts by hand for the router benchmark, one prompt at a time.

Shows the prompt and the rubric, never a classifier's answer, a model name or an
effort level: the labels exist to score classifiers, so a label taken after
seeing a guess is worthless. This module holds no classifier and talks to
nothing over the network; it imports `benchmark_runner` only for the
labelled-set schema, so the file it writes is the file the runner reads.

    python3 label_prompts.py --sample SAMPLE.jsonl --out LABELS.jsonl
    python3 label_prompts.py --out LABELS.jsonl --status --sample SAMPLE.jsonl
    python3 label_prompts.py --out LABELS.jsonl --validate
    python3 label_prompts.py --out LABELS.jsonl --freeze

Quit any time with `q`; rerunning the same command resumes where you stopped and
never re-asks a label you already gave. Each answer is flushed to disk before the
next prompt appears. A run interrupted mid-write leaves at most a partial last
line, which the next run drops, or a whole last record without its newline,
which the next run finishes. Any other damage to the output stops the tool with the line number and
leaves the file exactly as it was. One session at a time holds an output file;
`--status` only reads, and `--freeze` refuses a file that needs repair.

Sample records (JSONL) carry the labelled-set fields minus the labels:
`id`, `prompt`, `position`, `source`, `self_labelled`, and optionally
`difficulty` and `deliverable` when we labelled that record ourselves earlier.
A record that already carries both labels is copied through without being asked.

Real prompts and labels live outside this repository, under
`~/.local/share/model-router/`. Nothing here holds prompt text.
"""

from __future__ import annotations

import argparse
import fcntl
import json
import os
import sys
from dataclasses import dataclass
from pathlib import Path
from typing import Callable, Iterable, Sequence, TextIO

import benchmark_runner as bench

# The labels a record needs before the runner will read it; everything else in
# bench.LABEL_FIELDS a sample either carries or this tool fills in.
ASKED_FIELDS = ("difficulty", "deliverable")
SAMPLE_REQUIRED = ("id", "prompt", "position", "source", "self_labelled")
SAMPLE_OPTIONAL = ASKED_FIELDS

RULE = "=" * 72

# The router's difficulty question, in its own words (services/Classifier.ts,
# mirrored in router-questions.json). Weakest to strongest; the keys are the
# order the options are listed in, so `3` is always the hardest.
DIFFICULTY_OPTIONS: tuple[tuple[str, str], ...] = (
    ("routine", "Routine: a lookup, a one-line edit, a commit message, or a short mechanical change"),
    ("ordinary", "Ordinary: a normal feature, a fix with a clear cause, or reviewing a diff"),
    ("hard", "Hard: a subtle or intermittent bug, a broad migration, or open-ended design work"),
)

# The router's deliverable question. Three options, two of which mean "not a
# document": asked as a pair, a lookup or a commit message answers "prose",
# because its output genuinely is. Answer the kind of work; the file records the
# boolean the router acts on.
DELIVERABLE_OPTIONS: tuple[tuple[bool, str], ...] = (
    (False, "A change to source code or configuration files"),
    (False, "A diagnosis, an explanation, or an answer to a question"),
    (True, "A document written for people to read, such as a README, guide or announcement"),
)

DIFFICULTY_QUESTION = "How difficult is this task for an experienced software engineer?"
DELIVERABLE_QUESTION = "What will this task produce?"

TIE_BREAK = "If two difficulty levels both fit, pick the higher one."
HELP = """Keys
  1 2 3  answer the question
  s      skip this prompt (asked again on the next run)
  b      undo the last label saved in this run and ask it again
  ?      print the rubric again
  q      save and quit
"""


class LabellingError(Exception):
    """A bad sample, a bad output file, or an impossible request. Never carries prompt text."""


@dataclass(frozen=True)
class SampleRecord:
    id: str
    prompt: str
    position: str
    source: str
    self_labelled: bool
    # Present only when we labelled this record ourselves earlier.
    difficulty: str | None
    deliverable: bool | None

    @property
    def prelabelled(self) -> bool:
        return self.difficulty is not None and self.deliverable is not None


def load_sample(path: Path) -> list[SampleRecord]:
    """Read the prompts to label. Rejects anything the runner would later reject."""
    records: list[SampleRecord] = []
    seen: set[str] = set()
    for number, line in enumerate(path.read_text(encoding="utf-8").splitlines(), start=1):
        if not line.strip():
            continue
        where = f"{path.name}:{number}"
        try:
            row = json.loads(line)
        except json.JSONDecodeError:
            raise LabellingError(f"{where}: not valid JSON") from None
        if not isinstance(row, dict):
            raise LabellingError(f"{where}: a record must be a JSON object")
        allowed = set(SAMPLE_REQUIRED) | set(SAMPLE_OPTIONAL)
        if not set(SAMPLE_REQUIRED) <= set(row) or not set(row) <= allowed:
            raise LabellingError(
                f"{where}: a record needs the fields {', '.join(SAMPLE_REQUIRED)}"
                f" and may add {', '.join(SAMPLE_OPTIONAL)}"
            )
        for field in ("id", "prompt", "position", "source"):
            if not isinstance(row[field], str) or not row[field].strip():
                raise LabellingError(f"{where}: {field} must be a non-empty string")
        if not isinstance(row["self_labelled"], bool):
            raise LabellingError(f"{where}: self_labelled must be true or false")
        if row["position"] not in bench.POSITIONS:
            raise LabellingError(f"{where}: position must be first or later")
        if len(row["prompt"]) > bench.MAX_PROMPT:
            raise LabellingError(f"{where}: prompt is longer than the labelled set's {bench.MAX_PROMPT} characters")
        if "difficulty" in row and row["difficulty"] not in bench.DIFFICULTY:
            raise LabellingError(f"{where}: difficulty must be one of {', '.join(bench.DIFFICULTY)}")
        if "deliverable" in row and not isinstance(row["deliverable"], bool):
            raise LabellingError(f"{where}: deliverable must be true or false")
        if ("difficulty" in row) != ("deliverable" in row):
            raise LabellingError(f"{where}: carry both labels or neither")
        if row["id"] in seen:
            raise LabellingError(f"{where}: duplicate id {row['id']}")
        seen.add(row["id"])
        records.append(
            SampleRecord(
                id=row["id"],
                prompt=row["prompt"],
                position=row["position"],
                source=row["source"],
                self_labelled=row["self_labelled"],
                difficulty=row.get("difficulty"),
                deliverable=row.get("deliverable"),
            )
        )
    if not records:
        raise LabellingError(f"{path.name}: no records")
    return records


def _saved_record(line: bytes) -> tuple[dict | None, str]:
    """Parse one saved line: the record, or None and why it is unusable."""
    try:
        row = json.loads(line.decode("utf-8"))
    except (json.JSONDecodeError, UnicodeDecodeError):
        return None, "not valid JSON"
    if not isinstance(row, dict) or set(row) != set(bench.LABEL_FIELDS):
        return None, f"a record must have exactly the fields {', '.join(bench.LABEL_FIELDS)}"
    if not isinstance(row["id"], str) or not row["id"].strip():
        return None, "id must be a non-empty string"
    return row, ""


def read_saved(path: Path) -> tuple[list[dict], int, int, bool]:
    """Read labels saved so far, without changing the file.

    Returns the complete records, the byte offset just past the last complete
    one, the length of a partial last line, and whether the last record is
    complete but lacks its newline. Two kinds of damage are recoverable, both
    left by a run killed mid-write at the end of the file: a final line cut
    short (not valid JSON), which truncating to the offset drops; and a final
    record that is whole but lost its newline, which is kept and counted, and
    which the caller may finish by appending the newline. Anything else -- a
    bad line followed by more lines, a finished line that does not parse, a
    field set that no longer matches, a duplicate id, with or without a newline
    -- may sit in front of real labels, so it raises instead and the caller
    refuses to start. Nothing here writes.
    """
    if not path.exists():
        return [], 0, 0, False
    raw = path.read_bytes()
    records: list[dict] = []
    seen: set[str] = set()
    offset = 0
    cursor = 0
    number = 0
    while cursor < len(raw):
        number += 1
        end = raw.find(b"\n", cursor)
        if end == -1:
            # No terminator: the last write never finished. A prefix of a record
            # is never valid JSON, so anything that parses was written whole.
            tail = raw[cursor:]
            try:
                json.loads(tail.decode("utf-8"))
            except (json.JSONDecodeError, UnicodeDecodeError):
                break  # cut short mid-write: a partial last line
            row, problem = _saved_record(tail)
            if row is None:
                raise_damaged(path, number, f"{problem}, with no newline after it")
            if row["id"] in seen:
                raise_damaged(path, number, f"duplicate id {row['id']}, with no newline after it")
            records.append(row)
            return records, len(raw), 0, True
        line = raw[cursor:end]
        cursor = end + 1
        if not line.strip():
            offset = cursor
            continue
        row, problem = _saved_record(line)
        if row is None:
            raise_damaged(path, number, problem)
        if row["id"] in seen:
            raise_damaged(path, number, f"duplicate id {row['id']}")
        seen.add(row["id"])
        records.append(row)
        offset = cursor
    return records, offset, len(raw) - offset, False


def raise_damaged(path: Path, number: int, problem: str) -> None:
    raise LabellingError(
        f"{path} line {number}: {problem}; refusing to start so no label is lost. "
        "The file was not changed. Fix or move that line by hand, then rerun."
    )


def acquire_lock(path: Path) -> int:
    """Hold an exclusive lock on a sibling `.lock` file for as long as the fd is open.

    A sibling rather than the output itself, because `--freeze` replaces the
    output file and a lock on the old inode would no longer exclude anyone.
    """
    path.parent.mkdir(parents=True, exist_ok=True)
    lock = path.with_name(path.name + ".lock")
    descriptor = os.open(lock, os.O_RDWR | os.O_CREAT, 0o600)
    try:
        fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
    except BlockingIOError:
        os.close(descriptor)
        raise LabellingError(
            f"{path} is already open in another session (lock {lock.name}); quit that one first"
        ) from None
    return descriptor


def complete(record: SampleRecord, difficulty: str, deliverable: bool) -> dict:
    """One labelled-set record: exactly the runner's fields, in its order."""
    row = {
        "id": record.id,
        "prompt": record.prompt,
        "difficulty": difficulty,
        "deliverable": deliverable,
        "position": record.position,
        "source": record.source,
        "self_labelled": record.self_labelled,
        "frozen": False,
    }
    assert set(row) == set(bench.LABEL_FIELDS), "output must match the labelled-set schema"
    return row


class Store:
    """Append-only JSONL, durable per record, with an undo that truncates.

    Opening one takes the session lock and reads the file without changing it.
    The only write that is not an append or an undo is `repair`, which drops a
    partial last line or adds the newline a whole last record lost, and nothing
    else.
    """

    def __init__(self, path: Path) -> None:
        self.path = path
        self._lock: int | None = acquire_lock(path)
        try:
            self.records, offset, self.partial, self.unterminated = read_saved(path)
        except BaseException:
            self.close()
            raise
        self.discarded = 0
        self.added_newline = False
        self._offsets = [offset]

    def close(self) -> None:
        if self._lock is not None:
            os.close(self._lock)  # closing the descriptor releases the flock
            self._lock = None

    def __enter__(self) -> "Store":
        return self

    def __exit__(self, *_: object) -> None:
        self.close()

    def repair(self) -> None:
        """Make the next append start on a clean line.

        Finishes a whole last record that lost its newline by appending the
        newline, or drops a partial last line. Only ever called under the lock.
        """
        if self.unterminated:
            with self.path.open("ab") as handle:
                handle.write(b"\n")
                handle.flush()
                os.fsync(handle.fileno())
            self._offsets = [self._offsets[0] + 1]
            self.unterminated, self.added_newline = False, True
            return
        if not self.partial:
            return
        with self.path.open("r+b") as handle:
            handle.truncate(self._offsets[0])
            handle.flush()
            os.fsync(handle.fileno())
        self.discarded, self.partial = self.partial, 0

    def mark_undo_floor(self) -> None:
        """Make everything saved so far permanent for `undo`."""
        self._offsets = self._offsets[-1:]

    @property
    def can_undo(self) -> bool:
        return len(self._offsets) > 1

    @property
    def ids(self) -> set[str]:
        return {row["id"] for row in self.records}

    def append(self, row: dict) -> None:
        if self.partial or self.unterminated:
            raise LabellingError(f"{self.path.name}: repair the last line before appending")
        if row["id"] in self.ids:
            raise LabellingError(f"{row['id']} is already saved")
        descriptor = os.open(self.path, os.O_WRONLY | os.O_APPEND | os.O_CREAT, 0o600)
        with os.fdopen(descriptor, "a", encoding="utf-8") as handle:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
            handle.flush()
            os.fsync(handle.fileno())
            self._offsets.append(handle.tell())
        self.records.append(row)

    def undo(self) -> dict | None:
        """Remove the last record saved since the undo floor and return it."""
        if not self.can_undo:
            return None
        self._offsets.pop()
        with self.path.open("r+b") as handle:
            handle.truncate(self._offsets[-1])
            handle.flush()
            os.fsync(handle.fileno())
        return self.records.pop()


def wrap(text: str, width: int = 72) -> list[str]:
    """Wrap for display without collapsing the prompt's own line breaks."""
    lines: list[str] = []
    for paragraph in text.split("\n"):
        if not paragraph.strip():
            lines.append("")
            continue
        current = ""
        for word in paragraph.split(" "):
            while len(word) > width:  # an unbroken path or token
                if current:
                    lines.append(current)
                    current = ""
                lines.append(word[:width])
                word = word[width:]
            if not current:
                current = word
            elif len(current) + 1 + len(word) <= width:
                current = f"{current} {word}"
            else:
                lines.append(current)
                current = word
        lines.append(current)
    return lines


def render_question(out: TextIO, question: str, options: Sequence[tuple[object, str]]) -> None:
    out.write(f"\n{question}\n")
    for number, (_, description) in enumerate(options, start=1):
        for index, line in enumerate(wrap(description, 66)):
            out.write(f"  {number}. {line}\n" if index == 0 else f"     {line}\n")


def render_prompt(out: TextIO, record: SampleRecord, done: int, total: int) -> None:
    out.write(f"\n{RULE}\n")
    out.write(f"[{done + 1}/{total}]  {record.id}  ({record.position} message)\n")
    out.write(f"{RULE}\n")
    for line in wrap(record.prompt):
        out.write(f"{line}\n")


def render_rubric(out: TextIO, rubric: Path | None) -> None:
    out.write(f"\n{RULE}\nRubric\n{RULE}\n")
    render_question(out, DIFFICULTY_QUESTION, DIFFICULTY_OPTIONS)
    render_question(out, DELIVERABLE_QUESTION, DELIVERABLE_OPTIONS)
    out.write(f"\n{TIE_BREAK}\n")
    if rubric is not None:
        out.write(f"Full rubric: {rubric}\n")
    out.write(f"\n{HELP}")


class Quit(Exception):
    """The labeller asked to stop."""


class Undo(Exception):
    """The labeller asked to take back the last saved label."""


class Skip(Exception):
    """The labeller passed on this prompt."""


def ask(
    out: TextIO,
    read: Callable[[str], str],
    question: str,
    options: Sequence[tuple[object, str]],
    rubric: Path | None,
    can_undo: Callable[[], bool] = lambda: True,
) -> object:
    """Ask one question until it is answered, skipped, undone or quit."""
    render_question(out, question, options)
    keys = {str(number) for number in range(1, len(options) + 1)}
    while True:
        answer = read(f"  [1-{len(options)}, s skip, b undo, ? rubric, q quit] ").strip().lower()
        if answer in keys:
            return options[int(answer) - 1][0]
        if answer == "q":
            raise Quit
        if answer == "b":
            if not can_undo():
                # Keep whatever this prompt already has; ask the same question again.
                out.write("  Nothing to undo.\n")
                continue
            raise Undo
        if answer == "s":
            raise Skip
        if answer == "?":
            render_rubric(out, rubric)
            render_question(out, question, options)
            continue
        out.write("  Answer with a number, or s, b, ? or q.\n")


def reader(stream: TextIO, out: TextIO) -> Callable[[str], str]:
    def read(prompt: str) -> str:
        out.write(prompt)
        out.flush()
        line = stream.readline()
        if line == "":  # the input ended; treat it as quitting, not as an answer
            out.write("\n")
            raise Quit
        return line
    return read


def summarise(records: Sequence[dict], path: Path, total: int, pending: Iterable[SampleRecord]) -> str:
    """Progress, with the blind labels tallied apart from the carried self-labelled ones."""
    own = [row for row in records if not row["self_labelled"]]
    carried = len(records) - len(own)
    counts: dict[str, int] = {}
    for row in own:
        counts[row["difficulty"]] = counts.get(row["difficulty"], 0) + 1
    documents = sum(1 for row in own if row["deliverable"])
    frozen = sum(1 for row in records if row["frozen"])
    spread = ", ".join(f"{name} {counts.get(name, 0)}" for name in bench.DIFFICULTY)
    return (
        f"{len(records)} of {total} labelled ({len(list(pending))} left)\n"
        f"  labelled by you: {len(own)}\n"
        f"    difficulty: {spread}\n"
        f"    document deliverable: {documents}\n"
        f"  carried self-labelled: {carried}\n"
        f"  frozen: {frozen}\n"
        f"  file: {path}"
    )


def run(
    sample: list[SampleRecord],
    store: Store,
    out: TextIO,
    read: Callable[[str], str],
    rubric: Path | None,
) -> int:
    saved = store.ids
    pending = [record for record in sample if record.id not in saved]
    if store.discarded:
        out.write(f"Dropped {store.discarded} unusable bytes at the end of {store.path.name}.\n")
    if store.added_newline:
        out.write(f"Added the newline missing after the last saved label in {store.path.name}.\n")
    if store.records:
        out.write(f"Resuming: {len(store.records)} already labelled, {len(pending)} to go.\n")
    render_rubric(out, rubric)

    # Our own earlier labels: kept as they are, flagged, never re-asked. Carried
    # up front and below the undo floor, so `b` only ever takes back a label the
    # labeller gave in this run.
    carried = 0
    for record in [record for record in pending if record.prelabelled]:
        store.append(complete(record, record.difficulty, record.deliverable))
        carried += 1
    pending = [record for record in pending if not record.prelabelled]
    store.mark_undo_floor()

    index = 0
    while index < len(pending):
        record = pending[index]
        render_prompt(out, record, len(store.records), len(sample))
        try:
            difficulty = ask(out, read, DIFFICULTY_QUESTION, DIFFICULTY_OPTIONS, rubric, lambda: store.can_undo)
            deliverable = ask(out, read, DELIVERABLE_QUESTION, DELIVERABLE_OPTIONS, rubric, lambda: store.can_undo)
        except Quit:
            break
        except Skip:
            out.write("  Skipped.\n")
            index += 1
            continue
        except Undo:
            # `ask` raises Undo only when there is something to undo.
            undone = store.undo()
            assert undone is not None
            # Ask the undone record again before this one.
            pending.insert(index, next(item for item in sample if item.id == undone["id"]))
            out.write(f"  Took back {undone['id']}.\n")
            continue
        store.append(complete(record, difficulty, deliverable))
        index += 1

    if carried:
        out.write(f"\nCarried {carried} record(s) we had labelled ourselves, unasked.\n")
    left = (record for record in sample if record.id not in store.ids)
    out.write(f"\n{summarise(store.records, store.path, len(sample), left)}\n")
    return 0


def freeze(store: Store, out: TextIO) -> int:
    """Mark every saved record frozen, by rewriting the file atomically.

    Refuses a file that needs any repair: freezing is the last step, and it
    should never be the step that silently drops something.
    """
    if store.partial:
        raise LabellingError(
            f"{store.path} ends in a partial line ({store.partial} bytes); refusing to freeze. "
            "The file was not changed. Run the labelling command once to drop it, then freeze."
        )
    if store.unterminated:
        raise LabellingError(
            f"{store.path}: the final record is missing its newline; refusing to freeze. "
            "The file was not changed. Run the labelling command once to add it, then freeze."
        )
    if not store.records:
        raise LabellingError(f"{store.path.name}: nothing to freeze")
    rows = [dict(row, frozen=True) for row in store.records]
    temporary = store.path.with_name(store.path.name + ".tmp")
    descriptor = os.open(temporary, os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
    with os.fdopen(descriptor, "w", encoding="utf-8") as handle:
        for row in rows:
            handle.write(json.dumps(row, ensure_ascii=False) + "\n")
        handle.flush()
        os.fsync(handle.fileno())
    temporary.replace(store.path)
    # Make the rename itself durable, not only the new file's contents.
    directory = os.open(store.path.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(directory)
    finally:
        os.close(directory)
    out.write(f"Froze {len(rows)} record(s) in {store.path}.\n")
    return 0


def status(sample: list[SampleRecord], path: Path, out: TextIO) -> int:
    """Report progress strictly read-only: no lock, no repair, no write.

    Without the lock it may read the file while a session is mid-append, so a
    tail a kill would also leave (a partial line, or a whole record not yet
    followed by its newline) is reported softly, not refused.
    """
    records, _, partial, unterminated = read_saved(path)
    check_subset(path, records, sample)
    left = (record for record in sample if record.id not in {row["id"] for row in records})
    out.write(f"{summarise(records, path, len(sample), left)}\n")
    if partial:
        out.write(
            f"  partial last line: {partial} bytes (left as it is; the next labelling run drops it)\n"
        )
    if unterminated:
        out.write("  final record missing its newline (the next labelling run adds it)\n")
    return 0


def check_subset(path: Path, records: Sequence[dict], sample: Sequence[SampleRecord]) -> None:
    """Saved labels must all belong to this sample; a grown sample is a superset."""
    unknown = {row["id"] for row in records} - {record.id for record in sample}
    if unknown:
        raise LabellingError(
            f"{path.name} holds {len(unknown)} record(s) this sample does not: "
            f"{', '.join(sorted(unknown)[:3])}"
        )


def validate(path: Path, out: TextIO) -> int:
    """Read the file the way the benchmark runner does, and report the shape."""
    records = bench.load_labels(path)
    positions = {name: sum(1 for row in records if row["position"] == name) for name in bench.POSITIONS}
    difficulties = {name: sum(1 for row in records if row["difficulty"] == name) for name in bench.DIFFICULTY}
    out.write(f"{path}: {len(records)} record(s) accepted by the benchmark runner\n")
    out.write(f"  position: {', '.join(f'{k} {v}' for k, v in positions.items())}\n")
    out.write(f"  difficulty: {', '.join(f'{k} {v}' for k, v in difficulties.items())}\n")
    out.write(f"  document deliverable: {sum(1 for row in records if row['deliverable'])}\n")
    out.write(f"  self-labelled: {sum(1 for row in records if row['self_labelled'])}\n")
    out.write(f"  frozen: {sum(1 for row in records if row['frozen'])}\n")
    return 0


def main(argv: Sequence[str] | None = None, out: TextIO | None = None, stdin: TextIO | None = None) -> int:
    out = sys.stdout if out is None else out
    stdin = sys.stdin if stdin is None else stdin
    parser = argparse.ArgumentParser(
        prog="label_prompts.py",
        description="Label prompts by hand for the router benchmark. Shows no classifier's answer.",
    )
    parser.add_argument("--out", required=True, type=Path, help="labelled-set JSONL to append to (created if absent)")
    parser.add_argument("--sample", type=Path, help="JSONL of prompts to label")
    parser.add_argument("--rubric", type=Path, help="path to labelling-rubric.md, shown as a pointer")
    parser.add_argument("--status", action="store_true", help="print progress and exit")
    parser.add_argument("--validate", action="store_true", help="check the output against the runner and exit")
    parser.add_argument("--freeze", action="store_true", help="mark every saved record frozen and exit")
    args = parser.parse_args(argv)

    if sum([args.status, args.validate, args.freeze]) > 1:
        raise LabellingError("choose one of --status, --validate and --freeze")
    if args.validate:
        return validate(args.out, out)
    if args.freeze:
        with Store(args.out) as store:
            return freeze(store, out)
    if args.sample is None:
        raise LabellingError("--sample is required unless you pass --validate or --freeze")

    sample = load_sample(args.sample)
    if args.status:
        return status(sample, args.out, out)
    rubric = args.rubric if args.rubric is not None else Path(__file__).with_name("labelling-rubric.md")
    with Store(args.out) as store:
        # Check before repairing, so a wrong --out is refused untouched.
        check_subset(args.out, store.records, sample)
        store.repair()
        return run(sample, store, out, reader(stdin, out), rubric if rubric.exists() else None)


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (LabellingError, bench.BenchmarkError) as error:
        print(f"label_prompts.py: {error}", file=sys.stderr)
        sys.exit(2)
    except KeyboardInterrupt:
        print("\nStopped. Rerun the same command to resume.", file=sys.stderr)
        sys.exit(130)
