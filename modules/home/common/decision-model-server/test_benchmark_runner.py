import contextlib
import io
import json
import re
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

import benchmark_runner as bench

FIXTURES = Path(__file__).parent / "benchmark_fixtures"
LABELS = FIXTURES / "labels.jsonl"
QUESTIONS = Path(__file__).parent / "router-questions.json"
ROUTER_TEXT = {
    "difficulty": {
        "instructions": "How difficult is this task for an experienced software engineer?",
        "options": [
            ("routine", "Routine: a lookup, a one-line edit, a commit message, or a short mechanical change"),
            ("ordinary", "Ordinary: a normal feature, a fix with a clear cause, or reviewing a diff"),
            ("hard", "Hard: a subtle or intermittent bug, a broad migration, or open-ended design work"),
        ],
    },
    "deliverable": {
        "instructions": "What will this task produce?",
        "options": [
            (False, "A change to source code or configuration files"),
            (False, "A diagnosis, an explanation, or an answer to a question"),
            (True, "A document written for people to read, such as a README, guide or announcement"),
        ],
    },
}


class Oracle:
    """Knows the gold labels, answers them regardless of option order, and reports 0.9 confidence."""

    name = "oracle"

    def __init__(self, records):
        self.gold = {record["prompt"]: record for record in records}

    def ask(self, prompt, question, descriptions):
        value_of = {description: value for value, description in question.options}
        wanted = self.gold[prompt][question.field]
        index = next(i for i, description in enumerate(descriptions) if value_of[description] == wanted)
        return bench.Answer(index, 0.9, 0.0)


class FixtureReport(unittest.TestCase):
    def setUp(self):
        self.records = bench.load_labels(LABELS)
        self.questions = bench.load_questions(QUESTIONS)

    def test_position_fake_has_known_report(self):
        report = bench.run(self.records, self.questions, bench.FakePosition(), 1, LABELS.name)
        difficulty = report["questions"]["difficulty"]
        # Always "routine" (option 1): right on f1 and f2; within one on f3 and f4; two hard tasks under-routed.
        self.assertEqual(difficulty["exact"], 0.3333)
        self.assertEqual(difficulty["within_one"], 0.6667)
        # f3, f4: gap 1 under-routed (2 each); f5, f6: gap 2 under-routed (4 each); mean over six.
        self.assertEqual(difficulty["penalty_mean"], 2.0)
        self.assertEqual(difficulty["under_routed"], 0.6667)
        self.assertEqual(difficulty["hardest_under_routed"], {"items": 2, "under_routed": 2})
        self.assertIsNone(difficulty["calibration"])
        # Deliverable is nominal: always option 1 (false) is right on f1, f2, f4 and f5.
        deliverable = report["questions"]["deliverable"]
        self.assertEqual(deliverable["exact"], 0.6667)
        self.assertIsNone(deliverable["within_one"])
        self.assertIsNone(deliverable["penalty_mean"])
        self.assertEqual(report["labels"], {"file": "labels.jsonl", "records": 6, "frozen": 6, "self_labelled": 6})
        self.assertEqual(report["speed"]["decisions"], 6)

    def test_position_fake_is_flagged_unstable(self):
        report = bench.run(self.records, self.questions, bench.FakePosition(), 1, LABELS.name)
        for qid in ("difficulty", "deliverable"):
            stability = report["questions"][qid]["stability"]
            self.assertEqual(stability["verdict"], "UNSTABLE", qid)
            self.assertLess(stability["same_answer"], bench.STABLE_AT)
            self.assertEqual(stability["comparable"], 6)

    def test_oracle_is_perfect_stable_and_calibrated(self):
        report = bench.run(self.records, self.questions, Oracle(self.records), 1, LABELS.name)
        difficulty = report["questions"]["difficulty"]
        self.assertEqual(difficulty["exact"], 1.0)
        self.assertEqual(difficulty["within_one"], 1.0)
        self.assertEqual(difficulty["penalty_mean"], 0.0)
        self.assertEqual(difficulty["under_routed"], 0.0)
        self.assertEqual(difficulty["stability"]["verdict"], "stable")
        self.assertEqual(difficulty["stability"]["same_answer"], 1.0)
        calibration = difficulty["calibration"]
        self.assertEqual(calibration["items"], 6)
        self.assertEqual(calibration["expected_error"], 0.1)
        filled = [row for row in calibration["bins"] if row["items"]]
        self.assertEqual(filled, [{"bin": "0.8-1.0", "items": 6, "mean_confidence": 0.9, "accuracy": 1.0}])

    def test_seeded_runs_repeat(self):
        first = bench.run(self.records, self.questions, bench.FakeRandom(7), 7, LABELS.name)
        second = bench.run(self.records, self.questions, bench.FakeRandom(7), 7, LABELS.name)
        # Wall-clock speed is the only field allowed to differ between runs.
        first.pop("speed")
        second.pop("speed")
        self.assertEqual(first, second)

    def test_permutation_depends_only_on_its_inputs(self):
        self.assertEqual(bench.permutation(3, "f1", "difficulty", 3), bench.permutation(3, "f1", "difficulty", 3))
        self.assertEqual(sorted(bench.permutation(3, "f1", "difficulty", 3)), [0, 1, 2])

    def test_cli_prints_one_report(self):
        output = io.StringIO()
        with contextlib.redirect_stdout(output):
            code = bench.main(["--labels", str(LABELS), "--questions", str(QUESTIONS), "--classifier", "fake-position"])
        self.assertEqual(code, 0)
        text = output.getvalue()
        self.assertIn("question difficulty", text)
        self.assertIn("exact:               0.333", text)
        self.assertIn("UNSTABLE", text)
        self.assertEqual(text.count("speed (wall clock"), 1)


