import { expect, test } from "bun:test"
import { candidates, familyOf, type CatalogModel } from "./catalog"

function model(id: string, overrides: Partial<CatalogModel> = {}): CatalogModel {
  return {
    id, modelID: id, providerID: "openai", name: id, enabled: true, type: "chat",
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [{ id: "high", settings: { reasoningEffort: "high" } }],
    ...overrides,
  }
}

const claude = (id: string, overrides: Partial<CatalogModel> = {}) => model(id, {
  providerID: "claude-agent",
  variants: [{ id: "high", settings: { thinking: { type: "adaptive" }, effort: "high" } },
    { id: "on", settings: { thinking: { type: "enabled", budgetTokens: 16000 } } }],
  ...overrides,
})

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

test("Claude Agent catalog selects family aliases and versioned releases with actual effort variants", () => {
  const selected = candidates([
    claude("claude-opus-4-9"), claude("claude-opus-4-10"), claude("claude-sonnet-5"),
    claude("haiku"), claude("opus"), claude("sonnet"), claude("claude-fable-5-2[1m]"), claude("claude-opus-5-fast"),
    claude("claude-opus-5-20260101"), claude("claude-opus-9", { enabled: false }),
    claude("claude-sonnet-9", { status: "beta" }), claude("claude-opus-10", { modelID: "other" }),
    model("gpt-9-terra"),
  ], false, "claude-agent")
  expect(selected.map((item) => item.id)).toEqual(["opus", "sonnet", "haiku", "claude-fable-5-2[1m]"])
  expect(selected[0].efforts).toEqual(["high"])
  expect(candidates([
    claude("opus", { enabled: false }), claude("claude-opus-4-6"),
    claude("fable", { status: "deprecated" }), claude("claude-fable-5-1"), claude("claude-fable-5-2[1m]"),
    claude("claude-opus-9", { providerID: "anthropic" }),
  ], false, "claude-agent").map((item) => item.id)).toEqual(["claude-opus-4-6", "claude-fable-5-2[1m]"])
})

test("latest and full inventories retain the same candidate metadata", () => {
  const models = [
    model("gpt-6-terra"),
    model("gpt-7-terra", {
      cost: [{ input: 10, output: 20, tier: "long" }, { input: 2, output: 8 }],
      variants: [{ id: "high", settings: { reasoningEffort: "high" } }, { id: "high", settings: { reasoningEffort: "high" } }],
    }),
  ]
  expect(candidates(models)[0]).toEqual(candidates(models, true)[1])
  expect(candidates(models)[0]).toEqual({
    id: "gpt-7-terra", name: "gpt-7-terra", cost: { input: 2, output: 8 }, efforts: ["high"],
  })
})

test.each([
  ["openai", "gpt-6.10-terra", "terra"],
  ["openai", "gpt-6-astra", "astra"],
  ["openai", "gpt-6-terra-fast", undefined],
  ["openai", "opus", undefined],
  ["claude-agent", "sonnet", "sonnet"],
  ["claude-agent", "claude-haiku-4-5", "haiku"],
  ["claude-agent", "claude-fable-5-2[1m]", "fable"],
  ["claude-agent", "claude-opus-5-20260101", undefined],
  ["claude-agent", "gpt-6-terra", undefined],
] as const)("familyOf(%s, %s) is %s", (provider, id, family) => {
  expect(familyOf(provider, id)).toBe(family)
})
