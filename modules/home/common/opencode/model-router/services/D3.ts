import fs from "node:fs"
import http from "node:http"
import { Effect, Option, Schema } from "effect"
import { routerConfig } from "../config"
import { ClassifierInvalidAnswer, ClassifierUnavailable } from "./ClassifierError"

// Loopback D3 protocol: one choice question per request, answered with a choice ID o1–o8.
// Conservative bounds leave room for the classifier's question template.
const { classifier, maxOptions, maxStateHead, maxStateTail, stateSeparator, maxDescription, maxResponse, apiKeyFile, apiKeyEnv } =
  routerConfig

// What the classifier reads of a prompt: all of it up to maxStateHead + maxStateTail characters, otherwise
// its start and its end around stateSeparator, so a question after a long paste is kept (config.ts).
// benchmark_runner.py's cut_state is the same function; state-cut.fixture.json keeps the two equal.
// Counted in code points, as the benchmark runner (Python) counts them, so an emoji is never split into a
// lone surrogate and both sides cut any prompt identically.
export const cutState = (state: string): string => {
  const points = Array.from(state)
  return points.length <= maxStateHead + maxStateTail
    ? state
    : points.slice(0, maxStateHead).join("") + stateSeparator + points.slice(points.length - maxStateTail).join("")
}

// The classifier requires a bearer key, so loopback alone cannot authorize a
// request. The key is never logged or reported in an error; only its source is.
let cached: string | undefined
const readKey = () => {
  if (cached === undefined) {
    const key = (process.env[apiKeyEnv] || fs.readFileSync(apiKeyFile, "utf8")).trim()
    if (!key) throw new Error("empty")
    cached = key
  }
  return cached
}

const key = Effect.try({
  try: readKey,
  catch: () => new ClassifierUnavailable({ message: `no classifier key in ${apiKeyEnv} or ${apiKeyFile}` }),
})

// A choice answer also carries one share per option and the classifier's own confidence, both finite
// numbers. d3 computes them for every choice answer, but a reply that omits them is still a usable answer,
// so they are optional; present but unusable is a bad reply and is rejected like any other.
const Answer = Schema.Struct({
  model: Schema.String,
  answers: Schema.Struct({
    route: Schema.Struct({
      type: Schema.String,
      choice: Schema.String,
      probabilities: Schema.optionalKey(Schema.Record(Schema.String, Schema.Finite)),
      confidence: Schema.optionalKey(Schema.Finite),
    }),
  }),
})

// The classifier's numbers for one question: the share it gave each option, in the order the options were
// asked, and its confidence in the answer. Routing follows `index` alone; these are for the decision log.
export type Reply = Readonly<{ index: number; percentages?: readonly number[]; confidence?: number }>

const share = (value: number | undefined) => value !== undefined && value >= 0 && value <= 1

// Shares are keyed by the option IDs the question was asked with, so a reply that scores other options, a
// different number of them, or one outside 0–1, is as unusable as a choice outside the options.
const scored = (probabilities: Readonly<Record<string, number>>, optionCount: number) => {
  const percentages = Array.from({ length: optionCount }, (_, index) => probabilities[`o${index + 1}`])
  return Object.keys(probabilities).length === optionCount && percentages.every(share)
    ? (percentages as readonly number[])
    : undefined
}

const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(Answer))

const encodeQuestion = (state: string, instructions: string, criteria: readonly string[]) =>
  JSON.stringify({
    model: classifier,
    state: cutState(state),
    questions: {
      route: {
        type: "choice",
        instructions,
        criteria: Object.fromEntries(criteria.map((text, index) => [`o${index + 1}`, text.slice(0, maxDescription)])),
      },
    },
  })

const post = (port: number, body: string, bearer: string) =>
  Effect.callback<string, ClassifierUnavailable>((resume, signal) => {
    const unavailable = (message: string) => resume(Effect.fail(new ClassifierUnavailable({ message })))
    const request = http.request(
      {
        hostname: "127.0.0.1", port, path: "/v1/systemone", method: "POST", signal,
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${bearer}` },
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.destroy()
          unavailable(`classifier responded with HTTP ${response.statusCode}`)
          return
        }
        let text = ""
        response.setEncoding("utf8")
        response.on("data", (chunk: string) => {
          text += chunk
          if (text.length > maxResponse) {
            response.destroy()
            unavailable(`classifier response exceeded ${maxResponse} characters`)
          }
        })
        response.on("error", (error) => unavailable(error.message))
        response.on("end", () => resume(Effect.succeed(text)))
      },
    )
    request.on("error", (error) => unavailable(error.message))
    request.end(body)
  })

const invalid = (message: string) => Effect.fail(new ClassifierInvalidAnswer({ message }))

const parseChoice = (text: string, optionCount: number): Effect.Effect<Reply, ClassifierInvalidAnswer> =>
  Option.match(decodeAnswer(text), {
    onNone: () => invalid("malformed classifier response"),
    onSome: ({ model, answers: { route } }) => {
      if (model !== classifier) return invalid(`unexpected classifier ${model}`)
      const index = route.type === "choice" && /^o[1-8]$/.test(route.choice) ? Number(route.choice.slice(1)) - 1 : -1
      if (index < 0 || index >= optionCount) return invalid(`choice ${route.choice} is not one of ${optionCount} options`)
      const { confidence } = route
      if (confidence !== undefined && !share(confidence)) return invalid(`confidence ${confidence} is outside 0–1`)
      // An unreported confidence stays absent rather than present as undefined.
      const reported = confidence === undefined ? {} : { confidence }
      if (route.probabilities === undefined) return Effect.succeed<Reply>({ index, ...reported })
      const percentages = scored(route.probabilities, optionCount)
      return percentages === undefined
        ? invalid(`probabilities do not score the ${optionCount} options asked, each within 0–1`)
        : Effect.succeed<Reply>({ index, percentages, ...reported })
    },
  })

// The chosen criterion and what the classifier reported about it; the caller enforces the deadline by
// interrupting. The caller also owns the instructions, because what the classifier is asked is what its
// accuracy depends on.
export const ask = (port: number, state: string, instructions: string, criteria: readonly string[]) =>
  criteria.length < 2 || criteria.length > maxOptions
    ? Effect.die(new RangeError(`D3 questions need 2–${maxOptions} options, got ${criteria.length}`))
    : key.pipe(
        Effect.flatMap((bearer) => post(port, encodeQuestion(state, instructions, criteria), bearer)),
        Effect.flatMap((text) => parseChoice(text, criteria.length)),
      )
