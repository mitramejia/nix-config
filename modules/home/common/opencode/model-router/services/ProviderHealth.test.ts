import { expect, test } from "bun:test"
import { Effect } from "effect"
import { TestClock } from "effect/testing"
import { defaultPolicy, type ProviderID, type RoutingPolicy } from "../domain"
import * as ProviderHealth from "./ProviderHealth"

const policy: RoutingPolicy = { ...defaultPolicy, failover: { ...defaultPolicy.failover, authCooldownMs: 1000, unavailableCooldownMs: 100 } }

const isHealthy = (health: ProviderHealth.Interface, provider: ProviderID) =>
  Effect.map(health.snapshot, (snapshot) => snapshot[provider]._tag === "Healthy")

const run = <A>(body: (health: ProviderHealth.Interface) => Effect.Effect<A>) =>
  Effect.runPromise(ProviderHealth.Service.use(body).pipe(
    Effect.provide(ProviderHealth.layer(policy)),
    Effect.provide(TestClock.layer()),
  ))

test("an expired credential takes the provider down for the auth cooldown", () =>
  run((health) => Effect.gen(function* () {
    yield* health.report("claude-agent", "AuthExpired", "token has expired")
    expect(yield* isHealthy(health, "claude-agent")).toBe(false)
    expect((yield* health.snapshot)["claude-agent"])
      .toEqual(ProviderHealth.Health.Down({ kind: "AuthExpired", until: 1000, reason: "token has expired" }))
    yield* TestClock.adjust(999)
    expect(yield* isHealthy(health, "claude-agent")).toBe(false)
    yield* TestClock.adjust(1)
    expect(yield* isHealthy(health, "claude-agent")).toBe(true)
    expect((yield* health.snapshot)["claude-agent"]._tag).toBe("Healthy")
  })))

test("unavailability uses the shorter window; other failures are not provider-level", () =>
  run((health) => Effect.gen(function* () {
    yield* health.report("claude-agent", "RateLimited", "429")
    yield* health.report("claude-agent", "Other", "bad request")
    expect(yield* isHealthy(health, "claude-agent")).toBe(true)
    yield* health.report("claude-agent", "Unavailable", "502")
    expect(yield* isHealthy(health, "claude-agent")).toBe(false)
    yield* TestClock.adjust(100)
    expect(yield* isHealthy(health, "claude-agent")).toBe(true)
  })))

test("recover marks the provider healthy before its cooldown ends", () =>
  run((health) => Effect.gen(function* () {
    yield* health.report("claude-agent", "AuthExpired", "expired")
    yield* health.recover("claude-agent")
    expect(yield* isHealthy(health, "claude-agent")).toBe(true)
  })))
