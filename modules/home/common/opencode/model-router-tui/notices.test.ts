import { expect, test } from "bun:test"
import { noticeRpc } from "../model-router/notice"
import { showRouterNotices, toastOptions, type NoticeContext } from "./notices"

function fakeContext() {
  const toasts: unknown[] = []
  const handlers: ((event: { data: unknown }) => void)[] = []
  const requested: unknown[] = []
  let unsubscribed = false
  const ctx = {
    client: {
      rpc: (definition: unknown) => {
        requested.push(definition)
        return {
          events: {
            on: (name: string, handler: (event: { data: unknown }) => void) => {
              expect(name).toBe("notice")
              handlers.push(handler)
              return () => { unsubscribed = true }
            },
          },
        }
      },
    },
    ui: { toast: { show: (options: unknown) => toasts.push(options) } },
  } as unknown as NoticeContext
  return { ctx, toasts, handlers, requested, unsubscribed: () => unsubscribed }
}

test("router notices become toasts for their session", () => {
  const fake = fakeContext()
  const stop = showRouterNotices(fake.ctx)
  expect(fake.requested).toEqual([noticeRpc])
  fake.handlers[0]({ data: { level: "warning", title: "Model router failover", message: "Claude login expired — switched to Claude Opus 4.7", sessionID: "s" } })
  expect(fake.toasts).toEqual([{
    variant: "warning", title: "Model router failover", message: "Claude login expired — switched to Claude Opus 4.7",
    sessionID: "s", duration: 10_000,
  }])
  stop()
  expect(fake.unsubscribed()).toBe(true)
})

test("malformed notices are ignored", () => {
  const fake = fakeContext()
  showRouterNotices(fake.ctx)
  fake.handlers[0]({ data: { level: "panic", message: 1 } })
  expect(fake.toasts).toEqual([])
})

test("toast options omit absent fields", () => {
  expect(toastOptions({ level: "info", message: "m" })).toEqual({ variant: "info", message: "m", duration: 10_000 })
})
