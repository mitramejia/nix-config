import { Array as Arr, Clock, Context, Effect, Layer, Option } from "effect"
import {
  candidates, classifyFailure, defaultPolicy, divertTarget, eligibleProviders, failoverTarget, noRestriction, providers, restrictChoice,
  shouldFailover, type Candidate, type CatalogModel, type ModelRef, type ProviderFailure, type ProviderID, type Restriction,
  type RoutingPolicy,
} from "../domain"
import * as Classifier from "./Classifier"
import { ClassifierInvalidAnswer } from "./ClassifierError"
import * as DecisionLog from "./DecisionLog"
import * as ProviderHealth from "./ProviderHealth"
import { NoCandidates, RouteDecision, type FailedOver, type FallbackCause } from "./RouteDecision"

// The real model each owned alias stands in for.
export type Backing = Readonly<Partial<Record<ProviderID, string>>>

export type RouteInput = Readonly<{
  sessionID: string
  alias: ProviderID
  backing: Backing
  text: string
  explicitEffort?: string
  models: readonly CatalogModel[]
}>

export type FailoverInput = Readonly<{
  sessionID: string
  failing: ModelRef
  error: ProviderFailure
  attempt: number
  models: readonly CatalogModel[]
  backing: Backing
}>

export interface Interface {
  readonly route: (input: RouteInput) => Effect.Effect<RouteDecision>
  readonly failover: (input: FailoverInput) => Effect.Effect<Option.Option<FailedOver>>
}

export class Service extends Context.Service<Service, Interface>()("model-router/Router") {}

type Entry = Readonly<{ providerID: ProviderID; candidate: Candidate }>

const withEffort = (ref: Omit<ModelRef, "variant">, variant: string | undefined): ModelRef =>
  variant ? { ...ref, variant } : ref

const catalog = (models: readonly CatalogModel[]) =>
  Object.fromEntries(providers.map((provider) => [provider, candidates(models, false, provider)]))

// The alias's exact backing model in its own provider, keeping an explicit effort only if it exists there and is not disabled.
const fallback = (input: RouteInput, cause: FallbackCause, restriction: Restriction): RouteDecision => {
  const { alias, backing, explicitEffort, models } = input
  const base = candidates(models, true, alias).find((candidate) => candidate.id === backing[alias])
  if (!base) return RouteDecision.Skipped({ reason: "NoFallbackModel" })
  const supported = explicitEffort !== undefined && !restriction.disabledEfforts.includes(explicitEffort) && models
    .find((model) => model.providerID === alias && model.id === base.id)
    ?.variants.some((variant) => variant.id === explicitEffort)
  return RouteDecision.Fallback({ ref: withEffort({ providerID: alias, id: base.id }, supported ? explicitEffort : undefined), cause })
}

const fallbackReason = (cause: FallbackCause, aliasHealthy: boolean) =>
  cause._tag !== "NoCandidates"
    ? "classification failed; using the alias's backing model"
    : aliasHealthy
      ? "no candidates; using the alias's backing model"
      : "alias provider down, no healthy alternative; using the alias's backing model"

