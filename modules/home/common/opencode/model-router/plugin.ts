import { Plugin } from "@opencode/plugin"
import { candidates, decision, routerConfig, selectEffort, selectRoute, type Candidate, type Decision } from "./index"

export function createModelRouter(port = routerConfig.port, budget = routerConfig.budgetMs, deps = { now: Date.now, selectRoute, selectEffort }) {
return Plugin.define({
  id: "local.model-router",
  async setup(ctx) {
    const turns = new Map<string, { id: string; explicit: boolean; deadline: number; route: Promise<{ selected: Decision; snapshot: Candidate[] }>; effort?: Promise<string | undefined> }>()
    const ownsAuto = new Map<"openai" | "claude-agent", string>()
    await ctx.model.transform((models) => {
      ownsAuto.clear()
      for (const provider of ["openai", "claude-agent"] as const) {
        const available = candidates(models.list(provider), false, provider)
        const base = available[0] && models.get(provider, available[0].id)
        if (!base || models.get(provider, "auto")) continue
        models.update(provider, "auto", (model) => {
          Object.assign(model, structuredClone(base), { name: provider === "openai" ? "Codex Auto" : "Claude Auto" })
          ownsAuto.set(provider, base.id)
        })
      }
    })
    await ctx.session.hook("experimental.model.resolve", async (event) => {
      const provider = event.model.providerID === "openai" ? "openai" : event.model.providerID === "claude-agent" ? "claude-agent" : undefined
      if (!provider || !ownsAuto.has(provider) || event.kind !== "primary" || event.model.id !== "auto") return
      const key = `${provider}:${event.sessionID}`
      let user
      try {
        user = (await ctx.session.context({ sessionID: event.sessionID })).findLast((message) =>
          message.type === "user" || message.type === "synthetic" || message.type === "idle")
      } catch {
        return
      }
      if (!ownsAuto.has(provider) || user?.type !== "user" || !user.text.trim()) return
      let turn = turns.get(key)
      if (!turn || turn.id !== user.id) {
        // Reads replay invalidated native registries; they do not fetch upstream.
        // Capture the whole candidate set once, including effort support.
        const text = user.text
        const deadline = deps.now() + budget
        const route = (async () => {
          try {
            const snapshot = candidates((await ctx.model.list()).data, false, provider)
            const selected = await deps.selectRoute(text, snapshot, event.model.variant === "default" ? undefined : event.model.variant, port, deadline)
            // An explicit effort belongs to this resolve, not the cached auto choice.
            if (selected && event.model.variant && event.model.variant !== "default") return { selected: { model: selected.model }, snapshot }
            return { selected, snapshot }
          } catch { return { selected: undefined, snapshot: [] } }
        })()
        turn = { id: user.id, explicit: !!event.model.variant && event.model.variant !== "default", deadline, route }
        turns.delete(key)
        turns.set(key, turn)
        if (turns.size > routerConfig.maxCachedTurns) turns.delete(turns.keys().next().value!)
      }
      const { selected, snapshot } = await turn.route
      if (!ownsAuto.has(provider) || turns.get(key) !== turn) return
      const explicit = event.model.variant === "default" ? undefined : event.model.variant
      const original = snapshot.find((candidate) => candidate.id === selected?.model)
      if (!explicit && turn.explicit && original && original.efforts.length) {
        turn.effort ??= deps.selectEffort(user.text, original, port, turn.deadline)
      }
      const effort = explicit ?? selected?.effort ?? (turn.effort && await turn.effort)
      try {
        const latest = (await ctx.session.context({ sessionID: event.sessionID })).findLast((message) =>
          message.type === "user" || message.type === "synthetic" || message.type === "idle")
        if (latest?.type !== "user" || latest.id !== turn.id || !ownsAuto.has(provider) || turns.get(key) !== turn) return
        const models = (await ctx.model.list()).data
        const backing = ownsAuto.get(provider)
        // Only substitute the exact model copied into our alias, never another
        // candidate or a native alias. A missing/disabled backing stays unknown.
        const alias = models.find((model) => model.providerID === provider && model.id === "auto")
        const id = selected?.model ?? (alias?.modelID === backing ? backing : undefined)
        const current = candidates(models, true, provider).find((candidate) => candidate.id === id)
        if (!ownsAuto.has(provider) || turns.get(key) !== turn || !current) return
        if (!selected) {
          const base = models.find((model) => model.providerID === provider && model.id === current.id)
          event.model = {
            providerID: event.model.providerID,
            id: current.id as typeof event.model.id,
            ...(explicit && base?.variants.some((variant) => variant.id === explicit) ? { variant: event.model.variant } : {}),
          }
          return
        }
        if (effort && original?.efforts.includes(effort) && !current.efforts.includes(effort)) return
        const route = decision(current, effort, explicit)
        if (!route) return
        event.model = {
          providerID: event.model.providerID,
          id: route.model as typeof event.model.id,
          ...(route.effort ? { variant: route.effort as NonNullable<typeof event.model.variant> } : {}),
        }
      } catch { return }
    })
  },
})
}

export default createModelRouter()
