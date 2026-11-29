import http from "node:http"
import { decision, type Candidate, type Decision } from "./policy"

const classifier = "vllm-sr/d3-lite"
// Conservative bounds leave room for the classifier's question template.
const maxOptions = 8
const maxState = 4000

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
        if (body.length > 1024 * 1024) {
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
        criteria: Object.fromEntries(options.map((option, index) => [`o${index + 1}`, option.description.slice(0, 300)])),
      } },
    }))
  })
}

// Groups bound each request; every answer is checked against that request's options.
async function pick<T>(state: string, options: readonly Option<T>[], port: number, deadline: number): Promise<T | undefined> {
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

export async function selectRoute(
  state: string, available: readonly Candidate[], explicitEffort: string | undefined, port = 8000,
  deadline = Date.now() + 5000,
): Promise<Decision> {
  const model = await pick(state, available.map((candidate) => ({
    value: candidate, description: `${candidate.name} (${candidate.id}); text and tool capable${candidate.cost ? `; base price per million tokens: input $${candidate.cost.input}, output $${candidate.cost.output}` : "; price unknown"}`,
  })), port, deadline)
  if (!model) return undefined
  if (explicitEffort || model.efforts.length === 0) return decision(model, undefined, explicitEffort)
  return decision(model, await selectEffort(state, model, port, deadline))
}

export async function selectEffort(state: string, model: Candidate, port = 8000, deadline = Date.now() + 5000): Promise<string | undefined> {
  const descriptions: Record<string, string> = {
    none: "no extra reasoning; fastest for straightforward tasks",
    minimal: "minimal reasoning; very simple tasks",
    low: "low reasoning; simple tasks with limited complexity",
    medium: "moderate reasoning; tasks requiring several steps",
    high: "high reasoning; difficult tasks requiring careful analysis",
    xhigh: "extra high reasoning; highly complex tasks with substantial uncertainty",
    max: "maximum reasoning; exceptionally difficult tasks where extra time and cost are warranted",
  }
  const effort = await pick(state, model.efforts.map((value) => ({ value, description: `${value} reasoning effort: ${descriptions[value] ?? "reasoning level with unknown tradeoffs"}` })), port, deadline)
  return effort
}
