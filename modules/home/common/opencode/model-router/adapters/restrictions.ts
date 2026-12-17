import fs from "node:fs"
import { Schema } from "effect"
import { routerConfig } from "../config"
import { noRestriction, type Restriction } from "../domain"

// The file Home Manager generates. Missing means nothing is disabled; malformed means the install is broken,
// so it throws rather than silently routing without the operator's restrictions.
const Stored = Schema.Struct({
  disabledModels: Schema.Array(Schema.String),
  disabledEfforts: Schema.Array(Schema.String),
})

const decodeStored = Schema.decodeUnknownSync(Schema.fromJsonString(Stored))

export function loadRestriction(file: string = routerConfig.restrictionsFile): Restriction {
  let text: string
  try {
    text = fs.readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return noRestriction
    throw error
  }
  return decodeStored(text)
}
