import fs from "node:fs"
import http from "node:http"
import { Effect, Option, Schema } from "effect"
import { routerConfig } from "../config"
import { ClassifierInvalidAnswer, ClassifierUnavailable } from "./ClassifierError"

// Loopback D3 protocol: one choice question per request, answered with a choice ID o1–o8.
// Conservative bounds leave room for the classifier's question template.
const { classifier, maxOptions, maxState, maxDescription, maxResponse, apiKeyFile, apiKeyEnv } = routerConfig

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

const Answer = Schema.Struct({
  model: Schema.String,
  answers: Schema.Struct({
    route: Schema.Struct({ type: Schema.String, choice: Schema.String }),
  }),
})

const decodeAnswer = Schema.decodeUnknownOption(Schema.fromJsonString(Answer))

const encodeQuestion = (state: string, instructions: string, criteria: readonly string[]) =>
  JSON.stringify({
    model: classifier,
    state: state.slice(0, maxState),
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

const parseChoice = (text: string, optionCount: number) =>
  Option.match(decodeAnswer(text), {
    onNone: () => Effect.fail(new ClassifierInvalidAnswer({ message: "malformed classifier response" })),
    onSome: ({ model, answers: { route } }) => {
      if (model !== classifier) return Effect.fail(new ClassifierInvalidAnswer({ message: `unexpected classifier ${model}` }))
      const index = route.type === "choice" && /^o[1-8]$/.test(route.choice) ? Number(route.choice.slice(1)) - 1 : -1
      return index >= 0 && index < optionCount
        ? Effect.succeed(index)
        : Effect.fail(new ClassifierInvalidAnswer({ message: `choice ${route.choice} is not one of ${optionCount} options` }))
    },
  })

// Index of the chosen criterion; the caller enforces the deadline by interrupting. The caller also owns the
// instructions, because what the classifier is asked is what its accuracy depends on.
export const ask = (port: number, state: string, instructions: string, criteria: readonly string[]) =>
  criteria.length < 2 || criteria.length > maxOptions
    ? Effect.die(new RangeError(`D3 questions need 2–${maxOptions} options, got ${criteria.length}`))
    : key.pipe(
        Effect.flatMap((bearer) => post(port, encodeQuestion(state, instructions, criteria), bearer)),
        Effect.flatMap((text) => parseChoice(text, criteria.length)),
      )
