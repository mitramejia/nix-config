#!/usr/bin/env python3
"""Join the model router's decision log to OpenCode's own record of each session.

The log says which model the router chose and why. OpenCode's database says what
happened next: which model answered, what it cost, whether tool calls failed,
whether a code change came out, which model was chosen on each message, and
whether the session was simply abandoned.

Read-only, always. The database is opened with SQLite's read-only URI mode
and, by default, snapshotted with SQLite's online backup into a temporary file
that the queries then run against; the original is never opened for writing
and never modified. `--no-copy` queries the read-only handle directly instead,
which is cheaper but holds a read transaction on the live database.

The signals mean "something went wrong in this session". They do not mean "the
model choice was wrong": a strong model can still be abandoned, and a weak one
can do fine. They point at sessions worth labelling by hand. They do not label.

Usage:
    outcome_join.py [--log PATH] [--db PATH]... [--since ISO] [--json] [--no-copy]
    outcome_join.py --backward [--db PATH]...
"""

import argparse
import collections
import difflib
import json
import os
import pathlib
import re
import shutil
import sqlite3
import sys
import tempfile

# Claude Agent's difficulty ladder, as `difficultyFamilies` in domain/catalog.ts orders it. Fable is the
# prose family: it sits outside the ladder, so a move to or from it has no direction.
LADDER = ("haiku", "sonnet", "opus")
FAMILIES = LADDER + ("fable",)

# The router's own alias. A switch back to it re-commits the router rather than overriding it.
ALIAS = "auto"

# Tools whose success is a code change. The current schema records no patch part, and the session's
# `summary_*` columns are set for only a few sessions (none of them routed on this machine), so a
# completed edit is the evidence that is actually there.
EDIT_TOOLS = frozenset({"edit", "write", "patch", "multiedit", "apply_patch"})

# Tools that can change files without saying so. A session that used one and nothing from EDIT_TOOLS
# may well have changed code; the database does not say. Those sessions are reported as undetermined
# rather than counted as "no code change", because calling them that would be a false signal: in this
# machine's history every Claude-routed session edited through `shell`.
OPAQUE_TOOLS = frozenset({"shell", "bash", "execute", "subagent", "task"})

# Tools that hand work to a child session. The child's own calls are recorded under its own session,
# linked back by `parent_id`, so once that child is found these calls hide nothing.
DELEGATING_TOOLS = frozenset({"subagent", "task"})

TOOL_FAILURE_RATE = 0.2
TOOL_FAILURE_MIN_CALLS = 5
REPEAT_SIMILARITY = 0.9

# Strongest first. The order is the report's order and the reason a session is listed.
# `no-code-change` comes last and is dormant for now: even following child sessions, most routed
# sessions on this machine change files only through `shell` or `execute`, so it is undetermined for
# them and the few sessions it can speak for say little.
SIGNALS = (
    ("switched-away", "the session moved off the model the router chose"),
    ("tool-failures", f"at least {int(TOOL_FAILURE_RATE * 100)}% of tool calls failed"),
    ("repeated", "a user message repeated or corrected an earlier one"),
    ("abandoned", "the last user message was never answered"),
    ("no-code-change", "no code change, child sessions included (dormant: mostly undetermined)"),
)


def family_of(model_id):
    """The Claude family an ID names, as `claudeRelease` in domain/catalog.ts parses it."""
    match = re.match(r"^(?:(opus|sonnet|haiku|fable)|claude-(opus|sonnet|haiku|fable)-\d+(?:-\d+)*(?:\[1m\])?)$", model_id or "")
    return (match.group(1) or match.group(2)) if match else None


def direction(before, after):
    """Which way a switch moved on the difficulty ladder."""
    first, second = family_of(before), family_of(after)
    if first is None or second is None or first not in LADDER or second not in LADDER:
        return "sideways"
    if LADDER.index(second) > LADDER.index(first):
        return "stronger"
    return "weaker" if LADDER.index(second) < LADDER.index(first) else "same"


def ref(model):
    """`provider/id` for a model object from either schema."""
    if not isinstance(model, dict):
        return None
    identifier = model.get("id") or model.get("modelID")
    return f"{model.get('providerID')}/{identifier}" if identifier else None


def normalise(text):
    return re.sub(r"\s+", " ", (text or "").strip().lower())


