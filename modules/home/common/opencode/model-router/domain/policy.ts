import { providerCatalogs, tierOf, type Candidate, type ProviderCatalogs } from "./catalog"
import type { FailureKind } from "./failure"
import { providers, type ModelRef, type ProviderID } from "./provider"

export type RoutingPolicy = Readonly<{
  scope: "own-provider" | "any-provider"
  failover: Readonly<{
    crossProvider: boolean
    // Failed requests in a row an Unavailable provider gets before the session leaves it.
    unavailableFailuresBeforeFailover: number
    authCooldownMs: number
    unavailableCooldownMs: number
  }>
}>

export const defaultPolicy: RoutingPolicy = {
  scope: "own-provider",
  failover: { crossProvider: true, unavailableFailuresBeforeFailover: 3, authCooldownMs: 10 * 60 * 1000, unavailableCooldownMs: 60 * 1000 },
}

export type HealthCheck = (provider: ProviderID) => boolean

export function eligibleProviders(alias: ProviderID, policy: RoutingPolicy, isHealthy: HealthCheck): ProviderID[] {
  return (policy.scope === "own-provider" ? [alias] : [...providers]).filter(isHealthy)
}

export type FailoverInput = Readonly<{
  failing: ModelRef
  policy: RoutingPolicy
  isHealthy: HealthCheck
  candidates: Readonly<Partial<Record<ProviderID, readonly Candidate[]>>>
  backing: Readonly<Partial<Record<ProviderID, string>>>
  // The providers to fail over between and their tiers; the configured ones unless a test supplies others.
  catalogs?: ProviderCatalogs
}>

// Failures worth failing over are provider-level, so only another provider can help: the first healthy one's
// model at the same tier, else its alias's backing model. With a single provider there is never a target.
export function failoverTarget({ failing, policy, isHealthy, candidates, backing, catalogs = providerCatalogs }: FailoverInput): ModelRef | undefined {
  if (!policy.failover.crossProvider) return undefined
  const tier = tierOf(failing.providerID, failing.id, catalogs)
  // `boolean` stops TypeScript inferring a type guard that narrows a single configured provider to `never`.
  const others = (Object.keys(catalogs) as ProviderID[])
    .filter((provider): boolean => provider !== failing.providerID && isHealthy(provider))
  for (const provider of others) {
    const available = candidates[provider] ?? []
    const chosen = available.find((candidate) => tier !== undefined && tierOf(provider, candidate.id, catalogs) === tier)
      ?? available.find((candidate) => candidate.id === backing[provider])
    if (!chosen) continue
    const variant = failing.variant && chosen.efforts.includes(failing.variant) ? failing.variant : undefined
    return { providerID: provider, id: chosen.id, ...(variant ? { variant } : {}) }
  }
  return undefined
}

export type DivertInput = Omit<FailoverInput, "failing"> & Readonly<{ alias: ProviderID; explicitEffort?: string }>

// Own-provider routing has nothing to offer a new session while the alias's provider is down, so it starts on
// the failover target of the alias's backing model instead of spending its first request on a known failure.
export function divertTarget({ alias, explicitEffort, ...rest }: DivertInput): ModelRef | undefined {
  const backing = rest.backing[alias]
  if (rest.policy.scope !== "own-provider" || rest.isHealthy(alias) || !backing) return undefined
  return failoverTarget({ ...rest, failing: { providerID: alias, id: backing, ...(explicitEffort ? { variant: explicitEffort } : {}) } })
}

// `attempt` is OpenCode's retry attempt: the request that just failed is attempt - 1.
export function shouldFailover(kind: FailureKind, attempt: number, policy: RoutingPolicy): boolean {
  if (kind === "AuthExpired") return true
  if (kind === "Unavailable") return attempt - 1 >= policy.failover.unavailableFailuresBeforeFailover
  return false
}
