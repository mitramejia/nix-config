import { expect, test } from "bun:test"
import { aliasBacking, candidates, familyCandidate, familyOf, tierOf, versionedName, type CatalogModel } from "./catalog"

function model(id: string, overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    id, modelID: id, providerID: "claude-agent", name: id, enabled: true, type: "chat",
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [{ id: "high", settings: { thinking: { type: "adaptive" }, effort: "high" } },
      { id: "on", settings: { thinking: { type: "enabled", budgetTokens: 16000 } } }],
    ...overrides,
  }
}

test("catalog selects family aliases and versioned releases with actual effort variants", () => {
  const selected = candidates([
    model("claude-opus-4-9"), model("claude-opus-4-10"), model("claude-sonnet-5"),
    model("haiku"), model("opus"), model("sonnet"), model("claude-fable-5-2[1m]"), model("claude-opus-5-fast"),
    model("claude-opus-5-20260101"), model("claude-opus-9", { enabled: false }),
    model("claude-sonnet-9", { status: "beta" }), model("claude-opus-10", { modelID: "other" }),
    model("claude-haiku-9", { type: "embedding" }), model("auto"), model("d3-auto"),
  ], false, "claude-agent")
  expect(selected.map((item) => item.id)).toEqual(["opus", "sonnet", "haiku", "claude-fable-5-2[1m]"])
  expect(selected[0].efforts).toEqual(["high"])
  expect(candidates([
    model("opus", { enabled: false }), model("claude-opus-4-6"),
    model("fable", { status: "deprecated" }), model("claude-fable-5-1"), model("claude-fable-5-2[1m]"),
    model("claude-opus-9", { providerID: "anthropic" }),
  ], false, "claude-agent").map((item) => item.id)).toEqual(["claude-opus-4-6", "claude-fable-5-2[1m]"])
  expect(candidates([], false, "claude-agent")).toEqual([])
})

test("versions compare numerically", () => {
  expect(candidates([model("claude-opus-4-9"), model("claude-opus-4-10"), model("claude-opus-4")], false, "claude-agent")
    .map((item) => item.id)).toEqual(["claude-opus-4-10"])
})

test("latest and full inventories retain the same candidate metadata", () => {
  const models = [
    model("claude-opus-4-6"),
    model("claude-opus-4-7", {
      cost: [{ input: 10, output: 20, tier: "long" }, { input: 2, output: 8 }],
      variants: [{ id: "high", settings: { effort: "high" } }, { id: "high", settings: { effort: "high" } }],
    }),
  ]
  expect(candidates(models, false, "claude-agent")[0]).toEqual(candidates(models, true, "claude-agent")[1])
  expect(candidates(models, false, "claude-agent")[0]).toEqual({
    id: "claude-opus-4-7", name: "claude-opus-4-7", cost: { input: 2, output: 8 }, efforts: ["high"],
  })
})

test.each([
  ["sonnet", "sonnet", 1],
  ["claude-haiku-4-5", "haiku", 2],
  ["claude-fable-5-2[1m]", "fable", 3],
  ["claude-opus-5-20260101", undefined, undefined],
  ["claude-opus-5-fast", undefined, undefined],
  ["llama-3", undefined, undefined],
] as const)("familyOf and tierOf for %s", (id, family, tier) => {
  expect(familyOf("claude-agent", id)).toBe(family)
  expect(tierOf("claude-agent", id)).toBe(tier)
})

test("Sonnet backs the alias when available, else the first family", () => {
  const ids = (...list: string[]) => candidates(list.map((id) => model(id)), false, "claude-agent")
  expect(aliasBacking(ids("opus", "sonnet", "haiku"), "claude-agent")?.id).toBe("sonnet")
  expect(aliasBacking(ids("opus", "haiku"), "claude-agent")?.id).toBe("opus")
  expect(aliasBacking([], "claude-agent")).toBeUndefined()
})

test.each([
  ["the band's own family", ["opus", "sonnet", "haiku"], "opus", "opus"],
  ["the nearest family below", ["sonnet", "haiku"], "opus", "sonnet"],
  ["the nearest family above", ["opus", "sonnet"], "haiku", "sonnet"],
  ["the harder family on a tie", ["opus", "haiku"], "sonnet", "opus"],
  ["the prose family itself", ["sonnet", "claude-fable-5-2[1m]"], "fable", "claude-fable-5-2[1m]"],
  ["nothing for an absent prose family", ["opus", "sonnet"], "fable", undefined],
  ["nothing when no family is a reasoning tier", ["claude-fable-5-2[1m]"], "sonnet", undefined],
] as const)("familyCandidate resolves to %s", (_name, available, wanted, expected) => {
  const pool = candidates(available.map((id) => model(id)), false, "claude-agent")
  expect(familyCandidate(pool, wanted, "claude-agent")?.id).toBe(expected)
})

test("display names gain the version their ID carries", () => {
  for (const [id, name, expected] of [
    ["claude-fable-5-2[1m]", "Fable", "Fable 5.2"],
    ["claude-opus-5", "Opus", "Opus 5"],
    ["claude-haiku-4-5-20251001", "Haiku", "Haiku 4.5"],
    ["claude-opus-4-8", "Opus 4.8", "Opus 4.8"],
    ["opus", "Opus", "Opus"],
    ["auto", "Model Router", "Model Router"],
  ]) expect(versionedName(id, name)).toBe(expected)
})