# --- database access ---------------------------------------------------------


def default_databases():
    data_home = os.environ.get("XDG_DATA_HOME") or os.path.join(pathlib.Path.home(), ".local/share")
    directory = pathlib.Path(data_home) / "opencode"
    preferred = [directory / "opencode-stable.db", directory / "opencode.db"]
    found = [path for path in preferred if path.exists()]
    return found or sorted(directory.glob("*.db"))


def _open_read_only(path):
    """SQLite's read-only URI mode: a write through this handle raises instead of touching the file."""
    connection = sqlite3.connect(f"file:{pathlib.Path(path).resolve()}?mode=ro", uri=True)
    connection.row_factory = sqlite3.Row
    return connection


def _has_rows(connection, table):
    exists = connection.execute("select 1 from sqlite_master where type='table' and name=?", (table,)).fetchone()
    if not exists:
        return False
    return connection.execute(f"select exists(select 1 from {table})").fetchone()[0] == 1


class Database:
    """A read-only handle.

    The live database is only ever opened with SQLite's read-only URI mode. By default its rows are
    then taken as one consistent snapshot with SQLite's online backup into a temporary file, which
    is what the queries run against: OpenCode is usually running and may checkpoint its write-ahead
    log at any moment, and copying the database, `-wal` and `-shm` files one after another could
    tear across such a checkpoint. The snapshot is taken on first use of `connection`, so a database
    the caller only asks the schema of is never copied.
    """

    def __init__(self, path, copy=True):
        self.path = pathlib.Path(path)
        self._copy = copy
        self._temporary = None
        self._connection = None
        self._source = _open_read_only(self.path)
        try:
            self._schema = "v2" if _has_rows(self._source, "session_v2") else "v1"
        except BaseException:
            self._source.close()
            raise

    @property
    def connection(self):
        if self._connection is None:
            self._connection = self._snapshot() if self._copy else self._source
        return self._connection

    def _snapshot(self):
        temporary = tempfile.mkdtemp(prefix="model-router-outcomes-")
        try:
            target = pathlib.Path(temporary) / self.path.name
            copy = sqlite3.connect(target)
            try:
                self._source.backup(copy)
                # The copy carries the source's WAL flag; a rollback journal lets it open read-only
                # without a `-shm` beside it.
                copy.execute("pragma journal_mode=delete")
            finally:
                copy.close()
            snapshot = _open_read_only(target)
        except BaseException:
            shutil.rmtree(temporary, ignore_errors=True)
            raise
        self._temporary = temporary
        self._source.close()
        self._source = None
        return snapshot

    def close(self):
        if self._connection is not None:
            self._connection.close()
        if self._source is not None and self._source is not self._connection:
            self._source.close()
        self._connection = self._source = None
        if self._temporary:
            shutil.rmtree(self._temporary, ignore_errors=True)
            self._temporary = None

    def __enter__(self):
        return self

    def __exit__(self, *_):
        self.close()

    def has_rows(self, table):
        return _has_rows(self.connection, table)

    @property
    def schema(self):
        """`v2` once sessions moved to `session_v2`, else the original `session` tables."""
        return self._schema


def session_facts(db, session_ids=None):
    """What the database records per session, in one pass, keyed by session ID."""
    return _facts_v2(db, session_ids) if db.schema == "v2" else _facts_v1(db, session_ids)


def _blank():
    return {
        "models": [], "switches": [], "user_texts": [], "answered_after_last_user": True,
        "tool_calls": 0, "tool_errors": 0, "code_change": False, "opaque_calls": 0, "delegated_calls": 0,
        "cost": 0.0, "found": False, "parent": None,
    }


def code_change(facts):
    """`yes`, `no`, or `unknown` when only a tool that hides its effects could have made one."""
    if facts["code_change"]:
        return "yes"
    return "unknown" if facts["opaque_calls"] else "no"


def _with_descendants(db, table, session_ids):
    """The wanted sessions plus every session spawned under them, through `parent_id`."""
    if session_ids is None or not _has_column(db, table, "parent_id"):
        return session_ids
    children = collections.defaultdict(list)
    for row in db.connection.execute(f"select id, parent_id from {table} where parent_id is not null"):
        children[row["parent_id"]].append(row["id"])
    found, pending = set(session_ids), list(session_ids)
    while pending:
        for child in children.get(pending.pop(), ()):
            if child not in found:
                found.add(child)
                pending.append(child)
    return found


