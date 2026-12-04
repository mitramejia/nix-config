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

const families: Readonly<Record<ProviderID, readonly string[]>> = {
  openai: ["terra", "sol", "luna", "astra"],
  "claude-agent": ["opus", "sonnet", "haiku", "fable"],
}

type Release = { family: string; version: number[] }

function release(provider: ProviderID, id: string): Release | undefined {
  if (provider === "openai") {
    const match = /^gpt-(\d+(?:\.\d+)*)-(terra|sol|luna|astra)$/.exec(id)
    return match ? { family: match[2], version: match[1].split(".").map(Number) } : undefined
  }
  // Claude Agent exposes moving family aliases and some versioned releases.
  const match = /^(?:(opus|sonnet|haiku|fable)|claude-(opus|sonnet|haiku|fable)-(\d+(?:-\d+)*)(?:\[1m\])?)$/.exec(id)
  if (!match) return undefined
  if (match[1]) return { family: match[1], version: [Number.MAX_SAFE_INTEGER] }
  const version = match[3].split("-").map(Number)
  // Dated snapshots are not standard releases.
  if (version.length > 2 || version.some((part) => part >= 100)) return undefined
  return { family: match[2], version }
}

export const familyOf = (provider: ProviderID, id: string): string | undefined => release(provider, id)?.family

export function candidates(models: readonly CatalogModel[], includeOlder = false, provider: ProviderID = "openai"): Candidate[] {
  const latest = new Map<string, { candidate: Candidate; version: number[] }>()
  const eligible: Candidate[] = []
  for (const model of models
    .filter((model) => model.providerID === provider && model.enabled &&
      model.id === model.modelID && model.id !== "auto" && model.id !== "d3-auto" &&
      (model.type === undefined || model.type === "chat") &&
      (model.status === undefined || model.status === "active") && model.capabilities.tools &&
      model.capabilities.input.includes("text") && model.capabilities.output.includes("text"))) {
    const parsed = release(provider, model.id)
    if (!parsed) continue
    const { family, version } = parsed
    const candidate: Candidate = {
      id: model.id, name: model.name,
      cost: model.cost?.find((item) => item.tier === undefined && Number.isFinite(item.input) && Number.isFinite(item.output) && item.input >= 0 && item.output >= 0),
      efforts: [...new Set(model.variants
        .filter((variant) => typeof variant.settings?.[provider === "openai" ? "reasoningEffort" : "effort"] === "string")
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
  return families[provider].flatMap((family) => {
    const candidate = latest.get(family)?.candidate
    return candidate ? [candidate] : []
  })
}
