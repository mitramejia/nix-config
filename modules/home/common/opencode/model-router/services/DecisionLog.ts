import { createHash, randomBytes } from "node:crypto"
import fs from "node:fs"
import path from "node:path"
import { Context, Effect, Layer } from "effect"
import { routerConfig } from "../config"
import type { ModelRef } from "../domain"
import { RouteDecision } from "./RouteDecision"

// What one classifier question cost and how sure it was.
//
// `percentages` (one per option, in the order the question offered them) and `confidence` are optional
// on purpose: today's decode keeps only the winning option, so a question records the fields the
// classifier actually reported and omits the rest. A decode that starts reporting them fills these in
// at one place -- `Classifier.choose`, where the observation is pushed -- and no reader changes, because
// a reader already has to treat them as absent. `ms` is measured here and is always present in practice.
export type QuestionObservation = Readonly<{
  question: string
  ms?: number
  percentages?: readonly number[]
  confidence?: number
}>

// A prompt is recorded as a salted digest and its length. The text itself is kept only when the
// operator asks for it, and then only in this local file.
export type PromptRecord = Readonly<{ fingerprint: string; length: number; text?: string }>

export type Why = RouteDecision["_tag"]

// One routed session, as one line of JSON. `why` is the `RouteDecision` tag the router produced, and
// `cause` its reason: the classifier error or `NoCandidates` behind a fallback, the failure kind behind
// a divert, or the skip reason. Fields are omitted when they do not apply, never null.
export type Entry = Readonly<{
  schema: 1
  at: string
  sessionID: string
  // An object so a snapshot revision can join the name later without a schema bump. The pinned name is
  // the version: the README requires changing it together with its reviewed snapshot.
  classifier: Readonly<{ name: string }>
  prompt: PromptRecord
  questions: readonly QuestionObservation[]
  why: Why
  cause?: string
  chosen?: ModelRef
  from?: ModelRef
  ms?: number
}>

// What the router hands over. The service owns the privacy policy, so it takes the prompt text and
// decides what is written.
export type Observation = Readonly<{
  sessionID: string
  text: string
  questions: readonly QuestionObservation[]
  decision: RouteDecision
  ms?: number
}>

export interface Interface {
  // Appends one entry. Never fails and never interrupts routing: a failed write is logged and swallowed.
  readonly record: (observation: Observation) => Effect.Effect<void>
}

export class Service extends Context.Service<Service, Interface>()("model-router/DecisionLog") {}

// A salted digest, truncated to 128 bits. The salt keeps the log from being a dictionary of prompts
// anyone could confirm a guess against, so it lives beside the log and never in the repo.
export const fingerprintOf = (salt: string, text: string): string =>
  `sha256:${createHash("sha256").update(salt, "utf8").update("\u0000").update(text, "utf8").digest("hex").slice(0, 32)}`

const outcome = RouteDecision.$match({
  Routed: ({ ref }) => ({ why: "Routed" as const, chosen: ref }),
  Fallback: ({ ref, cause }) => ({ why: "Fallback" as const, chosen: ref, cause: cause._tag }),
  Diverted: ({ from, to, kind }) => ({ why: "Diverted" as const, chosen: to, from, cause: kind }),
  FailedOver: ({ from, to, kind }) => ({ why: "FailedOver" as const, chosen: to, from, cause: kind }),
  Skipped: ({ reason }) => ({ why: "Skipped" as const, cause: reason }),
})

export type EntryContext = Readonly<{ at: string; classifier: string; salt: string; keepText: boolean }>

// Pure: the same observation and context always give the same entry.
export const entryOf = (observation: Observation, { at, classifier, salt, keepText }: EntryContext): Entry => {
  const { sessionID, text, questions, decision, ms } = observation
  return {
    schema: 1,
    at,
    sessionID,
    classifier: { name: classifier },
    prompt: { fingerprint: fingerprintOf(salt, text), length: text.length, ...(keepText ? { text } : {}) },
    questions,
    ...outcome(decision),
    ...(ms === undefined ? {} : { ms }),
  }
}

export type Options = Readonly<{ file: string; saltFile: string; keepText: boolean }>

export const optionsEnv = { file: routerConfig.decisionLog.fileEnv, text: routerConfig.decisionLog.textEnv } as const

// Resolved per write, so a test that sets the override before the first prompt is honoured and never
// appends to the operator's own log.
export const options = (): Options => {
  const { file, saltFile, fileEnv, textEnv } = routerConfig.decisionLog
  const override = process.env[fileEnv]
  return {
    file: override || file,
    saltFile: override ? `${override}.salt` : saltFile,
    keepText: process.env[textEnv] === "1",
  }
}

const salts = new Map<string, string>()

// 0600, created once. `wx` makes two routers starting together agree on one salt: the loser reads the
// winner's, so a fingerprint stays comparable across restarts.
const readSalt = (saltFile: string): string => {
  const cached = salts.get(saltFile)
  if (cached !== undefined) return cached
  let salt: string
  try {
    salt = randomBytes(32).toString("hex")
    fs.writeFileSync(saltFile, salt, { flag: "wx", mode: 0o600 })
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error
    salt = fs.readFileSync(saltFile, "utf8").trim()
  }
  if (!salt) throw new Error(`empty fingerprint salt in ${saltFile}`)
  salts.set(saltFile, salt)
  return salt
}

// Append-only, and the whole line is built before it is handed to the kernel. A crash can therefore cut
// the last line short but cannot corrupt an earlier one, so a reader skips lines it cannot parse. A file
// that does not end in a newline ends in such a torn line, so the next write closes it first rather than
// letting the two run together and lose a second entry as well.
export const appendLine = (file: string, line: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 })
  const fd = fs.openSync(file, "a+", 0o600)
  try {
    const { size } = fs.fstatSync(fd)
    const last = Buffer.alloc(1)
    const torn = size > 0 && fs.readSync(fd, last, 0, 1, size - 1) === 1 && last[0] !== 0x0a
    const buffer = Buffer.from(torn ? `\n${line}` : line, "utf8")
    for (let written = 0; written < buffer.length; ) written += fs.writeSync(fd, buffer, written)
  } finally {
    fs.closeSync(fd)
  }
}

export const make = (
  write: (file: string, line: string) => void = appendLine,
  resolve: () => Options = options,
): Interface => {
  const record = (observation: Observation) =>
    Effect.try(() => {
      const { file, saltFile, keepText } = resolve()
      fs.mkdirSync(path.dirname(saltFile), { recursive: true, mode: 0o700 })
      const entry = entryOf(observation, {
        at: new Date().toISOString(),
        classifier: routerConfig.classifier,
        salt: readSalt(saltFile),
        keepText,
      })
      write(file, `${JSON.stringify(entry)}\n`)
    }).pipe(
      Effect.catchCause((cause) =>
        Effect.logWarning("decision log write failed").pipe(
          Effect.annotateLogs({ sessionID: observation.sessionID, cause: String(cause) }),
        )),
    )

  return Service.of({ record })
}

export const layer = (write?: (file: string, line: string) => void, resolve?: () => Options) =>
  Layer.sync(Service, () => make(write, resolve))
