import { afterAll, expect, mock, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs"
import http from "node:http"
import net from "node:net"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect, Layer } from "effect"
import { routerConfig } from "./config"
import { Classifier, ClassifierInvalidAnswer, ClassifierUnavailable, decision, type Candidate } from "./index"

// The real transport test below talks to a stub classifier, which the deployed
// one requires a bearer key for; the environment override stands in for its file.
process.env.DECISION_API_KEY = "test-key"
// Routing writes a decision log line through the production path. The override keeps it, and its
// fingerprint salt, in a directory of this test's own instead of the operator's XDG state.
const logDirectory = mkdtempSync(path.join(tmpdir(), "model-router-plugin-log-"))
const decisionLog = path.join(logDirectory, "decisions.jsonl")
afterAll(() => rmSync(logDirectory, { recursive: true, force: true }))
process.env[routerConfig.decisionLog.fileEnv] = decisionLog
const decisionLines = () =>
  (existsSync(decisionLog) ? readFileSync(decisionLog, "utf8") : "").split("\n").filter(Boolean).map((line) => JSON.parse(line))

mock.module("@opencode/plugin", () => ({ Plugin: { define: (definition: unknown) => definition } }))
const { createModelRouter } = await import("./plugin")

function make(providerID: string, id: string, efforts = ["high"]) {
  return {
    id, modelID: id, providerID, name: id, enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: efforts.map((effort) => ({ id: effort, settings: { effort } })),
  }
}

type Ref = { providerID: string; id: string; variant?: string }
type Choice = { model: string; effort?: string } | undefined
type Route = (text: string, items: readonly Candidate[], explicit: string | undefined) => Promise<Choice>

