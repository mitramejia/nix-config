import { expect, test } from "bun:test"
import { divertNotice, failoverNotice, parseNotice } from "./notice"

test("failover notices name the failing provider, the cause and the new model", () => {
  expect(failoverNotice({ sessionID: "s", kind: "AuthExpired", fromProviderID: "claude-agent", toName: "Claude Opus 4.7" })).toEqual({
    level: "warning", title: "Model router failover", message: "Claude login expired — switched to Claude Opus 4.7", sessionID: "s",
  })
  expect(failoverNotice({ sessionID: "s", kind: "Unavailable", fromProviderID: "open-models", toName: "Sonnet" }).message)
    .toBe("open-models is unavailable — switched to Sonnet")
})

test("divert notices say which model a new session uses instead", () => {
  expect(divertNotice({ sessionID: "s", kind: "AuthExpired", fromProviderID: "claude-agent", toName: "Claude Sonnet 4.6" })).toEqual({
    level: "warning", title: "Model router failover", message: "Claude login expired — using Claude Sonnet 4.6", sessionID: "s",
  })
})

test("only well-formed notice payloads are accepted", () => {
  expect(parseNotice({ level: "warning", message: "m", title: "t", sessionID: "s", extra: 1 }))
    .toEqual({ level: "warning", message: "m", title: "t", sessionID: "s" })
  expect(parseNotice({ level: "info", message: "m", title: 3 })).toEqual({ level: "info", message: "m" })
  expect(parseNotice({ level: "error", message: "m" })).toBeUndefined()
  expect(parseNotice({ level: "info" })).toBeUndefined()
  expect(parseNotice(null)).toBeUndefined()
})