export const make = (policy: RoutingPolicy = defaultPolicy, restriction: Restriction = noRestriction) =>
  Effect.gen(function* () {
    const classifier = yield* Classifier.Service
    const health = yield* ProviderHealth.Service
    const log = yield* DecisionLog.Service

    const healthView = Effect.map(health.snapshot, (snapshot) => ({
      snapshot,
      isHealthy: (provider: ProviderID) => snapshot[provider]._tag === "Healthy",
    }))

    // Family ID patterns are disjoint across providers, so a chosen ID names one entry. The alias's provider
    // reads the task's difficulty, which own-provider scope makes the only provider in the pool anyway. The
    // restriction applies to the answer only: the classifier was asked over the full pool.
    const classify = Effect.fnUntraced(function* (
      input: RouteInput,
      pool: Arr.NonEmptyReadonlyArray<Entry>,
      questions: DecisionLog.QuestionObservation[],
    ) {
      const choice = yield* classifier.choose(input.alias, input.text, Arr.map(pool, (entry) => entry.candidate), input.explicitEffort)
      // What the classifier reported goes to the decision log unread: no route branches on it.
      questions.push(...choice.readings ?? [])
      const chosen = pool.find((entry) => entry.candidate.id === choice.model)
      if (!chosen) return yield* new ClassifierInvalidAnswer({ message: `classifier chose unknown model ${choice.model}` })
      const restricted = restrictChoice(pool, chosen, choice.effort, restriction)
      if (!restricted.entry) return yield* Effect.fail(new NoCandidates({ alias: input.alias }))
      if (restricted.substituted) {
        yield* Effect.logInfo("disabled model replaced by the strongest allowed model below it").pipe(
          Effect.annotateLogs({ disabled: chosen.candidate.id, to: restricted.entry.candidate.id }),
        )
      }
      return RouteDecision.Routed({
        ref: withEffort({ providerID: restricted.entry.providerID, id: restricted.entry.candidate.id }, restricted.effort),
      })
    })

    const decide = Effect.fnUntraced(function* (input: RouteInput, questions: DecisionLog.QuestionObservation[]) {
        const { snapshot, isHealthy } = yield* healthView
        const { alias, backing, explicitEffort, models } = input
        const down = snapshot[alias]
        const to = divertTarget({ alias, explicitEffort, backing, policy, isHealthy, candidates: catalog(models) })
        if (to && down._tag === "Down") {
          yield* Effect.logWarning("alias provider is down; diverting").pipe(
            Effect.annotateLogs({ kind: down.kind, to: `${to.providerID}/${to.id}` }),
          )
          return RouteDecision.Diverted({ from: { providerID: alias, id: backing[alias]! }, to, kind: down.kind })
        }
        const pool = eligibleProviders(alias, policy, isHealthy).flatMap((providerID) =>
          candidates(models, false, providerID).map((candidate): Entry => ({ providerID, candidate })))
        const classified: Effect.Effect<RouteDecision, FallbackCause> = Arr.isReadonlyArrayNonEmpty(pool)
          ? classify(input, pool, questions)
          : Effect.fail(new NoCandidates({ alias }))
        const decision = yield* classified.pipe(
          Effect.catch((cause) =>
            Effect.logWarning(fallbackReason(cause, isHealthy(alias))).pipe(
              Effect.annotateLogs({ cause: cause._tag }),
              Effect.as(fallback(input, cause, restriction)),
            )),
        )
        yield* Effect.logInfo("route decided").pipe(Effect.annotateLogs({ outcome: decision._tag }))
        return decision
    })

    // The log is written after the decision is settled and before it is returned, so every session the
    // router decided for leaves exactly one line. Recording never fails, so it cannot change the route.
    const route = Effect.fn("Router.route")(
      function* (input: RouteInput) {
        const questions: DecisionLog.QuestionObservation[] = []
        const started = yield* Clock.currentTimeMillis
        const decision = yield* decide(input, questions)
        yield* log.record({
          sessionID: input.sessionID, text: input.text, questions, decision,
          ms: (yield* Clock.currentTimeMillis) - started,
        })
        return decision
      },
      (effect, input) => Effect.annotateLogs(effect, { sessionID: input.sessionID, alias: input.alias }),
    )

    const failover = Effect.fn("Router.failover")(
      function* (input: FailoverInput) {
        const { failing, error, attempt, models, backing } = input
        const kind = classifyFailure(error)
        if (!shouldFailover(kind, attempt, policy)) return Option.none<FailedOver>()
        yield* health.report(failing.providerID, kind, error.message ?? error.type ?? kind)
        const to = failoverTarget({
          failing, policy, backing,
          isHealthy: (yield* healthView).isHealthy,
          candidates: catalog(models),
        })
        if (!to) {
          yield* Effect.logWarning("no healthy failover target").pipe(Effect.annotateLogs({ kind }))
          return Option.none<FailedOver>()
        }
        yield* Effect.logInfo("failing over").pipe(Effect.annotateLogs({ kind, to: `${to.providerID}/${to.id}` }))
        return Option.some(RouteDecision.FailedOver({ from: failing, to, kind }))
      },
      (effect, input) => Effect.annotateLogs(effect, { sessionID: input.sessionID, provider: input.failing.providerID }),
    )

    return Service.of({ route, failover })
  })

export const layer = (policy: RoutingPolicy = defaultPolicy, restriction: Restriction = noRestriction) =>
  Layer.effect(Service, make(policy, restriction))