class InputRejection(unittest.TestCase):
    def write(self, lines):
        handle = tempfile.NamedTemporaryFile("w", suffix=".jsonl", delete=False, encoding="utf-8")
        handle.write("\n".join(lines))
        handle.close()
        return Path(handle.name)

    def test_bad_difficulty_names_line_not_prompt(self):
        good = json.loads(LABELS.read_text(encoding="utf-8").splitlines()[0])
        bad = dict(good, id="bad", difficulty="medium", prompt="a secret prompt")
        path = self.write([json.dumps(good), json.dumps(bad)])
        with self.assertRaises(bench.BenchmarkError) as context:
            bench.load_labels(path)
        self.assertIn(":2:", str(context.exception))
        self.assertNotIn("secret prompt", str(context.exception))

    def test_missing_field_and_duplicate_id_rejected(self):
        good = json.loads(LABELS.read_text(encoding="utf-8").splitlines()[0])
        missing = {key: value for key, value in good.items() if key != "frozen"}
        with self.assertRaises(bench.BenchmarkError):
            bench.load_labels(self.write([json.dumps(missing)]))
        with self.assertRaises(bench.BenchmarkError):
            bench.load_labels(self.write([json.dumps(good), json.dumps(good)]))

    def test_unknown_label_value_is_rejected_at_scoring(self):
        records = bench.load_labels(LABELS)
        records[0] = dict(records[0], deliverable="essay")
        questions = bench.load_questions(QUESTIONS)
        with self.assertRaises(bench.BenchmarkError):
            bench.evaluate(records, questions, bench.FakePosition(), 1)

    def test_deliverable_label_must_be_boolean(self):
        good = json.loads(LABELS.read_text(encoding="utf-8").splitlines()[0])
        with self.assertRaises(bench.BenchmarkError):
            bench.load_labels(self.write([json.dumps(dict(good, deliverable="document"))]))

    def test_router_questions_match_the_router_wording(self):
        questions = {question.id: question for question in bench.load_questions(QUESTIONS)}
        self.assertEqual(set(questions), set(ROUTER_TEXT))
        for qid, expected in ROUTER_TEXT.items():
            self.assertEqual(questions[qid].instructions, expected["instructions"], qid)
            self.assertEqual(list(questions[qid].options), expected["options"], qid)
        self.assertTrue(questions["difficulty"].ordinal)
        self.assertFalse(questions["deliverable"].ordinal)

    def test_remote_d3_endpoint_is_refused(self):
        with self.assertRaises(bench.BenchmarkError):
            bench.make_classifier("d3=http://example.com:18791", model="m", seed=0, api_key_file=None)