def _has_column(db, table, column):
    return any(row[1] == column for row in db.connection.execute(f"pragma table_info({table})"))


def _fold_children(facts):
    """A session changed code if it, or any session spawned under it, made a completed edit.

    Changes are often made by a subagent, whose tool calls live in its own child session. A child's
    hidden-effect calls count against its ancestors too, and a delegating call stops hiding anything
    once its child session is found.
    """
    children = collections.defaultdict(list)
    for session_id, entry in facts.items():
        if entry["parent"] in facts:
            children[entry["parent"]].append(session_id)
    folded = {}

    def fold(session_id, visiting):
        if session_id in folded:
            return folded[session_id]
        entry = facts[session_id]
        change = entry["code_change"]
        opaque = entry["opaque_calls"] - (entry["delegated_calls"] if children[session_id] else 0)
        for child in children[session_id]:
            if child in visiting:
                continue
            child_change, child_opaque = fold(child, visiting | {child})
            change = change or child_change
            opaque += child_opaque
        folded[session_id] = (change, opaque)
        return folded[session_id]

    for session_id in facts:
        change, opaque = fold(session_id, {session_id})
        facts[session_id]["code_change"], facts[session_id]["opaque_calls"] = change, opaque
    return facts


def _only(session_ids, facts):
    facts = _fold_children(dict(facts))
    return {key: value for key, value in facts.items() if session_ids is None or key in session_ids}


def _sessions_table(db, table, session_ids):
    facts = collections.defaultdict(_blank)
    parent = "parent_id" if _has_column(db, table, "parent_id") else "null as parent_id"
    for row in db.connection.execute(
        f"select id, cost, summary_files, summary_additions, summary_deletions, model, {parent} from {table}"
    ):
        if session_ids is not None and row["id"] not in session_ids:
            continue
        entry = facts[row["id"]]
        entry["found"] = True
        entry["parent"] = row["parent_id"]
        entry["cost"] = row["cost"] or 0.0
        entry["code_change"] = bool((row["summary_files"] or 0) or (row["summary_additions"] or 0) or (row["summary_deletions"] or 0))
        try:
            entry["final_model"] = ref(json.loads(row["model"])) if row["model"] else None
        except (TypeError, ValueError):
            entry["final_model"] = None
    return facts


def _facts_v2(db, wanted):
    session_ids = _with_descendants(db, "session_v2", wanted)
    facts = _sessions_table(db, "session_v2", session_ids)
    for row in db.connection.execute(
        "select session_id, type, data from session_message"
        " where type in ('assistant','user','model-switched','idle') order by session_id, seq"
    ):
        if session_ids is not None and row["session_id"] not in session_ids:
            continue
        entry = facts[row["session_id"]]
        entry["found"] = True
        data = json.loads(row["data"])
        if row["type"] == "assistant":
            entry["models"].append(ref(data.get("model")))
            entry["answered_after_last_user"] = True
        elif row["type"] == "user":
            entry["user_texts"].append(data.get("text") or "")
            entry["answered_after_last_user"] = False
        elif row["type"] == "model-switched":
            entry["switches"].append((ref(data.get("previous")), ref(data.get("model"))))
    for row in db.connection.execute(
        "select session_id, data from session_part where type='tool'"
    ):
        if session_ids is not None and row["session_id"] not in session_ids:
            continue
        entry = facts[row["session_id"]]
        data = json.loads(row["data"])
        status = (data.get("state") or {}).get("status")
        entry["tool_calls"] += 1
        entry["tool_errors"] += status == "error"
        if status == "completed" and data.get("name") in EDIT_TOOLS:
            entry["code_change"] = True
        entry["opaque_calls"] += data.get("name") in OPAQUE_TOOLS
        entry["delegated_calls"] += data.get("name") in DELEGATING_TOOLS
    return _only(wanted, facts)


