import { providerCatalogs, tierOf, type Candidate, type ProviderCatalogs } from "./catalog"
import type { ProviderID } from "./provider"

// Operator restrictions from the Home Manager module, applied to the classifier's answer. The classifier is
// never told about them, so it needs no retraining. IDs are the model IDs OpenCode lists, and effort names.
export type Restriction = Readonly<{ disabledModels: readonly string[]; disabledEfforts: readonly string[] }>

export const noRestriction: Restriction = { disabledModels: [], disabledEfforts: [] }

export type Pooled = Readonly<{ providerID: ProviderID; candidate: Candidate }>

export type Restricted<T> = Readonly<{
  // Undefined only when no candidate in the pool is allowed.
  entry: T | undefined
  effort: string | undefined
  // True when the classifier's model was disabled and another one was chosen instead.
  substituted: boolean
}>

// Applies the restriction to the classifier's chosen model and effort. A disabled model is replaced by the
// strongest allowed model below it in tier order (weaker, so a cheaper one); if none is below, the strongest
// allowed model overall. Lower tier index is stronger, as in `providerCatalogs`. A disabled effort is dropped,
// and so is an effort the replacement does not support.
export function restrictChoice<T extends Pooled>(
  pool: readonly T[],
  chosen: T,
  effort: string | undefined,
  restriction: Restriction,
  catalogs: ProviderCatalogs = providerCatalogs,
): Restricted<T> {
  const disabledModels = new Set(restriction.disabledModels)
  const disabledEfforts = new Set(restriction.disabledEfforts)
  const keepEffort = (candidate: Candidate) =>
    effort !== undefined && !disabledEfforts.has(effort) && candidate.efforts.includes(effort) ? effort : undefined
  if (!disabledModels.has(chosen.candidate.id)) {
    return { entry: chosen, effort: keepEffort(chosen.candidate), substituted: false }
  }
  const rank = (entry: T) => tierOf(entry.providerID, entry.candidate.id, catalogs) ?? Number.MAX_SAFE_INTEGER
  const allowed = pool.filter((entry) => !disabledModels.has(entry.candidate.id)).sort((a, b) => rank(a) - rank(b))
  const chosenRank = rank(chosen)
  const replacement = allowed.find((entry) => rank(entry) > chosenRank) ?? allowed[0]
  return { entry: replacement, effort: replacement && keepEffort(replacement.candidate), substituted: true }
}
