import { Context, Deferred, Effect, Exit, Layer, Option } from "effect"
import { routerConfig } from "../config"
import type { ProviderID } from "../domain"
import type { RouteDecision } from "./RouteDecision"

// A decision is pinned under the alias it was made for; another alias on the same session needs its own.
export type Pin = Readonly<{ alias: ProviderID; decision: RouteDecision }>

export interface Interface {
  readonly get: (sessionID: string) => Effect.Effect<Option.Option<Pin>>
  // Reuses the session's pin for this alias. Concurrent callers share one in-flight computation. A failed or
  // interrupted computation is not cached: its waiters retry with their own computation.
  readonly getOrCompute: <E, R>(
    sessionID: string,
    alias: ProviderID,
    compute: Effect.Effect<RouteDecision, E, R>,
  ) => Effect.Effect<RouteDecision, E, R>
  readonly set: (sessionID: string, pin: Pin) => Effect.Effect<void>
  // Drops every settled pin that matches.
  readonly drop: (predicate: (pin: Pin) => boolean) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("model-router/SessionPins") {}

type Pending = {
  readonly _tag: "Pending"
  readonly alias: ProviderID
  readonly deferred: Deferred.Deferred<Option.Option<RouteDecision>>
}
type Entry = { readonly _tag: "Settled"; readonly pin: Pin } | Pending

// Least recently used sessions are evicted first; Map iteration order is insertion order.
export const make = (capacity: number = routerConfig.maxPinnedSessions): Interface => {
  const entries = new Map<string, Entry>()

  const touch = (sessionID: string) => {
    const entry = entries.get(sessionID)
    if (entry) {
      entries.delete(sessionID)
      entries.set(sessionID, entry)
    }
    return entry
  }

  const put = (sessionID: string, entry: Entry) => {
    entries.delete(sessionID)
    entries.set(sessionID, entry)
    if (entries.size > capacity) entries.delete(entries.keys().next().value!)
  }

  // A `set`, `drop` or eviction during the computation wins over its result.
  const settle = (sessionID: string, pending: Pending, exit: Exit.Exit<RouteDecision, unknown>) =>
    Effect.suspend(() => {
      const owned = entries.get(sessionID) === pending
      if (Exit.isSuccess(exit)) {
        if (owned) entries.set(sessionID, { _tag: "Settled", pin: { alias: pending.alias, decision: exit.value } })
        return Deferred.succeed(pending.deferred, Option.some(exit.value))
      }
      if (owned) entries.delete(sessionID)
      return Deferred.succeed(pending.deferred, Option.none())
    })

  const get = (sessionID: string) =>
    Effect.sync(() => {
      const entry = touch(sessionID)
      return entry?._tag === "Settled" ? Option.some(entry.pin) : Option.none()
    })

  const getOrCompute = <E, R>(
    sessionID: string,
    alias: ProviderID,
    compute: Effect.Effect<RouteDecision, E, R>,
  ): Effect.Effect<RouteDecision, E, R> =>
    Effect.uninterruptibleMask((restore) => {
      const existing = touch(sessionID)
      if (existing?._tag === "Settled" && existing.pin.alias === alias) return Effect.succeed(existing.pin.decision)
      // Another alias's computation settles first; its pin is then replaced by this alias's own.
      if (existing?._tag === "Pending") {
        return restore(Deferred.await(existing.deferred).pipe(
          Effect.flatMap((shared) =>
            Option.isSome(shared) && existing.alias === alias ? Effect.succeed(shared.value) : getOrCompute(sessionID, alias, compute)),
        ))
      }
      const pending: Pending = { _tag: "Pending", alias, deferred: Deferred.makeUnsafe<Option.Option<RouteDecision>>() }
      put(sessionID, pending)
      return restore(compute).pipe(Effect.onExit((exit) => settle(sessionID, pending, exit)))
    })

  const set = (sessionID: string, pin: Pin) =>
    Effect.sync(() => put(sessionID, { _tag: "Settled", pin }))

  const drop = (predicate: (pin: Pin) => boolean) =>
    Effect.sync(() => {
      for (const [sessionID, entry] of entries) {
        if (entry._tag === "Settled" && predicate(entry.pin)) entries.delete(sessionID)
      }
    })

  return Service.of({ get, getOrCompute, set, drop })
}

export const layer = (capacity: number = routerConfig.maxPinnedSessions) => Layer.sync(Service, () => make(capacity))