def _facts_v1(db, wanted):
    session_ids = _with_descendants(db, "session", wanted)
    facts = _sessions_table(db, "session", session_ids)
    for row in db.connection.execute("select session_id, data from message order by session_id, time_created"):
        if session_ids is not None and row["session_id"] not in session_ids:
            continue
        entry = facts[row["session_id"]]
        entry["found"] = True
        data = json.loads(row["data"])
        if data.get("role") == "assistant":
            entry["models"].append(ref(data))
            entry["answered_after_last_user"] = True
        elif data.get("role") == "user":
            entry["user_texts"].append(data.get("text") or "")
            entry["answered_after_last_user"] = False
            # The original schema has no switch event; the model chosen on a user message is the record.
            chosen = ref(data.get("model"))
            previous = entry.get("chosen_on_message")
            if chosen and previous and chosen != previous:
                entry["switches"].append((previous, chosen))
            if chosen:
                entry["chosen_on_message"] = chosen
    for row in db.connection.execute("select session_id, data from part where type in ('tool','patch')"):
        if session_ids is not None and row["session_id"] not in session_ids:
            continue
        entry = facts[row["session_id"]]
        data = json.loads(row["data"])
        if data.get("type") == "patch":
            entry["code_change"] = True
            continue
        status = (data.get("state") or {}).get("status")
        entry["tool_calls"] += 1
        entry["tool_errors"] += status == "error"
        if status == "completed" and data.get("tool") in EDIT_TOOLS:
            entry["code_change"] = True
        entry["opaque_calls"] += data.get("tool") in OPAQUE_TOOLS
        entry["delegated_calls"] += data.get("tool") in DELEGATING_TOOLS
    return _only(wanted, facts)


# --- the join ----------------------------------------------------------------


def read_log(path):
    """Entries from the decision log, newest last. A torn final line is skipped, not fatal."""
    entries, skipped = [], 0
    with open(path, "r", encoding="utf8") as handle:
        for line in handle:
            line = line.strip()
            if not line:
                continue
            try:
                entries.append(json.loads(line))
            except ValueError:
                skipped += 1
    return entries, skipped


def repeated_messages(texts):
    """A user message that repeats or closely restates an earlier one."""
    seen, repeats = [], 0
    for text in texts:
        current = normalise(text)
        if not current:
            continue
        if any(
            current == earlier or difflib.SequenceMatcher(None, current, earlier).ratio() >= REPEAT_SIMILARITY
            for earlier in seen
        ):
            repeats += 1
        seen.append(current)
    return repeats


def signals_for(entry, facts):
    """The signals this session raises, strongest first."""
    found = []
    chosen = entry.get("chosen") or {}
    chosen_ref = ref(chosen)
    # A switch away from the router's pick. A move back to the alias re-commits the router instead.
    away = [
        (before, after) for before, after in facts["switches"]
        if before == chosen_ref and after != chosen_ref and not (after or "").endswith(f"/{ALIAS}")
    ]
    if away:
        before, after = away[0]
        found.append(("switched-away", f"{before} -> {after} ({direction(before.split('/')[-1], after.split('/')[-1])})"))
    if facts["tool_calls"] >= TOOL_FAILURE_MIN_CALLS:
        rate = facts["tool_errors"] / facts["tool_calls"]
        if rate >= TOOL_FAILURE_RATE:
            found.append(("tool-failures", f"{facts['tool_errors']}/{facts['tool_calls']} failed ({rate:.0%})"))
    repeats = repeated_messages(facts["user_texts"])
    if repeats:
        found.append(("repeated", f"{repeats} repeated or restated user message(s)"))
    if not facts["answered_after_last_user"]:
        found.append(("abandoned", "last user message has no assistant reply"))
    if code_change(facts) == "no":
        found.append(("no-code-change", "no edit, write or patch recorded, here or in a child session"))
    return found


def join(entries, databases, since=None):
    """One row per log entry, with the signals its session raises."""
    wanted = {entry["sessionID"] for entry in entries}
    facts = {}
    for db in databases:
        for session_id, value in session_facts(db, wanted).items():
            if value["found"]:
                facts.setdefault(session_id, value)
    rows = []
    for entry in entries:
        if since and entry.get("at", "") < since:
            continue
        found = facts.get(entry["sessionID"])
        rows.append({
            "sessionID": entry["sessionID"],
            "at": entry.get("at"),
            "why": entry.get("why"),
            "cause": entry.get("cause"),
            "chosen": ref(entry.get("chosen") or {}),
            "classifier": (entry.get("classifier") or {}).get("name"),
            "confidence": [question.get("confidence") for question in entry.get("questions") or []],
            "matched": found is not None,
            "cost": found["cost"] if found else None,
            "codeChange": code_change(found) if found else None,
            "signals": signals_for(entry, found) if found else [],
        })
    return rows


