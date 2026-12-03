import { expect, test } from "bun:test"
import { initialHealth, shouldPoll, step } from "./health"

test("polls only on Linux, where the classifier service exists", () => {
  expect(shouldPoll("linux")).toBe(true)
  expect(shouldPoll("darwin")).toBe(false)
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
