import { expect, test } from "bun:test"
import { providerCatalogs, type Candidate, type ProviderCatalogs } from "./catalog"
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

test.each<[string, RoutingPolicy, (provider: ProviderID) => boolean, ProviderID[]]>([
  ["own provider, healthy", defaultPolicy, healthy, ["claude-agent"]],
  ["own provider, unhealthy", defaultPolicy, only(), []],
  ["any provider, healthy", anyProvider, healthy, ["claude-agent"]],
  ["any provider skips unhealthy", anyProvider, only(), []],
])("eligibleProviders: %s", (_name, policy, isHealthy, expected) => {
  expect(eligibleProviders("claude-agent", policy, isHealthy)).toEqual(expected)
})

const candidate = (id: string, efforts: string[] = ["high"]): Candidate => ({ id, name: id, efforts })
const claude = [candidate("opus", ["high", "max"]), candidate("sonnet"), candidate("haiku"), candidate("claude-fable-5-2[1m]")]

test("with only the configured provider there is never a failover or divert target", () => {
  const shared = { policy: defaultPolicy, isHealthy: only(), candidates: { "claude-agent": claude }, backing: { "claude-agent": "sonnet" } }
  expect(failoverTarget({ ...shared, failing: { providerID: "claude-agent", id: "opus" } })).toBeUndefined()
  expect(divertTarget({ ...shared, alias: "claude-agent" })).toBeUndefined()
})

// Cross-provider failover is generic; a synthetic second provider stands in for a future one. Its ID is cast, so
// tables naming both providers are built from entries: as literals, TypeScript would see a duplicate key.
const open = "open-models" as ProviderID
const byProvider = <T>(...entries: [ProviderID, T][]): Record<ProviderID, T> => Object.fromEntries(entries) as Record<ProviderID, T>
const catalogs: ProviderCatalogs = byProvider(["claude-agent", providerCatalogs["claude-agent"]], [open, {
  families: ["large", "medium", "small"],
  difficultyFamilies: ["small", "medium", "large"],
  effortSetting: "effort",
  release: (id: string) => {
    const match = /^open-(large|medium|small)$/.exec(id)
    return match ? { family: match[1], version: [1] } : undefined
  },
}])
const catalog = byProvider<readonly Candidate[]>(
  ["claude-agent", claude],
  [open, [candidate("open-large", ["low", "high"]), candidate("open-medium"), candidate("open-small")]],
)
const backing = byProvider(["claude-agent", "sonnet"], [open, "open-medium"])
const input = (overrides: Partial<FailoverInput>): FailoverInput => ({
  failing: { providerID: "claude-agent", id: "opus" },
  policy: defaultPolicy,
  isHealthy: healthy,
  candidates: catalog,
  backing,
  catalogs,
  ...overrides,
})

test.each<[string, ModelRef, ModelRef]>([
  ["opus → large", { providerID: "claude-agent", id: "opus" }, { providerID: open, id: "open-large" }],
  ["versioned haiku → small", { providerID: "claude-agent", id: "claude-haiku-4-5" }, { providerID: open, id: "open-small" }],
  ["large → opus", { providerID: open, id: "open-large" }, { providerID: "claude-agent", id: "opus" }],
  ["medium → sonnet", { providerID: open, id: "open-medium" }, { providerID: "claude-agent", id: "sonnet" }],
])("failoverTarget maps tiers by family position: %s", (_name, failing, expected) => {
  expect(failoverTarget(input({ failing }))).toEqual(expected)
})

test("failoverTarget falls back to the other provider's backing model without a tier equivalent", () => {
  expect(failoverTarget(input({ failing: { providerID: "claude-agent", id: "claude-fable-5-2[1m]" } })))
    .toEqual({ providerID: open, id: "open-medium" })
  expect(failoverTarget(input({ failing: { providerID: "claude-agent", id: "unknown-model" } })))
    .toEqual({ providerID: open, id: "open-medium" })
})

test("failoverTarget keeps a variant only where the target supports it", () => {
  expect(failoverTarget(input({ failing: { providerID: open, id: "open-large", variant: "high" } })))
    .toEqual({ providerID: "claude-agent", id: "opus", variant: "high" })
  expect(failoverTarget(input({ failing: { providerID: open, id: "open-large", variant: "low" } })))
    .toEqual({ providerID: "claude-agent", id: "opus" })
})

test.each<[string, Partial<FailoverInput>]>([
  ["cross-provider failover disabled", { policy: noCrossProvider }],
  ["other provider unhealthy", { isHealthy: only("claude-agent") }],
  ["other provider has no candidates", { candidates: { "claude-agent": claude } }],
  ["no equivalent and backing missing", { candidates: { ...catalog, [open]: [candidate("open-small")] }, backing: {} }],
])("failoverTarget is undefined when %s", (_name, overrides) => {
  expect(failoverTarget(input(overrides))).toBeUndefined()
})

const divert = (overrides: Partial<DivertInput>): DivertInput => ({
  alias: "claude-agent",
  policy: defaultPolicy,
  isHealthy: only(open),
  candidates: catalog,
  backing,
  catalogs,
  ...overrides,
})

test.each<[string, Partial<DivertInput>, ModelRef | undefined]>([
  ["down Claude sends Sonnet's tier to the other provider", {}, { providerID: open, id: "open-medium" }],
  ["a supported explicit effort is kept", { explicitEffort: "high" }, { providerID: open, id: "open-medium", variant: "high" }],
  ["an unsupported explicit effort is dropped", { explicitEffort: "max" }, { providerID: open, id: "open-medium" }],
  ["healthy alias provider is not diverted", { isHealthy: healthy }, undefined],
  ["any-provider scope classifies across providers instead", { policy: anyProvider }, undefined],
  ["cross-provider failover disabled", { policy: noCrossProvider }, undefined],
  ["both providers down", { isHealthy: only() }, undefined],
  ["alias without a backing model", { backing: { [open]: "open-medium" } }, undefined],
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
