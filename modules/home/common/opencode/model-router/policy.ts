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

export function candidates(models: readonly CatalogModel[], includeOlder = false, provider: "openai" | "claude-agent" = "openai"): Candidate[] {
  const families = provider === "openai" ? ["terra", "sol", "luna", "astra"] : ["opus", "sonnet", "haiku", "fable"]
  const latest = new Map<string, { candidate: Candidate; version: number[] }>()
  const eligible: Candidate[] = []
  for (const model of models
    .filter((model) => model.providerID === provider && model.enabled &&
      model.id === model.modelID && model.id !== "auto" && model.id !== "d3-auto" &&
      (model.type === undefined || model.type === "chat") &&
      (model.status === undefined || model.status === "active") && model.capabilities.tools &&
      model.capabilities.input.includes("text") && model.capabilities.output.includes("text"))) {
    // Claude Agent exposes moving family aliases and some versioned releases.
    const match = provider === "openai"
      ? /^gpt-(\d+(?:\.\d+)*)-(terra|sol|luna|astra)$/.exec(model.id)
      : /^(?:(opus|sonnet|haiku|fable)|claude-(opus|sonnet|haiku|fable)-(\d+(?:-\d+)*)(?:\[1m\])?)$/.exec(model.id)
    if (!match) continue
    const family = provider === "openai" ? match[2] : match[1] || match[2]
    const version = provider === "openai" ? match[1].split(".").map(Number)
      : match[1] ? [Number.MAX_SAFE_INTEGER] : match[3].split("-").map(Number)
    // Dated snapshots are not standard releases.
    if (provider === "claude-agent" && !match[1] && (version.length > 2 || version.some((part) => part >= 100))) continue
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
  return families.flatMap((family) => {
    const candidate = latest.get(family)?.candidate
    return candidate ? [candidate] : []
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
