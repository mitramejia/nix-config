import { expect, test } from "bun:test"
import { Effect, Layer, Logger, Option } from "effect"
import { TestClock } from "effect/testing"
import type { CatalogModel } from "../domain"
import * as Classifier from "./Classifier"
import { ClassifierTimeout, type ClassifierError } from "./ClassifierError"
import * as ProviderHealth from "./ProviderHealth"
import { RouteDecision } from "./RouteDecision"
import * as Router from "./Router"

function make(providerID: string, id: string, efforts = ["high"]): CatalogModel {
  return {
    id, modelID: id, providerID, name: id, enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: efforts.map((effort) => ({ id: effort, settings: providerID === "claude-agent" ? { effort } : { reasoningEffort: effort } })),
  }
}

const models = [
  make("openai", "gpt-6-terra", ["low", "high"]),
  make("openai", "gpt-6-luna", ["low", "high"]),
  make("claude-agent", "opus", ["high", "max"]),
  make("claude-agent", "haiku", ["high"]),
]

type Choose = Classifier.Interface["choose"]

const run = <A>(
  choose: Choose,
  body: (router: Router.Interface, health: ProviderHealth.Interface) => Effect.Effect<A>,
  logs: unknown[] = [],
) =>
  Effect.runPromise(Effect.gen(function* () {
    return yield* body(yield* Router.Service, yield* ProviderHealth.Service)
  }).pipe(
    Effect.provide(Router.layer().pipe(Layer.provideMerge(Layer.mergeAll(
      Layer.succeed(Classifier.Service, Classifier.Service.of({ choose })),
      ProviderHealth.layer(),
    )))),
    Effect.provide(Layer.mergeAll(TestClock.layer(), Logger.layer([Logger.make(({ message }) => { logs.push(message) })]))),
  ))

const input = (overrides: Partial<Router.RouteInput> = {}): Router.RouteInput =>
  ({ sessionID: "s", alias: "openai", backing: { openai: "gpt-6-terra", "claude-agent": "haiku" }, text: "task", models, ...overrides })

const failing = (error: ClassifierError): Choose => () => Effect.fail(error)

test("a classified choice routes within the alias's provider with its effort", async () => {
  const offered: string[][] = []
  const decision = await run((_state, available) => {
    offered.push(available.map((candidate) => candidate.id))
    return Effect.succeed({ model: "gpt-6-luna", effort: "high" })
  }, (router) => router.route(input()))
  expect(offered).toEqual([["gpt-6-terra", "gpt-6-luna"]])
  expect(decision).toEqual(RouteDecision.Routed({ ref: { providerID: "openai", id: "gpt-6-luna", variant: "high" } }))
})

test("a classifier error falls back to the backing model, keeping a supported explicit effort", async () => {
  const timeout = new ClassifierTimeout({ budgetMs: 5000 })
  const decision = await run(failing(timeout), (router) => router.route(input({ explicitEffort: "high" })))
  expect(decision).toEqual(RouteDecision.Fallback({ ref: { providerID: "openai", id: "gpt-6-terra", variant: "high" }, cause: timeout }))
  const unsupported = await run(failing(timeout), (router) => router.route(input({ explicitEffort: "max" })))
  expect(unsupported).toMatchObject({ _tag: "Fallback", ref: { providerID: "openai", id: "gpt-6-terra" } })
  expect(await run(failing(timeout), (router) => router.route(input({ backing: { openai: "gpt-5-terra" } }))))
    .toEqual(RouteDecision.Skipped({ reason: "NoFallbackModel" }))
})

const unreachable: Choose = () => Effect.die("the classifier must not be asked")

test("a new session whose alias provider is down is diverted to the other provider's tier equivalent", async () => {
  const decision = await run(unreachable, (router, health) =>
    health.report("openai", "AuthExpired", "expired").pipe(Effect.andThen(router.route(input({ explicitEffort: "high" })))))
  expect(decision).toEqual(RouteDecision.Diverted({
    from: { providerID: "openai", id: "gpt-6-terra" },
    to: { providerID: "claude-agent", id: "opus", variant: "high" },
    kind: "AuthExpired",
  }))
})

test("with every provider down there is nowhere to divert, so the alias's backing model is pinned", async () => {
  const logs: unknown[] = []
  const decision = await run(unreachable, (router, health) => Effect.gen(function* () {
    yield* health.report("openai", "Unavailable", "502")
    yield* health.report("claude-agent", "AuthExpired", "expired")
    return yield* router.route(input())
  }), logs)
  expect(decision).toMatchObject({ _tag: "Fallback", ref: { providerID: "openai", id: "gpt-6-terra" }, cause: { _tag: "NoCandidates" } })
  expect(logs).toContainEqual(["alias provider down, no healthy alternative; using the alias's backing model"])
  expect(logs).not.toContainEqual(["classification failed; using the alias's backing model"])
})

test("a classifier failure is logged as such", async () => {
  const logs: unknown[] = []
  await run(failing(new ClassifierTimeout({ budgetMs: 1 })), (router) => router.route(input()), logs)
  expect(logs).toContainEqual(["classification failed; using the alias's backing model"])
})

test("an expired credential fails over to the equivalent family and marks the provider down", async () => {
  const result = await run(failing(new ClassifierTimeout({ budgetMs: 1 })), (router, health) => Effect.gen(function* () {
    const failover = yield* router.failover({
      sessionID: "s", attempt: 1, models, backing: { "claude-agent": "haiku" },
      failing: { providerID: "openai", id: "gpt-6-terra", variant: "high" },
      error: { type: "provider.auth", status: 401, message: "token has expired" },
    })
    return { failover, openai: (yield* health.snapshot).openai._tag === "Healthy" }
  }))
  expect(result.openai).toBe(false)
  expect(result.failover).toEqual(Option.some(RouteDecision.FailedOver({
    from: { providerID: "openai", id: "gpt-6-terra", variant: "high" },
    to: { providerID: "claude-agent", id: "opus", variant: "high" },
    kind: "AuthExpired",
  })))
})

test("unavailability fails over only after three failed requests; other failures never do", async () => {
  const attempt = (n: number, error: Router.FailoverInput["error"]) => (router: Router.Interface) =>
    router.failover({ sessionID: "s", attempt: n, models, backing: {}, failing: { providerID: "claude-agent", id: "haiku" }, error })
  const unavailable = { type: "provider.internal", status: 502 }
  expect(await run(failing(new ClassifierTimeout({ budgetMs: 1 })), attempt(1, unavailable))).toEqual(Option.none())
  // OpenCode's retry attempt n follows n - 1 failed requests.
  expect(await run(failing(new ClassifierTimeout({ budgetMs: 1 })), attempt(3, unavailable))).toEqual(Option.none())
  expect(await run(failing(new ClassifierTimeout({ budgetMs: 1 })), attempt(4, unavailable)))
    .toMatchObject(Option.some({ _tag: "FailedOver", to: { providerID: "openai", id: "gpt-6-luna" }, kind: "Unavailable" }))
  expect(await run(failing(new ClassifierTimeout({ budgetMs: 1 })), attempt(9, { type: "provider.rate-limit", status: 429 }))).toEqual(Option.none())
})

test("no failover target when every other provider is down", async () => {
  const result = await run(failing(new ClassifierTimeout({ budgetMs: 1 })), (router, health) =>
    health.report("claude-agent", "AuthExpired", "expired").pipe(Effect.andThen(router.failover({
      sessionID: "s", attempt: 1, models, backing: {}, failing: { providerID: "openai", id: "gpt-6-terra" },
      error: { type: "provider.auth" },
    }))))
  expect(result).toEqual(Option.none())
})
