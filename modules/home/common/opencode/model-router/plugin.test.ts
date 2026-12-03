import { test, expect, mock } from "bun:test"
import http from "node:http"
import net from "node:net"

mock.module("@opencode/plugin", () => ({ Plugin: { define: (definition: unknown) => definition } }))
const { createModelRouter } = await import("./plugin")
const { selectRoute } = await import("./routing")

function make(providerID: string, id: string, efforts = ["high"]) {
  return {
    id, modelID: id, providerID, name: id, enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: efforts.map((effort) => ({ id: effort, settings: providerID === "claude-agent" ? { effort } : { reasoningEffort: effort } })),
  }
}

type Ref = { providerID: string; id: string; variant?: string }

// A fake OpenCode host: one session store, the live catalog, and recorded switches.
async function harness(options: {
  inventory?: Record<string, Record<string, any>>
  route?: (text: string, items: any[], explicit: string | undefined, port: number, deadline: number) => Promise<any>
  port?: number
  defaultModel?: Ref
  agents?: Record<string, { model?: Ref }>
} = {}) {
  const inventory = options.inventory ?? {
    openai: { "gpt-6-terra": make("openai", "gpt-6-terra", ["low", "high"]), "gpt-6-luna": make("openai", "gpt-6-luna", ["low", "high"]) },
    "claude-agent": { opus: make("claude-agent", "opus", ["high", "max"]), haiku: make("claude-agent", "haiku", ["high"]) },
  }
  const sessions: Record<string, { model?: Ref; agent?: string; history: any[] }> = {}
  const switches: { sessionID: string; model: Ref }[] = []
  const classified: { text: string; items: string[]; explicit?: string }[] = []
  const hooks: Record<string, any> = {}
  let transform: any
  const deps = {
    now: Date.now,
    selectRoute: async (text: string, items: any[], explicit: string | undefined, port: number, deadline: number) => {
      classified.push({ text, items: items.map((item) => item.id), explicit })
      return options.route ? options.route(text, items, explicit, port, deadline) : undefined
    },
  }
  await createModelRouter(options.port ?? 8000, 5000, deps).setup({
    model: {
      transform: async (fn: any) => { transform = fn },
      list: async () => ({ data: Object.values(inventory).flatMap((models) => Object.values(models)) }),
      default: async () => ({ data: options.defaultModel && inventory[options.defaultModel.providerID]?.[options.defaultModel.id] }),
    },
    agent: { get: async ({ agentID }: { agentID: string }) => ({ data: options.agents?.[agentID] }) },
    session: {
      hook: async (name: string, fn: any) => { hooks[name] = fn },
      get: async ({ sessionID }: { sessionID: string }) => ({ id: sessionID, model: sessions[sessionID].model, agent: sessions[sessionID].agent }),
      context: async ({ sessionID }: { sessionID: string }) => sessions[sessionID].history,
      switchModel: async ({ sessionID, model }: { sessionID: string; model: Ref }) => {
        // Like OpenCode, an identical selection records nothing.
        const current = sessions[sessionID].model
        if (current?.providerID === model.providerID && current.id === model.id &&
          (current.variant ?? "default") === (model.variant ?? "default")) return
        switches.push({ sessionID, model })
        sessions[sessionID].model = model
      },
    },
  } as any)
  const editor = {
    list: (provider: string) => Object.values(inventory[provider] ?? {}),
    get: (provider: string, id: string) => inventory[provider]?.[id],
    update: (provider: string, id: string, fn: any) => { const item = {}; fn(item); inventory[provider][id] = { ...item, id } },
  }
  transform(editor)
  // Mirrors OpenCode: the hook runs before admission, then the prompt joins the history.
  const prompt = async (sessionID: string, text: string) => {
    await hooks.prompt({ sessionID, messageID: `m${sessions[sessionID].history.length}`, prompt: { text }, delivery: "steer" })
    sessions[sessionID].history.push({ type: "user", id: `m${sessions[sessionID].history.length}`, text })
  }
  const session = (id: string, model?: Ref, agent?: string) => { sessions[id] = { model, agent, history: [] }; return sessions[id] }
  return { inventory, sessions, switches, classified, hooks, prompt, session, transform: () => transform(editor) }
}

test("alias injection owns each provider independently and only registers the prompt hook", async () => {
  const h = await harness({ inventory: {
    openai: { "gpt-6-terra": make("openai", "gpt-6-terra") },
    "claude-agent": { opus: make("claude-agent", "opus"), haiku: make("claude-agent", "haiku") },
    anthropic: { "claude-opus-4-6": make("anthropic", "claude-opus-4-6") },
  } })
  expect(h.inventory.openai.auto.name).toBe("Codex Auto")
  expect(h.inventory["claude-agent"].auto.name).toBe("Claude Auto")
  expect(h.inventory["claude-agent"].auto.modelID).toBe("opus")
  expect(h.inventory.anthropic.auto).toBeUndefined()
  // No per-turn resolve hook: synthetic and idle wakes are never touched by the router.
  expect(Object.keys(h.hooks)).toEqual(["prompt"])
})

