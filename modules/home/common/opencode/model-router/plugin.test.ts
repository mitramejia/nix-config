import { expect, mock, test } from "bun:test"
import http from "node:http"
import net from "node:net"
import { Effect, Layer } from "effect"
import { Classifier, ClassifierInvalidAnswer, ClassifierUnavailable, decision, type Candidate } from "./index"

mock.module("@opencode/plugin", () => ({ Plugin: { define: (definition: unknown) => definition } }))
const { createModelRouter } = await import("./plugin")

function make(providerID: string, id: string, efforts = ["high"]) {
  return {
    id, modelID: id, providerID, name: id, enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: efforts.map((effort) => ({ id: effort, settings: providerID === "claude-agent" ? { effort } : { reasoningEffort: effort } })),
  }
}

type Ref = { providerID: string; id: string; variant?: string }
type Choice = { model: string; effort?: string } | undefined
type Route = (text: string, items: readonly Candidate[], explicit: string | undefined) => Promise<Choice>

// Mirrors the real classifier's contract: a chosen candidate keeps only an effort it supports.
const fakeClassifier = (route: Route) => Layer.succeed(Classifier.Service, Classifier.Service.of({
  choose: (state, items, explicit) => Effect.tryPromise({
    try: () => route(state, items, explicit),
    catch: (cause) => new ClassifierUnavailable({ message: String(cause) }),
  }).pipe(Effect.flatMap((choice) => {
    if (!choice) return Effect.fail(new ClassifierInvalidAnswer({ message: "no choice" }))
    const candidate = items.find((item) => item.id === choice.model)
    return Effect.succeed(candidate ? decision(candidate, choice.effort, explicit)! : choice)
  })),
}))

const credential = (id: string, status?: object) => ({ type: "credential", id, label: "default", method: "oauth", ...(status ? { status } : {}) })
const needsAuth = { status: "needs_auth", message: "Run `claude auth login`." }

const auth401 = { type: "provider.auth", message: "Incorrect API key provided", status: 401 }
const headroom401 = { type: "provider.internal", message: "Upstream returned 401", status: 500 }
const badGateway = { type: "provider.internal", message: "Bad gateway", status: 502 }

