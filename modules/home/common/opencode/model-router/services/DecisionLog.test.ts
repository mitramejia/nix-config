import { afterAll, expect, test } from "bun:test"
import { mkdtempSync, readdirSync, rmSync, readFileSync, statSync, truncateSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { ClassifierTimeout } from "./ClassifierError"
import * as DecisionLog from "./DecisionLog"
import { RouteDecision } from "./RouteDecision"

const temps: string[] = []
const temp = () => {
  const directory = mkdtempSync(path.join(tmpdir(), "model-router-log-"))
  temps.push(directory)
  return directory
}
afterAll(() => { for (const directory of temps) rmSync(directory, { recursive: true, force: true }) })

const prompt = "synthetic fixture prompt: add a flag to the parser"

const observation = (overrides: Partial<DecisionLog.Observation> = {}): DecisionLog.Observation => ({
  sessionID: "ses_fixture",
  text: prompt,
  questions: [{ question: "difficulty", index: 0, ms: 900 }],
  decision: RouteDecision.Routed({ ref: { providerID: "claude-agent", id: "haiku", variant: "low" } }),
  ms: 1200,
  ...overrides,
})

const run = (service: DecisionLog.Interface, input = observation()) => Effect.runPromise(service.record(input))

const inDirectory = (directory: string, keepText = false) => () => ({
  file: path.join(directory, "decisions.jsonl"),
  saltFile: path.join(directory, "fingerprint-salt"),
  keepText,
})

test("a fingerprint is stable for one salt, differs across prompts and salts, and carries no prompt text", () => {
  const first = DecisionLog.fingerprintOf("salt-a", prompt)
  expect(DecisionLog.fingerprintOf("salt-a", prompt)).toBe(first)
  expect(DecisionLog.fingerprintOf("salt-a", `${prompt}.`)).not.toBe(first)
  expect(DecisionLog.fingerprintOf("salt-b", prompt)).not.toBe(first)
  expect(first).toMatch(/^sha256:[0-9a-f]{32}$/)
  // Nothing recognisable from the prompt survives: no word of it appears in the digest.
  for (const word of prompt.split(/\W+/).filter((part) => part.length > 2)) expect(first).not.toContain(word)
})

test("an entry records the prompt only as a fingerprint and a length, unless the text is asked for", () => {
  const entry = DecisionLog.entryOf(observation(), {
    at: "2026-12-24T00:00:00.000Z", classifier: "vllm-sr/d3-lite", salt: "salt-a", keepText: false,
  })
  expect(JSON.stringify(entry)).not.toContain("parser")
  expect(entry.prompt).toEqual({ fingerprint: DecisionLog.fingerprintOf("salt-a", prompt), length: prompt.length })
  const kept = DecisionLog.entryOf(observation(), {
    at: "2026-12-24T00:00:00.000Z", classifier: "vllm-sr/d3-lite", salt: "salt-a", keepText: true,
  })
  expect(kept.prompt.text).toBe(prompt)
})

test("percentages and a confidence are carried through when the classifier reports them, and omitted when it does not", () => {
  const context = { at: "2026-12-24T00:00:00.000Z", classifier: "vllm-sr/d3-lite", salt: "salt-a", keepText: false }
  // The shape `Classifier.Reading` produces, one reading per question asked.
  const readings: DecisionLog.QuestionObservation[] = [
    { question: "difficulty", index: 2, percentages: [0.1, 0.2, 0.7], confidence: 0.7, ms: 900 },
    { question: "deliverable", index: 0, ms: 740 },
  ]
  const reported = DecisionLog.entryOf(observation({ questions: readings }), context)
  expect(reported.questions).toEqual(readings)
  const plain = DecisionLog.entryOf(observation(), context)
  expect("percentages" in plain.questions[0]).toBe(false)
  expect("confidence" in plain.questions[0]).toBe(false)
  expect(DecisionLog.entryOf(observation({ questions: [] }), context).questions).toEqual([])
})

test("writes append, and a line cut short by a crash leaves the earlier ones readable", async () => {
  const directory = temp()
  const resolve = inDirectory(directory)
  const service = DecisionLog.make(undefined, resolve)
  await run(service, observation({ sessionID: "ses_one" }))
  await run(service, observation({ sessionID: "ses_two", decision: RouteDecision.Fallback({
    ref: { providerID: "claude-agent", id: "sonnet" }, cause: new ClassifierTimeout({ budgetMs: 5000 }),
  }) }))
  const file = resolve().file
  expect(statSync(file).mode & 0o777).toBe(0o600)
  const before = readFileSync(file, "utf8").split("\n").filter(Boolean)
  expect(before).toHaveLength(2)
  expect(JSON.parse(before[0])).toMatchObject({ sessionID: "ses_one", why: "Routed" })
  expect(JSON.parse(before[1])).toMatchObject({ sessionID: "ses_two", why: "Fallback", cause: "ClassifierTimeout" })

  // A crash mid-write can only truncate the tail; everything before it still parses.
  truncateSync(file, statSync(file).size - 20)
  await run(service, observation({ sessionID: "ses_three" }))
  const lines = readFileSync(file, "utf8").split("\n").filter(Boolean)
  const parsed = lines.flatMap((line) => { try { return [JSON.parse(line)] } catch { return [] } })
  expect(parsed.map((entry) => entry.sessionID)).toEqual(["ses_one", "ses_three"])
})

test("one salt is reused across writes, so the same prompt keeps one fingerprint", async () => {
  const directory = temp()
  const resolve = inDirectory(directory)
  const service = DecisionLog.make(undefined, resolve)
  await run(service, observation({ sessionID: "ses_one" }))
  await run(service, observation({ sessionID: "ses_two" }))
  const [first, second] = readFileSync(resolve().file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
  expect(first.prompt.fingerprint).toBe(second.prompt.fingerprint)
  expect(statSync(resolve().saltFile).mode & 0o777).toBe(0o600)
})

test("an empty salt file left by an interrupted start is replaced, so logging recovers", async () => {
  const directory = temp()
  const resolve = inDirectory(directory)
  writeFileSync(resolve().saltFile, "", { mode: 0o600 })
  await run(DecisionLog.make(undefined, resolve), observation({ sessionID: "ses_recovered" }))
  const salt = readFileSync(resolve().saltFile, "utf8")
  expect(salt).toMatch(/^[0-9a-f]{64}$/)
  expect(statSync(resolve().saltFile).mode & 0o777).toBe(0o600)
  const [entry] = readFileSync(resolve().file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
  expect(entry).toMatchObject({ sessionID: "ses_recovered", prompt: { fingerprint: DecisionLog.fingerprintOf(salt, prompt) } })
  // No temporary salt file is left beside the real one.
  expect(readdirSync(directory).sort()).toEqual(["decisions.jsonl", "fingerprint-salt"])
})

test("an existing salt is read, never replaced", async () => {
  const directory = temp()
  const resolve = inDirectory(directory)
  writeFileSync(resolve().saltFile, "existing-fixture-salt\n", { mode: 0o600 })
  await run(DecisionLog.make(undefined, resolve))
  expect(readFileSync(resolve().saltFile, "utf8")).toBe("existing-fixture-salt\n")
  const [entry] = readFileSync(resolve().file, "utf8").split("\n").filter(Boolean).map((line) => JSON.parse(line))
  expect(entry.prompt.fingerprint).toBe(DecisionLog.fingerprintOf("existing-fixture-salt", prompt))
})

test("a write that throws is swallowed, so a broken log cannot fail a route", async () => {
  const service = DecisionLog.make(() => { throw new Error("no space left on device") }, inDirectory(temp()))
  await expect(Effect.runPromise(service.record(observation()))).resolves.toBeUndefined()
})

test("the file override moves both the log and its salt, so a test never touches the operator's own", () => {
  const directory = temp()
  const override = path.join(directory, "elsewhere.jsonl")
  const previous = process.env[DecisionLog.optionsEnv.file]
  process.env[DecisionLog.optionsEnv.file] = override
  try {
    expect(DecisionLog.options()).toEqual({ file: override, saltFile: `${override}.salt`, keepText: false })
  } finally {
    if (previous === undefined) delete process.env[DecisionLog.optionsEnv.file]
    else process.env[DecisionLog.optionsEnv.file] = previous
  }
})
