import http from "node:http"
import { routerConfig } from "./config"

// Conservative bounds leave room for the classifier's question template.
const { classifier, maxOptions, maxState, maxDescription, maxResponse } = routerConfig

type Option<T> = { value: T; description: string }

function ask<T>(state: string, options: readonly Option<T>[], port: number, deadline: number): Promise<T | undefined> {
  const remaining = deadline - Date.now()
  if (remaining <= 0 || options.length < 2 || options.length > maxOptions) return Promise.resolve(undefined)
  return new Promise((resolve) => {
    let done = false
    const finish = (result?: T) => {
      if (done) return
      done = true
      clearTimeout(timer)
      resolve(result)
    }
    const request = http.request({
      hostname: "127.0.0.1", port, path: "/v1/systemone", method: "POST",
      headers: { "Content-Type": "application/json" },
    }, (response) => {
      if (response.statusCode !== 200) {
        response.destroy()
        finish()
        return
      }
      let body = ""
      response.setEncoding("utf8")
      response.on("data", (chunk: string) => {
        body += chunk
        if (body.length > maxResponse) {
          response.destroy()
          finish()
        }
      })
      response.on("error", () => finish())
      response.on("end", () => {
        if (Date.now() >= deadline) { finish(); return }
        try {
          const result = JSON.parse(body)
          const answer = result?.answers?.route
          const index = typeof answer?.choice === "string" && /^o[1-8]$/.test(answer.choice)
            ? Number(answer.choice.slice(1)) - 1 : -1
          finish(result?.model === classifier && answer?.type === "choice" ? options[index]?.value : undefined)
        } catch { finish() }
      })
    })
    const timer = setTimeout(() => { request.destroy(); finish() }, remaining)
    request.on("error", () => finish())
    request.end(JSON.stringify({
      model: classifier,
      state: state.slice(0, maxState),
      questions: { route: {
        type: "choice",
        instructions: "Choose the least costly option capable of completing this task reliably.",
        criteria: Object.fromEntries(options.map((option, index) => [`o${index + 1}`, option.description.slice(0, maxDescription)])),
      } },
    }))
  })
}

// Groups bound each request; every answer is checked against that request's options.
export async function pick<T>(state: string, options: readonly Option<T>[], port: number, deadline: number): Promise<T | undefined> {
  if (options.length === 0) return undefined
  if (options.length === 1) return options[0].value
  if (options.length <= maxOptions) return ask(state, options, port, deadline)
  const size = Math.ceil(options.length / maxOptions)
  const groups: Option<readonly Option<T>[]>[] = []
  for (let i = 0; i < options.length; i += size) {
    const group = options.slice(i, i + size)
    groups.push({ value: group, description: group.map((item) => item.description).join("; ") })
  }
  const group = await ask(state, groups, port, deadline)
  return group && pick(state, group, port, deadline)
}
