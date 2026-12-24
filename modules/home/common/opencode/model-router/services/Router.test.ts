import { expect, test } from "bun:test"
import { Effect, Layer, Logger, Option } from "effect"
import { TestClock } from "effect/testing"
import { noRestriction, type CatalogModel, type Restriction } from "../domain"
import * as Classifier from "./Classifier"
import { ClassifierInvalidAnswer, ClassifierTimeout, type ClassifierError } from "./ClassifierError"
import * as ProviderHealth from "./ProviderHealth"
import { RouteDecision } from "./RouteDecision"
import * as Router from "./Router"

function make(id: string, efforts = ["high"]): CatalogModel {
  return {
    id, modelID: id, providerID: "claude-agent", name: id, enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: efforts.map((effort) => ({ id: effort, settings: { effort } })),
  }
}

const models = [make("opus", ["high", "max"]), make("haiku", ["high"])]
// Tier order is strongest first: opus, sonnet, haiku.
const tiered = [make("opus", ["high", "max"]), make("sonnet", ["high"]), make("haiku", ["high"])]

type Choose = Classifier.Interface["choose"]

const run = <A>(
  choose: Choose,
  body: (router: Router.Interface, health: ProviderHealth.Interface) => Effect.Effect<A>,
  logs: unknown[] = [],
  restriction: Restriction = noRestriction,
) =>
  Effect.runPromise(Effect.gen(function* () {
    return yield* body(yield* Router.Service, yield* ProviderHealth.Service)
  }).pipe(
    Effect.provide(Router.layer(undefined, restriction).pipe(Layer.provideMerge(Layer.mergeAll(
      Layer.succeed(Classifier.Service, Classifier.Service.of({ choose })),
      ProviderHealth.layer(),
    )))),
    Effect.provide(Layer.mergeAll(TestClock.layer(), Logger.layer([Logger.make(({ message }) => { logs.push(message) })]))),
  ))

const input = (overrides: Partial<Router.RouteInput> = {}): Router.RouteInput =>
  ({ sessionID: "s", alias: "claude-agent", backing: { "claude-agent": "opus" }, text: "task", models, ...overrides })

const failing = (error: ClassifierError): Choose => () => Effect.fail(error)

test("a disabled model is not chosen: the strongest allowed model below it is routed, and the replacement is logged", async () => {
  const logs: unknown[] = []
  const decision = await run(() => Effect.succeed({ model: "opus", effort: "high" }), (router) =>
    router.route(input({ models: tiered })), logs, { disabledModels: ["opus"], disabledEfforts: [] })
  expect(decision).toEqual(RouteDecision.Routed({ ref: { providerID: "claude-agent", id: "sonnet", variant: "high" } }))
  expect(logs).toContainEqual(["disabled model replaced by the strongest allowed model below it"])
})

test("a disabled effort is not requested, and other efforts still are", async () => {
  const restriction = { disabledModels: [], disabledEfforts: ["max"] }
  const disabled = await run(() => Effect.succeed({ model: "opus", effort: "max" }), (router) =>
    router.route(input({ models: tiered })), [], restriction)
  expect(disabled).toEqual(RouteDecision.Routed({ ref: { providerID: "claude-agent", id: "opus" } }))
  const allowed = await run(() => Effect.succeed({ model: "opus", effort: "high" }), (router) =>
    router.route(input({ models: tiered })), [], restriction)
  expect(allowed).toEqual(RouteDecision.Routed({ ref: { providerID: "claude-agent", id: "opus", variant: "high" } }))
})

test("when nothing below a disabled model is allowed, the strongest allowed model is routed and the fallback is logged", async () => {
  const logs: unknown[] = []
  const decision = await run(() => Effect.succeed({ model: "haiku", effort: "high" }), (router) =>
    router.route(input({ models: tiered })), logs, { disabledModels: ["haiku"], disabledEfforts: [] })
  expect(decision).toEqual(RouteDecision.Routed({ ref: { providerID: "claude-agent", id: "opus", variant: "high" } }))
  expect(logs).toContainEqual(["disabled model replaced by the strongest allowed model below it"])
})

