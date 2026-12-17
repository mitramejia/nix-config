import { Array as Arr, Context, Effect, Layer, Option } from "effect"
import {
  candidates, classifyFailure, defaultPolicy, divertTarget, eligibleProviders, failoverTarget, providers, shouldFailover,
  type Candidate, type CatalogModel, type ModelRef, type ProviderFailure, type ProviderID, type RoutingPolicy,
} from "../domain"
import * as Classifier from "./Classifier"
import { ClassifierInvalidAnswer } from "./ClassifierError"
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

// The alias's exact backing model in its own provider, keeping an explicit effort only if it exists there.
const fallback = (input: RouteInput, cause: FallbackCause): RouteDecision => {
  const { alias, backing, explicitEffort, models } = input
  const base = candidates(models, true, alias).find((candidate) => candidate.id === backing[alias])
  if (!base) return RouteDecision.Skipped({ reason: "NoFallbackModel" })
  const supported = explicitEffort !== undefined && models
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

export const make = (policy: RoutingPolicy = defaultPolicy) =>
  Effect.gen(function* () {
    const classifier = yield* Classifier.Service
    const health = yield* ProviderHealth.Service

    const healthView = Effect.map(health.snapshot, (snapshot) => ({
      snapshot,
      isHealthy: (provider: ProviderID) => snapshot[provider]._tag === "Healthy",
    }))

    // Family ID patterns are disjoint across providers, so a chosen ID names one entry. The alias's provider
    // reads the task's difficulty, which own-provider scope makes the only provider in the pool anyway.
    const classify = Effect.fnUntraced(function* (input: RouteInput, pool: Arr.NonEmptyReadonlyArray<Entry>) {
      const choice = yield* classifier.choose(input.alias, input.text, Arr.map(pool, (entry) => entry.candidate), input.explicitEffort)
      const chosen = pool.find((entry) => entry.candidate.id === choice.model)
      if (!chosen) return yield* new ClassifierInvalidAnswer({ message: `classifier chose unknown model ${choice.model}` })
      return RouteDecision.Routed({ ref: withEffort({ providerID: chosen.providerID, id: chosen.candidate.id }, choice.effort) })
    })

    const route = Effect.fn("Router.route")(
      function* (input: RouteInput) {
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
          ? classify(input, pool)
          : Effect.fail(new NoCandidates({ alias }))
        const decision = yield* classified.pipe(
          Effect.catch((cause) =>
            Effect.logWarning(fallbackReason(cause, isHealthy(alias))).pipe(
              Effect.annotateLogs({ cause: cause._tag }),
              Effect.as(fallback(input, cause)),
            )),
        )
        yield* Effect.logInfo("route decided").pipe(Effect.annotateLogs({ outcome: decision._tag }))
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

export const layer = (policy: RoutingPolicy = defaultPolicy) => Layer.effect(Service, make(policy))
