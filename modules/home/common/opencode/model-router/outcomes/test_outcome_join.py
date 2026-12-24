"""Tests for the outcome join, against synthetic fixture databases built here.

Every session, prompt and model in this file is invented. Nothing is read from a real OpenCode
database or a real decision log.
"""

import json
import os
import pathlib
import sqlite3
import shutil
import tempfile
import unittest
from unittest import mock

import outcome_join


def _write_v2(path, sessions):
    """A fixture in the current schema: `session_v2`, `session_message`, `session_part`."""
    connection = sqlite3.connect(path)
    connection.executescript(
        """
        create table session_v2 (id text primary key, cost real, summary_files integer,
            summary_additions integer, summary_deletions integer, model text, parent_id text);
        create table session_message (id text primary key, session_id text, type text, seq integer, data text);
        create table session_part (message_id text, session_id text, ordinal integer, type text, data text);
        """
    )
    for session in sessions:
        connection.execute(
            "insert into session_v2 values (?,?,?,?,?,?,?)",
            (session["id"], session.get("cost", 0.0), session.get("files", 0), session.get("additions", 0),
             session.get("deletions", 0), json.dumps(session.get("model")) if session.get("model") else None,
             session.get("parent")),
        )
        for seq, message in enumerate(session.get("messages", [])):
            connection.execute(
                "insert into session_message values (?,?,?,?,?)",
                (f"{session['id']}-m{seq}", session["id"], message["type"], seq, json.dumps(message["data"])),
            )
        for ordinal, part in enumerate(session.get("tools", [])):
            # A tool is either a bare status, or a (name, status) pair when the name matters. The
            # default is a read: it neither changes code nor hides whether it did.
            name, status = part if isinstance(part, tuple) else ("read", part)
            connection.execute(
                "insert into session_part values (?,?,?,?,?)",
                (f"{session['id']}-p{ordinal}", session["id"], ordinal, "tool",
                 json.dumps({"type": "tool", "name": name, "state": {"status": status}})),
            )
    connection.commit()
    connection.close()


def _write_v1(path, sessions):
    """A fixture in the original schema: `session`, `message` with a role, `part` with patches."""
    connection = sqlite3.connect(path)
    connection.executescript(
        """
        create table session (id text primary key, cost real, summary_files integer,
            summary_additions integer, summary_deletions integer, model text);
        create table message (id text primary key, session_id text, time_created integer, data text);
        create table part (id text primary key, session_id text, type text, data text);
        """
    )
    for session in sessions:
        connection.execute(
            "insert into session values (?,?,?,?,?,?)",
            (session["id"], session.get("cost", 0.0), 0, 0, 0, None),
        )
        for index, message in enumerate(session.get("messages", [])):
            connection.execute(
                "insert into message values (?,?,?,?)",
                (f"{session['id']}-m{index}", session["id"], index, json.dumps(message)),
            )
        for index, part in enumerate(session.get("parts", [])):
            connection.execute(
                "insert into part values (?,?,?,?)",
                (f"{session['id']}-p{index}", session["id"], part["type"], json.dumps(part)),
            )
    connection.commit()
    connection.close()


def _assistant(provider, identifier, variant="default"):
    return {"type": "assistant", "data": {"model": {"providerID": provider, "id": identifier, "variant": variant}}}


def _user(text):
    return {"type": "user", "data": {"text": text}}


def _switched(before, after):
    return {"type": "model-switched", "data": {
        "previous": {"providerID": "claude-agent", "id": before, "variant": "default"},
        "model": {"providerID": "claude-agent", "id": after, "variant": "default"},
    }}


def _entry(session_id, chosen_id, why="Routed", **extra):
    entry = {
        "schema": 1, "at": "2026-12-20T10:00:00.000Z", "sessionID": session_id,
        "classifier": {"name": "vllm-sr/d3-lite"},
        "prompt": {"fingerprint": "sha256:" + "0" * 32, "length": 20},
        "questions": [{"question": "difficulty", "ms": 900}],
        "why": why, "chosen": {"providerID": "claude-agent", "id": chosen_id, "variant": "low"},
    }
    entry.update(extra)
    return entry


