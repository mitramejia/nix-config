import io
import json
import os
import stat
import subprocess
import sys
import tempfile
import unittest
from collections import Counter
from pathlib import Path
from unittest import mock

import benchmark_runner as bench
import build_sample
import label_prompts as tool

# Synthetic prompts only. Real prompts and labels live outside this repository,
# under ~/.local/share/model-router/; nothing in this file is a real prompt.
SAMPLE = [
    {"id": "c-1", "prompt": "A case we labelled ourselves, carried in already answered.",
     "position": "first", "source": "router-cases", "self_labelled": True,
     "difficulty": "ordinary", "deliverable": True},
    {"id": "a-1", "prompt": "Add one package to the user package list.", "position": "first",
     "source": "synthetic", "self_labelled": False},
    {"id": "a-2", "prompt": "Work out where to split the core from the adapter, then do it.",
     "position": "first", "source": "synthetic", "self_labelled": False},
    {"id": "a-3", "prompt": "Write the release announcement for the new storage layer.",
     "position": "later", "source": "synthetic", "self_labelled": False},
]
PROMPTS = {record["id"]: record["prompt"] for record in SAMPLE}

# One difficulty answer and one deliverable answer per prompt, in option order:
# difficulty 1/2/3 is routine/ordinary/hard, deliverable 1/2/3 is code, answer, document.
ANSWERS = {"routine-code": "1\n1\n", "hard-answer": "3\n2\n", "ordinary-document": "2\n3\n"}


def write_sample(directory: Path, records=SAMPLE) -> Path:
    path = directory / "sample.jsonl"
    path.write_text("".join(json.dumps(record) + "\n" for record in records), encoding="utf-8")
    return path


def run(sample: Path, out: Path, keys: str, rubric: Path | None = None):
    """Drive the tool with scripted keystrokes and return (exit code, what it printed)."""
    printed = io.StringIO()
    argv = ["--sample", str(sample), "--out", str(out)]
    if rubric is not None:
        argv += ["--rubric", str(rubric)]
    code = tool.main(argv, out=printed, stdin=io.StringIO(keys))
    return code, printed.getvalue()


def saved(path: Path) -> list[dict]:
    return [json.loads(line) for line in path.read_text(encoding="utf-8").splitlines() if line.strip()]


def five_labels(path: Path) -> bytes:
    """Write five finished synthetic labels and return the file's bytes."""
    rows = [
        {"id": f"s-{number}", "prompt": f"Synthetic task number {number}.", "difficulty": "routine",
         "deliverable": False, "position": "first", "source": "synthetic", "self_labelled": False,
         "frozen": False}
        for number in range(1, 6)
    ]
    path.write_text("".join(json.dumps(row) + "\n" for row in rows), encoding="utf-8")
    return path.read_bytes()


def five_sample(directory: Path) -> Path:
    return write_sample(directory, [
        {"id": f"s-{number}", "prompt": f"Synthetic task number {number}.", "position": "first",
         "source": "synthetic", "self_labelled": False}
        for number in range(1, 8)
    ])


TEMPLATES = (
    "Implement synthetic feature {n} in the {p} module and cover it with tests",
    "Why does synthetic job {n} in {p} fail with a timeout on every second run",
    "Review the synthetic diff {n} for {p} and list anything that would break",
    "Write the synthetic README section {n} that explains how {p} is configured",
)


def skewed(sizes: dict[str, int]) -> list:
    """Synthetic candidates: per project, half first and half later, varied kinds."""
    candidates = []
    for project, size in sizes.items():
        for number in range(size):
            text = TEMPLATES[number % len(TEMPLATES)].format(n=number, p=project)
            position = "first" if number % 2 == 0 else "later"
            candidates.append(build_sample.Candidate(text, position, project, build_sample.kind_of(text)))
    return candidates


def grow_fixture(directory: Path) -> tuple[Path, Path]:
    """A synthetic collection big enough for a 100 and a 120 sample, and one router case."""
    sizes = {"big": 240, "middling": 80} | {f"other-{number}": 20 for number in range(5)}
    collection = directory / "prompts.clean.jsonl"
    collection.write_text("".join(
        json.dumps({"text": candidate.text, "position": candidate.position,
                    "project": f"/home/USER/{candidate.project}"}) + "\n"
        for candidate in skewed(sizes)
    ), encoding="utf-8")
    cases = directory / "cases.json"
    cases.write_text(json.dumps([
        {"id": "case-1", "prompt": "A synthetic router case.", "difficulty": "ordinary", "deliverable": False},
    ]), encoding="utf-8")
    return collection, cases


