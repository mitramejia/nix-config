import { Array as Arr, Clock, Context, Effect, Layer, Option } from "effect"
import { routerConfig } from "../config"
import { decision, familyCandidate, providerCatalogs, type Candidate, type ProviderID } from "../domain"
import { ClassifierTimeout, type ClassifierError } from "./ClassifierError"
import type { QuestionObservation } from "./DecisionLog"
import * as D3 from "./D3"

export type Choice = Readonly<{ model: string; effort?: string }>

export type Options = Readonly<{ port: number; budgetMs: number }>

export interface Interface {
  // Reads the task, then maps what it learns to one of the provider's candidates, within one budget.
  //
  // `questions` is appended to, one entry per question actually asked, for the decision log; the answer
  // itself does not change, so a caller that does not log leaves it out. Each entry carries only what the
  // decode reported: a decode that gains per-option percentages and an overall confidence adds them to
  // the object `timed` pushes below, and no reader changes, because a reader already treats them as
  // optional.
  readonly choose: (
    provider: ProviderID,
    state: string,
    candidates: Arr.NonEmptyReadonlyArray<Candidate>,
    explicitEffort?: string,
    questions?: QuestionObservation[],
  ) => Effect.Effect<Choice, ClassifierError>
}

export class Service extends Context.Service<Service, Interface>()("model-router/Classifier") {}

type Labelled<T> = Readonly<{ value: T; description: string }>

type Question<T> = Readonly<{ instructions: string; options: Arr.NonEmptyReadonlyArray<Labelled<T>> }>

// Both questions ask about the task, not about the models. Asking which model to use scored 3/10 agreement
// on a 10-case set and collapsed onto one answer, because the options the router can describe carry no
// capability information; these two reach 9-10/10 on the same cases. The wording is what was measured, so
// reword it only together with a new measurement.
const difficultyQuestion: Question<Readonly<{ band: number; effort: string }>> = {
  instructions: "How difficult is this task for an experienced software engineer?",
  options: [
    { value: { band: 0, effort: "low" }, description: "Routine: a lookup, a one-line edit, a commit message, or a short mechanical change" },
    { value: { band: 1, effort: "medium" }, description: "Ordinary: a normal feature, a fix with a clear cause, or reviewing a diff" },
    { value: { band: 2, effort: "high" }, description: "Hard: a subtle or intermittent bug, a broad migration, or open-ended design work" },
  ],
}

// Three options, not a code-or-prose pair: asked as a pair, lookups and commit messages answer "prose",
// because their output genuinely is, and that cost 3 of the 10 cases.
const deliverableQuestion: Question<boolean> = {
  instructions: "What will this task produce?",
  options: [
    { value: false, description: "A change to source code or configuration files" },
    { value: false, description: "A diagnosis, an explanation, or an answer to a question" },
    { value: true, description: "A document written for people to read, such as a README, guide or announcement" },
  ],
}

export const make = ({ port, budgetMs }: Options): Interface => {
  const timeout = () => new ClassifierTimeout({ budgetMs })

  const askBefore = Effect.fnUntraced(function* (deadline: number, state: string, instructions: string, criteria: readonly string[]) {
    const remaining = deadline - (yield* Clock.currentTimeMillis)
    if (remaining <= 0) return yield* timeout()
    return yield* D3.ask(port, state, instructions, criteria).pipe(
      Effect.timeoutOrElse({ duration: remaining, orElse: () => Effect.fail(timeout()) }),
    )
  })

  const pick = <T>(state: string, { instructions, options }: Question<T>, deadline: number): Effect.Effect<T, ClassifierError> =>
    Effect.map(
      askBefore(deadline, state, instructions, options.map((option) => option.description)),
      (index) => options[index].value,
    )

  // Times one question and records it. The observation starts with what this layer knows; a decode that
  // reports per-option percentages and a confidence adds them to the pushed object.
  const timed = <T>(question: string, asked: Effect.Effect<T, ClassifierError>, into?: QuestionObservation[]) =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis
      const answer = yield* asked
      into?.push({ question, ms: (yield* Clock.currentTimeMillis) - started })
      return answer
    })

  const choose = Effect.fn("Classifier.choose")(function* (
    provider: ProviderID,
    state: string,
    candidates: Arr.NonEmptyReadonlyArray<Candidate>,
    explicitEffort?: string,
    questions?: QuestionObservation[],
  ): Effect.fn.Return<Choice, ClassifierError> {
    const deadline = (yield* Clock.currentTimeMillis) + budgetMs
    const catalog = providerCatalogs[provider]
    const choice = (model: Candidate, effort?: string): Choice => decision(model, effort, explicitEffort) ?? { model: model.id }
    // With one candidate and a settled effort there is nothing a question could change.
    if (candidates.length === 1 && (explicitEffort !== undefined || candidates[0].efforts.length === 0)) return choice(candidates[0])
    const { band, effort } = yield* timed("difficulty", pick(state, difficultyQuestion, deadline), questions)
    const ranked = familyCandidate(candidates, catalog.difficultyFamilies[band], provider) ?? candidates[0]
    const prose = catalog.proseFamily === undefined ? undefined : familyCandidate(candidates, catalog.proseFamily, provider)
    if (prose === undefined || prose === ranked) return choice(ranked, effort)
    // A failed deliverable question keeps the difficulty band's model.
    const override = yield* timed("deliverable", pick(state, deliverableQuestion, deadline), questions).pipe(
      Effect.tapError((error) => Effect.logWarning("deliverable classification failed").pipe(
        Effect.annotateLogs({ model: ranked.id, error: error._tag }),
      )),
      Effect.option,
    )
    return choice(Option.getOrElse(override, () => false) ? prose : ranked, effort)
  })

  return Service.of({ choose })
}

export const layer = (options: Options = { port: routerConfig.port, budgetMs: routerConfig.budgetMs }) =>
  Layer.succeed(Service, make(options))