# One fixture, one known answer. Five sessions, one per signal, plus a clean one and one the
# database has never heard of.
FIXTURE_SESSIONS = [
    {
        # Switched away from the router's Haiku to Opus: the strongest signal, moving up the ladder.
        "id": "ses_switched", "files": 2, "additions": 10,
        "messages": [_user("alpha"), _assistant("claude-agent", "haiku"), _switched("haiku", "opus"),
                     _user("beta"), _assistant("claude-agent", "opus")],
        "tools": ["completed"] * 6,
    },
    {
        # Four of eight tool calls failed, and the session still produced a change.
        "id": "ses_toolfail", "files": 1,
        "messages": [_user("gamma"), _assistant("claude-agent", "sonnet")],
        "tools": ["error"] * 4 + ["completed"] * 4,
    },
    {
        # Answered, but nothing was changed.
        "id": "ses_nochange",
        "messages": [_user("delta"), _assistant("claude-agent", "sonnet")],
        "tools": ["completed"] * 5,
    },
    {
        # The same request restated, and a change came out of it.
        "id": "ses_repeated", "files": 3,
        "messages": [_user("rename the flag"), _assistant("claude-agent", "haiku"),
                     _user("Rename  the flag."), _assistant("claude-agent", "haiku")],
        "tools": ["completed"] * 5,
    },
    {
        # Asked and never answered.
        "id": "ses_abandoned", "additions": 4,
        "messages": [_user("epsilon"), _assistant("claude-agent", "opus"), _user("zeta")],
        "tools": ["completed"] * 5,
    },
    {
        # Nothing wrong: answered, changed code, no failures, no repeats, no switch.
        "id": "ses_clean", "files": 1, "additions": 7,
        "messages": [_user("eta"), _assistant("claude-agent", "sonnet")],
        "tools": ["completed"] * 5,
    },
]

FIXTURE_LOG = [
    _entry("ses_switched", "haiku"),
    _entry("ses_toolfail", "sonnet"),
    _entry("ses_nochange", "sonnet", why="Fallback", cause="ClassifierTimeout"),
    _entry("ses_repeated", "haiku"),
    _entry("ses_abandoned", "opus"),
    _entry("ses_clean", "sonnet"),
    _entry("ses_elsewhere", "haiku"),
]

# What the fixture must produce, signal by signal.
EXPECTED = {
    "ses_switched": ["switched-away"],
    "ses_toolfail": ["tool-failures"],
    "ses_nochange": ["no-code-change"],
    "ses_repeated": ["repeated"],
    "ses_abandoned": ["abandoned"],
    "ses_clean": [],
}


