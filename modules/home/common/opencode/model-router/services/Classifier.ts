import { Array as Arr, Clock, Context, Effect, Layer, Option } from "effect"
import { routerConfig } from "../config"
import { decision, type Candidate } from "../domain"
import { ClassifierTimeout, type ClassifierError } from "./ClassifierError"
import * as D3 from "./D3"

export type Choice = Readonly<{ model: string; effort?: string }>

export type Options = Readonly<{ port: number; budgetMs: number }>

export interface Interface {
  // Picks a model, then an effort it supports, within one budget.
  readonly choose: (
    state: string,
    candidates: Arr.NonEmptyReadonlyArray<Candidate>,
    explicitEffort?: string,
  ) => Effect.Effect<Choice, ClassifierError>
}

export class Service extends Context.Service<Service, Interface>()("model-router/Classifier") {}

type Labelled<T> = Readonly<{ value: T; description: string }>

const describeModel = (candidate: Candidate) =>
  `${candidate.name} (${candidate.id}); text and tool capable${candidate.cost
    ? `; base price per million tokens: input $${candidate.cost.input}, output $${candidate.cost.output}`
    : "; price unknown"}`

const effortTradeoffs: Readonly<Record<string, string>> = {
  none: "no extra reasoning; fastest for straightforward tasks",
  minimal: "minimal reasoning; very simple tasks",
  low: "low reasoning; simple tasks with limited complexity",
  medium: "moderate reasoning; tasks requiring several steps",
  high: "high reasoning; difficult tasks requiring careful analysis",
  xhigh: "extra high reasoning; highly complex tasks with substantial uncertainty",
  max: "maximum reasoning; exceptionally difficult tasks where extra time and cost are warranted",
}

const describeEffort = (effort: string) =>
  `${effort} reasoning effort: ${effortTradeoffs[effort] ?? "reasoning level with unknown tradeoffs"}`

export const make = ({ port, budgetMs }: Options): Interface => {
  const timeout = () => new ClassifierTimeout({ budgetMs })

  const askBefore = Effect.fnUntraced(function* (deadline: number, state: string, criteria: readonly string[]) {
    const remaining = deadline - (yield* Clock.currentTimeMillis)
    if (remaining <= 0) return yield* timeout()
    return yield* D3.ask(port, state, criteria).pipe(
      Effect.timeoutOrElse({ duration: remaining, orElse: () => Effect.fail(timeout()) }),
    )
  })

  // More than maxOptions choices are asked as groups first; each answer is checked against its own request.
  const pick = <T>(state: string, options: Arr.NonEmptyReadonlyArray<Labelled<T>>, deadline: number): Effect.Effect<T, ClassifierError> =>
    Effect.gen(function* () {
      if (options.length === 1) return options[0].value
      if (options.length <= routerConfig.maxOptions) {
        return options[yield* askBefore(deadline, state, options.map((option) => option.description))].value
      }
      const groups = Arr.chunksOf(options, Math.ceil(options.length / routerConfig.maxOptions))
      const index = yield* askBefore(deadline, state, groups.map((group) => group.map((option) => option.description).join("; ")))
      return yield* pick(state, groups[index], deadline)
    })

  const choose = Effect.fn("Classifier.choose")(function* (
    state: string,
    candidates: Arr.NonEmptyReadonlyArray<Candidate>,
    explicitEffort?: string,
  ): Effect.fn.Return<Choice, ClassifierError> {
    const deadline = (yield* Clock.currentTimeMillis) + budgetMs
    const model = yield* pick(state, Arr.map(candidates, (value) => ({ value, description: describeModel(value) })), deadline)
    const choice = (effort?: string): Choice => decision(model, effort, explicitEffort) ?? { model: model.id }
    if (explicitEffort || !Arr.isReadonlyArrayNonEmpty(model.efforts)) return choice()
    // A failed effort question keeps the chosen model on its default effort.
    const effort = yield* pick(state, Arr.map(model.efforts, (value) => ({ value, description: describeEffort(value) })), deadline).pipe(
      Effect.tapError((error) => Effect.logWarning("effort classification failed").pipe(
        Effect.annotateLogs({ model: model.id, error: error._tag }),
      )),
      Effect.option,
    )
    return choice(Option.getOrUndefined(effort))
  })

  return Service.of({ choose })
}

export const layer = (options: Options = { port: routerConfig.port, budgetMs: routerConfig.budgetMs }) =>
  Layer.succeed(Service, make(options))