test("Claude Auto falls back to Sonnet when available", async () => {
  const h = await harness({ inventory: {
    "claude-agent": { opus: make("claude-agent", "opus"), sonnet: make("claude-agent", "sonnet") },
  } })
  expect(h.inventory["claude-agent"].auto.modelID).toBe("sonnet")
})

test("first real prompt classifies across both providers and pins the same session", async () => {
  const h = await harness({ route: async (_text, items) => ({ model: items.find((item) => item.id === "haiku").id, effort: "high" }) })
  h.session("s", { providerID: "openai", id: "auto", variant: "default" })
  await h.prompt("s", "first task")
  expect(h.classified).toEqual([{ text: "first task", items: ["gpt-6-terra", "gpt-6-luna", "opus", "haiku"], explicit: undefined }])
  expect(h.switches).toEqual([{ sessionID: "s", model: { providerID: "claude-agent", id: "haiku", variant: "high" } }])
})

test("later turns never reclassify; a client re-committing auto gets the same pin back", async () => {
  const h = await harness({ route: async () => ({ model: "gpt-6-luna", effort: "low" }) })
  const s = h.session("s", { providerID: "claude-agent", id: "auto" })
  await h.prompt("s", "first")
  await h.prompt("s", "second")
  expect(h.classified.length).toBe(1)
  expect(h.switches.length).toBe(1)
  s.model = { providerID: "claude-agent", id: "auto", variant: "default" }
  await h.prompt("s", "third")
  expect(h.classified.length).toBe(1)
  expect(h.switches.at(-1)).toEqual({ sessionID: "s", model: { providerID: "openai", id: "gpt-6-luna", variant: "low" } })
})

test("an alias session with prior user history (e.g. after restart) is not classified", async () => {
  const h = await harness({ route: async () => ({ model: "opus" }) })
  const s = h.session("s", { providerID: "openai", id: "auto" })
  s.history.push({ type: "user", id: "old", text: "historical" }, { type: "assistant" }, { type: "idle" })
  await h.prompt("s", "later turn")
  expect(h.classified).toEqual([])
  expect(h.switches).toEqual([])
})

test("explicit models, native aliases, empty prompts and agent models bypass routing", async () => {
  const h = await harness({ route: async () => ({ model: "opus" }), agents: { pinned: { model: { providerID: "openai", id: "gpt-6-terra" } } } })
  h.session("explicit", { providerID: "openai", id: "gpt-6-luna", variant: "high" })
  h.session("other", { providerID: "anthropic", id: "auto" })
  h.session("empty", { providerID: "openai", id: "auto" })
  h.session("agent", undefined, "pinned")
  await h.prompt("explicit", "task")
  await h.prompt("other", "task")
  await h.prompt("empty", "   ")
  await h.prompt("agent", "task")
  expect(h.classified).toEqual([])
  expect(h.switches).toEqual([])
  h.inventory.openai.auto = { id: "auto", modelID: "auto", providerID: "openai", name: "native" }
  delete h.inventory["claude-agent"].auto
  h.transform()
  h.session("native", { providerID: "openai", id: "auto" })
  await h.prompt("native", "task")
  expect(h.classified).toEqual([])
})

test("a session without a stored model routes when the configured default is an owned alias", async () => {
  const h = await harness({ route: async () => ({ model: "opus", effort: "max" }), defaultModel: { providerID: "openai", id: "auto" } })
  h.session("child", undefined, "worker")
  await h.prompt("child", "subagent task")
  expect(h.switches).toEqual([{ sessionID: "child", model: { providerID: "claude-agent", id: "opus", variant: "max" } }])
})

test("explicit alias effort is passed to the classifier and kept only where supported", async () => {
  const h = await harness({ route: async (_t, _i, explicit) => ({ model: "opus", effort: explicit }) })
  h.session("s", { providerID: "openai", id: "auto", variant: "low" })
  await h.prompt("s", "task")
  expect(h.classified[0].explicit).toBe("low")
  expect(h.switches[0].model).toEqual({ providerID: "claude-agent", id: "opus" })
})

