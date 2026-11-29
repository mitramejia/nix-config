import { expect, test } from "bun:test"
import http from "node:http"
import type { AddressInfo } from "node:net"
import { candidates, decision, type CatalogModel } from "./d3-selector/policy"
import { selectRoute } from "./d3-selector/transport"

function model(id: string, overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    id, modelID: id, providerID: "openai", name: id, enabled: true, type: "chat",
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [{ id: "high", settings: { reasoningEffort: "high" } }],
    ...overrides,
  }
}

test("catalog selects newest eligible standard release per family", () => {
  expect(candidates([
    model("gpt-6.9-terra"), model("gpt-6.10-terra"), model("gpt-7-terra", { enabled: false }),
    model("gpt-6-sol"), model("gpt-6-luna"), model("gpt-6-astra"),
    model("gpt-7-luna-preview"), model("gpt-9-terra-fast"), model("gpt-9-terra-flex"),
    model("gpt-9-terra-codex"), model("gpt-9-terra", { modelID: "alias" }),
    model("gpt-10-terra", { status: "beta" }),
    model("gpt-9-sol", { providerID: "other" }), model("gpt-99"), model("auto"),
  ]).map((item) => item.id)).toEqual(["gpt-6.10-terra", "gpt-6-sol", "gpt-6-luna", "gpt-6-astra"])
  expect(candidates([model("gpt-6-luna")]).map((item) => item.id)).toEqual(["gpt-6-luna"])
  expect(candidates([])).toEqual([])
})

test("decision honors only supported explicit or selected effort", () => {
  const candidate = { id: "novel", name: "Novel", efforts: ["low", "high"] }
  expect(decision(candidate, "low", "high")).toEqual({ model: "novel", effort: "high" })
  expect(decision(candidate, "low", "invalid")).toEqual({ model: "novel" })
  expect(decision(candidate, "invalid")).toEqual({ model: "novel" })
  expect(decision(undefined, "high")).toBeUndefined()
})

test("classifier receives catalog prices and effort tradeoffs without inventing missing prices", async () => {
  const requests: any[] = []
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => { body += chunk })
    req.on("end", () => {
      requests.push(JSON.parse(body))
      res.end(JSON.stringify({ model: "vllm-sr/d3-lite", answers: { route: { type: "choice", choice: "o1" } } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const inventory = candidates([
      model("gpt-7-terra", { cost: [{ input: 100, output: 200, tier: {} }, { input: 2, output: 8 }], variants: [
        { id: "low", settings: { reasoningEffort: "low" } }, { id: "high", settings: { reasoningEffort: "high" } },
      ] }),
      model("gpt-7-sol"),
    ])
    expect(await selectRoute("simple task", inventory, undefined, (server.address() as AddressInfo).port)).toEqual({ model: "gpt-7-terra", effort: "low" })
    expect(requests[0].questions.route.criteria.o1).toContain("input $2, output $8")
    expect(requests[0].questions.route.criteria.o2).toContain("price unknown")
    expect(requests[1].questions.route.criteria.o1).toContain("simple tasks")
    expect(requests[1].questions.route.criteria.o2).toContain("difficult tasks")
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test("loopback selection handles hierarchy, invalid answers and effort support", async () => {
  let answer = "o1"
  let identity = "vllm-sr/d3-lite"
  const requests: any[] = []
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => { body += chunk })
    req.on("end", () => {
      requests.push(JSON.parse(body))
      res.end(JSON.stringify({ model: identity, answers: { route: { type: "choice", choice: answer } } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const port = (server.address() as AddressInfo).port
  try {
    const inventory = Array.from({ length: 20 }, (_, i) => ({ id: `model-${String(i).padStart(2, "0")}`, name: `model-${String(i).padStart(2, "0")}`, efforts: ["low", "high"] }))
    expect(await selectRoute("x".repeat(10000), inventory, undefined, port)).toEqual({ model: "model-00", effort: "low" })
    expect(requests.length).toBe(3)
    expect(requests.every((req) => req.state.length <= 4000 && Object.keys(req.questions.route.criteria).length <= 8)).toBe(true)
    answer = "o8"
    expect(await selectRoute("task", inventory.slice(0, 2), undefined, port)).toBeUndefined()
    identity = "wrong"
    answer = "o1"
    expect(await selectRoute("task", inventory.slice(0, 2), undefined, port)).toBeUndefined()
    expect(await selectRoute("task", [{ id: "new", name: "new", efforts: [] }], undefined, port)).toEqual({ model: "new" })
    expect(await selectRoute("task", [inventory[0]], "high", port)).toEqual({ model: "model-00", effort: "high" })
    expect(await selectRoute("task", [inventory[0]], "unsupported", port)).toEqual({ model: "model-00" })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
