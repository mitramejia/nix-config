import { expect, test } from "bun:test"
import { recovers, type Connection, type LoginEvent } from "./recovery"

const ok = (id: string): Connection => ({ id, needsAuth: false })
const signIn = (id: string): Connection => ({ id, needsAuth: true })
const switched = (credentialID: string | null): LoginEvent => ({ type: "credential.switched", integrationID: "claude-agent", credentialID })
const updated: LoginEvent = { type: "integration.updated" }

test.each<[string, LoginEvent, Connection | undefined, Connection | undefined, boolean]>([
  ["a newly active credential", switched("new"), ok("old"), ok("new"), true],
  ["a newly active credential that needs sign-in", switched("new"), ok("old"), signIn("new"), false],
  ["removing the last credential", switched(null), ok("old"), undefined, false],
  ["a switch the active connection no longer reflects", switched("new"), ok("old"), ok("other"), false],
  ["a connection that stopped needing sign-in", updated, signIn("c"), ok("c"), true],
  ["a connection newly needing sign-in", updated, ok("c"), signIn("c"), false],
  ["a connection that still needs sign-in", updated, signIn("c"), signIn("c"), false],
  ["an unrelated integration change", updated, ok("c"), ok("c"), false],
  ["the first observation", updated, undefined, ok("c"), false],
  ["a removed connection", updated, signIn("c"), undefined, false],
])("%s", (_name, event, before, now, expected) => {
  expect(recovers(event, before, now)).toBe(expected)
})
