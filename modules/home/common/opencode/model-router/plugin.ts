import { Plugin } from "@opencode/plugin"
import { candidates, decision, routerConfig, selectRoute, type Candidate, type CatalogModel } from "./index"

type Provider = "openai" | "claude-agent"
type Ref = { providerID: string; id: string; variant?: string }
const providers: readonly Provider[] = ["openai", "claude-agent"]

export function createModelRouter(port = routerConfig.port, budget = routerConfig.budgetMs, deps = { now: Date.now, selectRoute }) {
return Plugin.define({
  id: "local.model-router",
  async setup(ctx) {
    // One routing decision per session; later turns reuse it, never reclassify.
    const pins = new Map<string, Promise<Ref | undefined>>()
    const ownsAuto = new Map<Provider, string>()
    const owned = (ref: Ref | null | undefined): Provider | undefined =>
      ref?.id === "auto" && providers.includes(ref.providerID as Provider) && ownsAuto.has(ref.providerID as Provider)
        ? ref.providerID as Provider : undefined

    await ctx.model.transform((models) => {
      ownsAuto.clear()
      for (const provider of providers) {
        const available = candidates(models.list(provider), false, provider)
        // Claude Auto's fallback is Sonnet, not the costliest family; Codex Auto keeps its first family.
        const backing = (provider === "claude-agent" && available.find((item) => /sonnet/.test(item.id))) || available[0]
        const base = backing && models.get(provider, backing.id)
        if (!base || models.get(provider, "auto")) continue
        models.update(provider, "auto", (model) => {
          Object.assign(model, structuredClone(base), { name: provider === "openai" ? "Codex Auto" : "Claude Auto" })
          ownsAuto.set(provider, base.id)
        })
      }
    })

    // The selection OpenCode will use for this session: stored model, then agent model, then default.
    async function effective(sessionID: string) {
      const session = await ctx.session.get({ sessionID })
      if (session.model) return session.model as Ref
      if (session.agent) {
        const agent = (await ctx.agent.get({ agentID: session.agent })).data
        if (agent?.model) return agent.model as Ref
      }
      const fallback = (await ctx.model.default()).data
      return fallback && { providerID: fallback.providerID, id: fallback.id }
    }

    async function route(text: string, alias: Provider, explicit: string | undefined): Promise<Ref | undefined> {
      const models = (await ctx.model.list()).data as readonly CatalogModel[]
      // Only providers present in the live inventory contribute candidates.
      const snapshot: (Candidate & { providerID: Provider })[] = providers.flatMap((provider) =>
        candidates(models, false, provider).map((candidate) => ({ ...candidate, providerID: provider })))
      let selected
      try {
        selected = await deps.selectRoute(text, snapshot, explicit, port, deps.now() + budget)
      } catch { selected = undefined }
      // Family ID patterns are disjoint across providers, so an ID names one candidate.
      const chosen = snapshot.find((candidate) => candidate.id === selected?.model)
      if (selected && chosen) {
        const pinned = decision(chosen, selected.effort, explicit)!
        return { providerID: chosen.providerID, id: pinned.model, ...(pinned.effort ? { variant: pinned.effort } : {}) }
      }
      // Classifier failure: the alias's exact backing model, still in its own provider.
      const backing = ownsAuto.get(alias)
      const base = candidates(models, true, alias).find((candidate) => candidate.id === backing)
      if (!base) return undefined
      const variant = explicit && models.find((model) => model.providerID === alias && model.id === base.id)
        ?.variants.some((item) => item.id === explicit) ? explicit : undefined
      return { providerID: alias, id: base.id, ...(variant ? { variant } : {}) }
    }

    // Runs before the prompt is admitted, so a switch applies to this same message.
    await ctx.session.hook("prompt", async (event) => {
      const { sessionID } = event
      try {
        const current = await effective(sessionID)
        const alias = owned(current)
        if (!alias || !current) return
        let pin = pins.get(sessionID)
        if (!pin) {
          const text = event.prompt.text
          if (!text.trim()) return
          const explicit = current.variant && current.variant !== "default" ? current.variant : undefined
          // Claimed synchronously so concurrent prompts share one decision.
          pin = (async () => {
            // Only a session's first real prompt is classified; restarts never reroute later turns.
            const history = await ctx.session.context({ sessionID })
            if (history.some((message) => message.type === "user")) return undefined
            return route(text, alias, explicit)
          })().catch(() => undefined)
          pins.set(sessionID, pin)
          if (pins.size > routerConfig.maxPinnedSessions) pins.delete(pins.keys().next().value!)
        }
        const target = await pin
        if (!target || !owned(await effective(sessionID))) return
        await ctx.session.switchModel({
          sessionID: sessionID as Parameters<typeof ctx.session.switchModel>[0]["sessionID"],
          model: target as Parameters<typeof ctx.session.switchModel>[0]["model"],
        })
      } catch { return }
    })
  },
})
}

export default createModelRouter()
