# Labelled set, labelling tool and benchmark runner

Three pieces, in the order they are used: `build_sample.py` picks the prompts,
`label_prompts.py` labels them by hand, and `benchmark_runner.py` scores a
classifier against the result. `labelling-rubric.md` defines what each label
means.

`benchmark_runner.py` scores any classifier that speaks the decision server's
loopback contract (or one of its fakes) against a file of hand-labelled prompts
and prints one report. Real prompts, labels and weights never go in the repo.
Keep the real labelled file under `~/.local/share/model-router/labels/` (outside
git) and pass its path in.

```sh
python3 benchmark_runner.py --labels FILE --questions QUESTIONS.json \
  --classifier d3=http://127.0.0.1:18791 [--seed 0] [--frozen-only] [--format text|json]
```

`--classifier` takes `d3=URL` (loopback only; key from `DECISION_API_KEY` or
`--api-key-file`), `fake-position` (always option 1) or `fake-random` (seeded).

## Labelled set (JSONL)

One JSON object per line. Exactly these fields; anything else is rejected.

| Field | Type | Values |
| --- | --- | --- |
| `id` | string | unique within the file |
| `prompt` | string | the first prompt or later message, already cleaned (secrets, emails, long codes and home paths removed) |
| `difficulty` | string | `routine`, `ordinary` or `hard` |
| `deliverable` | bool | `true` when the task produces a document written for people (the router's override to prose); `false` otherwise |
| `position` | string | `first` or `later` |
| `source` | string | where the prompt came from, e.g. `collected-2026-12` or `hand-written`; no paths |
| `self_labelled` | bool | `true` for labels we wrote ourselves earlier, not blind |
| `frozen` | bool | `true` for records in the frozen evaluation set; never tune wording against these |

Labels are assigned blind, without seeing any model's guess.

## Sample (JSONL)

`label_prompts.py` reads a *sample*: the prompts to label, which is a labelled
set with the answers taken out. A record carries `id`, `prompt`, `position`,
`source` and `self_labelled`, under the same rules as above, and nothing else —
except that a record we labelled ourselves earlier carries `difficulty` and
`deliverable` too (both or neither). `frozen` is not a sample field; the tool
writes it.

A record that arrives with both labels is copied into the output unasked, so
earlier self-labelled work is kept and flagged rather than re-judged.

`build_sample.py` draws a sample from the collected prompt file:

```sh
python3 build_sample.py --prompts prompts.clean.jsonl --out sample.jsonl \
  [--count 100] [--seed 0] [--source collected-2026-12] [--router-cases FILE]
```

It drops prompts that cannot be labelled on their own: anything over 4,000
characters (well past the 1,000 the router sends whole, so the runner can
measure what cutting a long prompt to its first 600 and last 400 costs), a shell escape or slash command, a message that is
mostly a redaction placeholder, a whole-message continuation ("okay continue",
"do it for me") and anything under 12 characters for a `first` prompt or 60 for
a `later` one. The `first` floor is low on purpose: some of the hardest tasks are
the shortest ("fix the race in the token cache"), and the stop-list catches the
noise. A `later` message is read without the conversation before it, so it needs
its own context; labelling a bare "please continue now" produces noise. Each drop
is reported under one reason.

It then spreads the draw: projects take turns in proportion to the *square root*
of how many prompts they contributed, no project holds more than 30% of the
drawn prompts (`first` and `later` counted together), and within a project the
rarest kind of work goes first. Square root rather than proportional because the
largest project is two fifths of the collection and would otherwise crowd the
rest out; not equal because a project with a dozen prompts should not be as loud
as one with six hundred. The kind of work is a keyword guess used only to spread
the draw — it is never written out and never influences a label. `first` prompts
are 60% of the sample, because the router only classifies first prompts today.

The same collection and `--seed` give one fixed draw order, and `--count N`
takes its first N, so every sample is a prefix of one order and the rules hold
for any realistic count. The 30% cap has two edges: below four prompts one
prompt is already over 30%, and when every project with prompts left is at the
cap (too few projects, or the small ones used up) the cap gives way rather than
stop the draw short. A record's
`id` is its project and the first 12 hex digits of the sha256 of its
whitespace-normalised text (`nix-config-3f2a…`), never its position. Growing the
set is therefore safe: rebuild with a larger `--count` and the same `--seed`, and
the new sample keeps every old record with the same id, in the same relative
order. The labelling tool accepts a labels file whose ids are a subset of the
sample, so labelling resumes where it stopped. Changing the collection itself
changes the draw.

## Labelling tool

```sh
python3 label_prompts.py --sample SAMPLE.jsonl --out LABELS.jsonl
python3 label_prompts.py --out LABELS.jsonl --status --sample SAMPLE.jsonl
python3 label_prompts.py --out LABELS.jsonl --validate
python3 label_prompts.py --out LABELS.jsonl --freeze
```

One prompt at a time, with the router's two questions in the router's own words
and `labelling-rubric.md` beside them. It shows no classifier's answer, no model
name and no effort level: a label taken after seeing a guess cannot score that
guess. The module holds no classifier and makes no network call; it imports this
runner only for the schema, so what it writes is what the runner reads.

Answers are appended and fsynced one record at a time, so `q` (or a kill) loses
nothing. Rerunning the same command resumes: saved labels are never re-asked,
and a kill can leave only two things at the end of the file, both repaired
without touching the labels before them: a final line cut short (not valid JSON,
no newline) is dropped, and a final record that is whole but lost its newline
(a kill between the record and its newline) is kept and the newline added. Those
are the only repairs the tool makes. Any other unusable line — damage in the
middle of the file, a finished line that is not valid JSON, a field set that no
longer matches the runner's, a duplicate id, with or without a trailing newline
— stops the tool with the file and line number, exit
code 2, and the file left byte for byte as it was. Fix that line by hand.

One session at a time: a labelling run or `--freeze` holds an exclusive lock on
`LABELS.jsonl.lock` beside the output, and a second session exits with "already
open in another session". The lock file stays behind after a session ends, on
purpose: deleting it could let two sessions lock different files, and an empty
leftover is harmless. `--status` takes no lock and never writes; it reports a
partial last line or a final record missing its newline without repairing
either, and exits 0. Label files are created mode 0600.

`s` skips a prompt that makes no sense without its conversation; `b` takes back
the last label you gave in this run. With nothing to take back, `b` says so and
asks the same question again, keeping any answer already given. Self-labelled
records are carried before the first prompt and cannot be taken back.

`--freeze` marks every saved record `frozen` once the set is final, rewriting the
file atomically (temporary file, fsync, rename, directory fsync). It refuses a
file that needs any repair. Freeze it before measuring anything against it, and
never tune question wording against it.

## Question file (JSON)

The runner asks each question once per record, in the listed option order, and
once more with the options shuffled.

```json
{"questions": [
  {"id": "difficulty", "field": "difficulty", "ordinal": true,
   "instructions": "...",
   "options": [{"value": "routine", "description": "..."}, {"value": "ordinary", "description": "..."}, {"value": "hard", "description": "..."}]},
  {"id": "deliverable", "field": "deliverable", "ordinal": false,
   "instructions": "...",
   "options": [{"value": false, "description": "..."}, {"value": false, "description": "..."}, {"value": true, "description": "..."}]}
]}
```

- `field` names a label field. Each option `value` must be a string (for string
  fields) or a boolean (for `deliverable`); the label must equal one of them.
- Options are asked in file order, and may share a value on a nominal question:
  the router's deliverable question has two `false` options, and a classifier is
  right if it picks either.
- `ordinal: true` means options run weakest to strongest and values are distinct;
  this enables within-one accuracy and the under-routing penalty.
- Options: 2 to 8 and descriptions up to 300 characters, the router's bounds.
  A prompt over 1000 characters is sent as its first 600, `\n…\n` and its
  last 400, as the router does (`maxStateHead`, `maxStateTail` and
  `stateSeparator` in `config.ts`; tests fail if the two cuts drift). What that
  cut costs in accuracy is what this set is for (MIT-177, MIT-178).

`router-questions.json` is the router's two questions, copied from `Classifier.ts`
(`difficultyQuestion` and `deliverableQuestion`). The wording was measured by the
router's authors. A test pins the file to a copy of that wording, so a change to
the file needs a change to the test too; it does not read `Classifier.ts`. Difficulty bands
map to the router's effort levels as routine → low, ordinary → medium, hard → high.

## Report

- **exact**: share of records whose answer equals the label. Errors count as wrong.
- **within one** (ordinal only): share within one level of the label.
- **penalty (mean)** (ordinal only): per record, sending a task to a weaker level costs
  2 times the gap, a stronger level costs the gap, and an error costs as if sent to
  the weakest level. Lower is better.
- **under-routed** (ordinal only): share answered below the label, errors included.
  **hardest under-routed** counts hard records sent to a weaker level.
- **by position**: exact (and within one) for `first` and `later` records.
- **stability**: share of records whose answer is the same after the options are
  reordered. Below 0.9 is reported `UNSTABLE`.
- **calibration**: when the reply carries `confidence`, records are grouped into
  five confidence bins with mean confidence and accuracy, and an expected error.
  Otherwise `n/a`.
- **speed**: wall-clock median and p95 of the two-question decision, in
  milliseconds. Speed is the only field that varies between runs.

The same input, classifier and `--seed` give the same report, except speed.

## Tests

```sh
python3 -m unittest discover -s modules/home/common/decision-model-server -v
```

The fixture's correct report is hard-coded in `test_benchmark_runner.py`. Tests
also cover a position-only fake flagged `UNSTABLE`, a perfect oracle, bad input
rejection and the D3 request and reply shape against a local stub.

`test_label_prompts.py` drives the labelling tool with scripted keystrokes and
covers resuming after a quit, resuming after a line left half-written or a
final newline lost, refusing
every other kind of damage without changing the file, a read-only `--status`,
`--freeze` refusing a file that needs repair, the one-session lock, undo and
skip, the carried self-labelled record, output the runner accepts, the questions
matching `router-questions.json` word for word, and that nothing a classifier
would say ever reaches the screen. It also covers the sampler's filter, its
spread and shared project cap, stable ids, a grown sample being a superset that
labelling resumes against, and its determinism. Every fixture in it is synthetic:
real prompts and labels live under `~/.local/share/model-router/`, never here.
