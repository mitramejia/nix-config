import { afterAll, beforeAll, expect, test } from "bun:test"
import fs from "node:fs"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { Array as Arr, Effect } from "effect"
import { routerConfig } from "../config"
import { candidates, type Candidate, type CatalogModel } from "../domain"
import * as Classifier from "./Classifier"
import { cutState } from "./D3"
import { ClassifierInvalidAnswer, ClassifierTimeout, ClassifierUnavailable } from "./ClassifierError"

// `route` carries whatever else the answer object holds: the per-option percentages and the confidence a
// real classifier reports, valid or not. Omitting it is the reply of a classifier that reports neither.
type Reply = { status?: number; model?: string; choice?: string; delayMs?: number; route?: object }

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
    const { status = 200, model = routerConfig.classifier, choice = "o1", delayMs = 0, route = {} } = reply(request)
    setTimeout(() => {
      res.statusCode = status
      res.end(JSON.stringify({ model, answers: { route: { type: "choice", choice, ...route } } }))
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

const classify = (available: readonly Candidate[], explicitEffort?: string, options: Partial<Classifier.Options> = {}, state = "task") =>
  Classifier.make({ port, budgetMs: 5000, ...options }).choose("claude-agent", state, nonEmpty(available), explicitEffort)

// The routed model and effort alone: what the classifier reported is asserted on its own, below.
const choose = (...args: Parameters<typeof classify>) =>
  Effect.map(classify(...args), ({ readings, ...choice }) => choice)

// `ms` is measured around the request, not reported by the classifier, so it is asserted as a duration
// and then set aside; the reply's own fields are compared exactly, absent keys included.
const reported = (choice: Classifier.Choice) => {
  for (const reading of choice.readings ?? []) {
    expect(typeof reading.ms).toBe("number")
    expect(reading.ms).toBeGreaterThanOrEqual(0)
  }
  return choice.readings
    ? { ...choice, readings: choice.readings.map(({ ms, ...rest }) => rest) }
    : choice
}

const failure = (available: readonly Candidate[], options: Partial<Classifier.Options> = {}) =>
  Effect.runPromise(Effect.flip(choose(available, undefined, options)))

function model(id: string, overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    id, modelID: id, providerID: "claude-agent", name: id, enabled: true, type: "chat",
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: ["low", "medium", "high"].map((effort) => ({ id: effort, settings: { effort } })),
    ...overrides,
  }
}

const inventory = (...ids: string[]) => candidates(ids.map((id) => model(id)), false, "claude-agent")
const pool = inventory("opus", "sonnet", "haiku", "claude-fable-5-2[1m]")

// Which question a request carries, by the instructions the measured wording fixes.
const asks = (request: any, text: string) => request.questions.route.instructions.includes(text)
const difficulty = (choice: string) => (request: any) => asks(request, "How difficult") ? { choice } : {}

test("the classifier is asked about the task, never about the models", async () => {
  answer(difficulty("o2"))
  await Effect.runPromise(choose(pool, undefined, {}, "x".repeat(10000)))
  expect(requests.map((request) => request.questions.route.instructions)).toEqual([
    "How difficult is this task for an experienced software engineer?",
    "What will this task produce?",
  ])
  expect(requests[0].questions.route.criteria).toEqual({
    o1: "Routine: a lookup, a one-line edit, a commit message, or a short mechanical change",
    o2: "Ordinary: a normal feature, a fix with a clear cause, or reviewing a diff",
    o3: "Hard: a subtle or intermittent bug, a broad migration, or open-ended design work",
  })
  expect(requests[1].questions.route.criteria).toEqual({
    o1: "A change to source code or configuration files",
    o2: "A diagnosis, an explanation, or an answer to a question",
    o3: "A document written for people to read, such as a README, guide or announcement",
  })
  expect(requests.every((request) => request.state.length <= 1000 + routerConfig.stateSeparator.length && request.questions.route.type === "choice")).toBe(true)
})

const cut: { head: number; tail: number; separator: string; input: string; expected: string } =
  JSON.parse(fs.readFileSync(new URL("./state-cut.fixture.json", import.meta.url), "utf8"))

// The cut is measured, not arbitrary (config.ts, MIT-178, MIT-212), so it is pinned here as numbers. The
// fixture is shared with test_benchmark_runner.py, so the benchmark runner's cut cannot drift from this one.
test("the prompt cut matches the fixture the benchmark runner is held to", () => {
  expect([routerConfig.maxStateHead, routerConfig.maxStateTail, routerConfig.stateSeparator]).toEqual([600, 400, "\n…\n"])
  expect([cut.head, cut.tail, cut.separator]).toEqual([routerConfig.maxStateHead, routerConfig.maxStateTail, routerConfig.stateSeparator])
  expect(cut.input.length).toBe(2500)
  expect(cutState(cut.input)).toBe(cut.expected)
  // Emoji straddle both cut points; counting code points keeps each whole, so no lone surrogate is sent.
  expect(cutState(cut.astralInput)).toBe(cut.astralExpected)
  expect(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/.test(cutState(cut.astralInput))).toBe(false)
})

test("a prompt of 1000 characters or fewer reaches the classifier unchanged", async () => {
  const prompt = "q".repeat(999) + "?"
  answer(difficulty("o2"))
  await Effect.runPromise(choose(pool, undefined, {}, prompt))
  expect(requests.length).toBe(2)
  expect(requests.map((request) => request.state)).toEqual([prompt, prompt])
})

test("a prompt of 1001 characters reaches the classifier as its first 600, a separator and its last 400", async () => {
  const prompt = Array.from({ length: 1001 }, (_, index) => String.fromCharCode(97 + (index % 26))).join("")
  const sent = prompt.slice(0, 600) + "\n…\n" + prompt.slice(601)
  answer(difficulty("o2"))
  await Effect.runPromise(choose(pool, undefined, {}, prompt))
  expect(requests.length).toBe(2)
  expect(requests.map((request) => request.state)).toEqual([sent, sent])
})

test("a long prompt keeps the question asked after its paste", async () => {
  const ask = "So why does the worker keep retrying after the queue drains?"
  const prompt = "2026-12-24T03:00:00Z worker WARN queue depth=7 retry=1\n".repeat(80) + ask
  answer(difficulty("o2"))
  await Effect.runPromise(choose(pool, undefined, {}, prompt))
  expect(requests.length).toBe(2)
  expect(requests.every((request) => request.state.endsWith(ask) && request.state.startsWith(prompt.slice(0, 600)))).toBe(true)
})

test.each([
  ["o1", { model: "haiku", effort: "low" }],
  ["o2", { model: "sonnet", effort: "medium" }],
  ["o3", { model: "opus", effort: "high" }],
])("difficulty %s picks its tier and its effort", async (band, expected) => {
  answer(difficulty(band))
  expect(await Effect.runPromise(choose(pool))).toEqual(expected)
})

test("a document deliverable overrides the difficulty band's tier", async () => {
  answer(() => ({ choice: "o3" }))
  expect(await Effect.runPromise(choose(pool))).toEqual({ model: "claude-fable-5-2[1m]", effort: "high" })
  answer((request) => ({ choice: asks(request, "How difficult") ? "o1" : "o2" }))
  expect(await Effect.runPromise(choose(pool))).toEqual({ model: "haiku", effort: "low" })
})

test("an absent tier resolves to the nearest one, escalating on a tie", async () => {
  answer(difficulty("o3"))
  expect(await Effect.runPromise(choose(inventory("sonnet", "haiku")))).toMatchObject({ model: "sonnet" })
  answer(difficulty("o1"))
  expect(await Effect.runPromise(choose(inventory("opus", "sonnet")))).toMatchObject({ model: "sonnet" })
  answer(difficulty("o2"))
  expect(await Effect.runPromise(choose(inventory("opus", "haiku")))).toMatchObject({ model: "opus" })
  // No family is a reasoning tier, so the alias's first candidate stands in.
  answer(difficulty("o2"))
  expect(await Effect.runPromise(choose(inventory("claude-fable-5-2[1m]")))).toMatchObject({ model: "claude-fable-5-2[1m]" })
})

test("an effort the chosen model does not support is dropped", async () => {
  answer(difficulty("o1"))
  expect(await Effect.runPromise(choose(inventory("haiku").map((candidate) => ({ ...candidate, efforts: ["high"] })))))
    .toEqual({ model: "haiku" })
})

test("single candidates and explicit efforts need no question at all", async () => {
  answer(() => ({}))
  expect(await Effect.runPromise(choose([{ id: "new", name: "new", efforts: [] }]))).toEqual({ model: "new" })
  expect(await Effect.runPromise(choose(inventory("sonnet"), "high"))).toEqual({ model: "sonnet", effort: "high" })
  expect(await Effect.runPromise(choose(inventory("sonnet"), "unsupported"))).toEqual({ model: "sonnet" })
  expect(requests.length).toBe(0)
})

test("an explicit effort still routes by difficulty and wins over the derived effort", async () => {
  answer(difficulty("o1"))
  expect(await Effect.runPromise(choose(pool, "high"))).toEqual({ model: "haiku", effort: "high" })
})

test("every classifier request carries the bearer key", async () => {
  answer(difficulty("o2"))
  expect(await Effect.runPromise(choose(pool))).toEqual({ model: "sonnet", effort: "medium" })
  expect(authorizations).toEqual(["Bearer test-key", "Bearer test-key"])
})

test("a rejected key is unavailability, not an invalid answer", async () => {
  answer(() => ({ status: 401 }))
  const error = await failure(pool)
  expect(error).toBeInstanceOf(ClassifierUnavailable)
  expect(error.message).toContain("401")
})

test("an out-of-range choice or another classifier's answer is an invalid answer", async () => {
  answer(() => ({ choice: "o8" }))
  expect(await failure(pool)).toBeInstanceOf(ClassifierInvalidAnswer)
  answer(() => ({ model: "wrong" }))
  expect(await failure(pool)).toBeInstanceOf(ClassifierInvalidAnswer)
  // Percentages and a confidence do not make another classifier's answer usable: the name is still checked
  // first, so a renamed classifier keeps falling back to the alias's backing model.
  answer(() => ({ model: "wrong", route: { probabilities: { o1: 0.8, o2: 0.1, o3: 0.1 }, confidence: 0.9 } }))
  const rejected = await failure(pool)
  expect(rejected).toBeInstanceOf(ClassifierInvalidAnswer)
  expect(rejected.message).toContain("unexpected classifier wrong")
})

test("the percentages and the confidence are read for every question asked, option by option", async () => {
  answer((request) => asks(request, "How difficult")
    ? { choice: "o2", route: { probabilities: { o1: 0.1, o2: 0.7, o3: 0.2 }, confidence: 0.55 } }
    : { choice: "o3", route: { probabilities: { o1: 0.2, o2: 0.1, o3: 0.7 }, confidence: 0.9 } })
  expect(reported(await Effect.runPromise(classify(pool)))).toEqual({
    model: "claude-fable-5-2[1m]",
    effort: "medium",
    readings: [
      { question: "difficulty", index: 1, percentages: [0.1, 0.7, 0.2], confidence: 0.55 },
      { question: "deliverable", index: 2, percentages: [0.2, 0.1, 0.7], confidence: 0.9 },
    ],
  })
})

test("a barely confident answer still routes to its top option: nothing acts on the numbers yet", async () => {
  answer((request) => (asks(request, "How difficult")
    ? { choice: "o3", route: { probabilities: { o1: 0.33, o2: 0.33, o3: 0.34 }, confidence: 0.01 } }
    : { choice: "o1", route: { confidence: 0 } }))
  expect(reported(await Effect.runPromise(classify(pool)))).toEqual({
    model: "opus",
    effort: "high",
    readings: [
      { question: "difficulty", index: 2, percentages: [0.33, 0.33, 0.34], confidence: 0.01 },
      { question: "deliverable", index: 0, confidence: 0 },
    ],
  })
})

test("a classifier that reports neither percentages nor confidence still routes", async () => {
  answer(difficulty("o3"))
  const choice = await Effect.runPromise(classify(pool))
  expect(reported(choice)).toEqual({
    model: "opus",
    effort: "high",
    readings: [{ question: "difficulty", index: 2 }, { question: "deliverable", index: 0 }],
  })
  // Unreported numbers are absent keys, not keys holding undefined, which toEqual would not tell apart.
  // `ms` is measured here, not reported, so it is the one key a silent reply still carries.
  expect(choice.readings?.map((reading) => Object.keys(reading))).toEqual([["question", "index", "ms"], ["question", "index", "ms"]])
  expect(choice.readings?.some((reading) => "confidence" in reading || "percentages" in reading)).toBe(false)
  // Nothing was asked at all, so there is nothing to report.
  expect(await Effect.runPromise(classify(inventory("sonnet"), "high"))).toEqual({ model: "sonnet", effort: "high" })
})

test("percentages are read by option ID, whatever order the reply lists them in", async () => {
  answer((request) => asks(request, "How difficult")
    ? { choice: "o3", route: { probabilities: { o3: 0.7, o1: 0.1, o2: 0.2 }, confidence: 0.6 } }
    : { choice: "o1", route: { probabilities: { o2: 0.15, o3: 0.05, o1: 0.8 } } })
  const { readings } = reported(await Effect.runPromise(classify(pool)))
  expect(readings).toEqual([
    { question: "difficulty", index: 2, percentages: [0.1, 0.2, 0.7], confidence: 0.6 },
    { question: "deliverable", index: 0, percentages: [0.8, 0.15, 0.05] },
  ])
  expect("confidence" in readings![1]).toBe(false)
})

test("percentages or a confidence outside 0–1, or over other options, are rejected like any other bad reply", async () => {
  for (const route of [
    { confidence: 1.5 },
    { confidence: -0.1 },
    { confidence: "high" },
    { probabilities: { o1: -0.2, o2: 0.6, o3: 0.6 } },
    { probabilities: { o1: 0.1, o2: 0.1, o3: 1.8 } },
    { probabilities: { o1: "0.5", o2: 0.25, o3: 0.25 } },
    // Scored options the question did not ask, and one option short of them.
    { probabilities: { o1: 0.25, o2: 0.25, o3: 0.25, o4: 0.25 } },
    { probabilities: { o1: 0.5, o2: 0.5 } },
    { probabilities: { o1: 0.4, o2: 0.4, o9: 0.2 } },
  ]) {
    answer(() => ({ route }))
    expect(await failure(pool)).toBeInstanceOf(ClassifierInvalidAnswer)
  }
})

test("HTTP errors and refused connections are unavailability", async () => {
  answer(() => ({ status: 503 }))
  const error = await failure(pool)
  expect(error).toBeInstanceOf(ClassifierUnavailable)
  expect(error.message).toContain("503")
  const closed = http.createServer()
  await new Promise<void>((resolve) => closed.listen(0, "127.0.0.1", resolve))
  const closedPort = (closed.address() as AddressInfo).port
  await new Promise<void>((resolve) => closed.close(() => resolve()))
  expect(await failure(pool, { port: closedPort })).toBeInstanceOf(ClassifierUnavailable)
})

test("the budget bounds the whole decision", async () => {
  answer(() => ({ delayMs: 200 }))
  const error = await failure(pool, { budgetMs: 50 })
  expect(error).toBeInstanceOf(ClassifierTimeout)
  expect(error).toMatchObject({ _tag: "ClassifierTimeout", budgetMs: 50 })
})

test("a failed deliverable question keeps the difficulty band's model", async () => {
  answer((request) => (asks(request, "How difficult") ? { choice: "o3" } : { status: 500 }))
  expect(await Effect.runPromise(choose(pool))).toEqual({ model: "opus", effort: "high" })
})

test("a failed deliverable question reports the difficulty reading alone", async () => {
  answer((request) => (asks(request, "How difficult")
    ? { choice: "o3", route: { probabilities: { o1: 0.1, o2: 0.2, o3: 0.7 }, confidence: 0.5 } }
    : { status: 500 }))
  expect(reported(await Effect.runPromise(classify(pool)))).toEqual({
    model: "opus",
    effort: "high",
    readings: [{ question: "difficulty", index: 2, percentages: [0.1, 0.2, 0.7], confidence: 0.5 }],
  })
  expect(requests.length).toBe(2)
})

test("when the prose model is the difficulty band's model, only the difficulty question is asked and read", async () => {
  answer(() => ({ choice: "o2", route: { probabilities: { o1: 0.25, o2: 0.6, o3: 0.15 }, confidence: 0.4 } }))
  expect(reported(await Effect.runPromise(classify(inventory("claude-fable-5-2[1m]"))))).toEqual({
    model: "claude-fable-5-2[1m]",
    effort: "medium",
    readings: [{ question: "difficulty", index: 1, percentages: [0.25, 0.6, 0.15], confidence: 0.4 }],
  })
  expect(requests.map((request) => request.questions.route.instructions)).toEqual([
    "How difficult is this task for an experienced software engineer?",
  ])
})