class D3Contract(unittest.TestCase):
    """The decision server's loopback contract, as services/D3.ts speaks it, against a local stub."""

    def serve(self, reply):
        seen = {}

        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                length = int(self.headers["Content-Length"])
                seen["path"] = self.path
                seen["auth"] = self.headers.get("Authorization")
                seen["body"] = json.loads(self.rfile.read(length))
                payload = json.dumps(reply).encode()
                self.send_response(200)
                self.send_header("Content-Type", "application/json")
                self.send_header("Content-Length", str(len(payload)))
                self.end_headers()
                self.wfile.write(payload)

            def log_message(self, *args):
                pass

        server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        threading.Thread(target=server.serve_forever, daemon=True).start()
        self.addCleanup(server.server_close)
        self.addCleanup(server.shutdown)
        return f"http://127.0.0.1:{server.server_address[1]}", seen

    def test_request_shape_and_choice_mapping(self):
        reply = {"model": "vllm-sr/d3-lite", "answers": {"route": {"type": "choice", "choice": "o2", "confidence": 0.25}}}
        url, seen = self.serve(reply)
        classifier = bench.D3Classifier(url, model="vllm-sr/d3-lite", api_key="k")
        question = bench.load_questions(QUESTIONS)[0]
        prompt = "".join(chr(97 + index % 26) for index in range(2500))
        answer = classifier.ask(prompt, question, question.descriptions)
        self.assertEqual(seen["path"], "/v1/systemone")
        self.assertEqual(seen["auth"], "Bearer k")
        body = seen["body"]
        self.assertEqual(body["model"], "vllm-sr/d3-lite")
        self.assertEqual(body["state"], prompt[:600] + "\n…\n" + prompt[-400:], "the router's cut: first 600, last 400")
        self.assertEqual(sorted(body["questions"]["route"]["criteria"]), ["o1", "o2", "o3"])
        self.assertEqual(answer.index, 1)
        self.assertEqual(answer.confidence, 0.25)

    def test_a_prompt_under_the_cap_is_sent_unchanged(self):
        url, seen = self.serve({"model": "m", "answers": {"route": {"type": "choice", "choice": "o1"}}})
        question = bench.load_questions(QUESTIONS)[0]
        prompt = "q" * 999 + "?"
        bench.D3Classifier(url, model="m", api_key="k").ask(prompt, question, question.descriptions)
        self.assertEqual(seen["body"]["state"], prompt)

    def test_limits_match_the_router_config(self):
        # The flake check copies config.ts beside this directory for this test (flake/tooling.nix).
        config = (Path(__file__).parent.parent / "opencode" / "model-router" / "config.ts").read_text(encoding="utf-8")

        def router(name):
            match = re.search(rf"^\s*{name}: (\d+),", config, re.MULTILINE)
            self.assertIsNotNone(match, f"config.ts has no {name}")
            return int(match.group(1))

        self.assertEqual((bench.MAX_STATE_HEAD, bench.MAX_STATE_TAIL), (600, 400))
        self.assertEqual(bench.MAX_STATE_HEAD, router("maxStateHead"))
        self.assertEqual(bench.MAX_STATE_TAIL, router("maxStateTail"))
        separator = re.search(r'^\s*stateSeparator: "((?:[^"\\]|\\.)*)",', config, re.MULTILINE)
        self.assertIsNotNone(separator, "config.ts has no stateSeparator")
        self.assertEqual(bench.STATE_SEPARATOR, json.loads(f'"{separator.group(1)}"'))
        self.assertEqual(bench.MAX_DESCRIPTION, router("maxDescription"))
        self.assertEqual(bench.MAX_OPTIONS, router("maxOptions"))

    def test_a_prompt_one_over_the_cut_keeps_its_first_600_and_last_400(self):
        url, seen = self.serve({"model": "m", "answers": {"route": {"type": "choice", "choice": "o1"}}})
        question = bench.load_questions(QUESTIONS)[0]
        prompt = "".join(chr(97 + index % 26) for index in range(1001))
        bench.D3Classifier(url, model="m", api_key="k").ask(prompt, question, question.descriptions)
        self.assertEqual(seen["body"]["state"], prompt[:600] + "\n…\n" + prompt[601:])

    def test_a_long_prompt_keeps_the_question_after_its_paste(self):
        ask = "So why does the worker keep retrying after the queue drains?"
        prompt = "2026-12-24T03:00:00Z worker WARN queue depth=7 retry=1\n" * 80 + ask
        self.assertTrue(bench.cut_state(prompt).endswith(ask))

    def test_the_cut_matches_the_router_fixture(self):
        # The router's Classifier.test.ts asserts the same fixture against cutState in D3.ts.
        fixture = json.loads((Path(__file__).parent.parent / "opencode" / "model-router" / "services"
                              / "state-cut.fixture.json").read_text(encoding="utf-8"))
        self.assertEqual(
            (fixture["head"], fixture["tail"], fixture["separator"]),
            (bench.MAX_STATE_HEAD, bench.MAX_STATE_TAIL, bench.STATE_SEPARATOR),
        )
        self.assertEqual(len(fixture["input"]), 2500)
        self.assertEqual(bench.cut_state(fixture["input"]), fixture["expected"])
        self.assertEqual(bench.cut_state(fixture["astralInput"]), fixture["astralExpected"])

    def test_wrong_model_or_garbage_is_no_answer(self):
        url, _ = self.serve({"model": "other", "answers": {"route": {"type": "choice", "choice": "o1"}}})
        question = bench.load_questions(QUESTIONS)[0]
        answer = bench.D3Classifier(url, model="vllm-sr/d3-lite", api_key=None).ask("p", question, question.descriptions)
        self.assertIsNone(answer.index)
        self.assertEqual(answer.error, "reply names another model")

    def test_out_of_range_choice_is_no_answer(self):
        url, _ = self.serve({"model": "vllm-sr/d3-lite", "answers": {"route": {"type": "choice", "choice": "o9"}}})
        question = bench.load_questions(QUESTIONS)[0]
        answer = bench.D3Classifier(url, model="vllm-sr/d3-lite", api_key=None).ask("p", question, question.descriptions)
        self.assertIsNone(answer.index)


if __name__ == "__main__":
    unittest.main()