class Fixture(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.mkdtemp(prefix="outcome-join-test-")
        self.addCleanup(lambda: __import__("shutil").rmtree(self.directory, ignore_errors=True))
        self.db_path = os.path.join(self.directory, "fixture.db")
        _write_v2(self.db_path, FIXTURE_SESSIONS)
        self.log_path = os.path.join(self.directory, "decisions.jsonl")
        with open(self.log_path, "w", encoding="utf8") as handle:
            for entry in FIXTURE_LOG:
                handle.write(json.dumps(entry) + "\n")

    def rows(self, **kwargs):
        with outcome_join.Database(self.db_path) as db:
            entries, skipped = outcome_join.read_log(self.log_path)
            return {row["sessionID"]: row for row in outcome_join.join(entries, [db], **kwargs)}, skipped


class TestJoin(Fixture):
    def test_each_session_raises_exactly_the_expected_signals(self):
        rows, skipped = self.rows()
        self.assertEqual(skipped, 0)
        for session_id, expected in EXPECTED.items():
            with self.subTest(session=session_id):
                self.assertEqual([name for name, _ in rows[session_id]["signals"]], expected)

    def test_a_switch_away_reports_its_direction(self):
        rows, _ = self.rows()
        name, detail = rows["ses_switched"]["signals"][0]
        self.assertEqual(name, "switched-away")
        self.assertEqual(detail, "claude-agent/haiku -> claude-agent/opus (stronger)")

    def test_a_logged_session_the_database_does_not_have_is_reported_unmatched(self):
        rows, _ = self.rows()
        self.assertFalse(rows["ses_elsewhere"]["matched"])
        self.assertEqual(rows["ses_elsewhere"]["signals"], [])

    def test_the_fallback_cause_and_the_classifier_come_from_the_log(self):
        rows, _ = self.rows()
        self.assertEqual(rows["ses_nochange"]["why"], "Fallback")
        self.assertEqual(rows["ses_nochange"]["cause"], "ClassifierTimeout")
        self.assertEqual(rows["ses_nochange"]["classifier"], "vllm-sr/d3-lite")

    def test_a_missing_confidence_is_carried_through_as_absent(self):
        rows, _ = self.rows()
        self.assertEqual(rows["ses_clean"]["confidence"], [None])

    def test_a_reported_confidence_is_carried_through(self):
        with open(self.log_path, "a", encoding="utf8") as handle:
            handle.write(json.dumps(_entry(
                "ses_clean2", "sonnet",
                questions=[{"question": "difficulty", "ms": 900, "percentages": [0.1, 0.8, 0.1], "confidence": 0.8}],
            )) + "\n")
        rows, _ = self.rows()
        self.assertEqual(rows["ses_clean2"]["confidence"], [0.8])

    def test_since_filters_by_timestamp(self):
        rows, _ = self.rows(since="2026-12-21T00:00:00.000Z")
        self.assertEqual(rows, {})

    def test_a_torn_final_line_is_skipped_and_the_rest_still_joins(self):
        with open(self.log_path, "a", encoding="utf8") as handle:
            handle.write('{"schema":1,"sessionID":"ses_tor')
        rows, skipped = self.rows()
        self.assertEqual(skipped, 1)
        self.assertEqual([name for name, _ in rows["ses_switched"]["signals"]], ["switched-away"])

    def test_the_report_states_that_a_signal_is_not_a_verdict_on_the_model(self):
        with outcome_join.Database(self.db_path) as db:
            entries, skipped = outcome_join.read_log(self.log_path)
            text = outcome_join.render(outcome_join.join(entries, [db]), skipped, [db])
        self.assertIn("SOMETHING WENT WRONG", text)
        self.assertIn("do not mean the model choice was", text)
        self.assertIn("ses_switched", text)

    def test_a_completed_edit_counts_as_a_code_change_where_the_summary_columns_are_unset(self):
        # The live schema leaves summary_files, summary_additions and summary_deletions unset and
        # records no patch part, so a completed edit is the only evidence a change was produced.
        path = os.path.join(self.directory, "edits.db")
        _write_v2(path, [
            {"id": "ses_edited", "messages": [_user("kappa"), _assistant("claude-agent", "sonnet")],
             "tools": [("edit", "completed")]},
            {"id": "ses_tried", "messages": [_user("lambda"), _assistant("claude-agent", "sonnet")],
             "tools": [("edit", "error"), ("read", "completed")]},
        ])
        with outcome_join.Database(path) as db:
            rows = {row["sessionID"]: row for row in
                    outcome_join.join([_entry("ses_edited", "sonnet"), _entry("ses_tried", "sonnet")], [db])}
        self.assertEqual(rows["ses_edited"]["codeChange"], "yes")
        self.assertEqual([name for name, _ in rows["ses_edited"]["signals"]], [])
        self.assertEqual(rows["ses_tried"]["codeChange"], "no")
        self.assertEqual([name for name, _ in rows["ses_tried"]["signals"]], ["no-code-change"])

    def test_a_session_that_only_used_a_shell_is_undetermined_rather_than_unchanged(self):
        # Every Claude-routed session in this machine's history edited through `shell`, so treating
        # those as "no code change" would raise the signal on all of them and mean nothing.
        path = os.path.join(self.directory, "shell.db")
        _write_v2(path, [{"id": "ses_shelled", "messages": [_user("mu"), _assistant("claude-agent", "sonnet")],
                          "tools": [("shell", "completed")] * 4}])
        with outcome_join.Database(path) as db:
            rows = outcome_join.join([_entry("ses_shelled", "sonnet")], [db])
            text = outcome_join.render(rows, 0, [db])
        self.assertEqual(rows[0]["codeChange"], "unknown")
        self.assertEqual([name for name, _ in rows[0]["signals"]], [])
        self.assertIn("undetermined, not absent", text)

    def test_the_database_is_never_opened_for_writing(self):
        before = os.stat(self.db_path).st_mtime_ns
        with outcome_join.Database(self.db_path) as db:
            with self.assertRaises(sqlite3.OperationalError):
                db.connection.execute("create table scratch (x integer)")
        self.assertEqual(os.stat(self.db_path).st_mtime_ns, before)

    def test_opening_in_place_is_also_read_only(self):
        with outcome_join.Database(self.db_path, copy=False) as db:
            with self.assertRaises(sqlite3.OperationalError):
                db.connection.execute("delete from session_v2")

    def test_the_live_handle_the_snapshot_is_taken_from_is_read_only(self):
        before = os.stat(self.db_path).st_mtime_ns
        with outcome_join.Database(self.db_path) as db:
            with self.assertRaises(sqlite3.OperationalError):
                db._source.execute("delete from session_v2")
        self.assertEqual(os.stat(self.db_path).st_mtime_ns, before)


class TestSnapshot(unittest.TestCase):
    """The copy is one consistent SQLite backup, never a file-by-file copy of the db, -wal and -shm."""

    def setUp(self):
        self.directory = tempfile.mkdtemp(prefix="outcome-join-snapshot-")
        self.addCleanup(shutil.rmtree, self.directory, True)
        # Snapshots land here, so a test can see that none is left behind.
        self.scratch = os.path.join(self.directory, "tmp")
        os.mkdir(self.scratch)
        patcher = mock.patch.object(tempfile, "tempdir", self.scratch)
        patcher.start()
        self.addCleanup(patcher.stop)
        self.db_path = os.path.join(self.directory, "live.db")
        _write_v2(self.db_path, [{"id": "ses_committed", "messages": [_user("nu")]}])
        # Like OpenCode while it runs: WAL mode, a writer holding the file open, and rows that are
        # committed but still only in the write-ahead log.
        self.writer = sqlite3.connect(self.db_path)
        self.addCleanup(self.writer.close)
        self.writer.execute("pragma journal_mode=wal")
        self.writer.execute("pragma wal_autocheckpoint=0")
        self.writer.execute("insert into session_v2 (id) values ('ses_in_wal')")
        self.writer.commit()

    def test_the_snapshot_sees_rows_still_in_the_write_ahead_log_and_carries_no_wal_or_shm(self):
        self.assertGreater(os.path.getsize(self.db_path + "-wal"), 0)
        with outcome_join.Database(self.db_path) as db:
            ids = {row["id"] for row in db.connection.execute("select id from session_v2")}
            copied = os.listdir(db._temporary)
        self.assertEqual(ids, {"ses_committed", "ses_in_wal"})
        self.assertEqual(copied, ["live.db"])

    def test_writes_to_the_snapshot_raise(self):
        with outcome_join.Database(self.db_path) as db:
            with self.assertRaises(sqlite3.OperationalError):
                db.connection.execute("insert into session_v2 (id) values ('ses_new')")

    def test_closing_removes_the_snapshot(self):
        with outcome_join.Database(self.db_path) as db:
            db.connection.execute("select 1")
            self.assertEqual(len(os.listdir(self.scratch)), 1)
        self.assertEqual(os.listdir(self.scratch), [])

    def test_an_interrupted_snapshot_removes_its_temporary_copy(self):
        db = outcome_join.Database(self.db_path)
        self.addCleanup(db.close)
        source = db._source

        class Interrupting:
            def backup(self, *_args, **_kwargs):
                raise KeyboardInterrupt

            def __getattr__(self, name):
                return getattr(source, name)

        db._source = Interrupting()
        with self.assertRaises(KeyboardInterrupt):
            db.connection
        self.assertEqual(os.listdir(self.scratch), [])
        db._source = source

    def test_a_database_that_fails_to_open_closes_the_ones_opened_before_it(self):
        broken = os.path.join(self.directory, "broken.db")
        with open(broken, "w", encoding="utf8") as handle:
            handle.write("not a database, just synthetic fixture text" * 100)
        closed = []
        real_close = outcome_join.Database.close

        def recording_close(db):
            closed.append(db.path.name)
            real_close(db)

        with mock.patch.object(outcome_join.Database, "close", recording_close):
            with self.assertRaises(sqlite3.DatabaseError):
                outcome_join.main(["--backward", "--db", self.db_path, "--db", broken])
        self.assertEqual(closed, ["live.db"])
        self.assertEqual(os.listdir(self.scratch), [])

    def test_backward_never_copies_a_database_in_the_original_schema(self):
        legacy = os.path.join(self.directory, "legacy.db")
        _write_v1(legacy, [{"id": "ses_old"}])
        snapshotted = []
        real_snapshot = outcome_join.Database._snapshot

        def recording_snapshot(db):
            snapshotted.append(db.path.name)
            return real_snapshot(db)

        with mock.patch.object(outcome_join.Database, "_snapshot", recording_snapshot), \
                mock.patch("sys.stdout"):
            self.assertEqual(outcome_join.main(["--backward", "--db", legacy, "--db", self.db_path]), 0)
        self.assertEqual(snapshotted, ["live.db"])
        self.assertEqual(os.listdir(self.scratch), [])


class TestChildSessions(unittest.TestCase):
    """A change made by a subagent lives in its child session, linked back by `parent_id`."""

    def setUp(self):
        self.directory = tempfile.mkdtemp(prefix="outcome-join-children-")
        self.addCleanup(shutil.rmtree, self.directory, True)
        self.db_path = os.path.join(self.directory, "children.db")
        talk = [_user("xi"), _assistant("claude-agent", "sonnet")]
        _write_v2(self.db_path, [
            # Delegated, and the child edited.
            {"id": "ses_parent_edit", "messages": talk, "tools": [("subagent", "completed")]},
            {"id": "ses_child_edit", "parent": "ses_parent_edit", "tools": [("edit", "completed")]},
            # Delegated, and the child only read: nothing is hidden, so nothing changed.
            {"id": "ses_parent_read", "messages": talk, "tools": [("subagent", "completed")]},
            {"id": "ses_child_read", "parent": "ses_parent_read", "tools": [("read", "completed")]},
            # Delegated, but the child session is not in the database: still undetermined.
            {"id": "ses_parent_lost", "messages": talk, "tools": [("subagent", "completed")]},
            # The edit is two generations down.
            {"id": "ses_grandparent", "messages": talk, "tools": [("subagent", "completed")]},
            {"id": "ses_middle", "parent": "ses_grandparent", "tools": [("subagent", "completed")]},
            {"id": "ses_grandchild", "parent": "ses_middle", "tools": [("write", "completed")]},
            # The child changed files through a shell: the parent is as undetermined as the child.
            {"id": "ses_parent_shell", "messages": talk, "tools": [("subagent", "completed")]},
            {"id": "ses_child_shell", "parent": "ses_parent_shell", "tools": [("shell", "completed")]},
        ])

    def changes(self, *session_ids):
        with outcome_join.Database(self.db_path) as db:
            rows = outcome_join.join([_entry(session_id, "sonnet") for session_id in session_ids], [db])
        return {row["sessionID"]: row["codeChange"] for row in rows}

    def test_a_session_counts_as_code_changed_when_a_child_session_edited(self):
        self.assertEqual(self.changes("ses_parent_edit", "ses_grandparent"),
                         {"ses_parent_edit": "yes", "ses_grandparent": "yes"})

    def test_a_found_child_resolves_the_delegation_and_a_missing_one_does_not(self):
        self.assertEqual(self.changes("ses_parent_read", "ses_parent_lost", "ses_parent_shell"),
                         {"ses_parent_read": "no", "ses_parent_lost": "unknown", "ses_parent_shell": "unknown"})

    def test_no_code_change_is_the_last_signal_while_it_is_dormant(self):
        self.assertEqual(outcome_join.SIGNALS[-1][0], "no-code-change")


class TestOriginalSchema(unittest.TestCase):
    """The original schema has no switch events; the model on a user message stands in."""

    def setUp(self):
        self.directory = tempfile.mkdtemp(prefix="outcome-join-v1-")
        self.addCleanup(lambda: __import__("shutil").rmtree(self.directory, ignore_errors=True))
        self.db_path = os.path.join(self.directory, "legacy.db")
        _write_v1(self.db_path, [
            {
                "id": "ses_old",
                "messages": [
                    {"role": "user", "text": "theta", "model": {"providerID": "claude-agent", "modelID": "haiku"}},
                    {"role": "assistant", "providerID": "claude-agent", "modelID": "haiku"},
                    {"role": "user", "text": "iota", "model": {"providerID": "claude-agent", "modelID": "opus"}},
                    {"role": "assistant", "providerID": "claude-agent", "modelID": "opus"},
                ],
                "parts": [{"type": "patch", "hash": "h", "files": ["a.ts"]},
                          {"type": "tool", "state": {"status": "completed"}}],
            },
        ])

    def test_the_schema_is_detected_and_a_switch_is_read_from_the_user_messages(self):
        with outcome_join.Database(self.db_path) as db:
            self.assertEqual(db.schema, "v1")
            rows = outcome_join.join([_entry("ses_old", "haiku")], [db])
        self.assertEqual([name for name, _ in rows[0]["signals"]],
                         ["switched-away"])
        self.assertIn("stronger", rows[0]["signals"][0][1])


class TestBackward(unittest.TestCase):
    def setUp(self):
        self.directory = tempfile.mkdtemp(prefix="outcome-join-backward-")
        self.addCleanup(lambda: __import__("shutil").rmtree(self.directory, ignore_errors=True))
        self.db_path = os.path.join(self.directory, "backward.db")
        _write_v2(self.db_path, [
            # The router picked Haiku, and the user moved up to Opus.
            {"id": "ses_a", "messages": [_switched(outcome_join.ALIAS, "haiku"), _switched("haiku", "opus")]},
            # The router picked Opus and it stood.
            {"id": "ses_b", "messages": [_switched(outcome_join.ALIAS, "opus")]},
            # The router picked Sonnet; re-committing the alias is not an override.
            {"id": "ses_c", "messages": [_switched(outcome_join.ALIAS, "sonnet"), _switched("sonnet", outcome_join.ALIAS)]},
            # A manual switch with no router pick at all.
            {"id": "ses_d", "messages": [_switched("opus", "haiku")]},
        ])

    def test_only_router_picks_count_and_only_moves_off_them_are_overrides(self):
        with outcome_join.Database(self.db_path) as db:
            result = outcome_join.backward([db])
        self.assertEqual(result["routed"], 3)
        self.assertEqual(result["overridden"], 1)
        self.assertEqual(result["directions"], {"stronger": 1})
        self.assertEqual(result["moves"], {"claude-agent/haiku -> claude-agent/opus": 1})
        # No session in this fixture made a tool call of any kind.
        self.assertEqual(result["codeChange"], {"no": 3})

    def test_the_report_says_how_the_pick_was_inferred(self):
        with outcome_join.Database(self.db_path) as db:
            text = outcome_join.render_backward(outcome_join.backward([db]))
        self.assertIn("claude-agent/auto", text)
        self.assertIn("router picked a Claude model in : 3", text)


class TestFamilies(unittest.TestCase):
    def test_family_parsing_matches_the_router_catalog(self):
        self.assertEqual(outcome_join.family_of("haiku"), "haiku")
        self.assertEqual(outcome_join.family_of("claude-opus-5"), "opus")
        self.assertEqual(outcome_join.family_of("claude-fable-5-2[1m]"), "fable")
        self.assertIsNone(outcome_join.family_of("auto"))
        self.assertIsNone(outcome_join.family_of("gpt-6-sol"))

    def test_direction_uses_the_difficulty_ladder_and_leaves_prose_out_of_it(self):
        self.assertEqual(outcome_join.direction("haiku", "claude-opus-5"), "stronger")
        self.assertEqual(outcome_join.direction("opus", "haiku"), "weaker")
        self.assertEqual(outcome_join.direction("sonnet", "sonnet"), "same")
        self.assertEqual(outcome_join.direction("claude-fable-5-2[1m]", "opus"), "sideways")
        self.assertEqual(outcome_join.direction("opus", "gpt-6-sol"), "sideways")


class TestDefaults(unittest.TestCase):
    def test_the_log_defaults_into_the_xdg_state_directory_and_honours_the_override(self):
        previous = os.environ.pop("MODEL_ROUTER_DECISION_LOG", None)
        try:
            os.environ["XDG_STATE_HOME"] = "/tmp/fixture-state"
            self.assertEqual(outcome_join.default_log(), "/tmp/fixture-state/model-router/decisions.jsonl")
            os.environ["MODEL_ROUTER_DECISION_LOG"] = "/tmp/fixture-state/elsewhere.jsonl"
            self.assertEqual(outcome_join.default_log(), "/tmp/fixture-state/elsewhere.jsonl")
        finally:
            os.environ.pop("XDG_STATE_HOME", None)
            os.environ.pop("MODEL_ROUTER_DECISION_LOG", None)
            if previous is not None:
                os.environ["MODEL_ROUTER_DECISION_LOG"] = previous

    def test_the_log_lives_outside_the_repository(self):
        # The flake check runs this directory alone from the store, outside any checkout.
        here = pathlib.Path(__file__).resolve()
        repository = next((parent for parent in here.parents if (parent / "flake.nix").exists()), here.parent)
        os.environ["XDG_STATE_HOME"] = "/tmp/fixture-state"
        try:
            self.assertFalse(str(repository) in outcome_join.default_log())
        finally:
            os.environ.pop("XDG_STATE_HOME", None)


if __name__ == "__main__":
    unittest.main()
