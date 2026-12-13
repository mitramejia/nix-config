import { afterAll, beforeAll, expect, test } from "bun:test"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { Array as Arr, Effect } from "effect"
import { candidates, type Candidate, type CatalogModel } from "../domain"
import * as Classifier from "./Classifier"
import { ClassifierInvalidAnswer, ClassifierTimeout, ClassifierUnavailable } from "./ClassifierError"

type Reply = { status?: number; model?: string; choice?: string; delayMs?: number }

// The deployed classifier reads its key from a 0600 file its service mints at
// start; tests use the documented environment override instead.
process.env.DECISION_API_KEY = "test-key"

let reply: (request: any) => Reply = () => ({})
const requests: any[] = []
const authorizations: (string | undefined)[] = []
const server = http.createServer((req, res) => {
  let body = ""
  req.on("data", (chunk) => { body += chunk })
  req.on("end", () => {
    const request = JSON.parse(body)
    requests.push(request)
    authorizations.push(req.headers.authorization)
    const { status = 200, model = "vllm-sr/d3-lite", choice = "o1", delayMs = 0 } = reply(request)
    setTimeout(() => {
      res.statusCode = status
      res.end(JSON.stringify({ model, answers: { route: { type: "choice", choice } } }))
    }, delayMs)
  })
})
let port = 0

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  port = (server.address() as AddressInfo).port
})
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())))

const answer = (next: (request: any) => Reply) => {
  reply = next
  requests.length = 0
  authorizations.length = 0
}

const nonEmpty = <T>(items: readonly T[]) => {
  if (!Arr.isReadonlyArrayNonEmpty(items)) throw new Error("test needs candidates")
  return items
}

const choose = (available: readonly Candidate[], explicitEffort?: string, options: Partial<Classifier.Options> = {}, state = "task") =>
  Classifier.make({ port, budgetMs: 5000, ...options }).choose(state, nonEmpty(available), explicitEffort)

const failure = (available: readonly Candidate[], options: Partial<Classifier.Options> = {}) =>
  Effect.runPromise(Effect.flip(choose(available, undefined, options)))

function model(id: string, overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    id, modelID: id, providerID: "claude-agent", name: id, enabled: true, type: "chat",
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [{ id: "high", settings: { effort: "high" } }],
    ...overrides,
  }
}

const numbered = Array.from({ length: 20 }, (_, i) => {
  const id = `model-${String(i).padStart(2, "0")}`
  return { id, name: id, efforts: ["low", "high"] }
})

test("classifier receives catalog prices and effort tradeoffs without inventing missing prices", async () => {
  answer(() => ({}))
  const inventory = candidates([
    model("opus", { cost: [{ input: 100, output: 200, tier: {} }, { input: 2, output: 8 }], variants: [
      { id: "low", settings: { effort: "low" } }, { id: "high", settings: { effort: "high" } },
    ] }),
    model("sonnet"),
  ], false, "claude-agent")
  expect(await Effect.runPromise(choose(inventory))).toEqual({ model: "opus", effort: "low" })
  expect(requests[0].questions.route.criteria.o1).toContain("input $2, output $8")
  expect(requests[0].questions.route.criteria.o2).toContain("price unknown")
  expect(requests[1].questions.route.criteria.o1).toContain("simple tasks")
  expect(requests[1].questions.route.criteria.o2).toContain("difficult tasks")
})

test("more than eight options are asked hierarchically within the request bounds", async () => {
  answer(() => ({}))
  expect(await Effect.runPromise(choose(numbered, undefined, {}, "x".repeat(10000)))).toEqual({ model: "model-00", effort: "low" })
  expect(requests.length).toBe(3)
  expect(requests.every((req) => req.state.length <= 4000 && Object.keys(req.questions.route.criteria).length <= 8)).toBe(true)
})

test("single options and explicit efforts need no effort question", async () => {
  answer(() => ({}))
  expect(await Effect.runPromise(choose([{ id: "new", name: "new", efforts: [] }]))).toEqual({ model: "new" })
  expect(await Effect.runPromise(choose([numbered[0]], "high"))).toEqual({ model: "model-00", effort: "high" })
  expect(await Effect.runPromise(choose([numbered[0]], "unsupported"))).toEqual({ model: "model-00" })
  expect(requests.length).toBe(0)
})

test("every classifier request carries the bearer key", async () => {
  answer(() => ({}))
  expect(await Effect.runPromise(choose(numbered.slice(0, 2)))).toEqual({ model: "model-00", effort: "low" })
  expect(authorizations).toEqual(["Bearer test-key", "Bearer test-key"])
})

test("a rejected key is unavailability, not an invalid answer", async () => {
  answer(() => ({ status: 401 }))
  const error = await failure(numbered.slice(0, 2))
  expect(error).toBeInstanceOf(ClassifierUnavailable)
  expect(error.message).toContain("401")
})

test("an out-of-range choice or another classifier's answer is an invalid answer", async () => {
  answer(() => ({ choice: "o8" }))
  expect(await failure(numbered.slice(0, 2))).toBeInstanceOf(ClassifierInvalidAnswer)
  answer(() => ({ model: "wrong" }))
  expect(await failure(numbered.slice(0, 2))).toBeInstanceOf(ClassifierInvalidAnswer)
})

test("HTTP errors and refused connections are unavailability", async () => {
  answer(() => ({ status: 503 }))
  const error = await failure(numbered.slice(0, 2))
  expect(error).toBeInstanceOf(ClassifierUnavailable)
  expect(error.message).toContain("503")
  const closed = http.createServer()
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve))
  const closedPort = (closed.address() as AddressInfo).port
  await new Promise<void>((resolve) => closed.close(() => resolve()))
  expect(await failure(numbered.slice(0, 2), { port: closedPort })).toBeInstanceOf(ClassifierUnavailable)
})

test("the budget bounds the whole decision", async () => {
  answer(() => ({ delayMs: 200 }))
  const error = await failure(numbered.slice(0, 2), { budgetMs: 50 })
  expect(error).toBeInstanceOf(ClassifierTimeout)
  expect(error).toMatchObject({ _tag: "ClassifierTimeout", budgetMs: 50 })
})

test("a failed effort question keeps the chosen model", async () => {
  answer((request) => (request.questions.route.criteria.o1.includes("reasoning effort") ? { status: 500 } : { choice: "o2" }))
  expect(await Effect.runPromise(choose(numbered.slice(0, 2)))).toEqual({ model: "model-01" })
})
