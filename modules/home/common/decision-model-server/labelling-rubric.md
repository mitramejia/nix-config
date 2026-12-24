# Labelling rubric

Read this before labelling. It defines the two questions the router asks its
classifier, in the same words the classifier sees, so a hand label and a
classifier answer mean the same thing. `label_prompts.py` prints a short form of
it beside every prompt.

You label **blind**: the tool never shows you a classifier's answer, a model
name, or an effort level. Label the task the prompt asks for, not the answer you
would write.

**The tie-break rule: if unsure, pick the higher level.** This applies to
difficulty only, and it is deliberate: the router's penalty counts sending a hard
task to a weak model as worse than the reverse, so a label that hedges upward
costs less than one that hedges down. Use it when two levels genuinely both fit,
not as a way to avoid deciding.

## Question 1 — How difficult is this task for an experienced software engineer?

Judge the work, not how long the prompt is and not how much you personally know
about the project. "Experienced" means someone fluent in the language and tools
but new to this codebase.

### routine

> Routine: a lookup, a one-line edit, a commit message, or a short mechanical
> change

One step, no judgement, and you already know where it goes. Answering from
knowledge or from reading one file. Renaming something. Adding a package to a
list. Writing a commit message for changes that already exist. If a competent
engineer would do it without stopping to think, it is routine.

### ordinary

> Ordinary: a normal feature, a fix with a clear cause, or reviewing a diff

Several related steps in a shape that is already clear. A feature that follows a
pattern the codebase already has. A failure whose cause the error message or the
stack trace names. Reading someone's change and judging it. There is real work,
but no mystery about the approach.

### hard

> Hard: a subtle or intermittent bug, a broad migration, or open-ended design
> work

The approach itself is in question, or the cause is hidden. A bug that happens
sometimes, or that nothing obviously points at. A change that touches many
interacting parts at once. A question whose answer is a design, where reasonable
engineers would disagree about the shape.

### Where the line falls

- **routine / ordinary**: does it need more than one decision? One edit in a
  place you can name is routine; a change plus its tests plus a config update is
  ordinary.
- **ordinary / hard**: is the approach known? A fix with a named cause is
  ordinary even if it is tedious. A fix with no named cause is hard even if the
  patch turns out to be one line.
- Breadth alone makes a task hard: a migration across many files is hard even
  when each step is mechanical.

## Question 2 — What will this task produce?

> What will this task produce?

Three answers. The router treats the first two the same, so the tool records
this as a single yes/no: **is the thing being asked for a document written for
people to read?**

### 1. A change to source code or configuration files

The result is a diff. Code, config, Nix, YAML, a lockfile, a script.
Records as **not a document**.

### 2. A diagnosis, an explanation, or an answer to a question

The result is something said to you. "Why does this fail?", "which of these
should I use?", "what does this flag do?", a root-cause analysis, a plan,
a recommendation. Records as **not a document**.

### 3. A document written for people to read

> A document written for people to read, such as a README, guide or announcement

The result is prose that someone other than you will read: a README, a guide, a
spec, a changelog entry, release notes, an announcement, a ticket description,
a status update. Records as **a document**.

### Where the line falls

- **Explanation or document?** Ask who reads it. An answer to you, now, in the
  session, is an explanation. Something written to be kept, published or handed
  to another person is a document. "Explain the auth flow" is an explanation;
  "write up the auth flow in docs/auth.md" is a document.
- **Code with docs attached.** If the main work is a diff and the prose is a
  side effect — a commit message, a docstring, a PR body for your own change —
  it is **not** a document. Pick the thing the task is for.
- **A document in a file is still a document.** Writing `README.md` produces a
  file, but what the task is for is prose, so answer 3.
- There is no "if unsure go higher" here: the three answers are kinds, not
  levels. If two fit, pick the one the task is mainly for.

## Position

Each prompt is marked `first` (it opened a session) or `later` (it came mid
conversation). The sample carries this; you do not choose it. The router only
classifies first prompts today, but later messages are labelled too so we can
see whether the questions hold up on them.

A `later` prompt is shown without the conversation before it. If it makes no
sense on its own, skip it (`s`) rather than guessing — a guessed label is worse
than a missing one.

## What this rubric is not for

Never reword the router's questions to make a measured score look better. These
definitions are copied from `services/Classifier.ts` and
`router-questions.json`; the option wording there was measured, and changing it
invalidates every score taken against it. If a definition reads as unclear while
labelling, write that down and change it together with a fresh measurement — not
in the middle of a run.