# --- looking backward --------------------------------------------------------


def backward(databases):
    """Past sessions the router picked a Claude model in, and how many were overridden.

    There was no decision log then, so the router's pick is read from the switch it made itself: the
    alias (`claude-agent/auto`) to a concrete Claude Agent model, which only the router does, on the
    session's first prompt. A later switch off that model is the user overriding it.
    """
    routed = overridden = 0
    directions = collections.Counter()
    moves = collections.Counter()
    changes = collections.Counter()
    for db in databases:
        if db.schema != "v2":
            # The original schema records no switch events, so a router pick cannot be told from a
            # manual one there. Those sessions are reported as unreadable rather than counted as zero.
            continue
        sessions = collections.defaultdict(list)
        for row in db.connection.execute(
            "select session_id, data from session_message where type='model-switched' order by session_id, seq"
        ):
            sessions[row["session_id"]].append(json.loads(row["data"]))
        picked = []
        for session_id, switches in sessions.items():
            pick = next(
                (
                    switch for switch in switches
                    if (switch.get("previous") or {}).get("providerID") == "claude-agent"
                    and (switch.get("previous") or {}).get("id") == ALIAS
                    and (switch.get("model") or {}).get("providerID") == "claude-agent"
                    and (switch.get("model") or {}).get("id") != ALIAS
                ),
                None,
            )
            if not pick:
                continue
            routed += 1
            picked.append(session_id)
            chosen = ref(pick["model"])
            after_pick = switches[switches.index(pick) + 1:]
            away = [
                switch for switch in after_pick
                if ref(switch.get("previous")) == chosen and ref(switch.get("model")) != chosen
                and not (ref(switch.get("model")) or "").endswith(f"/{ALIAS}")
            ]
            if away:
                overridden += 1
                after = ref(away[0]["model"])
                directions[direction(chosen.split("/")[-1], after.split("/")[-1])] += 1
                moves[f"{chosen} -> {after}"] += 1
        facts = session_facts(db, set(picked))
        changes.update(code_change(facts[session_id]) if session_id in facts else "unmatched" for session_id in picked)
    unreadable = sum(1 for db in databases if db.schema != "v2")
    return {"routed": routed, "overridden": overridden, "directions": dict(directions), "moves": dict(moves),
            "codeChange": dict(changes), "databasesWithoutSwitchEvents": unreadable}


# --- reporting ---------------------------------------------------------------

CAVEAT = (
    "These signals mean SOMETHING WENT WRONG in the session. They do not mean the model choice was\n"
    "wrong: a strong model can still be abandoned, and a weak one can do fine. Use them to find\n"
    "sessions worth labelling by hand; they do not replace a hand label."
)


def render(rows, skipped, databases):
    out = [f"Decision log joined to: {', '.join(str(db.path) for db in databases)}", ""]
    if skipped:
        out.append(f"{skipped} unparsable log line(s) skipped (a crash can cut the last line short).")
        out.append("")
    matched = [row for row in rows if row["matched"]]
    out.append(f"{len(rows)} logged decision(s); {len(matched)} found in the database.")
    counts = collections.Counter(name for row in matched for name, _ in row["signals"])
    out.append("")
    out.append("Signals, strongest to weakest:")
    for name, description in SIGNALS:
        out.append(f"  {counts.get(name, 0):4d}  {name:<15} {description}")
    undetermined = sum(1 for row in matched if row["codeChange"] == "unknown")
    if undetermined:
        out.append("")
        out.append(f"  {undetermined} session(s) changed files only through a tool that hides its effects "
                   f"({', '.join(sorted(OPAQUE_TOOLS))}),")
        out.append("  so whether a code change came out of them is undetermined, not absent.")
    out.append("")
    flagged = [row for row in matched if row["signals"]]
    if flagged:
        out.append("Sessions with a signal (strongest signal first):")
        order = {name: index for index, (name, _) in enumerate(SIGNALS)}
        for row in sorted(flagged, key=lambda row: order[row["signals"][0][0]]):
            out.append(f"  {row['sessionID']}  {row['at']}  {row['why']}  chose {row['chosen']}")
            for name, detail in row["signals"]:
                out.append(f"      {name}: {detail}")
    else:
        out.append("No session raised a signal.")
    unmatched = [row for row in rows if not row["matched"]]
    if unmatched:
        out.append("")
        out.append(f"{len(unmatched)} logged session(s) not in the database (archived, or another machine).")
    out += ["", CAVEAT]
    return "\n".join(out)


