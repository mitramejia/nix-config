// Domain policy: no OpenCode, transport, or runtime dependencies.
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

export type Decision = Readonly<{ model: string; effort?: string }> | undefined

export function candidates(models: readonly CatalogModel[], includeOlder = false): Candidate[] {
  const families = ["terra", "sol", "luna", "astra"] as const
  const latest = new Map<string, { model: CatalogModel; version: number[] }>()
  const eligible: Candidate[] = []
  for (const model of models
    .filter((model) => model.providerID === "openai" && model.enabled &&
      model.id === model.modelID && model.id !== "auto" && model.id !== "d3-auto" &&
      (model.type === undefined || model.type === "chat") &&
      (model.status === undefined || model.status === "active") && model.capabilities.tools &&
      model.capabilities.input.includes("text") && model.capabilities.output.includes("text"))) {
    // Exact standard release IDs only: no dated snapshots, aliases or specialist suffixes.
    const match = /^gpt-(\d+(?:\.\d+)*)-(terra|sol|luna|astra)$/.exec(model.id)
    if (!match) continue
    eligible.push({
      id: model.id, name: model.name,
      cost: model.cost?.find((item) => item.tier === undefined && Number.isFinite(item.input) && Number.isFinite(item.output) && item.input >= 0 && item.output >= 0),
      efforts: [...new Set(model.variants
        .filter((variant) => typeof variant.settings?.reasoningEffort === "string")
        .map((variant) => variant.id))],
    })
    const version = match[1].split(".").map(Number)
    const previous = latest.get(match[2])
    const compare = previous && Array.from({ length: Math.max(version.length, previous.version.length) },
      (_, i) => (version[i] ?? 0) - (previous.version[i] ?? 0)).find((n) => n !== 0)
    if (!previous || (compare ?? 0) > 0 || (compare === undefined && model.id < previous.model.id)) {
      latest.set(match[2], { model, version })
    }
  }
  if (includeOlder) return eligible
  return families.flatMap((family) => {
    const model = latest.get(family)?.model
    return model ? [{
      id: model.id,
      name: model.name,
      cost: model.cost?.find((item) => item.tier === undefined && Number.isFinite(item.input) && Number.isFinite(item.output) && item.input >= 0 && item.output >= 0),
      efforts: [...new Set(model.variants
        .filter((variant) => typeof variant.settings?.reasoningEffort === "string")
        .map((variant) => variant.id))],
    }] : []
  })
}

export function decision(candidate: Candidate | undefined, selectedEffort: string | undefined, explicitEffort?: string): Decision {
  if (!candidate) return undefined
  const effort = explicitEffort && candidate.efforts.includes(explicitEffort)
    ? explicitEffort
    : !explicitEffort && selectedEffort && candidate.efforts.includes(selectedEffort)
      ? selectedEffort
      : undefined
  return { model: candidate.id, ...(effort ? { effort } : {}) }
}
