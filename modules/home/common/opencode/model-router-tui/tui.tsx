import { Plugin } from "@opencode/plugin/tui"
import { routerConfig } from "../model-router/config"
import { initialHealth, probe, shouldPoll, step } from "./health"
import { routedModel } from "./model"
import { showRouterNotices } from "./notices"

const intervalMs = 20_000

export default Plugin.define({
  id: "local.routed-model",
  setup(ctx) {
    // Without the classifier, Claude Auto silently falls back to one model.
    let health = initialHealth
    let stopped = false
    const poll = async () => {
      const next = step(health, await probe(routerConfig.port))
      health = next.state
      if (stopped) return
      if (next.event === "down") {
        ctx.ui.toast.show({
          variant: "warning",
          title: "Model router offline",
          message: `Classifier on 127.0.0.1:${routerConfig.port} is unreachable; Auto models use their fallback. Check: systemctl --user status decision-model-server`,
          duration: 15_000,
        })
      } else if (next.event === "recovered") {
        ctx.ui.toast.show({ variant: "success", message: "Model router classifier is back online." })
      }
    }
    const timer = shouldPoll() ? setInterval(poll, intervalMs) : undefined
    if (timer) void poll()
    const stopNotices = showRouterNotices(ctx)
    const slot = ctx.ui.slot({
      append: "sidebar.content",
      render: ({ sessionID }) => (
        <text fg={ctx.theme.text.base}>Last response model: {routedModel(ctx.data.session.message.list(sessionID))}</text>
      ),
    })
    return () => {
      stopped = true
      clearInterval(timer)
      stopNotices()
      if (typeof slot === "function") slot()
    }
  },
})
