import { expect, test } from "bun:test"
import { Deferred, Duration, Effect, Fiber, Option } from "effect"
import type { ProviderID } from "../domain"
import { RouteDecision } from "./RouteDecision"
import * as SessionPins from "./SessionPins"

const routed = (id: string) => RouteDecision.Routed({ ref: { providerID: "claude-agent", id } })
// A second alias that no configured provider has yet; pins treat aliases as opaque keys.
const otherAlias = "open-models" as ProviderID
const pin = (id: string, alias: ProviderID = "claude-agent"): SessionPins.Pin => ({ alias, decision: routed(id) })

const counted = <A, E>(effect: Effect.Effect<A, E>) => {
  const calls = { count: 0 }
  return { calls, effect: Effect.suspend(() => { calls.count++; return effect }) }
}

test("concurrent first prompts share one in-flight decision", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(8)
    const gate = yield* Deferred.make<void>()
    const { calls, effect } = counted(Deferred.await(gate).pipe(Effect.as(routed("haiku"))))
    const first = yield* Effect.forkChild(pins.getOrCompute("s", "claude-agent", effect))
    const second = yield* Effect.forkChild(pins.getOrCompute("s", "claude-agent", effect))
    yield* Effect.yieldNow
    expect(Option.isNone(yield* pins.get("s"))).toBe(true)
    yield* Deferred.succeed(gate, undefined)
    expect(yield* Fiber.join(first)).toEqual(routed("haiku"))
    expect(yield* Fiber.join(second)).toEqual(routed("haiku"))
    expect(calls.count).toBe(1)
    expect(yield* pins.get("s")).toEqual(Option.some(pin("haiku")))
  })))

test("a pin is reused only for the alias it was decided under", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(8)
    yield* pins.getOrCompute("s", "claude-agent", Effect.succeed(routed("haiku")))
    const other = counted(Effect.succeed(RouteDecision.Skipped({ reason: "UserHistory" })))
    expect(yield* pins.getOrCompute("s", otherAlias, other.effect)).toEqual(RouteDecision.Skipped({ reason: "UserHistory" }))
    expect(other.calls.count).toBe(1)
    expect(yield* pins.get("s")).toEqual(Option.some({ alias: otherAlias, decision: RouteDecision.Skipped({ reason: "UserHistory" }) }))
  })))

test("a waiter for another alias computes its own decision after the shared one settles", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(8)
    const gate = yield* Deferred.make<void>()
    const first = yield* Effect.forkChild(pins.getOrCompute("s", "claude-agent", Deferred.await(gate).pipe(Effect.as(routed("haiku")))))
    yield* Effect.yieldNow
    const second = yield* Effect.forkChild(pins.getOrCompute("s", "claude-agent", Effect.succeed(routed("haiku"))))
    yield* Effect.yieldNow
    yield* Deferred.succeed(gate, undefined)
    expect(yield* Fiber.join(first)).toEqual(routed("haiku"))
    expect(yield* Fiber.join(second)).toEqual(routed("haiku"))
    expect(yield* pins.get("s")).toEqual(Option.some(pin("haiku")))
  })))

test("a failed decision is not cached", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(8)
    expect(yield* Effect.flip(pins.getOrCompute("s", "claude-agent", Effect.fail("host unavailable")))).toBe("host unavailable")
    expect(Option.isNone(yield* pins.get("s"))).toBe(true)
    expect(yield* pins.getOrCompute("s", "claude-agent", Effect.succeed(routed("opus")))).toEqual(routed("opus"))
  })))

test("waiters on a failed decision retry with their own computation", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(8)
    const gate = yield* Deferred.make<void>()
    const owner = yield* Effect.forkChild(pins.getOrCompute("s", "claude-agent", Deferred.await(gate).pipe(Effect.andThen(Effect.fail("boom")))))
    yield* Effect.yieldNow
    const retry = counted(Effect.succeed(routed("sonnet")))
    const waiter = yield* Effect.forkChild(pins.getOrCompute("s", "claude-agent", retry.effect))
    yield* Effect.yieldNow
    expect(retry.calls.count).toBe(0)
    yield* Deferred.succeed(gate, undefined)
    expect(yield* Effect.flip(Fiber.join(owner))).toBe("boom")
    expect(yield* Fiber.join(waiter)).toEqual(routed("sonnet"))
    expect(retry.calls.count).toBe(1)
  })))

test("a waiter's own retry computation stays interruptible", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(8)
    const gate = yield* Deferred.make<void>()
    const owner = yield* Effect.forkChild(pins.getOrCompute("s", "claude-agent", Deferred.await(gate).pipe(Effect.andThen(Effect.fail("boom")))))
    yield* Effect.yieldNow
    const started = yield* Deferred.make<void>()
    const waiter = yield* Effect.forkChild(pins.getOrCompute("s", "claude-agent", Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never))))
    yield* Effect.yieldNow
    yield* Deferred.succeed(gate, undefined)
    yield* Effect.flip(Fiber.join(owner))
    yield* Deferred.await(started)
    const interrupted = yield* Fiber.interrupt(waiter).pipe(Effect.timeoutOption(Duration.seconds(1)))
    expect(Option.isSome(interrupted)).toBe(true)
    expect(Option.isNone(yield* pins.get("s"))).toBe(true)
  })))

test("skipped decisions are cached", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(8)
    const { calls, effect } = counted(Effect.succeed(RouteDecision.Skipped({ reason: "UserHistory" })))
    yield* pins.getOrCompute("s", "claude-agent", effect)
    yield* pins.getOrCompute("s", "claude-agent", effect)
    expect(calls.count).toBe(1)
  })))

test("the least recently used session is evicted first", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(2)
    yield* pins.set("a", pin("a"))
    yield* pins.set("b", pin("b"))
    yield* pins.get("a")
    yield* pins.set("c", pin("c"))
    expect(Option.isSome(yield* pins.get("a"))).toBe(true)
    expect(Option.isNone(yield* pins.get("b"))).toBe(true)
  })))

test("a pin set during a computation wins over its result", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(8)
    const gate = yield* Deferred.make<void>()
    const fiber = yield* Effect.forkChild(pins.getOrCompute("s", "claude-agent", Deferred.await(gate).pipe(Effect.as(routed("classified")))))
    yield* Effect.yieldNow
    yield* pins.set("s", pin("manual"))
    yield* Deferred.succeed(gate, undefined)
    expect(yield* Fiber.join(fiber)).toEqual(routed("classified"))
    expect(yield* pins.get("s")).toEqual(Option.some(pin("manual")))
  })))

test("drop removes only the matching settled pins", () =>
  Effect.runPromise(Effect.gen(function* () {
    const pins = SessionPins.make(8)
    yield* pins.set("kept", pin("haiku"))
    yield* pins.set("dropped", pin("opus"))
    yield* pins.drop(({ decision }) => decision._tag === "Routed" && decision.ref.id === "opus")
    expect(yield* pins.get("kept")).toEqual(Option.some(pin("haiku")))
    expect(Option.isNone(yield* pins.get("dropped"))).toBe(true)
  })))