// Mirrors the real classifier's contract: a chosen candidate keeps only an effort it supports.
const fakeClassifier = (route: Route) => Layer.succeed(Classifier.Service, Classifier.Service.of({
  choose: (_provider, state, items, explicit) => Effect.tryPromise({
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

const auth401 = { type: "provider.auth", message: "OAuth token has expired", status: 401 }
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
    "claude-agent": { opus: make("claude-agent", "opus", ["high", "max"]), haiku: make("claude-agent", "haiku", ["low", "high"]) },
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
    update: (provider: string, id: string, fn: any) => { const item = { ...inventory[provider][id] }; fn(item); inventory[provider][id] = { ...item, id } },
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

const modelRouter = (variant?: string): Ref => ({ providerID: "claude-agent", id: "auto", ...(variant ? { variant } : {}) })

test("alias injection owns only configured providers and registers the prompt and retry hooks", async () => {
  const h = await harness({ inventory: {
    "claude-agent": { opus: make("claude-agent", "opus"), haiku: make("claude-agent", "haiku") },
    anthropic: { "claude-opus-4-6": make("anthropic", "claude-opus-4-6") },
  } })
  expect(h.inventory["claude-agent"].auto.name).toBe("Model Router")
  expect(h.inventory["claude-agent"].auto.modelID).toBe("opus")
  expect(h.inventory.anthropic.auto).toBeUndefined()
  // No per-turn resolve hook: synthetic and idle wakes are never touched by the router.
  expect(Object.keys(h.hooks)).toEqual(["prompt", "retry"])
})

test("model names gain the version their ID carries; the alias keeps its own name", async () => {
  const h = await harness({ inventory: { "claude-agent": {
    "claude-opus-5": { ...make("claude-agent", "claude-opus-5"), name: "Opus" },
    "claude-opus-4-8": { ...make("claude-agent", "claude-opus-4-8"), name: "Opus 4.8" },
    opus: { ...make("claude-agent", "opus"), name: "Opus" },
  } } })
  h.transform()
  const names = Object.fromEntries(Object.values(h.inventory["claude-agent"]).map((item: any) => [item.id, item.name]))
  expect(names).toEqual({ "claude-opus-5": "Opus 5", "claude-opus-4-8": "Opus 4.8", opus: "Opus", auto: "Model Router" })
  expect(h.inventory["claude-agent"].auto.modelID).toBe("opus")
})

test("Model Router is backed by Sonnet when available", async () => {
  const h = await harness({ inventory: {
    "claude-agent": { opus: make("claude-agent", "opus"), sonnet: make("claude-agent", "sonnet") },
  } })
  expect(h.inventory["claude-agent"].auto.modelID).toBe("sonnet")
})

test("an inactive provider gets no alias and its sessions are not routed", async () => {
  const h = await harness({ inventory: { anthropic: { "claude-opus-4-6": make("anthropic", "claude-opus-4-6") } }, route: async () => ({ model: "opus" }) })
  expect(h.inventory["claude-agent"]).toBeUndefined()
  h.session("s", modelRouter())
  await h.prompt("s", "task")
  expect(h.classified).toEqual([])
  expect(h.switches).toEqual([])
})

test("first real prompt classifies among the alias's provider and pins the same session", async () => {
  const h = await harness({ route: async (_text, items) => ({ model: items.at(-1)!.id, effort: "high" }) })
  h.session("claude", modelRouter("default"))
  await h.prompt("claude", "first task")
  expect(h.classified).toEqual([{ text: "first task", items: ["opus", "haiku"], explicit: undefined }])
  expect(h.switches).toEqual([{ sessionID: "claude", model: { providerID: "claude-agent", id: "haiku", variant: "high" } }])
})

test("a routed session appends one decision log line, and a later turn on the same pin adds none", async () => {
  const before = decisionLines().length
  const h = await harness({ route: async (_text, items) => ({ model: items.at(-1)!.id, effort: "high" }) })
  h.session("ses_logged", modelRouter("default"))
  await h.prompt("ses_logged", "a synthetic first prompt")
  await h.prompt("ses_logged", "a synthetic second prompt")
  const written = decisionLines().slice(before).filter((entry) => entry.sessionID === "ses_logged")
  expect(written).toHaveLength(1)
  expect(written[0]).toMatchObject({
    schema: 1, why: "Routed", chosen: { providerID: "claude-agent", id: "haiku", variant: "high" },
    classifier: { name: routerConfig.classifier }, prompt: { length: "a synthetic first prompt".length },
  })
  expect(written[0].prompt.fingerprint).toMatch(/^sha256:[0-9a-f]{32}$/)
  expect(written[0].prompt.text).toBeUndefined()
})

test("a classifier answer from another provider's catalog is not pinned; the alias's backing model is", async () => {
  const h = await harness({
    inventory: {
      "claude-agent": { opus: make("claude-agent", "opus"), haiku: make("claude-agent", "haiku") },
      anthropic: { "claude-opus-4-6": make("anthropic", "claude-opus-4-6") },
    },
    route: async () => ({ model: "claude-opus-4-6", effort: "high" }),
  })
  h.session("s", modelRouter())
  await h.prompt("s", "task")
  expect(h.switches).toEqual([{ sessionID: "s", model: { providerID: "claude-agent", id: "opus" } }])
})

test("later turns never reclassify; a client re-committing auto gets the same pin back", async () => {
  const h = await harness({ route: async () => ({ model: "haiku", effort: "high" }) })
  const s = h.session("s", modelRouter())
  await h.prompt("s", "first")
  await h.prompt("s", "second")
  expect(h.classified.length).toBe(1)
  expect(h.switches.length).toBe(1)
  s.model = modelRouter("default")
  await h.prompt("s", "third")
  expect(h.classified.length).toBe(1)
  expect(h.switches.at(-1)).toEqual({ sessionID: "s", model: { providerID: "claude-agent", id: "haiku", variant: "high" } })
})

test("an alias session with prior user history (e.g. after restart) is not classified", async () => {
  const h = await harness({ route: async () => ({ model: "opus" }) })
  const s = h.session("s", modelRouter())
  s.history.push({ type: "user", id: "old", text: "historical" }, { type: "assistant" }, { type: "idle" })
  await h.prompt("s", "later turn")
  expect(h.classified).toEqual([])
  expect(h.switches).toEqual([])
})

test("explicit models, native aliases, empty prompts and agent models bypass routing", async () => {
  const h = await harness({ route: async () => ({ model: "opus" }), agents: { pinned: { model: { providerID: "claude-agent", id: "opus" } } } })
  h.session("explicit", { providerID: "claude-agent", id: "haiku", variant: "high" })
  h.session("other", { providerID: "anthropic", id: "auto" })
  h.session("empty", modelRouter())
  h.session("agent", undefined, "pinned")
  await h.prompt("explicit", "task")
  await h.prompt("other", "task")
  await h.prompt("empty", "   ")
  await h.prompt("agent", "task")
  expect(h.classified).toEqual([])
  expect(h.switches).toEqual([])
  h.inventory["claude-agent"].auto = { id: "auto", modelID: "auto", providerID: "claude-agent", name: "native" }
  h.transform()
  h.session("native", modelRouter())
  await h.prompt("native", "task")
  expect(h.classified).toEqual([])
})

test("a session without a stored model routes when the configured default is an owned alias", async () => {
  const h = await harness({ route: async () => ({ model: "opus", effort: "max" }), defaultModel: modelRouter() })
  h.session("child", undefined, "worker")
  await h.prompt("child", "subagent task")
  expect(h.switches).toEqual([{ sessionID: "child", model: { providerID: "claude-agent", id: "opus", variant: "max" } }])
})

test("explicit alias effort is passed to the classifier and kept only where supported", async () => {
  const h = await harness({ route: async (_t, _i, explicit) => ({ model: "haiku", effort: explicit }) })
  h.session("s", modelRouter("max"))
  await h.prompt("s", "task")
  expect(h.classified[0].explicit).toBe("max")
  expect(h.switches[0].model).toEqual({ providerID: "claude-agent", id: "haiku" })
})

test("classifier failure pins the alias's backing model and keeps a supported explicit effort", async () => {
  let fail: "undefined" | "throw" | "unknown" = "undefined"
  const h = await harness({ route: async () => {
    if (fail === "throw") throw new Error("down")
    return fail === "unknown" ? { model: "not-in-inventory" } : undefined
  } })
  h.session("a", modelRouter("default"))
  await h.prompt("a", "task")
  expect(h.switches.at(-1)).toEqual({ sessionID: "a", model: { providerID: "claude-agent", id: "opus" } })
  fail = "throw"
  h.session("b", modelRouter("max"))
  await h.prompt("b", "task")
  expect(h.switches.at(-1)).toEqual({ sessionID: "b", model: { providerID: "claude-agent", id: "opus", variant: "max" } })
  fail = "unknown"
  h.session("c", modelRouter())
  await h.prompt("c", "task")
  expect(h.switches.at(-1)).toEqual({ sessionID: "c", model: { providerID: "claude-agent", id: "opus" } })
  // A missing backing model leaves the alias unchanged rather than guessing.
  h.inventory["claude-agent"].opus.enabled = false
  h.session("d", modelRouter())
  await h.prompt("d", "task")
  expect(h.switches.length).toBe(3)
})

test("classifier failure pins Model Router to Sonnet when it backs the alias", async () => {
  const h = await harness({
    inventory: { "claude-agent": { opus: make("claude-agent", "opus"), sonnet: make("claude-agent", "sonnet") } },
    route: async () => undefined,
  })
  h.session("s", modelRouter("default"))
  await h.prompt("s", "task")
  expect(h.switches.at(-1)).toEqual({ sessionID: "s", model: { providerID: "claude-agent", id: "sonnet" } })
})

test("concurrent first prompts share one classification, and a manual switch during it wins", async () => {
  let release!: () => void
  const h = await harness({ route: async () => { await new Promise<void>((resolve) => { release = resolve }); return { model: "haiku" } } })
  const s = h.session("s", modelRouter())
  const first = h.hooks.prompt({ sessionID: "s", messageID: "1", prompt: { text: "one" }, delivery: "steer" })
  const second = h.hooks.prompt({ sessionID: "s", messageID: "2", prompt: { text: "two" }, delivery: "steer" })
  await new Promise((resolve) => setTimeout(resolve, 10))
  release()
  await Promise.all([first, second])
  expect(h.classified.length).toBe(1)
  expect(h.switches.map((item) => item.model.id)).toEqual(["haiku"])
  const t = h.session("t", modelRouter())
  const pending = h.prompt("t", "task")
  await new Promise((resolve) => setTimeout(resolve, 10))
  t.model = { providerID: "claude-agent", id: "opus" }
  release()
  await pending
  expect(h.switches.length).toBe(1)
  expect(s.model?.id).toBe("haiku")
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
      const choice = criteria.find(([, text]) => text.startsWith("Routine:"))?.[0] ?? "o1"
      res.end(JSON.stringify({ model: invalid ? "wrong" : routerConfig.classifier, answers: { route: { type: "choice", choice } } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  try {
    const port = (server.address() as net.AddressInfo).port
    const h = await harness({ classifier: { port, budgetMs: 5000 } })
    h.session("s", modelRouter())
    await h.prompt("s", "small task")
    // One question: the difficulty band carries the effort, and this inventory has no prose family to override it.
    expect(received.length).toBe(1)
    expect(received[0].questions.route.instructions).toBe("How difficult is this task for an experienced software engineer?")
    expect(Object.keys(received[0].questions.route.criteria).length).toBe(3)
    expect(h.switches[0].model).toEqual({ providerID: "claude-agent", id: "haiku", variant: "low" })
    invalid = true
    h.session("t", modelRouter())
    await h.prompt("t", "task")
    expect(h.switches[1].model).toEqual({ providerID: "claude-agent", id: "opus" })
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

// A Model Router session routed to Haiku.
async function routed() {
  const h = await harness({ route: async (_text, items) => ({ model: items.at(-1)!.id, effort: "high" }) })
  h.session("claude", modelRouter())
  await h.prompt("claude", "task")
  h.switches.length = 0
  return h
}

// Whether a new Model Router session is classified: it is while Claude is healthy; while Claude is down it starts
// on the alias's backing model without asking the classifier.
async function classifiesNewSession(h: Awaited<ReturnType<typeof harness>>, sessionID: string) {
  const before = h.classified.length
  h.session(sessionID, modelRouter())
  await h.prompt(sessionID, "task")
  return h.classified.length > before
}

test("an expired Claude login marks Claude down but, with no other provider, leaves OpenCode's retry decision alone", async () => {
  const h = await routed()
  expect(await h.retry("claude", auth401)).toEqual({ retry: false })
  expect(h.switches).toEqual([])
  expect(h.notices).toEqual([])
  expect(await classifiesNewSession(h, "fresh")).toBe(false)
  expect(h.sessions.fresh.model).toEqual({ providerID: "claude-agent", id: "opus" })
  expect(h.notices).toEqual([])
})

test("a proxy reporting an upstream 401 as its own 500 marks Claude down the same way", async () => {
  const h = await routed()
  expect(await h.retry("claude", headroom401)).toEqual({ retry: false })
  expect(await classifiesNewSession(h, "fresh")).toBe(false)
})

test("a generic gateway error marks Claude down only after three failed requests", async () => {
  const h = await routed()
  expect(await h.retry("claude", badGateway, 2)).toEqual({ retry: false })
  expect(await h.retry("claude", badGateway, 3)).toEqual({ retry: false })
  expect(await classifiesNewSession(h, "before")).toBe(true)
  expect(await h.retry("claude", badGateway, 4)).toEqual({ retry: false })
  expect(await classifiesNewSession(h, "after")).toBe(false)
})

test("a connection that never reached the provider never takes it down however often it fails", async () => {
  const h = await routed()
  const offline = { type: "provider.transport", message: "Can't reach api.anthropic.com. Check the network connection. (getaddrinfo ENOTFOUND)" }
  const refused = { type: "provider.transport", message: "ECONNREFUSED: Unable to connect. Is the computer able to access the url?" }
  const proxyOffline = {
    type: "provider.internal", message: "Bad Gateway", status: 502,
    response: { body: '{"error": {"message": "Failed to connect to upstream API.", "type": "connection_error", "code": "upstream_unreachable"}}' },
  }
  for (const attempt of [4, 5, 6]) {
    for (const error of [offline, refused, proxyOffline]) expect(await h.retry("claude", error, attempt)).toEqual({ retry: false })
  }
  expect(await classifiesNewSession(h, "fresh")).toBe(true)
  expect(h.notices).toEqual([])
})

test("a 403 OpenCode typed as a content filter or quota is not an expired login", async () => {
  const h = await routed()
  expect(await h.retry("claude", { type: "provider.content-filter", message: "Forbidden", status: 403 })).toEqual({ retry: false })
  expect(await h.retry("claude", { type: "provider.quota", message: "Forbidden", status: 403 })).toEqual({ retry: false })
  expect(await classifiesNewSession(h, "fresh")).toBe(true)
})

test("failures in sessions the router does not own say nothing about provider health", async () => {
  const h = await routed()
  h.session("explicit", { providerID: "claude-agent", id: "opus" })
  expect(await h.retry("explicit", auth401)).toEqual({ retry: false })
  // A manual switch away from the pinned model takes the session out of the router's hands.
  h.sessions.claude.model = { providerID: "claude-agent", id: "opus" }
  expect(await h.retry("claude", auth401)).toEqual({ retry: false })
  expect(await classifiesNewSession(h, "fresh")).toBe(true)
})

test("a session on an owned alias without a pin still reports its provider's failures", async () => {
  const h = await harness({ route: async () => ({ model: "haiku" }) })
  const s = h.session("s", modelRouter())
  s.history.push({ type: "user", id: "old", text: "before restart" })
  await h.prompt("s", "later turn")
  expect(await h.retry("s", auth401)).toEqual({ retry: false })
  expect(await classifiesNewSession(h, "fresh")).toBe(false)
})

// Claude taken down by an expired login.
async function down() {
  const h = await routed()
  await h.retry("claude", auth401)
  return h
}

test("a Claude sign-in request that clears recovers Claude", async () => {
  const h = await down()
  h.connections["claude-agent"] = [credential("cred-claude", needsAuth)]
  await h.publish("integration.updated")
  expect(await classifiesNewSession(h, "still-down")).toBe(false)
  h.connections["claude-agent"] = [credential("cred-claude")]
  await h.publish("integration.updated")
  expect(await classifiesNewSession(h, "after")).toBe(true)
})

test("an integration change that fixes no login recovers nothing", async () => {
  const h = await down()
  await h.publish("integration.updated")
  expect(await classifiesNewSession(h, "after")).toBe(false)
})

test("removing the credential does not recover the provider", async () => {
  const h = await down()
  h.connections["claude-agent"] = []
  await h.publish("credential.updated", { integrationID: "claude-agent", credentialID: "cred-claude" })
  await h.publish("credential.switched", { integrationID: "claude-agent", credentialID: null })
  expect(await classifiesNewSession(h, "after")).toBe(false)
})

test("a re-login that activates a new credential recovers the provider; another integration's does not", async () => {
  const h = await down()
  h.connections["claude-agent"] = [credential("cred-claude-2"), credential("cred-claude")]
  await h.publish("credential.switched", { integrationID: "anthropic", credentialID: "cred-claude-2" })
  expect(await classifiesNewSession(h, "other")).toBe(false)
  await h.publish("credential.updated", { integrationID: "claude-agent", credentialID: "cred-claude-2" })
  await h.publish("credential.switched", { integrationID: "claude-agent", credentialID: "cred-claude-2" })
  expect(await classifiesNewSession(h, "after")).toBe(true)
})

test("cleanup aborts the event subscription and disposes the notice channel", async () => {
  const h = await routed()
  expect(h.subscriptions[0].signal.aborted).toBe(false)
  await h.cleanup?.()
  expect(h.subscriptions[0].signal.aborted).toBe(true)
  expect(h.channel.disposed).toBe(true)
})
