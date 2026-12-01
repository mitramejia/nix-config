import { Plugin } from "@opencode/plugin/tui"
import { routedModel } from "./model"

export default Plugin.define({
  id: "local.routed-model",
  setup(ctx) {
    return ctx.ui.slot({
      append: "sidebar.content",
      render: ({ sessionID }) => (
        <text fg={ctx.theme.text.base}>Last response model: {routedModel(ctx.data.session.message.list(sessionID))}</text>
      ),
    })
  },
})