test("a classified choice routes within the alias's provider with its effort", async () => {
  const offered: string[][] = []
  const decision = await run((_provider, _state, available) => {
    offered.push(available.map((candidate) => candidate.id))
    return Effect.succeed({ model: "haiku", effort: "high" })
  }, (router) => router.route(input()))
  expect(offered).toEqual([["opus", "haiku"]])
  expect(decision).toEqual(RouteDecision.Routed({ ref: { providerID: "claude-agent", id: "haiku", variant: "high" } }))
})

test("a classifier error falls back to the backing model, keeping a supported explicit effort", async () => {
  const timeout = new ClassifierTimeout({ budgetMs: 5000 })
  const decision = await run(failing(timeout), (router) => router.route(input({ explicitEffort: "max" })))
  expect(decision).toEqual(RouteDecision.Fallback({ ref: { providerID: "claude-agent", id: "opus", variant: "max" }, cause: timeout }))
  const unsupported = await run(failing(timeout), (router) => router.route(input({ explicitEffort: "low" })))
  expect(unsupported).toMatchObject({ _tag: "Fallback", ref: { providerID: "claude-agent", id: "opus" } })
  expect(await run(failing(timeout), (router) => router.route(input({ backing: { "claude-agent": "claude-opus-3" } }))))
    .toEqual(RouteDecision.Skipped({ reason: "NoFallbackModel" }))
})

test("an answer from another classifier falls back to the model backing the alias, Sonnet when it does", async () => {
  // The classifier service is stubbed to fail with the invalid answer a renamed or swapped classifier earns;
  // this proves the router turns that error into a fallback onto the alias's backing model, Sonnet here.
  // That such a reply is rejected whatever percentages or confidence it carries is covered in
  // Classifier.test.ts, not here.
  const cause = new ClassifierInvalidAnswer({ message: "unexpected classifier vllm-sr/other" })
  const decision = await run(failing(cause), (router) =>
    router.route(input({ models: tiered, backing: { "claude-agent": "sonnet" } })))
  expect(decision).toEqual(RouteDecision.Fallback({ ref: { providerID: "claude-agent", id: "sonnet" }, cause }))
})

const unreachable: Choose = () => Effect.die("the classifier must not be asked")

test("a new session whose only provider is down has nowhere to divert, so the alias's backing model is pinned", async () => {
  const logs: unknown[] = []
  const decision = await run(unreachable, (router, health) =>
    health.report("claude-agent", "AuthExpired", "expired").pipe(Effect.andThen(router.route(input()))), logs)
  expect(decision).toMatchObject({ _tag: "Fallback", ref: { providerID: "claude-agent", id: "opus" }, cause: { _tag: "NoCandidates" } })
  expect(logs).toContainEqual(["alias provider down, no healthy alternative; using the alias's backing model"])
  expect(logs).not.toContainEqual(["classification failed; using the alias's backing model"])
})

test("a classifier failure is logged as such", async () => {
  const logs: unknown[] = []
  await run(failing(new ClassifierTimeout({ budgetMs: 1 })), (router) => router.route(input()), logs)
  expect(logs).toContainEqual(["classification failed; using the alias's backing model"])
})

const failover = (attempt: number, error: Router.FailoverInput["error"]) => (router: Router.Interface, health: ProviderHealth.Interface) =>
  Effect.gen(function* () {
    const result = yield* router.failover({
      sessionID: "s", attempt, models, backing: { "claude-agent": "opus" },
      failing: { providerID: "claude-agent", id: "haiku", variant: "high" }, error,
    })
    return { result, healthy: (yield* health.snapshot)["claude-agent"]._tag === "Healthy" }
  })

test("an expired credential marks the provider down; without another provider there is no failover target", async () => {
  const logs: unknown[] = []
  expect(await run(unreachable, failover(1, { type: "provider.auth", status: 401, message: "token has expired" }), logs))
    .toEqual({ result: Option.none(), healthy: false })
  expect(logs).toContainEqual(["no healthy failover target"])
})

test("unavailability takes the provider down only after three failed requests; other failures never do", async () => {
  const unavailable = { type: "provider.internal", status: 502 }
  // OpenCode's retry attempt n follows n - 1 failed requests.
  expect(await run(unreachable, failover(3, unavailable))).toEqual({ result: Option.none(), healthy: true })
  expect(await run(unreachable, failover(4, unavailable))).toEqual({ result: Option.none(), healthy: false })
  expect(await run(unreachable, failover(9, { type: "provider.rate-limit", status: 429 }))).toEqual({ result: Option.none(), healthy: true })
})