test("classifier failure pins the alias's own backing model and keeps a supported explicit effort", async () => {
  let fail: "undefined" | "throw" | "unknown" = "undefined"
  const h = await harness({ route: async () => {
    if (fail === "throw") throw new Error("down")
    return fail === "unknown" ? { model: "not-in-inventory" } : undefined
  } })
  h.session("a", { providerID: "claude-agent", id: "auto", variant: "default" })
  await h.prompt("a", "task")
  expect(h.switches.at(-1)).toEqual({ sessionID: "a", model: { providerID: "claude-agent", id: "opus" } })
  fail = "throw"
  h.session("b", { providerID: "openai", id: "auto", variant: "high" })
  await h.prompt("b", "task")
  expect(h.switches.at(-1)).toEqual({ sessionID: "b", model: { providerID: "openai", id: "gpt-6-terra", variant: "high" } })
  fail = "unknown"
  h.session("c", { providerID: "openai", id: "auto" })
  await h.prompt("c", "task")
  expect(h.switches.at(-1)).toEqual({ sessionID: "c", model: { providerID: "openai", id: "gpt-6-terra" } })
  // A missing backing model leaves the alias unchanged rather than guessing.
  h.inventory.openai["gpt-6-terra"].enabled = false
  h.session("d", { providerID: "openai", id: "auto" })
  await h.prompt("d", "task")
  expect(h.switches.length).toBe(3)
})

test("classifier failure pins Claude Auto to Sonnet when it backs the alias", async () => {
  const h = await harness({
    inventory: { "claude-agent": { opus: make("claude-agent", "opus"), sonnet: make("claude-agent", "sonnet") } },
    route: async () => undefined,
  })
  h.session("s", { providerID: "claude-agent", id: "auto", variant: "default" })
  await h.prompt("s", "task")
  expect(h.switches.at(-1)).toEqual({ sessionID: "s", model: { providerID: "claude-agent", id: "sonnet" } })
})

test("inactive providers contribute no candidates", async () => {
  const h = await harness({
    inventory: { openai: { "gpt-6-terra": make("openai", "gpt-6-terra"), "gpt-6-luna": make("openai", "gpt-6-luna") } },
    route: async (_t, items) => ({ model: items.at(-1).id }),
  })
  h.session("s", { providerID: "openai", id: "auto" })
  await h.prompt("s", "task")
  expect(h.classified[0].items).toEqual(["gpt-6-terra", "gpt-6-luna"])
  expect(h.switches[0].model).toEqual({ providerID: "openai", id: "gpt-6-luna" })
})

test("concurrent first prompts share one classification, and a manual switch during it wins", async () => {
  let release!: () => void
  const h = await harness({ route: async () => { await new Promise<void>((resolve) => { release = resolve }); return { model: "haiku" } } })
  const s = h.session("s", { providerID: "openai", id: "auto" })
  const first = h.hooks.prompt({ sessionID: "s", messageID: "1", prompt: { text: "one" }, delivery: "steer" })
  const second = h.hooks.prompt({ sessionID: "s", messageID: "2", prompt: { text: "two" }, delivery: "steer" })
  await new Promise((resolve) => setTimeout(resolve, 0))
  release()
  await Promise.all([first, second])
  expect(h.classified.length).toBe(1)
  expect(h.switches.map((item) => item.model.id)).toEqual(["haiku"])
  const t = h.session("t", { providerID: "openai", id: "auto" })
  const pending = h.prompt("t", "task")
  await new Promise((resolve) => setTimeout(resolve, 0))
  t.model = { providerID: "openai", id: "gpt-6-terra" }
  release()
  await pending
  expect(h.switches.length).toBe(1)
  expect(s.model?.id).toBe("haiku")
})

test("loopback classifier routes across providers with effort through the real transport", async () => {
  let invalid = false
  const received: any[] = []
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => { body += chunk })
    req.on("end", () => {
      const request = JSON.parse(body)
      received.push(request)
      const criteria = Object.entries(request.questions.route.criteria) as [string, string][]
      const choice = criteria.find(([, text]) => text.includes("(haiku)"))?.[0]
        ?? criteria.find(([, text]) => text.startsWith("high reasoning effort:"))?.[0] ?? "o1"
      res.end(JSON.stringify({ model: invalid ? "wrong" : "vllm-sr/d3-lite", answers: { route: { type: "choice", choice } } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const port = (server.address() as net.AddressInfo).port
    const h = await harness({ port, route: (text, items, explicit, p, deadline) => selectRoute(text, items, explicit, p, deadline) })
    h.session("s", { providerID: "openai", id: "auto" })
    await h.prompt("s", "small task")
    expect(Object.keys(received[0].questions.route.criteria).length).toBe(4)
    expect(h.switches[0].model).toEqual({ providerID: "claude-agent", id: "haiku", variant: "high" })
    invalid = true
    h.session("t", { providerID: "openai", id: "auto" })
    await h.prompt("t", "task")
    expect(h.switches[1].model).toEqual({ providerID: "openai", id: "gpt-6-terra" })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})
