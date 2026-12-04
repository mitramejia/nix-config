import { Clock, Context, Data, Effect, Layer, Ref } from "effect"
import { defaultPolicy, providers, type FailureKind, type ProviderID, type RoutingPolicy } from "../domain"

export type Health = Data.TaggedEnum<{
  Healthy: {}
  Down: { readonly kind: FailureKind; readonly until: number; readonly reason: string }
}>

export const Health = Data.taggedEnum<Health>()

export type Snapshot = Readonly<Record<ProviderID, Health>>

export interface Interface {
  // Only AuthExpired and Unavailable take a provider down; other kinds are not provider-level.
  readonly report: (provider: ProviderID, kind: FailureKind, reason: string) => Effect.Effect<void>
  // Marks a provider healthy, e.g. after its login is fixed.
  readonly recover: (provider: ProviderID) => Effect.Effect<void>
  readonly snapshot: Effect.Effect<Snapshot>
}

export class Service extends Context.Service<Service, Interface>()("model-router/ProviderHealth") {}

const healthy = Health.Healthy()

const allHealthy = (): Record<ProviderID, Health> =>
  Object.fromEntries(providers.map((provider) => [provider, healthy])) as Record<ProviderID, Health>

const current = (health: Health, now: number): Health =>
  health._tag === "Down" && health.until <= now ? healthy : health

export const make = (policy: RoutingPolicy = defaultPolicy) =>
  Effect.gen(function* () {
    const state = yield* Ref.make(allHealthy())
    const cooldown: Partial<Record<FailureKind, number>> = {
      AuthExpired: policy.failover.authCooldownMs,
      Unavailable: policy.failover.unavailableCooldownMs,
    }

    const snapshot = Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const health = yield* Ref.get(state)
      return Object.fromEntries(providers.map((provider) => [provider, current(health[provider], now)])) as Snapshot
    })

    const report = Effect.fn("ProviderHealth.report")(function* (provider: ProviderID, kind: FailureKind, reason: string) {
      const duration = cooldown[kind]
      if (duration === undefined) return
      const until = (yield* Clock.currentTimeMillis) + duration
      yield* Ref.update(state, (health) => ({ ...health, [provider]: Health.Down({ kind, until, reason }) }))
      yield* Effect.logWarning("provider marked down").pipe(Effect.annotateLogs({ provider, kind, until }))
    })

    const recover = (provider: ProviderID) => Ref.update(state, (health) => ({ ...health, [provider]: healthy }))

    return Service.of({ report, recover, snapshot })
  })

export const layer = (policy: RoutingPolicy = defaultPolicy) => Layer.effect(Service, make(policy))
