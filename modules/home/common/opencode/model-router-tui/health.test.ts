import { expect, test } from "bun:test"
import { initialHealth, shouldPoll, statusCommand, step } from "./health"

test("polls only where the classifier runs as a managed service", () => {
  expect(shouldPoll("linux")).toBe(true)
  expect(shouldPoll("darwin")).toBe(true)
  expect(shouldPoll("win32")).toBe(false)
})

test("names the platform's service manager in the status hint", () => {
  expect(statusCommand("linux")).toBe("systemctl --user status decision-model-server")
  expect(statusCommand("darwin")).toBe("launchctl print gui/$UID/org.nix-community.home.decision-model-server")
  expect(statusCommand("win32")).toBeUndefined()
})

test("warns once after the grace period, then reports recovery", () => {
  let state = initialHealth
  const events: (string | undefined)[] = []
  for (const ok of [false, false, false, false, false, true, true]) {
    const next = step(state, ok)
    state = next.state
    events.push(next.event)
  }
  expect(events).toEqual([undefined, undefined, undefined, "down", undefined, "recovered", undefined])
})

test("a brief blip never warns", () => {
  let state = initialHealth
  for (const ok of [false, false, true, false, false]) {
    const next = step(state, ok)
    state = next.state
    expect(next.event).toBeUndefined()
  }
})
