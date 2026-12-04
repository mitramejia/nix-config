import { expect, test } from "bun:test"
import type { Candidate } from "./catalog"
import type { FailureKind } from "./failure"
import {
  defaultPolicy, divertTarget, eligibleProviders, failoverTarget, shouldFailover,
  type DivertInput, type FailoverInput, type RoutingPolicy,
} from "./policy"
import type { ModelRef, ProviderID } from "./provider"

const anyProvider: RoutingPolicy = { ...defaultPolicy, scope: "any-provider" }
const noCrossProvider: RoutingPolicy = { ...defaultPolicy, failover: { ...defaultPolicy.failover, crossProvider: false } }
const healthy = () => true
const only = (...up: ProviderID[]) => (provider: ProviderID) => up.includes(provider)

test("default policy keeps routing within the alias's provider", () => {
  expect(defaultPolicy).toEqual({
    scope: "own-provider",
    failover: { crossProvider: true, unavailableFailuresBeforeFailover: 3, authCooldownMs: 600_000, unavailableCooldownMs: 60_000 },
  })
})

test.each<[string, ProviderID, RoutingPolicy, (provider: ProviderID) => boolean, ProviderID[]]>([
  ["own provider, healthy", "claude-agent", defaultPolicy, healthy, ["claude-agent"]],
  ["own provider, unhealthy", "claude-agent", defaultPolicy, only("openai"), []],
  ["own provider ignores other health", "openai", defaultPolicy, only("openai"), ["openai"]],
  ["any provider, all healthy", "claude-agent", anyProvider, healthy, ["openai", "claude-agent"]],
  ["any provider skips unhealthy", "openai", anyProvider, only("claude-agent"), ["claude-agent"]],
])("eligibleProviders: %s", (_name, alias, policy, isHealthy, expected) => {
  expect(eligibleProviders(alias, policy, isHealthy)).toEqual(expected)
})

const candidate = (id: string, efforts: string[] = ["high"]): Candidate => ({ id, name: id, efforts })
const catalog = {
  openai: [candidate("gpt-6-terra", ["low", "high"]), candidate("gpt-6-sol"), candidate("gpt-6-luna"), candidate("gpt-6-astra")],
  "claude-agent": [candidate("opus", ["high", "max"]), candidate("sonnet"), candidate("haiku"), candidate("claude-fable-5-2[1m]")],
}
const input = (overrides: Partial<FailoverInput>): FailoverInput => ({
  failing: { providerID: "claude-agent", id: "opus" },
  policy: defaultPolicy,
  isHealthy: healthy,
  candidates: catalog,
  backing: { openai: "gpt-6-terra", "claude-agent": "sonnet" },
  ...overrides,
})

test.each<[string, string, ProviderID, string]>([
  ["opus → terra", "opus", "openai", "gpt-6-terra"],
  ["sonnet → sol", "sonnet", "openai", "gpt-6-sol"],
  ["versioned haiku → luna", "claude-haiku-4-5", "openai", "gpt-6-luna"],
  ["fable → astra", "claude-fable-5-2[1m]", "openai", "gpt-6-astra"],
  ["terra → opus", "gpt-6-terra", "claude-agent", "opus"],
  ["sol → sonnet", "gpt-7-sol", "claude-agent", "sonnet"],
  ["luna → haiku", "gpt-6-luna", "claude-agent", "haiku"],
  ["astra → fable", "gpt-6-astra", "claude-agent", "claude-fable-5-2[1m]"],
])("failoverTarget maps tiers: %s", (_name, id, target, expected) => {
  const from: ProviderID = target === "openai" ? "claude-agent" : "openai"
  expect(failoverTarget(input({ failing: { providerID: from, id } }))).toEqual({ providerID: target, id: expected })
})

test("failoverTarget falls back to the other provider's backing model without an equivalent", () => {
  expect(failoverTarget(input({ candidates: { ...catalog, openai: [candidate("gpt-6-terra"), candidate("gpt-6-luna")] }, failing: { providerID: "claude-agent", id: "sonnet" } })))
    .toEqual({ providerID: "openai", id: "gpt-6-terra" })
  expect(failoverTarget(input({ failing: { providerID: "claude-agent", id: "unknown-model" } })))
    .toEqual({ providerID: "openai", id: "gpt-6-terra" })
})

test("failoverTarget keeps a variant only where the target supports it", () => {
  expect(failoverTarget(input({ failing: { providerID: "openai", id: "gpt-6-terra", variant: "high" } })))
    .toEqual({ providerID: "claude-agent", id: "opus", variant: "high" })
  expect(failoverTarget(input({ failing: { providerID: "openai", id: "gpt-6-terra", variant: "low" } })))
    .toEqual({ providerID: "claude-agent", id: "opus" })
})

test.each<[string, Partial<FailoverInput>]>([
  ["cross-provider failover disabled", { policy: noCrossProvider }],
  ["other provider unhealthy", { isHealthy: only("claude-agent") }],
  ["other provider has no candidates", { candidates: { "claude-agent": catalog["claude-agent"] } }],
  ["no equivalent and backing missing", { candidates: { ...catalog, openai: [candidate("gpt-6-luna")] }, backing: {} }],
])("failoverTarget is undefined when %s", (_name, overrides) => {
  expect(failoverTarget(input(overrides))).toBeUndefined()
})

const divert = (overrides: Partial<DivertInput>): DivertInput => ({
  alias: "claude-agent",
  policy: defaultPolicy,
  isHealthy: only("openai"),
  candidates: catalog,
  backing: { openai: "gpt-6-terra", "claude-agent": "sonnet" },
  ...overrides,
})

test.each<[string, Partial<DivertInput>, ModelRef | undefined]>([
  ["down Claude sends Sonnet's tier to OpenAI", {}, { providerID: "openai", id: "gpt-6-sol" }],
  ["down OpenAI sends Terra's tier to Claude", { alias: "openai", isHealthy: only("claude-agent") }, { providerID: "claude-agent", id: "opus" }],
  ["a supported explicit effort is kept", { explicitEffort: "high" }, { providerID: "openai", id: "gpt-6-sol", variant: "high" }],
  ["an unsupported explicit effort is dropped", { explicitEffort: "max" }, { providerID: "openai", id: "gpt-6-sol" }],
  ["healthy alias provider is not diverted", { isHealthy: healthy }, undefined],
  ["any-provider scope classifies across providers instead", { policy: anyProvider }, undefined],
  ["cross-provider failover disabled", { policy: noCrossProvider }, undefined],
  ["both providers down", { isHealthy: only() }, undefined],
  ["alias without a backing model", { backing: { openai: "gpt-6-terra" } }, undefined],
])("divertTarget: %s", (_name, overrides, expected) => {
  expect(divertTarget(divert(overrides))).toEqual(expected)
})

test.each<[FailureKind, number, boolean]>([
  ["AuthExpired", 0, true],
  ["AuthExpired", 1, true],
  ["Unavailable", 2, false],
  ["Unavailable", 3, false],
  ["Unavailable", 4, true],
  ["Unavailable", 5, true],
  ["RateLimited", 10, false],
  ["Other", 10, false],
])("shouldFailover(%s, attempt %d) is %s", (kind, attempt, expected) => {
  expect(shouldFailover(kind, attempt, defaultPolicy)).toBe(expected)
})
