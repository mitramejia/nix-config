import { decision, type Candidate, type Decision } from "./policy"
import { pick } from "./transport"
import { routerConfig } from "./config"

export async function selectRoute(
  state: string, available: readonly Candidate[], explicitEffort: string | undefined, port = routerConfig.port,
  deadline = Date.now() + routerConfig.budgetMs,
): Promise<Decision> {
  const model = await pick(state, available.map((candidate) => ({
    value: candidate, description: `${candidate.name} (${candidate.id}); text and tool capable${candidate.cost ? `; base price per million tokens: input $${candidate.cost.input}, output $${candidate.cost.output}` : "; price unknown"}`,
  })), port, deadline)
  if (!model) return undefined
  if (explicitEffort || model.efforts.length === 0) return decision(model, undefined, explicitEffort)
  return decision(model, await selectEffort(state, model, port, deadline))
}

export async function selectEffort(state: string, model: Candidate, port = routerConfig.port, deadline = Date.now() + routerConfig.budgetMs): Promise<string | undefined> {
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
