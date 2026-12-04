import { expect, test } from "bun:test"
import { decision } from "./effort"

const candidate = { id: "novel", name: "Novel", efforts: ["low", "high"] }

test.each([
  ["explicit wins over selected", "low", "high", { model: "novel", effort: "high" }],
  ["unsupported explicit drops effort", "low", "invalid", { model: "novel" }],
  ["supported selected is kept", "low", undefined, { model: "novel", effort: "low" }],
  ["unsupported selected drops effort", "invalid", undefined, { model: "novel" }],
  ["no effort at all", undefined, undefined, { model: "novel" }],
] as const)("decision: %s", (_name, selected, explicit, expected) => {
  expect(decision(candidate, selected, explicit)).toEqual(expected)
})

test("decision without a candidate is undefined", () => {
  expect(decision(undefined, "high")).toBeUndefined()
})
