import type { ProviderID } from "./provider"

export type Candidate = Readonly<{
  id: string
  name: string
  efforts: readonly string[]
  cost?: Readonly<{ input: number; output: number }>
}>

export type CatalogModel = Readonly<{
  id: string
  modelID: string
  providerID: string
  name: string
  type?: string
  status?: string
  enabled: boolean
  cost?: readonly Readonly<{ input: number; output: number; tier?: unknown }>[]
  capabilities: Readonly<{ tools: boolean; input: readonly string[]; output: readonly string[] }>
  variants: readonly Readonly<{ id: string; settings?: Readonly<Record<string, unknown>> }>[]
}>

export type Release = Readonly<{ family: string; version: readonly number[] }>

// How one provider's models are read. Adding a provider is an entry in `providerCatalogs`, not new branching.
export type ProviderCatalog = Readonly<{
  // Model families in tier order, which is also the order the alias offers them in. Families at the same
  // position in two providers are the same tier, so a failover substitutes one for the other.
  families: readonly string[]
  // The family that backs the provider's alias when available; else the first available family does.
  backingFamily?: string
  // The family each difficulty band routes to, from routine to hard. Not `families`: that is failover tier
  // order and lists every family, including ones that are not reasoning tiers.
  difficultyFamilies: readonly [string, string, string]
  // The family a task that produces prose routes to, whatever its difficulty; none means no override.
  proseFamily?: string
  // The variant setting whose presence makes a variant an effort.
  effortSetting: string
  // A standard release's family and version; undefined for snapshots, previews, specialists and unknown IDs.
  release: (id: string) => Release | undefined
}>

export type ProviderCatalogs = Readonly<Record<ProviderID, ProviderCatalog>>

// Claude Agent exposes moving family aliases and some versioned releases.
function claudeRelease(id: string): Release | undefined {
  const match = /^(?:(opus|sonnet|haiku|fable)|claude-(opus|sonnet|haiku|fable)-(\d+(?:-\d+)*)(?:\[1m\])?)$/.exec(id)
  if (!match) return undefined
  if (match[1]) return { family: match[1], version: [Number.MAX_SAFE_INTEGER] }
  const version = match[3].split("-").map(Number)
  // Dated snapshots are not standard releases.
  if (version.length > 2 || version.some((part) => part >= 100)) return undefined
  return { family: match[2], version }
}

export const providerCatalogs: ProviderCatalogs = {
  "claude-agent": {
    families: ["opus", "sonnet", "haiku", "fable"], backingFamily: "sonnet",
    difficultyFamilies: ["haiku", "sonnet", "opus"], proseFamily: "fable",
    effortSetting: "effort", release: claudeRelease,
  },
}

export const familyOf = (provider: ProviderID, id: string, catalogs: ProviderCatalogs = providerCatalogs): string | undefined =>
  catalogs[provider]?.release(id)?.family

// A model's tier: its family's position in its provider's tier order.
export function tierOf(provider: ProviderID, id: string, catalogs: ProviderCatalogs = providerCatalogs): number | undefined {
  const family = familyOf(provider, id, catalogs)
  const tier = family === undefined ? -1 : catalogs[provider].families.indexOf(family)
  return tier < 0 ? undefined : tier
}

// A display name with the version its ID carries: "Fable" for `claude-fable-5-2[1m]` → "Fable 5.2". Names that
// already contain a number, and IDs without a version, are left alone.
export function versionedName(id: string, name: string): string {
  if (/\d/.test(name)) return name
  const match = /-(\d{1,2})(?:-(\d{1,2}))?(?=$|[-[])/.exec(id)
  return match ? `${name} ${match[1]}${match[2] ? `.${match[2]}` : ""}` : name
}

// The candidate an alias clones: its provider's backing family when available, else the first candidate.
export function aliasBacking(
  available: readonly Candidate[],
  provider: ProviderID,
  catalogs: ProviderCatalogs = providerCatalogs,
): Candidate | undefined {
  const { backingFamily } = catalogs[provider]
  return available.find((candidate) => backingFamily !== undefined && familyOf(provider, candidate.id, catalogs) === backingFamily)
    ?? available[0]
}

// The candidate a wanted family routes to: that family's own when the alias considers one, else the nearest
// family in difficulty order. A tie escalates, because under-serving a hard task costs more than over-serving
// an easy one. A family outside that order, such as the prose family, has no neighbours: it resolves to itself
// or to nothing, leaving the caller to fall back to the difficulty band.
export function familyCandidate(
  available: readonly Candidate[],
  family: string,
  provider: ProviderID,
  catalogs: ProviderCatalogs = providerCatalogs,
): Candidate | undefined {
  const order = catalogs[provider]?.difficultyFamilies ?? []
  const wanted = order.indexOf(family)
  const search = wanted < 0
    ? [family]
    : order
      .map((name, index) => ({ name, index }))
      .sort((a, b) => Math.abs(a.index - wanted) - Math.abs(b.index - wanted) || b.index - a.index)
      .map(({ name }) => name)
  for (const name of search) {
    const candidate = available.find((item) => familyOf(provider, item.id, catalogs) === name)
    if (candidate) return candidate
  }
  return undefined
}

export function candidates(
  models: readonly CatalogModel[],
  includeOlder: boolean,
  provider: ProviderID,
  catalogs: ProviderCatalogs = providerCatalogs,
): Candidate[] {
  const catalog = catalogs[provider]
  if (!catalog) return []
  const latest = new Map<string, { candidate: Candidate; version: readonly number[] }>()
  const eligible: Candidate[] = []
  for (const model of models
    .filter((model) => model.providerID === provider && model.enabled &&
      model.id === model.modelID && model.id !== "auto" && model.id !== "d3-auto" &&
      (model.type === undefined || model.type === "chat") &&
      (model.status === undefined || model.status === "active") && model.capabilities.tools &&
      model.capabilities.input.includes("text") && model.capabilities.output.includes("text"))) {
    const parsed = catalog.release(model.id)
    if (!parsed) continue
    const { family, version } = parsed
    const candidate: Candidate = {
      id: model.id, name: model.name,
      cost: model.cost?.find((item) => item.tier === undefined && Number.isFinite(item.input) && Number.isFinite(item.output) && item.input >= 0 && item.output >= 0),
      efforts: [...new Set(model.variants
        .filter((variant) => typeof variant.settings?.[catalog.effortSetting] === "string")
        .map((variant) => variant.id))],
    }
    eligible.push(candidate)
    const previous = latest.get(family)
    const compare = previous && Array.from({ length: Math.max(version.length, previous.version.length) },
      (_, i) => (version[i] ?? 0) - (previous.version[i] ?? 0)).find((n) => n !== 0)
    if (!previous || (compare ?? 0) > 0 || (compare === undefined && model.id < previous.candidate.id)) {
      latest.set(family, { candidate, version })
    }
  }
  if (includeOlder) return eligible
  return catalog.families.flatMap((family) => {
    const candidate = latest.get(family)?.candidate
    return candidate ? [candidate] : []
  })
}
