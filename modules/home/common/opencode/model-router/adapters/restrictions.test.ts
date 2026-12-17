import { expect, test } from "bun:test"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { noRestriction } from "../domain"
import { loadRestriction } from "./restrictions"

const withFile = (text: string | undefined, body: (file: string) => void) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "model-router-restrictions-"))
  try {
    const file = path.join(dir, "restrictions.json")
    if (text !== undefined) fs.writeFileSync(file, text)
    body(file)
  } finally {
    fs.rmSync(dir, { recursive: true, force: true })
  }
}

test("a missing restrictions file disables nothing", () => {
  withFile(undefined, (file) => expect(loadRestriction(file)).toEqual(noRestriction))
})

test("the generated restrictions file is read as written", () => {
  withFile(JSON.stringify({ disabledModels: ["opus"], disabledEfforts: ["max"] }), (file) =>
    expect(loadRestriction(file)).toEqual({ disabledModels: ["opus"], disabledEfforts: ["max"] }))
})

test("a malformed restrictions file fails loudly rather than routing without restrictions", () => {
  withFile(JSON.stringify({ disabledModels: "opus", disabledEfforts: [] }), (file) =>
    expect(() => loadRestriction(file)).toThrow())
})