// A fake OpenCode host: one session store, the live catalog, recorded switches, notices and events.
async function harness(options: {
  inventory?: Record<string, Record<string, any>>
  route?: Route
  classifier?: { port: number; budgetMs: number }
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
  const notices: { name: string; data: any }[] = []
  const subscriptions: { types: readonly string[]; signal: AbortSignal }[] = []
  const channel = { disposed: false }
  const hooks: Record<string, any> = {}
  type Published = { type: string; data?: object }
  const pending: ((event: Published) => void)[] = []
  const queued: Published[] = []
  // Each provider's active connection comes first, as in OpenCode.
  const connections: Record<string, object[]> = {
    openai: [credential("cred-openai")],
    "claude-agent": [credential("cred-claude")],
  }
  let transform: any
  const classifierLayer = options.classifier ? undefined : fakeClassifier(async (text, items, explicit) => {
    classified.push({ text, items: items.map((item) => item.id), explicit })
    return options.route ? options.route(text, items, explicit) : undefined
  })
  const plugin = createModelRouter({ classifierLayer, classifier: options.classifier })
  const cleanup = await plugin.setup({
    model: {
      transform: async (fn: any) => { transform = fn },
      list: async () => ({ data: Object.values(inventory).flatMap((models) => Object.values(models)) }),
      default: async () => ({ data: options.defaultModel && inventory[options.defaultModel.providerID]?.[options.defaultModel.id] }),
    },
    integration: {
      get: async ({ integrationID }: { integrationID: string }) => ({ data: { id: integrationID, connections: connections[integrationID] ?? [] } }),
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
    rpc: {
      register: async () => ({
        dispose: async () => { channel.disposed = true },
        events: { emit: async (name: string, data: unknown) => { notices.push({ name, data }) } },
      }),
    },
    event: {
      subscribe: ({ types, signal }: { types: readonly string[]; signal: AbortSignal }) => {
        subscriptions.push({ types, signal })
        return (async function* () {
          while (!signal.aborted) {
            yield queued.shift() ?? await new Promise<Published>((resolve) => pending.push(resolve))
          }
        })()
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
  // OpenCode's first retry call for a failed request has attempt 2; the router may replace the decision.
  const retry = async (sessionID: string, error: object, attempt = 2) => {
    const event = { sessionID, agent: "build", model: sessions[sessionID].model, error, attempt, decision: { retry: false } as object }
    await hooks.retry(event)
    return event.decision
  }
  // Like OpenCode, a subscription only receives the event types it asked for.
  const publish = async (type: string, data: object = {}) => {
    const subscribed = subscriptions.some(({ types }) => types.includes(type))
    const waiter = subscribed ? pending.shift() : undefined
    if (waiter) waiter({ type, data })
    else if (subscribed) queued.push({ type, data })
    await new Promise((resolve) => setTimeout(resolve, 10))
  }
  const session = (id: string, model?: Ref, agent?: string) => { sessions[id] = { model, agent, history: [] }; return sessions[id] }
  return {
    inventory, sessions, switches, classified, notices, subscriptions, channel, hooks, connections, prompt, retry, publish, session, cleanup,
    transform: () => transform(editor),
  }
}

test("alias injection owns each provider independently and registers the prompt and retry hooks", async () => {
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
  expect(Object.keys(h.hooks)).toEqual(["prompt", "retry"])
})

test("Claude Auto falls back to Sonnet when available", async () => {
  const h = await harness({ inventory: {
    "claude-agent": { opus: make("claude-agent", "opus"), sonnet: make("claude-agent", "sonnet") },
  } })
  expect(h.inventory["claude-agent"].auto.modelID).toBe("sonnet")
})

test("first real prompt classifies only among the alias's own provider and pins the same session", async () => {
  const h = await harness({ route: async (_text, items) => ({ model: items.at(-1)!.id, effort: "high" }) })
  h.session("claude", { providerID: "claude-agent", id: "auto", variant: "default" })
  h.session("codex", { providerID: "openai", id: "auto", variant: "default" })
  await h.prompt("claude", "first task")
  await h.prompt("codex", "first task")
  expect(h.classified).toEqual([
    { text: "first task", items: ["opus", "haiku"], explicit: undefined },
    { text: "first task", items: ["gpt-6-terra", "gpt-6-luna"], explicit: undefined },
  ])
  expect(h.switches).toEqual([
    { sessionID: "claude", model: { providerID: "claude-agent", id: "haiku", variant: "high" } },
    { sessionID: "codex", model: { providerID: "openai", id: "gpt-6-luna", variant: "high" } },
  ])
})

test("a classifier answer from another provider is not pinned; the alias's backing model is", async () => {
  const h = await harness({ route: async () => ({ model: "gpt-6-luna", effort: "low" }) })
  h.session("s", { providerID: "claude-agent", id: "auto" })
  await h.prompt("s", "task")
  expect(h.switches).toEqual([{ sessionID: "s", model: { providerID: "claude-agent", id: "opus" } }])
})

test("later turns never reclassify; a client re-committing auto gets the same pin back", async () => {
  const h = await harness({ route: async () => ({ model: "haiku", effort: "high" }) })
  const s = h.session("s", { providerID: "claude-agent", id: "auto" })
  await h.prompt("s", "first")
  await h.prompt("s", "second")
  expect(h.classified.length).toBe(1)
  expect(h.switches.length).toBe(1)
  s.model = { providerID: "claude-agent", id: "auto", variant: "default" }
  await h.prompt("s", "third")
  expect(h.classified.length).toBe(1)
  expect(h.switches.at(-1)).toEqual({ sessionID: "s", model: { providerID: "claude-agent", id: "haiku", variant: "high" } })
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
  const h = await harness({ route: async () => ({ model: "opus", effort: "max" }), defaultModel: { providerID: "claude-agent", id: "auto" } })
  h.session("child", undefined, "worker")
  await h.prompt("child", "subagent task")
  expect(h.switches).toEqual([{ sessionID: "child", model: { providerID: "claude-agent", id: "opus", variant: "max" } }])
})

test("explicit alias effort is passed to the classifier and kept only where supported", async () => {
  const h = await harness({ route: async (_t, _i, explicit) => ({ model: "haiku", effort: explicit }) })
  h.session("s", { providerID: "claude-agent", id: "auto", variant: "max" })
  await h.prompt("s", "task")
  expect(h.classified[0].explicit).toBe("max")
  expect(h.switches[0].model).toEqual({ providerID: "claude-agent", id: "haiku" })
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
    route: async (_t, items) => ({ model: items.at(-1)!.id }),
  })
  h.session("s", { providerID: "openai", id: "auto" })
  await h.prompt("s", "task")
  expect(h.classified[0].items).toEqual(["gpt-6-terra", "gpt-6-luna"])
  expect(h.switches[0].model).toEqual({ providerID: "openai", id: "gpt-6-luna" })
})

test("concurrent first prompts share one classification, and a manual switch during it wins", async () => {
  let release!: () => void
  const h = await harness({ route: async () => { await new Promise<void>((resolve) => { release = resolve }); return { model: "gpt-6-luna" } } })
  const s = h.session("s", { providerID: "openai", id: "auto" })
  const first = h.hooks.prompt({ sessionID: "s", messageID: "1", prompt: { text: "one" }, delivery: "steer" })
  const second = h.hooks.prompt({ sessionID: "s", messageID: "2", prompt: { text: "two" }, delivery: "steer" })
  await new Promise((resolve) => setTimeout(resolve, 10))
  release()
  await Promise.all([first, second])
  expect(h.classified.length).toBe(1)
  expect(h.switches.map((item) => item.model.id)).toEqual(["gpt-6-luna"])
  const t = h.session("t", { providerID: "openai", id: "auto" })
  const pending = h.prompt("t", "task")
  await new Promise((resolve) => setTimeout(resolve, 10))
  t.model = { providerID: "openai", id: "gpt-6-terra" }
  release()
  await pending
  expect(h.switches.length).toBe(1)
  expect(s.model?.id).toBe("gpt-6-luna")
})

test("loopback classifier routes within the alias's provider with effort through the real transport", async () => {
  let invalid = false
  const received: any[] = []
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => { body += chunk })
    req.on("end", () => {
      const request = JSON.parse(body)
      received.push(request)
      const criteria = Object.entries(request.questions.route.criteria) as [string, string][]
      const choice = criteria.find(([, text]) => text.includes("(gpt-6-luna)"))?.[0]
        ?? criteria.find(([, text]) => text.startsWith("high reasoning effort:"))?.[0] ?? "o1"
      res.end(JSON.stringify({ model: invalid ? "wrong" : "vllm-sr/d3-lite", answers: { route: { type: "choice", choice } } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const port = (server.address() as net.AddressInfo).port
    const h = await harness({ classifier: { port, budgetMs: 5000 } })
    h.session("s", { providerID: "openai", id: "auto" })
    await h.prompt("s", "small task")
    expect(Object.keys(received[0].questions.route.criteria).length).toBe(2)
    expect(h.switches[0].model).toEqual({ providerID: "openai", id: "gpt-6-luna", variant: "high" })
    invalid = true
    h.session("t", { providerID: "openai", id: "auto" })
    await h.prompt("t", "task")
    expect(h.switches[1].model).toEqual({ providerID: "openai", id: "gpt-6-terra" })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

// A Claude Auto session routed to Haiku, and a Codex Auto session routed to Luna.
async function routed() {
  const h = await harness({ route: async (_text, items) => ({ model: items.at(-1)!.id, effort: "high" }) })
  h.session("claude", { providerID: "claude-agent", id: "auto" })
  h.session("codex", { providerID: "openai", id: "auto" })
  await h.prompt("claude", "task")
  await h.prompt("codex", "task")
  h.switches.length = 0
  return h
}

const luna = { providerID: "openai", id: "gpt-6-luna", variant: "high" }
const haiku = { providerID: "claude-agent", id: "haiku", variant: "high" }

test("an expired Claude login fails a routed session over to the OpenAI tier equivalent and retries at once", async () => {
  const h = await routed()
  expect(await h.retry("claude", auth401)).toEqual({ retry: true, delay: 0 })
  expect(h.switches).toEqual([{ sessionID: "claude", model: luna }])
  expect(h.notices).toEqual([{ name: "notice", data: {
    level: "warning", title: "Model router failover", message: "Claude login expired — switched to gpt-6-luna", sessionID: "claude",
  } }])
})

test("a proxy reporting an upstream 401 as its own 500 fails over the same way", async () => {
  const h = await routed()
  expect(await h.retry("claude", headroom401)).toEqual({ retry: true, delay: 0 })
  expect(h.switches).toEqual([{ sessionID: "claude", model: luna }])
})

test("a generic gateway error fails over only after three failed requests", async () => {
  const h = await routed()
  expect(await h.retry("codex", badGateway, 2)).toEqual({ retry: false })
  expect(await h.retry("codex", badGateway, 3)).toEqual({ retry: false })
  expect(h.switches).toEqual([])
  expect(await h.retry("codex", badGateway, 4)).toEqual({ retry: true, delay: 0 })
  expect(h.switches).toEqual([{ sessionID: "codex", model: haiku }])
  expect(h.notices.at(-1)?.data.message).toBe("OpenAI is unavailable — switched to haiku")
})

test("a local network loss never fails over or takes the provider down", async () => {
  const h = await routed()
  const offline = { type: "provider.transport", message: "Can't reach api.openai.com. Check the network connection. (getaddrinfo ENOTFOUND)" }
  expect(await h.retry("codex", offline, 4)).toEqual({ retry: false })
  expect(h.switches).toEqual([])
  expect(await h.retry("claude", auth401)).toEqual({ retry: true, delay: 0 })
  expect(h.switches).toEqual([{ sessionID: "claude", model: luna }])
})

test("a connection that never reached the provider leaves the decision alone however often it fails", async () => {
  const h = await routed()
  const refused = { type: "provider.transport", message: "ECONNREFUSED: Unable to connect. Is the computer able to access the url?" }
  const proxyOffline = {
    type: "provider.internal", message: "Bad Gateway", status: 502,
    response: { body: '{"error": {"message": "Failed to connect to upstream API.", "type": "connection_error", "code": "upstream_unreachable"}}' },
  }
  for (const attempt of [4, 5, 6]) {
    expect(await h.retry("codex", refused, attempt)).toEqual({ retry: false })
    expect(await h.retry("codex", proxyOffline, attempt)).toEqual({ retry: false })
  }
  expect(h.switches).toEqual([])
  expect(h.notices).toEqual([])
  // OpenAI was never marked down, so Claude can still fail over to it.
  expect(await h.retry("claude", auth401)).toEqual({ retry: true, delay: 0 })
  expect(h.switches).toEqual([{ sessionID: "claude", model: luna }])
})

test("no failover when the target provider is down; the decision is left untouched", async () => {
  const h = await routed()
  await h.retry("claude", auth401)
  h.switches.length = 0
  // Claude is now down, so an OpenAI failure has nowhere to go.
  expect(await h.retry("codex", auth401)).toEqual({ retry: false })
  expect(h.switches).toEqual([])
})

test("sessions the router does not own are left untouched", async () => {
  const h = await routed()
  h.session("explicit", { providerID: "openai", id: "gpt-6-terra" })
  expect(await h.retry("explicit", auth401)).toEqual({ retry: false })
  // A manual switch away from the pinned model takes the session out of the router's hands.
  h.sessions.claude.model = { providerID: "claude-agent", id: "opus" }
  expect(await h.retry("claude", auth401)).toEqual({ retry: false })
  expect(h.switches).toEqual([])
  expect(h.notices).toEqual([])
})

test("a session on an owned alias without a pin is still failed over", async () => {
  const h = await harness({ route: async () => ({ model: "haiku" }) })
  const s = h.session("s", { providerID: "claude-agent", id: "auto" })
  s.history.push({ type: "user", id: "old", text: "before restart" })
  await h.prompt("s", "later turn")
  expect(await h.retry("s", auth401)).toEqual({ retry: true, delay: 0 })
  expect(h.switches).toEqual([{ sessionID: "s", model: { providerID: "openai", id: "gpt-6-terra" } }])
})

test("a failed-over session never bounces back to the provider that just failed", async () => {
  const h = await routed()
  await h.retry("claude", auth401)
  expect(await h.retry("claude", auth401)).toEqual({ retry: false })
  await h.prompt("claude", "next turn")
  expect(await h.retry("claude", auth401)).toEqual({ retry: false })
  expect(h.switches).toEqual([{ sessionID: "claude", model: luna }])
})

test("a new session on a down provider's alias starts on the other provider without a failing request", async () => {
  const h = await routed()
  await h.retry("claude", auth401)
  h.switches.length = 0
  h.notices.length = 0
  const classifiedBefore = h.classified.length
  const s = h.session("fresh", { providerID: "claude-agent", id: "auto" })
  await h.prompt("fresh", "task")
  // Opus backs Claude Auto here, so the session starts on its OpenAI tier equivalent.
  const terra = { providerID: "openai", id: "gpt-6-terra" }
  expect(h.classified.length).toBe(classifiedBefore)
  expect(h.switches).toEqual([{ sessionID: "fresh", model: terra }])
  expect(h.notices).toEqual([{ name: "notice", data: {
    level: "warning", title: "Model router failover", message: "Claude login expired — using gpt-6-terra", sessionID: "fresh",
  } }])
  // The divert is this turn's failover: no bounce back to the provider that is down.
  expect(await h.retry("fresh", auth401)).toEqual({ retry: false })
  // A re-committed alias gets the same pin back without a second notice.
  s.model = { providerID: "claude-agent", id: "auto" }
  await h.prompt("fresh", "next turn")
  expect(h.switches.at(-1)).toEqual({ sessionID: "fresh", model: terra })
  expect(h.notices.length).toBe(1)
})

test("a 403 OpenCode typed as a content filter or quota is not an expired login", async () => {
  const h = await routed()
  expect(await h.retry("claude", { type: "provider.content-filter", message: "Forbidden", status: 403 })).toEqual({ retry: false })
  expect(await h.retry("claude", { type: "provider.quota", message: "Forbidden", status: 403 })).toEqual({ retry: false })
  expect(h.switches).toEqual([])
  expect(h.notices).toEqual([])
})

test("switching a routed session to the other provider's alias keeps it there", async () => {
  const h = await routed()
  h.sessions.claude.model = { providerID: "openai", id: "auto" }
  await h.prompt("claude", "next turn")
  expect(h.switches).toEqual([])
  expect(h.sessions.claude.model).toEqual({ providerID: "openai", id: "auto" })
  // A session keeps one pin, so returning to Claude Auto is a later turn on the alias, not a reclassification.
  h.sessions.claude.model = { providerID: "claude-agent", id: "auto" }
  await h.prompt("claude", "another turn")
  expect(h.switches).toEqual([])
  expect(h.sessions.claude.model).toEqual({ providerID: "claude-agent", id: "auto" })
})

// Providers taken down by expired logins, in order: the first fails over, a second has nowhere to go.
async function down(...sessions: ("claude" | "codex")[]) {
  const h = await routed()
  for (const sessionID of sessions) await h.retry(sessionID, auth401)
  h.switches.length = 0
  h.notices.length = 0
  return h
}

// The provider each alias's new session starts on: its own while up; while down, the other one if that is up.
async function firstRoutes(h: Awaited<ReturnType<typeof harness>>, id: string) {
  h.session(`${id}-claude`, { providerID: "claude-agent", id: "auto" })
  h.session(`${id}-codex`, { providerID: "openai", id: "auto" })
  await h.prompt(`${id}-claude`, "task")
  await h.prompt(`${id}-codex`, "task")
  return [h.sessions[`${id}-claude`].model?.providerID, h.sessions[`${id}-codex`].model?.providerID]
}

test("a Claude sign-in request that clears recovers Claude only", async () => {
  const h = await down("claude", "codex")
  h.connections["claude-agent"] = [credential("cred-claude", needsAuth)]
  await h.publish("integration.updated")
  h.connections["claude-agent"] = [credential("cred-claude")]
  await h.publish("integration.updated")
  expect(await firstRoutes(h, "after")).toEqual(["claude-agent", "claude-agent"])
})

test("a connection newly needing sign-in neither recovers a provider nor drops its failover pins", async () => {
  const h = await routed()
  await h.retry("claude", auth401)
  h.switches.length = 0
  h.connections["claude-agent"] = [credential("cred-claude", needsAuth)]
  await h.publish("integration.updated")
  expect(await h.retry("codex", auth401)).toEqual({ retry: false })
  h.sessions.claude.model = { providerID: "claude-agent", id: "auto" }
  await h.prompt("claude", "next turn")
  expect(h.switches).toEqual([{ sessionID: "claude", model: luna }])
})

test("an integration change that fixes no login recovers nothing", async () => {
  const h = await down("claude")
  await h.publish("integration.updated")
  expect(await firstRoutes(h, "after")).toEqual(["openai", "openai"])
})

test("removing a provider's credential does not recover it", async () => {
  const h = await down("codex")
  h.connections.openai = []
  await h.publish("credential.updated", { integrationID: "openai", credentialID: "cred-openai" })
  await h.publish("credential.switched", { integrationID: "openai", credentialID: null })
  expect(await firstRoutes(h, "after")).toEqual(["claude-agent", "claude-agent"])
})

test("a re-login that activates a new credential recovers that provider only", async () => {
  const h = await down("claude", "codex")
  h.connections.openai = [credential("cred-openai-2"), credential("cred-openai")]
  await h.publish("credential.updated", { integrationID: "openai", credentialID: "cred-openai-2" })
  await h.publish("credential.switched", { integrationID: "openai", credentialID: "cred-openai-2" })
  expect(await firstRoutes(h, "after")).toEqual(["openai", "openai"])
})

test("after recovery, re-selecting the original alias no longer returns to the failover target", async () => {
  const h = await routed()
  await h.retry("claude", auth401)
  const fresh = h.session("fresh", { providerID: "claude-agent", id: "auto" })
  await h.prompt("fresh", "task")
  h.switches.length = 0
  h.connections["claude-agent"] = [credential("cred-claude-2")]
  await h.publish("credential.switched", { integrationID: "claude-agent", credentialID: "cred-claude-2" })
  h.sessions.claude.model = { providerID: "claude-agent", id: "auto" }
  fresh.model = { providerID: "claude-agent", id: "auto" }
  await h.prompt("claude", "after re-login")
  await h.prompt("fresh", "after re-login")
  expect(h.switches).toEqual([])
  expect(h.sessions.claude.model).toEqual({ providerID: "claude-agent", id: "auto" })
  expect(fresh.model).toEqual({ providerID: "claude-agent", id: "auto" })
})

test("cleanup aborts the event subscription and disposes the notice channel", async () => {
  const h = await routed()
  expect(h.subscriptions[0].signal.aborted).toBe(false)
  await h.cleanup?.()
  expect(h.subscriptions[0].signal.aborted).toBe(true)
  expect(h.channel.disposed).toBe(true)
})
