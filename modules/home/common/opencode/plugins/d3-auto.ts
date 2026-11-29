import { Plugin } from "@opencode/plugin"
import { candidates, decision, type Candidate, type Decision } from "../d3-selector/policy"
import { selectEffort, selectRoute } from "../d3-selector/transport"

export function createD3Auto(port = 8000, budget = 5000, deps = { now: Date.now, selectRoute, selectEffort }) {
return Plugin.define({
  id: "local.d3-auto",
  async setup(ctx) {
    const turns = new Map<string, { id: string; explicit: boolean; deadline: number; route: Promise<{ selected: Decision; snapshot: Candidate[] }>; effort?: Promise<string | undefined> }>()
    let available: Candidate[] = []
    let ownsAuto = false
    await ctx.model.transform((models) => {
      ownsAuto = false
      available = []
      available = candidates(models.list("openai"))
      const base = available[0] && models.get("openai", available[0].id)
      if (!base) return
      if (models.get("openai", "auto")) return
      models.update("openai", "auto", (model) => {
        Object.assign(model, structuredClone(base), { name: "Auto" })
        ownsAuto = true
      })
    })
    await ctx.session.hook("experimental.model.resolve", async (event) => {
      if (!ownsAuto || event.kind !== "primary" || event.model.providerID !== "openai" || event.model.id !== "auto") return
      let user
      try {
        user = (await ctx.session.context({ sessionID: event.sessionID })).findLast((message) =>
          message.type === "user" || message.type === "synthetic" || message.type === "idle")
      } catch {
        return
      }
      if (!ownsAuto || user?.type !== "user" || !user.text.trim()) return
      let turn = turns.get(event.sessionID)
      if (!turn || turn.id !== user.id) {
        // Reads replay invalidated native registries; they do not fetch upstream.
        // Capture the whole candidate set once, including effort support.
        const text = user.text
        const deadline = deps.now() + budget
        const route = (async () => {
          try {
            const snapshot = candidates((await ctx.model.list()).data)
            const selected = await deps.selectRoute(text, snapshot, event.model.variant === "default" ? undefined : event.model.variant, port, deadline)
            // An explicit effort belongs to this resolve, not the cached auto choice.
            if (selected && event.model.variant && event.model.variant !== "default") return { selected: { model: selected.model }, snapshot }
            return { selected, snapshot }
          } catch { return { selected: undefined, snapshot: [] } }
        })()
        turn = { id: user.id, explicit: !!event.model.variant && event.model.variant !== "default", deadline, route }
        turns.delete(event.sessionID)
        turns.set(event.sessionID, turn)
        if (turns.size > 256) turns.delete(turns.keys().next().value!)
      }
      const { selected, snapshot } = await turn.route
      if (!ownsAuto || turns.get(event.sessionID) !== turn || !selected) return
      const explicit = event.model.variant === "default" ? undefined : event.model.variant
      const original = snapshot.find((candidate) => candidate.id === selected.model)
      if (!explicit && turn.explicit && original && original.efforts.length) {
        turn.effort ??= deps.selectEffort(user.text, original, port, turn.deadline)
      }
      const effort = explicit ?? selected.effort ?? (turn.effort && await turn.effort)
      try {
        const latest = (await ctx.session.context({ sessionID: event.sessionID })).findLast((message) =>
          message.type === "user" || message.type === "synthetic" || message.type === "idle")
        if (latest?.type !== "user" || latest.id !== turn.id || !ownsAuto || turns.get(event.sessionID) !== turn) return
        const current = candidates((await ctx.model.list()).data, true).find((candidate) => candidate.id === selected.model)
        if (!ownsAuto || turns.get(event.sessionID) !== turn || !current) return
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

export default createD3Auto()
