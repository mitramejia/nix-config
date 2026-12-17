# Labelled set and benchmark runner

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
- Options: 2 to 8, descriptions up to 300 characters, prompts up to 4000
  characters, the same bounds the router uses.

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
