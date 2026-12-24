import { Array as Arr, Clock, Context, Effect, Layer, Option } from "effect"
import { routerConfig } from "../config"
import { decision, familyCandidate, providerCatalogs, type Candidate, type ProviderID } from "../domain"
import { ClassifierTimeout, type ClassifierError } from "./ClassifierError"
import * as D3 from "./D3"

// What the classifier reported for one question it was asked, named by `question`: the zero-based `index`
// of the option it answered, the share it gave each option, in the order the options were asked, its
// confidence, and `ms`, how long the question took end to end. Kept so the decision log can record what the
// classifier saw; routing follows the top answer alone, and nothing here changes the chosen model. A share
// or confidence the classifier did not report is absent, not undefined.
export type Reading = Readonly<{
  question: string
  index: number
  percentages?: readonly number[]
  confidence?: number
  ms?: number
}>

// `readings` holds one entry per question asked, in order, and is absent when no question was asked at all.
export type Choice = Readonly<{ model: string; effort?: string; readings?: readonly Reading[] }>

export type Options = Readonly<{ port: number; budgetMs: number }>

export interface Interface {
  // Reads the task, then maps what it learns to one of the provider's candidates, within one budget.
  readonly choose: (
    provider: ProviderID,
    state: string,
    candidates: Arr.NonEmptyReadonlyArray<Candidate>,
    explicitEffort?: string,
  ) => Effect.Effect<Choice, ClassifierError>
}

export class Service extends Context.Service<Service, Interface>()("model-router/Classifier") {}

type Labelled<T> = Readonly<{ value: T; description: string }>

type Question<T> = Readonly<{ id: string; instructions: string; options: Arr.NonEmptyReadonlyArray<Labelled<T>> }>

// Both questions ask about the task, not about the models. Asking which model to use scored 3/10 agreement
// on a 10-case set and collapsed onto one answer, because the options the router can describe carry no
// capability information; these two reach 9-10/10 on the same cases. The wording is what was measured, so
// reword it only together with a new measurement.
const difficultyQuestion: Question<Readonly<{ band: number; effort: string }>> = {
  id: "difficulty",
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
  id: "deliverable",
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

  // The answer this question decides, and what the classifier reported while deciding it, including how
  // long the question took. The clock is read around the request, so `ms` covers the whole round trip.
  const pick = <T>(
    state: string,
    { id, instructions, options }: Question<T>,
    deadline: number,
  ): Effect.Effect<Readonly<{ value: T; reading: Reading }>, ClassifierError> =>
    Effect.gen(function* () {
      const started = yield* Clock.currentTimeMillis
      const { index, percentages, confidence } =
        yield* askBefore(deadline, state, instructions, options.map((option) => option.description))
      return {
        value: options[index].value,
        reading: {
          question: id,
          index,
          ...(percentages !== undefined && { percentages }),
          ...(confidence !== undefined && { confidence }),
          ms: (yield* Clock.currentTimeMillis) - started,
        },
      }
    })

  const choose = Effect.fn("Classifier.choose")(function* (
    provider: ProviderID,
    state: string,
    candidates: Arr.NonEmptyReadonlyArray<Candidate>,
    explicitEffort?: string,
  ): Effect.fn.Return<Choice, ClassifierError> {
    const deadline = (yield* Clock.currentTimeMillis) + budgetMs
    const catalog = providerCatalogs[provider]
    const choice = (model: Candidate, effort?: string, readings?: readonly Reading[]): Choice =>
      ({ ...(decision(model, effort, explicitEffort) ?? { model: model.id }), ...(readings && { readings }) })
    // With one candidate and a settled effort there is nothing a question could change.
    if (candidates.length === 1 && (explicitEffort !== undefined || candidates[0].efforts.length === 0)) return choice(candidates[0])
    const difficulty = yield* pick(state, difficultyQuestion, deadline)
    const { band, effort } = difficulty.value
    const ranked = familyCandidate(candidates, catalog.difficultyFamilies[band], provider) ?? candidates[0]
    const prose = catalog.proseFamily === undefined ? undefined : familyCandidate(candidates, catalog.proseFamily, provider)
    if (prose === undefined || prose === ranked) return choice(ranked, effort, [difficulty.reading])
    // A failed deliverable question keeps the difficulty band's model, and reports no reading for it.
    const override = yield* pick(state, deliverableQuestion, deadline).pipe(
      Effect.tapError((error) => Effect.logWarning("deliverable classification failed").pipe(
        Effect.annotateLogs({ model: ranked.id, error: error._tag }),
      )),
      Effect.option,
    )
    const deliverable = Option.getOrElse(override, () => undefined)
    return choice(
      deliverable?.value ? prose : ranked,
      effort,
      deliverable ? [difficulty.reading, deliverable.reading] : [difficulty.reading],
    )
  })

  return Service.of({ choose })
}

export const layer = (options: Options = { port: routerConfig.port, budgetMs: routerConfig.budgetMs }) =>
  Layer.succeed(Service, make(options))
