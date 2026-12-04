import type { Plugin } from "@opencode/plugin/tui"
import { noticeRpc, parseNotice, type Notice } from "../model-router/notice"

type ToastOptions = Parameters<Plugin.Context["ui"]["toast"]["show"]>[0]

export type NoticeContext = Pick<Plugin.Context, "client" | "ui">

export const toastOptions = ({ level, title, message, sessionID }: Notice): ToastOptions => ({
  variant: level, message, duration: 10_000,
  ...(title ? { title } : {}),
  ...(sessionID ? { sessionID } : {}),
})

// The server plugin cannot show toasts, so it publishes notices as RPC events for this TUI plugin. Returns the unsubscribe.
export function showRouterNotices(ctx: NoticeContext): () => void {
  return ctx.client.rpc(noticeRpc).events.on("notice", (event) => {
    const notice = parseNotice(event.data)
    if (notice) ctx.ui.toast.show(toastOptions(notice))
  })
}