def render_backward(result):
    out = [
        "Looking backward: sessions the router picked a Claude model in, before the decision log existed.",
        "The pick is read from the router's own switch off claude-agent/auto; an override is a later",
        "switch off that model.",
        "",
        f"  router picked a Claude model in : {result['routed']} session(s)",
        f"  user then switched away         : {result['overridden']} session(s)",
    ]
    if result["routed"]:
        out.append(f"  override rate                   : {result['overridden'] / result['routed']:.0%}")
    if result["directions"]:
        out.append("")
        out.append("  direction of the override:")
        for name, count in sorted(result["directions"].items(), key=lambda item: -item[1]):
            out.append(f"    {count:4d}  {name}")
    if result["moves"]:
        out.append("")
        out.append("  moves:")
        for move, count in sorted(result["moves"].items(), key=lambda item: -item[1]):
            out.append(f"    {count:4d}  {move}")
    if result["codeChange"]:
        out.append("")
        out.append("  code change in the routed sessions (child sessions included):")
        for name in ("yes", "no", "unknown", "unmatched"):
            if result["codeChange"].get(name):
                out.append(f"    {result['codeChange'][name]:4d}  {name}")
    if result["databasesWithoutSwitchEvents"]:
        out.append("")
        out.append(f"  {result['databasesWithoutSwitchEvents']} database(s) use the original schema, which records no switch")
        out.append("  events, so a router pick cannot be told from a manual one there and they are not counted.")
    out += ["", CAVEAT]
    return "\n".join(out)


def default_log():
    state_home = os.environ.get("XDG_STATE_HOME") or os.path.join(pathlib.Path.home(), ".local/state")
    return os.environ.get("MODEL_ROUTER_DECISION_LOG") or os.path.join(state_home, "model-router", "decisions.jsonl")


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--log", default=default_log(), help="decision log (JSON lines); default is the XDG state copy")
    parser.add_argument("--db", action="append", default=[], help="OpenCode database; repeatable, default is both under the data directory")
    parser.add_argument("--since", help="only entries recorded at or after this ISO timestamp")
    parser.add_argument("--backward", action="store_true", help="count past router picks that were overridden, without the log")
    parser.add_argument("--no-copy", action="store_true", help="open the database in place, read-only, instead of copying it")
    parser.add_argument("--json", action="store_true", help="print the result as JSON")
    args = parser.parse_args(argv)

    paths = [pathlib.Path(path) for path in args.db] or default_databases()
    missing = [path for path in paths if not path.exists()]
    if missing or not paths:
        print(f"no OpenCode database found: {', '.join(str(path) for path in missing) or 'looked under the XDG data directory'}",
              file=sys.stderr)
        return 2

    # Opened one at a time inside the `try`, so a database that fails to open (or a Ctrl-C) still
    # closes the ones before it and removes their snapshots. A snapshot is taken only when a query
    # needs rows, so `--backward` never copies a database in the original schema it cannot read.
    databases = []
    try:
        for path in paths:
            databases.append(Database(path, copy=not args.no_copy))
        if args.backward:
            result = backward(databases)
            print(json.dumps(result, indent=2) if args.json else render_backward(result))
            return 0
        if not os.path.exists(args.log):
            print(f"no decision log at {args.log}; nothing routed yet", file=sys.stderr)
            return 1
        entries, skipped = read_log(args.log)
        rows = join(entries, databases, since=args.since)
        print(json.dumps({"rows": rows, "skippedLines": skipped, "caveat": CAVEAT}, indent=2) if args.json
              else render(rows, skipped, databases))
        return 0
    finally:
        for db in databases:
            db.close()


if __name__ == "__main__":
    raise SystemExit(main())