class OutputFormat(unittest.TestCase):
    def test_a_finished_run_is_read_by_the_benchmark_runner(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            keys = ANSWERS["routine-code"] + ANSWERS["hard-answer"] + ANSWERS["ordinary-document"]
            code, _ = run(write_sample(root), out, keys)
            self.assertEqual(code, 0)
            records = bench.load_labels(out)
            self.assertEqual(len(records), 4)
            for record in records:
                self.assertEqual(set(record), set(bench.LABEL_FIELDS))
                self.assertIsInstance(record["deliverable"], bool)
                self.assertIn(record["difficulty"], bench.DIFFICULTY)
                self.assertFalse(record["frozen"])

    def test_the_answers_land_on_the_right_fields(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            keys = ANSWERS["routine-code"] + ANSWERS["hard-answer"] + ANSWERS["ordinary-document"]
            run(write_sample(root), out, keys)
            by_id = {record["id"]: record for record in saved(out)}
            self.assertEqual((by_id["a-1"]["difficulty"], by_id["a-1"]["deliverable"]), ("routine", False))
            self.assertEqual((by_id["a-2"]["difficulty"], by_id["a-2"]["deliverable"]), ("hard", False))
            self.assertEqual((by_id["a-3"]["difficulty"], by_id["a-3"]["deliverable"]), ("ordinary", True))

    def test_the_second_deliverable_option_also_means_not_a_document(self):
        # The router's question offers three options, two of which are false.
        self.assertEqual([value for value, _ in tool.DELIVERABLE_OPTIONS], [False, False, True])
        self.assertEqual([value for value, _ in tool.DIFFICULTY_OPTIONS], list(bench.DIFFICULTY))

    def test_the_questions_are_the_router_s_own_words(self):
        questions = json.loads((Path(__file__).parent / "router-questions.json").read_text(encoding="utf-8"))
        by_id = {question["id"]: question for question in questions["questions"]}
        self.assertEqual(tool.DIFFICULTY_QUESTION, by_id["difficulty"]["instructions"])
        self.assertEqual(tool.DELIVERABLE_QUESTION, by_id["deliverable"]["instructions"])
        self.assertEqual(
            [list(option) for option in tool.DIFFICULTY_OPTIONS],
            [[option["value"], option["description"]] for option in by_id["difficulty"]["options"]],
        )
        self.assertEqual(
            [list(option) for option in tool.DELIVERABLE_OPTIONS],
            [[option["value"], option["description"]] for option in by_id["deliverable"]["options"]],
        )

    def test_a_self_labelled_case_is_carried_through_unasked(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            # Quit on the first question: the carried case is still saved.
            _, printed = run(write_sample(root), out, "q\n")
            carried = saved(out)
            self.assertEqual([record["id"] for record in carried], ["c-1"])
            self.assertEqual(carried[0]["difficulty"], "ordinary")
            self.assertTrue(carried[0]["deliverable"])
            self.assertTrue(carried[0]["self_labelled"])
            self.assertIn("Carried 1 record", printed)


class NeverShowsAGuess(unittest.TestCase):
    """The labels only mean something if they were given blind."""

    FORBIDDEN = ("opus", "sonnet", "haiku", "fable", "classifier", "confidence",
                 "guess", "predict", "effort", "d3-lite", "d3.1-nano")

    def test_the_screen_shows_only_the_prompt_and_the_rubric(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            rubric = root / "labelling-rubric.md"
            rubric.write_text("# rubric\n", encoding="utf-8")
            keys = ANSWERS["routine-code"] + "?\n" + ANSWERS["hard-answer"] + ANSWERS["ordinary-document"]
            _, printed = run(write_sample(root), out, keys, rubric=rubric)
            lowered = printed.lower()
            for word in self.FORBIDDEN:
                self.assertNotIn(word, lowered, f"the labeller must not see {word!r}")

    def test_the_module_holds_no_classifier_and_no_network_call(self):
        source = (Path(__file__).parent / "label_prompts.py").read_text(encoding="utf-8")
        for forbidden in ("urllib", "socket", "http", "subprocess", "make_classifier", "D3Classifier", "requests"):
            self.assertNotIn(forbidden, source, f"label_prompts.py must not reach for {forbidden}")
        # It borrows the runner's schema and nothing that answers a question.
        self.assertEqual(
            {name for name in dir(bench) if name.startswith(("Fake", "D3")) and hasattr(tool, name)},
            set(),
        )

    def test_the_rubric_carries_the_tie_break_rule(self):
        rubric = (Path(__file__).parent / "labelling-rubric.md").read_text(encoding="utf-8").lower()
        self.assertIn("if unsure, pick the higher level", rubric)
        for value in bench.DIFFICULTY:
            self.assertIn(f"### {value}", rubric)


class Resume(unittest.TestCase):
    def test_quitting_keeps_what_was_answered(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            run(write_sample(root), out, ANSWERS["routine-code"] + "q\n")
            self.assertEqual(sorted(record["id"] for record in saved(out)), ["a-1", "c-1"])

    def test_resuming_never_re_asks_a_saved_label(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, ANSWERS["routine-code"] + "q\n")
            first = saved(out)
            # Enough keystrokes for every remaining prompt, and no more.
            _, printed = run(sample, out, ANSWERS["hard-answer"] + ANSWERS["ordinary-document"])
            after = saved(out)
            self.assertEqual(len(after), 4)
            self.assertEqual(after[: len(first)], first, "earlier labels must survive byte for byte")
            self.assertIn("Resuming: 2 already labelled, 2 to go.", printed)
            self.assertNotIn(PROMPTS["a-1"], printed, "a labelled prompt is never shown again")

    def test_resuming_is_safe_when_the_file_was_cut_mid_write(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, ANSWERS["routine-code"] + ANSWERS["hard-answer"] + "q\n")
            whole = out.read_bytes()
            self.assertEqual(len(saved(out)), 3)
            # Cut the last record in half, as a kill during a write would.
            intact = whole[: whole.rindex(b"\n", 0, -1) + 1]
            out.write_bytes(intact + whole[-20:-10])
            _, printed = run(sample, out, ANSWERS["ordinary-document"] + ANSWERS["routine-code"])
            self.assertIn("unusable bytes", printed)
            self.assertIn("Resuming: 2 already labelled, 2 to go.", printed)
            self.assertEqual(out.read_bytes()[: len(intact)], intact, "the whole lines are untouched")
            self.assertEqual(len(bench.load_labels(out)), 4)

    def test_the_partial_tail_is_dropped_without_touching_the_labels_before_it(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, ANSWERS["routine-code"] + ANSWERS["hard-answer"] + "q\n")
            whole = out.read_bytes()
            intact = whole[: whole.rindex(b"\n", 0, -1) + 1]
            out.write_bytes(intact + whole[-20:-10])
            with tool.Store(out) as store:
                self.assertEqual(len(store.records), 2)
                self.assertEqual(out.read_bytes(), intact + whole[-20:-10], "opening alone never writes")
                store.repair()
                self.assertGreater(store.discarded, 0)
            self.assertEqual(out.read_bytes(), intact)

    def test_a_truncated_last_line_with_no_newline_is_dropped(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            good = json.dumps(tool.complete(tool.load_sample(write_sample(root))[0], "routine", False))
            out.write_text(good + "\n" + good[:30], encoding="utf-8")
            with tool.Store(out) as store:
                self.assertEqual(len(store.records), 1)
                store.repair()
            self.assertEqual(out.read_text(encoding="utf-8"), good + "\n")

    def test_undo_takes_back_the_last_label_and_asks_again(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            # Answer a-1 routine/code, then undo while on a-2, then answer both.
            keys = ANSWERS["routine-code"] + "b\n" + ANSWERS["hard-answer"] + ANSWERS["hard-answer"] + ANSWERS["ordinary-document"]
            _, printed = run(sample, out, keys)
            by_id = {record["id"]: record for record in saved(out)}
            self.assertIn("Took back a-1.", printed)
            self.assertEqual(by_id["a-1"]["difficulty"], "hard", "the undone prompt is asked again")
            self.assertEqual(len(bench.load_labels(out)), 4)

    def test_skipping_leaves_the_prompt_for_the_next_run(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, "s\n" + ANSWERS["hard-answer"] + ANSWERS["ordinary-document"])
            self.assertNotIn("a-1", {record["id"] for record in saved(out)})
            run(sample, out, ANSWERS["routine-code"])
            self.assertEqual(len(bench.load_labels(out)), 4)

    def test_an_output_file_from_another_sample_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, ANSWERS["routine-code"] + "q\n")
            other = write_sample(root, [dict(SAMPLE[2])])
            with self.assertRaises(tool.LabellingError) as caught:
                run(other, out, "q\n")
            self.assertIn("does not", str(caught.exception))

    def test_running_out_of_input_stops_without_a_half_record(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            run(write_sample(root), out, "1\n")  # a difficulty answer, then nothing
            self.assertEqual(sorted(record["id"] for record in saved(out)), ["c-1"])


class Commands(unittest.TestCase):
    def test_freeze_marks_every_record(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, ANSWERS["routine-code"] + ANSWERS["hard-answer"] + ANSWERS["ordinary-document"])
            printed = io.StringIO()
            self.assertEqual(tool.main(["--out", str(out), "--freeze"], out=printed), 0)
            self.assertTrue(all(record["frozen"] for record in bench.load_labels(out)))
            self.assertIn("Froze 4 record(s)", printed.getvalue())

    def test_validate_reads_the_file_the_way_the_runner_does(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, ANSWERS["routine-code"] + ANSWERS["hard-answer"] + ANSWERS["ordinary-document"])
            printed = io.StringIO()
            self.assertEqual(tool.main(["--out", str(out), "--validate"], out=printed), 0)
            self.assertIn("4 record(s) accepted by the benchmark runner", printed.getvalue())

    def test_status_counts_without_asking_anything(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, ANSWERS["routine-code"] + "q\n")
            printed = io.StringIO()
            self.assertEqual(tool.main(["--out", str(out), "--sample", str(sample), "--status"], out=printed), 0)
            self.assertIn("2 of 4 labelled (2 left)", printed.getvalue())

    def test_a_sample_the_runner_would_reject_is_refused_up_front(self):
        plain = SAMPLE[1]  # a record with no labels of its own
        bad = [
            ([{**plain, "position": "middle"}], "position must be first or later"),
            ([{**plain, "difficulty": "routine"}], "carry both labels or neither"),
            ([{**plain, "difficulty": "trivial", "deliverable": False}], "difficulty must be one of"),
            ([{**plain, "deliverable": "yes", "difficulty": "routine"}], "deliverable must be true or false"),
            ([{**plain, "prompt": "x" * (bench.MAX_PROMPT + 1)}], "longer than the labelled set's"),
            ([plain, plain], "duplicate id"),
            ([{"id": "a", "prompt": "p", "position": "first"}], "a record needs the fields"),
            ([{**plain, "project": "/home/someone"}], "a record needs the fields"),
        ]
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            for records, message in bad:
                with self.subTest(message=message):
                    with self.assertRaises(tool.LabellingError) as caught:
                        tool.load_sample(write_sample(root, records))
                    self.assertIn(message, str(caught.exception))


class DamageIsNeverRepairedByDeletion(unittest.TestCase):
    """Only a partial final line is ever dropped; any other damage stops the tool untouched."""

    def damaged(self, mutate):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        root = Path(directory.name)
        out = root / "labels.jsonl"
        five_labels(out)
        lines = out.read_bytes().split(b"\n")
        out.write_bytes(mutate(lines))
        return root, out, out.read_bytes()

    def assert_refused(self, root: Path, out: Path, before: bytes, line: int):
        sample = five_sample(root)
        for argv in (["--sample", str(sample)], ["--sample", str(sample), "--status"], ["--freeze"]):
            with self.subTest(argv=argv[-1]):
                with self.assertRaises(tool.LabellingError) as caught:
                    tool.main(argv + ["--out", str(out)], out=io.StringIO(), stdin=io.StringIO("1\n1\n"))
                message = str(caught.exception)
                self.assertIn(str(out), message)
                self.assertIn(f"line {line}", message)
                self.assertIn("not changed", message)
                self.assertEqual(out.read_bytes(), before, "the file must be byte-identical")

    def test_mid_file_damage_keeps_every_label_after_it(self):
        root, out, before = self.damaged(lambda lines: b"\n".join([lines[0], lines[1][:25]] + lines[2:]))
        self.assert_refused(root, out, before, line=2)
        self.assertEqual(len(before.splitlines()), 5, "all five lines still there")

    def test_bad_json_on_a_finished_last_line_is_refused(self):
        root, out, before = self.damaged(lambda lines: b"\n".join(lines[:4] + [b"{not json", b""]))
        self.assert_refused(root, out, before, line=5)

    def test_a_duplicate_id_is_refused(self):
        root, out, before = self.damaged(lambda lines: b"\n".join(lines[:5] + [lines[1], b""]))
        self.assert_refused(root, out, before, line=6)

    def test_a_duplicate_id_without_its_newline_is_refused(self):
        root, out, before = self.damaged(lambda lines: b"\n".join(lines[:5] + [lines[1]]))
        self.assert_refused(root, out, before, line=6)

    def test_a_whole_but_wrong_record_without_its_newline_is_refused(self):
        root, out, before = self.damaged(lambda lines: b"\n".join(lines[:5] + [b'{"id": "s-9"}']))
        self.assert_refused(root, out, before, line=6)

    def test_a_future_schema_change_never_empties_the_file(self):
        root, out, before = self.damaged(lambda lines: b"\n".join(lines))
        with mock.patch.dict(bench.LABEL_FIELDS, {"reviewer": str}):
            self.assert_refused(root, out, before, line=1)

    def test_the_command_exits_non_zero_and_names_the_line(self):
        root, out, before = self.damaged(lambda lines: b"\n".join([lines[0], lines[1][:25]] + lines[2:]))
        finished = subprocess.run(
            [sys.executable, "-B", str(Path(tool.__file__)), "--sample", str(five_sample(root)), "--out", str(out)],
            input="q\n", capture_output=True, text=True, cwd=Path(tool.__file__).parent,
        )
        self.assertEqual(finished.returncode, 2)
        self.assertIn("line 2", finished.stderr)
        self.assertEqual(out.read_bytes(), before)


class LostNewline(unittest.TestCase):
    """A kill between a record and its newline leaves a whole record the next run finishes."""

    def killed_on_newline(self, root: Path) -> tuple[Path, Path, bytes]:
        sample, out = write_sample(root), root / "labels.jsonl"
        run(sample, out, ANSWERS["routine-code"] + ANSWERS["hard-answer"] + "q\n")
        whole = out.read_bytes()
        self.assertTrue(whole.endswith(b"\n"))
        out.write_bytes(whole[:-1])
        return sample, out, whole

    def test_resuming_adds_the_newline_and_loses_no_label(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out, whole = self.killed_on_newline(root)
            _, printed = run(sample, out, ANSWERS["ordinary-document"])
            self.assertIn("Added the newline missing after the last saved label", printed)
            self.assertIn("Resuming: 3 already labelled, 1 to go.", printed)
            self.assertNotIn(PROMPTS["a-2"], printed, "the record without a newline is not asked again")
            self.assertEqual(out.read_bytes()[: len(whole)], whole, "the file is otherwise byte-identical")
            self.assertEqual(len(bench.load_labels(out)), 4)

    def test_quitting_straight_away_still_adds_only_the_newline(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out, whole = self.killed_on_newline(root)
            run(sample, out, "q\n")
            self.assertEqual(out.read_bytes(), whole)

    def test_status_reports_it_without_touching_the_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out, whole = self.killed_on_newline(root)
            before = out.read_bytes()
            printed = io.StringIO()
            self.assertEqual(tool.main(["--out", str(out), "--sample", str(sample), "--status"], out=printed), 0)
            self.assertEqual(out.read_bytes(), before)
            self.assertIn("3 of 4 labelled (1 left)", printed.getvalue())
            self.assertIn("final record missing its newline (the next labelling run adds it)", printed.getvalue())
            self.assertNotIn("by hand", printed.getvalue())

    def test_freeze_refuses_until_a_labelling_run_adds_it(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            _, out, _ = self.killed_on_newline(root)
            before = out.read_bytes()
            with self.assertRaises(tool.LabellingError) as caught:
                tool.main(["--out", str(out), "--freeze"], out=io.StringIO())
            self.assertIn("refusing to freeze", str(caught.exception))
            self.assertIn("not changed", str(caught.exception))
            self.assertEqual(out.read_bytes(), before)


class ReadOnlyCommands(unittest.TestCase):
    def partial(self, root: Path) -> tuple[Path, bytes]:
        out = root / "labels.jsonl"
        whole = five_labels(out)
        out.write_bytes(whole + whole[:30])  # a kill mid-write
        return out, out.read_bytes()

    def test_status_leaves_a_partial_tail_alone(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out, before = self.partial(root)
            printed = io.StringIO()
            self.assertEqual(tool.main(["--out", str(out), "--sample", str(five_sample(root)), "--status"],
                                       out=printed), 0)
            self.assertEqual(out.read_bytes(), before)
            self.assertIn("5 of 7 labelled (2 left)", printed.getvalue())
            self.assertIn("partial last line: 30 bytes", printed.getvalue())

    def test_status_works_while_a_session_is_labelling(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            five_labels(out)
            with tool.Store(out):
                printed = io.StringIO()
                tool.main(["--out", str(out), "--sample", str(five_sample(root)), "--status"], out=printed)
                self.assertIn("5 of 7 labelled", printed.getvalue())

    def test_status_mid_append_reports_the_tail_softly(self):
        # Lock-free, it can catch a session between bytes of one record.
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            whole = five_labels(out)
            last = whole[whole.rindex(b"\n", 0, -1) + 1:]
            with tool.Store(out):
                for cut, expected in ((len(last) // 2, "partial last line"), (len(last) - 1, "missing its newline")):
                    with self.subTest(cut=cut):
                        out.write_bytes(whole + last.replace(b'"s-5"', b'"s-6"')[:cut])
                        printed = io.StringIO()
                        self.assertEqual(tool.main(["--out", str(out), "--sample", str(five_sample(root)),
                                                    "--status"], out=printed), 0)
                        self.assertIn(expected, printed.getvalue())
                        self.assertNotIn("refusing", printed.getvalue())

    def test_freeze_refuses_a_file_that_needs_repair(self):
        with tempfile.TemporaryDirectory() as directory:
            out, before = self.partial(Path(directory))
            with self.assertRaises(tool.LabellingError) as caught:
                tool.main(["--out", str(out), "--freeze"], out=io.StringIO())
            self.assertIn("refusing to freeze", str(caught.exception))
            self.assertEqual(out.read_bytes(), before)

    def test_freeze_keeps_the_file_private(self):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "labels.jsonl"
            five_labels(out)
            tool.main(["--out", str(out), "--freeze"], out=io.StringIO())
            self.assertEqual(stat.S_IMODE(out.stat().st_mode), 0o600)
            self.assertFalse((Path(directory) / "labels.jsonl.tmp").exists())


class OneSessionAtATime(unittest.TestCase):
    def test_a_second_store_on_the_same_file_is_refused(self):
        with tempfile.TemporaryDirectory() as directory:
            out = Path(directory) / "labels.jsonl"
            with tool.Store(out):
                with self.assertRaises(tool.LabellingError) as caught:
                    tool.Store(out)
                self.assertIn("already open in another session", str(caught.exception))
            with tool.Store(out):
                pass  # released when the first session closed

    def test_labelling_and_freezing_are_refused_while_a_session_holds_the_file(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, ANSWERS["routine-code"] + "q\n")
            before = out.read_bytes()
            with tool.Store(out):
                for argv in (["--sample", str(sample)], ["--freeze"]):
                    with self.subTest(argv=argv[-1]):
                        with self.assertRaises(tool.LabellingError) as caught:
                            tool.main(argv + ["--out", str(out)], out=io.StringIO(), stdin=io.StringIO(ANSWERS["hard-answer"]))
                        self.assertIn("already open in another session", str(caught.exception))
            self.assertEqual(out.read_bytes(), before)

    def test_new_label_files_are_private(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            out = root / "labels.jsonl"
            run(write_sample(root), out, "q\n")
            self.assertEqual(stat.S_IMODE(out.stat().st_mode), 0o600)
            self.assertEqual(stat.S_IMODE((root / "labels.jsonl.lock").stat().st_mode), 0o600)


class UndoAndTally(unittest.TestCase):
    def test_undo_at_the_start_of_a_resumed_run_keeps_the_prompt(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            run(sample, out, ANSWERS["routine-code"] + "q\n")
            # b before answering, then b between the two answers: neither may lose anything.
            _, printed = run(sample, out, "b\n3\nb\n2\nq\n")
            self.assertEqual(printed.count("Nothing to undo."), 2)
            self.assertEqual(printed.count(PROMPTS["a-2"]), 1, "the prompt is not shown again")
            by_id = {record["id"]: record for record in saved(out)}
            self.assertEqual((by_id["a-2"]["difficulty"], by_id["a-2"]["deliverable"]), ("hard", False))
            self.assertEqual(by_id["a-1"]["difficulty"], "routine", "the earlier run's label is untouched")

    def test_undo_never_takes_back_a_carried_record(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            _, printed = run(sample, out, "b\nq\n")
            self.assertIn("Nothing to undo.", printed)
            self.assertEqual([record["id"] for record in saved(out)], ["c-1"])

    def test_the_summary_keeps_carried_labels_out_of_the_labeller_s_tally(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            sample, out = write_sample(root), root / "labels.jsonl"
            _, printed = run(sample, out, ANSWERS["routine-code"] + "q\n")
            self.assertIn("2 of 4 labelled (2 left)", printed)
            self.assertIn("labelled by you: 1", printed)
            self.assertIn("difficulty: routine 1, ordinary 0, hard 0", printed)
            self.assertIn("document deliverable: 0", printed, "the carried document is not counted as yours")
            self.assertIn("carried self-labelled: 1", printed)


class Sampler(unittest.TestCase):
    COLLECTION = [
        {"text": "Add a --json flag to the health command and update its tests.", "position": "first",
         "project": "/home/USER/one"},
        {"text": "Rename the state field everywhere it is read and keep the tests passing.",
         "position": "first", "project": "/home/USER/one"},
        {"text": "The switches revert to off whenever the menu is reopened, find out why.",
         "position": "later", "project": "/home/USER/one"},
        {"text": "Upgrade every native module to the new SDK and get the doctor command clean.",
         "position": "later", "project": "/home/USER/one"},
        {"text": "Write the README introduction for the new server package.", "position": "first",
         "project": "-home-USER-two"},
        {"text": "Explain which of these two syncing options would survive a lost connection.",
         "position": "later", "project": "-home-USER-two"},
        {"text": "Review the diff on this branch for anything that would break the build.",
         "position": "first", "project": "/home/USER/Documents/projects/three"},
        {"text": "Work out where the seam between the core and the adapter should go.",
         "position": "later", "project": "/home/USER/Documents/projects/three"},
        {"text": "okay continue", "position": "later", "project": "/home/USER/one"},
        {"text": "please continue now", "position": "later", "project": "/home/USER/one"},
        {"text": "do it for me", "position": "later", "project": "/home/USER/one"},
        {"text": "yes", "position": "later", "project": "/home/USER/one"},
        {"text": "short", "position": "first", "project": "/home/USER/one"},
        {"text": "! sudo passwd -S root", "position": "later", "project": "/home/USER/one"},
        {"text": "<BLOB> <BLOB> <BLOB> <BLOB> <BLOB> <BLOB> <BLOB> <BLOB> <BLOB>", "position": "later",
         "project": "/home/USER/one"},
    ]

    def collection(self, directory: Path) -> Path:
        path = directory / "prompts.clean.jsonl"
        path.write_text("".join(json.dumps(row) + "\n" for row in self.COLLECTION), encoding="utf-8")
        return path

    def test_continuations_and_stubs_are_dropped(self):
        for text in ("okay continue", "please continue now", "do it for me", "yes", "continue",
                     "try again", "run it", "as you said", "sure thing"):
            with self.subTest(text=text):
                self.assertIsNotNone(build_sample.CONTINUATION.match(text))
        for text in ("yes, and now add a --json flag to the health command so jq can read it",
                     "continue the migration by bumping every native module and fixing the breaks"):
            with self.subTest(text=text):
                self.assertIsNone(build_sample.CONTINUATION.match(text))

    def test_every_drop_has_one_named_reason(self):
        reasons = [build_sample.rejection(row) for row in self.COLLECTION]
        self.assertEqual(reasons.count(None), 8)
        self.assertEqual(
            {reason for reason in reasons if reason},
            {"continuation", "too-short", "passthrough", "redacted"},
        )
        self.assertTrue(set(reasons) <= set(build_sample.REASONS) | {None})

    def test_a_prompt_the_router_cuts_is_still_sampled(self):
        # The router sends only the first MAX_STATE characters; the set keeps longer prompts so a
        # run can measure what that cut costs.
        row = {"position": "first", "project": "/home/USER/one"}
        self.assertIsNone(build_sample.rejection({**row, "text": "x" * (bench.MAX_STATE + 500)}))
        self.assertIsNone(build_sample.rejection({**row, "text": "x" * bench.MAX_PROMPT}))
        self.assertEqual(build_sample.rejection({**row, "text": "x" * (bench.MAX_PROMPT + 1)}), "too-long")

    def test_the_project_label_carries_no_path(self):
        self.assertEqual(build_sample.slug("/home/USER/nix-config"), "nix-config")
        self.assertEqual(build_sample.slug("-home-USER-nix-config"), "nix-config")
        self.assertEqual(build_sample.slug("/home/USER/WebstormProjects/mobile"), "mobile")
        self.assertEqual(build_sample.slug("/<BLOB>"), "unknown")
        for project in (row["project"] for row in self.COLLECTION):
            self.assertNotIn("/", build_sample.slug(project))
            self.assertNotIn("USER", build_sample.slug(project))
            self.assertNotIn("home", build_sample.slug(project))

    def test_the_spread_favours_neither_the_biggest_nor_the_smallest_project(self):
        # Roughly the real collection's shape: one dominant project and a long tail.
        sizes = {"big": 600, "middling": 150, "small": 20, "tiny": 4}
        sizes |= {f"other-{number}": 30 for number in range(6)}
        drawn = build_sample.draw_order(skewed(sizes), seed=0, limit=90)
        share = Counter(candidate.project for candidate in drawn)
        self.assertEqual(len(drawn), 90)
        self.assertGreater(share["big"], share["middling"])
        self.assertGreater(share["middling"], share["tiny"])
        self.assertLess(share["big"], 90 * 600 / sum(sizes.values()), "the biggest is held back")
        self.assertGreater(share["tiny"], 90 * 4 / sum(sizes.values()), "the smallest is lifted")

    def test_one_project_cap_covers_firsts_and_laters_together(self):
        # A collection where one project dominates both positions: capped
        # separately per position it could reach well past 30% of the sample.
        sizes = {"big": 900, "middling": 60} | {f"other-{number}": 12 for number in range(6)}
        drawn = build_sample.draw_order(skewed(sizes), seed=0, case_firsts=10, cases=10, limit=90)
        self.assertEqual(len(drawn), 90)
        share = Counter(candidate.project for candidate in drawn)
        self.assertLessEqual(max(share.values()) / len(drawn), build_sample.PROJECT_CAP_SHARE)
        # At every prefix in a realistic range of counts, the share itself is at
        # most 30%, so the cap holds whatever --count is asked for.
        running: Counter = Counter()
        for drawn_so_far, candidate in enumerate(drawn, start=1):
            running[candidate.project] += 1
            self.assertLessEqual(max(running.values()), build_sample.project_cap(drawn_so_far))
            if drawn_so_far >= 10:
                self.assertLessEqual(max(running.values()) / drawn_so_far, build_sample.PROJECT_CAP_SHARE,
                                     f"over 30% at --count {drawn_so_far}")

    def test_the_cap_gives_way_only_when_no_other_project_can_take_the_slot(self):
        sizes = {"big": 40, "small": 6, "tiny": 3}
        drawn = build_sample.draw_order(skewed(sizes), seed=0)
        self.assertEqual(len(drawn), sum(sizes.values()), "the draw does not stop short")
        running: Counter = Counter()
        for drawn_so_far, candidate in enumerate(drawn, start=1):
            cap = build_sample.project_cap(drawn_so_far)
            if running[candidate.project] >= cap:
                # Over the cap: every project with prompts left was already at it.
                for project, size in sizes.items():
                    if running[project] < size:
                        self.assertGreaterEqual(running[project], cap, f"{project} could have taken it")
            running[candidate.project] += 1
        self.assertGreater(running["big"] / len(drawn), build_sample.PROJECT_CAP_SHARE)

    def test_an_id_collision_names_both_records_and_the_right_fix(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            collection = self.collection(root)
            drawn_id = build_sample.Candidate(self.COLLECTION[0]["text"], "first", "one", "build").id
            cases = root / "cases.json"
            out = root / "sample.jsonl"
            argv = ["--prompts", str(collection), "--out", str(out), "--count", "12",
                    "--source", "synthetic", "--router-cases", str(cases)]
            case = {"prompt": "A synthetic router case.", "difficulty": "routine", "deliverable": False}
            for rows, expected in (
                ([{**case, "id": drawn_id}], "give the router case a different id"),
                ([{**case, "id": "case-1"}, {**case, "id": "case-1"}], "give the router case a different id"),
            ):
                with self.subTest(expected=expected, rows=len(rows)):
                    cases.write_text(json.dumps(rows), encoding="utf-8")
                    with self.assertRaises(build_sample.SampleError) as caught:
                        build_sample.main(argv, report=io.StringIO())
                    self.assertIn(rows[-1]["id"], str(caught.exception))
                    self.assertIn(expected, str(caught.exception))
                    self.assertNotIn("rename", str(caught.exception))
            # Two drawn prompts can only collide in the truncated hash.
            with mock.patch.object(build_sample, "ID_HEX", 0):
                with self.assertRaises(build_sample.SampleError) as caught:
                    build_sample.main(argv[:-2], report=io.StringIO())
            message = str(caught.exception)
            self.assertIn("a synthetic record and a synthetic record share the id", message)
            self.assertIn("raise ID_HEX", message)
            self.assertNotIn("router case", message)

    def test_the_draw_stops_rather_than_overdrawing(self):
        drawn = build_sample.draw_order(skewed({"a": 3, "b": 3}), seed=0, limit=10)
        self.assertEqual(len(drawn), 6, "the supply, not the request, decides")
        self.assertEqual(len({candidate.text for candidate in drawn}), 6)

    def test_short_first_prompts_are_kept_and_stubs_are_not(self):
        for text in ("fix the race in the token cache", "add ripgrep-all to my user packages"):
            with self.subTest(text=text):
                self.assertIsNone(build_sample.rejection({"text": text, "position": "first"}))
        for text in ("ok", "hi", "continue", "okay continue"):
            with self.subTest(text=text):
                self.assertIsNotNone(build_sample.rejection({"text": text, "position": "first"}))
        # A `later` message still needs its own context.
        self.assertEqual(build_sample.rejection({"text": "fix the race in the token cache", "position": "later"}),
                         "too-short")

    def test_an_id_is_a_hash_of_the_prompt_not_its_place(self):
        one = build_sample.Candidate("Fix the race in the token cache", "first", "alpha", "debug")
        spaced = build_sample.Candidate("  Fix the race   in the token cache\n", "later", "alpha", "other")
        self.assertEqual(one.id, spaced.id, "whitespace does not change identity")
        self.assertRegex(one.id, r"^alpha-[0-9a-f]{12}$")
        self.assertNotEqual(one.id, build_sample.Candidate("Fix the race in the auth cache", "first", "alpha", "debug").id)

    def test_a_larger_count_is_a_superset_with_the_same_ids(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            collection, cases = grow_fixture(root)
            small, large = root / "small.jsonl", root / "large.jsonl"
            for path, count in ((small, "100"), (large, "120")):
                build_sample.main(["--prompts", str(collection), "--out", str(path), "--count", count,
                                   "--source", "synthetic", "--router-cases", str(cases)], report=io.StringIO())
            small_records = {record.id: record for record in tool.load_sample(small)}
            large_records = {record.id: record for record in tool.load_sample(large)}
            self.assertEqual((len(small_records), len(large_records)), (100, 120))
            self.assertLess(set(small_records), set(large_records))
            for record_id, record in small_records.items():
                self.assertEqual(large_records[record_id], record, "same id, same record")
            small_order = [line for line in small.read_text().splitlines()]
            large_order = [line for line in large.read_text().splitlines() if json.loads(line)["id"] in small_records]
            self.assertEqual(small_order, large_order, "growing keeps the old records' labelling order")

    def test_labels_from_the_smaller_sample_resume_against_the_grown_one(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            collection, cases = grow_fixture(root)
            small, large, out = root / "small.jsonl", root / "large.jsonl", root / "labels.jsonl"
            for path, count in ((small, "100"), (large, "120")):
                build_sample.main(["--prompts", str(collection), "--out", str(path), "--count", count,
                                   "--source", "synthetic", "--router-cases", str(cases)], report=io.StringIO())
            run(small, out, ANSWERS["routine-code"] + ANSWERS["hard-answer"] + "q\n")
            before = out.read_bytes()
            self.assertEqual(len(saved(out)), 3, "the router case plus two answers")
            printed = io.StringIO()
            tool.main(["--out", str(out), "--sample", str(large), "--status"], out=printed)
            self.assertIn("3 of 120 labelled (117 left)", printed.getvalue())
            _, shown = run(large, out, ANSWERS["ordinary-document"] + "q\n")
            self.assertIn("Resuming: 3 already labelled, 117 to go.", shown)
            self.assertEqual(out.read_bytes()[: len(before)], before, "earlier labels survive byte for byte")
            self.assertEqual(len(bench.load_labels(out)), 4)

    def test_the_sample_is_deterministic_and_labellable(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            collection = self.collection(root)
            report = io.StringIO()
            first = root / "a.jsonl"
            build_sample.main(["--prompts", str(collection), "--out", str(first), "--count", "6",
                               "--source", "synthetic"], report=report)
            second = root / "b.jsonl"
            build_sample.main(["--prompts", str(collection), "--out", str(second), "--count", "6",
                               "--source", "synthetic"], report=io.StringIO())
            self.assertEqual(first.read_text(encoding="utf-8"), second.read_text(encoding="utf-8"))
            records = tool.load_sample(first)
            self.assertEqual(len(records), 6)
            self.assertEqual(len({record.id for record in records}), 6)
            self.assertEqual(sum(1 for record in records if record.position == "first"), 4,
                             "first prompts are the majority")
            self.assertEqual(len({record.id.rsplit("-", 1)[0] for record in records}), 3,
                             "the draw spreads across projects")
            self.assertIn("6 record(s)", report.getvalue())
            self.assertIn("continuation", report.getvalue())

    def test_the_router_cases_arrive_labelled_and_flagged(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            cases = root / "cases.json"
            cases.write_text(json.dumps([
                {"id": "case-prose", "prompt": "Rewrite the server README introduction.",
                 "difficulty": "ordinary", "deliverable": True, "position": "first", "source": "router-cases"},
            ]), encoding="utf-8")
            out = root / "sample.jsonl"
            build_sample.main(["--prompts", str(self.collection(root)), "--out", str(out), "--count", "4",
                               "--source", "synthetic", "--router-cases", str(cases)], report=io.StringIO())
            records = {record.id: record for record in tool.load_sample(out)}
            self.assertEqual(len(records), 4)
            case = records["case-prose"]
            self.assertTrue(case.self_labelled)
            self.assertTrue(case.prelabelled)
            self.assertEqual((case.difficulty, case.deliverable), ("ordinary", True))
            self.assertEqual(sum(1 for record in records.values() if record.self_labelled), 1)


if __name__ == "__main__":
    unittest.main()
