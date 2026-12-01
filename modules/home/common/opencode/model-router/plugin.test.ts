import { test, expect, mock } from "bun:test"
import http from "node:http"
import net from "node:net"

mock.module("@opencode/plugin", () => ({ Plugin: { define: (definition: unknown) => definition } }))
const { createModelRouter } = await import("./plugin")

test("Model router owns and caches each provider independently", async () => {
  const make = (providerID: string, id: string) => ({
    id, modelID: id, providerID, name: id, enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: [{ id: "high", settings: providerID === "claude-agent" ? { effort: "high" } : { reasoningEffort: "high" } }],
  })
  const inventory: Record<string, Record<string, any>> = {
    openai: { "gpt-6-terra": make("openai", "gpt-6-terra") },
    "claude-agent": { opus: make("claude-agent", "opus"), haiku: make("claude-agent", "haiku") },
    anthropic: { "claude-opus-4-6": make("anthropic", "claude-opus-4-6") },
  }
  let transform: any, hook: any
  const snapshots: string[][] = []
  const deps = { now: Date.now, selectRoute: async (_: string, items: any[]) => {
    snapshots.push(items.map((item) => item.id))
    return { model: items.at(-1).id, effort: "high" }
  }, selectEffort: async () => undefined }
  await createModelRouter(8000, 5000, deps).setup({
    model: { transform: async (fn: any) => { transform = fn }, list: async () => ({ data: Object.values(inventory).flatMap(Object.values) }) },
    session: { hook: async (_: string, fn: any) => { hook = fn }, context: async () => [{ type: "user", id: "same", text: "task" }] },
  } as any)
  const editor = {
    list: (provider: string) => Object.values(inventory[provider]),
    get: (provider: string, id: string) => inventory[provider][id],
    update: (provider: string, id: string, fn: any) => { const item = {}; fn(item); inventory[provider][id] = { ...item, id } },
  }
  transform(editor)
  expect(inventory.openai.auto.name).toBe("Codex Auto")
  expect(inventory["claude-agent"].auto.name).toBe("Claude Auto")
  expect(inventory.openai.auto.id).toBe("auto")
  expect(inventory["claude-agent"].auto.id).toBe("auto")
  expect(inventory["claude-agent"].auto.modelID).toBe("opus")
  expect(inventory.anthropic.auto).toBeUndefined()
  const event = (providerID: string, id = "auto", variant = "default") => ({ sessionID: "s", kind: "primary", model: { providerID, id, variant } })
  const a = event("claude-agent"), o = event("openai")
  await hook(a); await hook(o); await hook(event("claude-agent"))
  expect(a.model).toEqual({ providerID: "claude-agent", id: "haiku", variant: "high" })
  expect(o.model).toEqual({ providerID: "openai", id: "gpt-6-terra", variant: "high" })
  expect(snapshots).toEqual([["opus", "haiku"], ["gpt-6-terra"]])
  const unrelated = event("anthropic")
  await hook(unrelated)
  expect(unrelated).toEqual(event("anthropic"))
  const explicit = event("claude-agent", "opus")
  await hook(explicit)
  expect(explicit).toEqual(event("claude-agent", "opus"))
  delete inventory["claude-agent"].haiku
  const removed = event("claude-agent")
  await hook(removed)
  expect(removed).toEqual(event("claude-agent"))
  delete inventory.openai.auto
  inventory["claude-agent"].auto = { id: "auto", name: "native" }
  transform(editor)
  expect(inventory["claude-agent"].auto.name).toBe("native")
  const native = event("claude-agent")
  await hook(native)
  expect(native).toEqual(event("claude-agent"))
  const stillOpenAI = event("openai")
  await hook(stillOpenAI)
  expect(stillOpenAI.model.id).toBe("gpt-6-terra")
})

test("Claude Agent classifier failure resolves its own backing model", async () => {
  const base = {
    id: "haiku", modelID: "haiku", providerID: "claude-agent", name: "Haiku", enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] }, variants: [{ id: "special", settings: {} }],
  }
  const inventory: Record<string, any> = { haiku: base }
  let transform: any, hook: any
  await createModelRouter(8000, 5000, {
    now: Date.now, selectRoute: async () => undefined, selectEffort: async () => undefined,
  }).setup({
    model: { transform: async (fn: any) => { transform = fn }, list: async () => ({ data: Object.values(inventory) }) },
    session: { hook: async (_: string, fn: any) => { hook = fn }, context: async () => [{ type: "user", id: "1", text: "task" }] },
  } as any)
  transform({
    list: (provider: string) => provider === "claude-agent" ? Object.values(inventory) : [],
    get: (provider: string, id: string) => provider === "claude-agent" ? inventory[id] : undefined,
    update: (_: string, id: string, fn: any) => { const item = {}; fn(item); inventory[id] = { ...item, id } },
  })
  expect(inventory.auto.modelID).toBe("haiku")
  const event = { sessionID: "s", kind: "primary", model: { providerID: "claude-agent", id: "auto", variant: "default" } }
  await hook(event)
  expect(event.model).toEqual({ providerID: "claude-agent", id: "haiku" })
  const variant = { sessionID: "s", kind: "primary", model: { providerID: "claude-agent", id: "auto", variant: "special" } }
  await hook(variant)
  expect(variant.model).toEqual({ providerID: "claude-agent", id: "haiku", variant: "special" })
  inventory.haiku.enabled = false
  const missing = { sessionID: "s", kind: "primary", model: { providerID: "claude-agent", id: "auto", variant: "default" } }
  await hook(missing)
  expect(missing.model.id).toBe("auto")
})

test("Model router caches model and effort per admitted turn, validates current inventory and bypasses wakes", async () => {
  const received: string[] = []
  let invalid = false
  const server = http.createServer((req, res) => {
    let body = ""
    req.on("data", (chunk) => { body += chunk })
    req.on("end", () => {
      const request = JSON.parse(body)
      received.push(request.state)
      const criteria = Object.entries(request.questions.route.criteria) as [string, string][]
      const choice = criteria.find(([, text]) => /gpt-.*-luna/.test(text))?.[0] ?? criteria.find(([, text]) => text.startsWith("high reasoning effort:"))?.[0] ?? "o1"
      res.end(JSON.stringify({ model: invalid ? "wrong" : "vllm-sr/d3-lite", answers: { route: { type: "choice", choice } } }))
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const hooks: Record<string, any> = {}
  let transform: any
  let messages: any[] = []
  await createModelRouter((server.address() as net.AddressInfo).port).setup({
    model: { transform: async (fn: any) => { transform = fn }, list: async () => ({ data: Object.values(inventory) }) },
    session: { hook: async (name: string, fn: any) => { hooks[name] = fn }, context: async () => messages },
  } as any)
  const makeModel = (id: string, efforts: string[]) => ({
    id, modelID: id, providerID: "openai", name: id, enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: efforts.map((effort) => ({ id: effort, settings: { reasoningEffort: effort } })),
  })
  const inventory: Record<string, any> = {
    "gpt-6.1-terra": makeModel("gpt-6.1-terra", ["high"]),
    "gpt-6-luna": makeModel("gpt-6-luna", ["low", "high"]),
  }
  const editor = {
    get: (_: string, id: string) => inventory[id],
    list: () => Object.values(inventory),
    update: (_: string, id: string, fn: any) => { const model = {}; fn(model); inventory[id] = { ...model, id } },
  }
  const event = (variant = "default", id = "auto", kind = "primary") => ({ sessionID: "s", kind, model: { id, providerID: "openai", variant } })
  try {
    transform(editor)
    expect(inventory.auto.modelID).toBe("gpt-6.1-terra")
    messages = [{ type: "user", id: "A", text: "task" }]
    const first = event()
    await hooks["experimental.model.resolve"](first)
    expect(first.model).toEqual({ providerID: "openai", id: "gpt-6-luna", variant: "high" })
    const explicit = event("low")
    await hooks["experimental.model.resolve"](explicit)
    expect(explicit.model.variant).toBe("low")
    const unsupported = event("missing")
    await hooks["experimental.model.resolve"](unsupported)
    expect(unsupported.model.variant).toBeUndefined()
    expect(received).toEqual(["task", "task"])
    inventory["gpt-7-luna"] = makeModel("gpt-7-luna", ["high"])
    const sameTurn = event()
    await hooks["experimental.model.resolve"](sameTurn)
    expect(sameTurn.model).toEqual({ providerID: "openai", id: "gpt-6-luna", variant: "high" })
    delete inventory["gpt-6-luna"]
    const removed = event()
    await hooks["experimental.model.resolve"](removed)
    expect(removed).toEqual(event())
    messages = [{ type: "user", id: "new", text: "next turn" }]
    const nextTurn = event()
    await hooks["experimental.model.resolve"](nextTurn)
    expect(nextTurn.model.id).toBe("gpt-7-luna")
    delete inventory["gpt-7-luna"]
    inventory["gpt-6-luna"] = makeModel("gpt-6-luna", ["low", "high"])
    for (const boundary of [{ type: "synthetic" }, { type: "idle" }]) {
      messages = [{ type: "user", id: "A", text: "task" }, boundary]
      const wake = event()
      await hooks["experimental.model.resolve"](wake)
      expect(wake).toEqual(event())
    }
    for (const bypass of [event("high", "novel"), event("high", "auto", "title")]) {
      const before = structuredClone(bypass)
      await hooks["experimental.model.resolve"](bypass)
      expect(bypass).toEqual(before)
    }
    delete inventory.auto
    inventory["gpt-6-luna"].variants = []
    transform(editor)
    messages = [{ type: "user", id: "B", text: "no effort" }]
    const noEffort = event()
    await hooks["experimental.model.resolve"](noEffort)
    expect(noEffort.model).toEqual({ providerID: "openai", id: "gpt-6-luna" })
    invalid = true
    messages = [{ type: "user", id: "C", text: "invalid" }]
    const fallback = event()
    await hooks["experimental.model.resolve"](fallback)
    expect(fallback.model.id).toBe("gpt-6.1-terra")
    inventory.auto = { id: "auto", name: "native" }
    transform(editor)
    const native = event()
    await hooks["experimental.model.resolve"](native)
    expect(native).toEqual(event())
    delete inventory.auto
    delete inventory["gpt-6.1-terra"]
    transform(editor)
    expect(inventory.auto.modelID).toBe("gpt-6-luna")
    delete inventory.auto
    delete inventory["gpt-6-luna"]
    transform(editor)
    expect(inventory.auto).toBeUndefined()
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test("Model router revalidates delayed and cached decisions and never caches explicit effort", async () => {
  let release: (() => void) | undefined
  let arrived: (() => void) | undefined
  let waitForRequest = new Promise<void>((resolve) => { arrived = resolve })
  let delay = false
  let requests = 0
  const server = http.createServer((req, res) => {
    req.resume()
    req.on("end", () => {
      requests++
      const reply = () => res.end(JSON.stringify({ model: "vllm-sr/d3-lite", answers: { route: { type: "choice", choice: "o1" } } }))
      if (delay) { release = reply; arrived?.() } else reply()
    })
  })
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve))
  const makeModel = (id: string) => ({
    id, modelID: id, providerID: "openai", name: id, enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: ["low", "high"].map((id) => ({ id, settings: { reasoningEffort: id } })),
  })
  const inventory: Record<string, any> = { "gpt-6-terra": makeModel("gpt-6-terra"), "gpt-6-luna": makeModel("gpt-6-luna") }
  let messages = [{ type: "user", id: "a", text: "task" }]
  let transform: any, hook: any
  await createModelRouter((server.address() as net.AddressInfo).port).setup({
    model: { transform: async (fn: any) => { transform = fn }, list: async () => ({ data: Object.values(inventory) }) },
    session: { hook: async (_: string, fn: any) => { hook = fn }, context: async () => messages },
  } as any)
  transform({ list: () => Object.values(inventory), get: (_: string, id: string) => inventory[id], update: (_: string, id: string, fn: any) => { const item = {}; fn(item); inventory[id] = { ...item, id } } })
  const event = (variant = "default") => ({ sessionID: "s", kind: "primary", model: { providerID: "openai", id: "auto", variant } })
  try {
    delay = true
    const disabled = event("low")
    const pending = hook(disabled)
    await waitForRequest
    inventory["gpt-6-terra"].enabled = false
    delay = false
    release!()
    await pending
    expect(disabled).toEqual(event("low"))
    expect(requests).toBe(1) // explicit #low did not classify effort
    inventory["gpt-6-terra"].enabled = true
    const explicit = event("low")
    await hook(explicit)
    expect(explicit.model.variant).toBe("low")
    expect(requests).toBe(1)
    const automatic = event()
    await hook(automatic)
    expect(automatic.model.variant).toBe("low")
    expect(requests).toBe(2) // auto effort is classified, not copied from #low
    inventory["gpt-6-terra"].variants = [{ id: "high", settings: { reasoningEffort: "high" } }]
    const removedEffort = event()
    await hook(removedEffort)
    expect(removedEffort).toEqual(event())
    messages = [{ type: "user", id: "b", text: "next" }]
    inventory["gpt-6-terra"].variants = makeModel("gpt-6-terra").variants
    const seed = event("high")
    await hook(seed)
    delay = true
    waitForRequest = new Promise<void>((resolve) => { arrived = resolve })
    const delayedEffort = event()
    const pendingEffort = hook(delayedEffort)
    await waitForRequest
    inventory["gpt-6-terra"].variants = [{ id: "high", settings: { reasoningEffort: "high" } }]
    delay = false
    release!()
    await pendingEffort
    expect(delayedEffort).toEqual(event())
    messages = [{ type: "user", id: "c", text: "next again" }]
    delay = true
    waitForRequest = new Promise<void>((resolve) => { arrived = resolve })
    const removedModel = event("high")
    const pendingRemoval = hook(removedModel)
    await waitForRequest
    delete inventory["gpt-6-terra"]
    delay = false
    release!()
    await pendingRemoval
    expect(removedModel).toEqual(event("high"))
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()))
  }
})

test("Model router shares the turn deadline with deferred effort", async () => {
  let now = 0, requests = 0, contexts = 0
  let releaseRoute!: () => void, releaseEffort!: () => void
  let routeArrived!: () => void, effortArrived!: () => void, overlapArrived!: () => void
  const routeStarted = new Promise<void>((resolve) => { routeArrived = resolve })
  const effortStarted = new Promise<void>((resolve) => { effortArrived = resolve })
  const overlapStarted = new Promise<void>((resolve) => { overlapArrived = resolve })
  const deadlines: number[] = []
  const deps = {
    now: () => now,
    selectRoute: async (_text: string, _snapshot: any, _explicit: string | undefined, _port: number, deadline: number) => {
      requests++
      deadlines.push(deadline)
      if (requests === 1) {
        routeArrived()
        await new Promise<void>((resolve) => { releaseRoute = resolve })
      }
      return { model: "gpt-6-terra" }
    },
    selectEffort: async (_text: string, _model: any, _port: number, deadline: number) => {
      deadlines.push(deadline)
      if (now >= deadline) return undefined
      requests++
      effortArrived()
      await new Promise<void>((resolve) => { releaseEffort = resolve })
      return now >= deadline ? undefined : "low"
    },
  }
  const makeModel = (id: string) => ({
    id, modelID: id, providerID: "openai", name: id, enabled: true,
    capabilities: { tools: true, input: ["text"], output: ["text"] },
    variants: ["low", "high"].map((id) => ({ id, settings: { reasoningEffort: id } })),
  })
  const inventory: Record<string, any> = { "gpt-6-terra": makeModel("gpt-6-terra"), "gpt-6-luna": makeModel("gpt-6-luna") }
  let transform: any, hook: any
  let messages = [{ type: "user", id: "a", text: "task" }]
  await createModelRouter(8000, 160, deps).setup({
    model: { transform: async (fn: any) => { transform = fn }, list: async () => ({ data: Object.values(inventory) }) },
    session: { hook: async (_: string, fn: any) => { hook = fn }, context: async () => { if (++contexts === 2) overlapArrived(); return messages } },
  } as any)
  transform({ list: () => Object.values(inventory), get: (_: string, id: string) => inventory[id], update: (_: string, id: string, fn: any) => { const item = {}; fn(item); inventory[id] = { ...item, id } } })
  const event = (variant = "default") => ({ sessionID: "s", kind: "primary", model: { providerID: "openai", id: "auto", variant } })
  const explicit = event("low"), automatic = event()
  const explicitPending = hook(explicit)
  await routeStarted
  const automaticPending = hook(automatic)
  await overlapStarted
  now = 100
  releaseRoute()
  await effortStarted
  expect(deadlines).toEqual([160, 160])
  now = 160
  releaseEffort()
  await Promise.all([explicitPending, automaticPending])
  expect(explicit.model).toEqual({ providerID: "openai", id: "gpt-6-terra", variant: "low" })
  expect(automatic.model).toEqual({ providerID: "openai", id: "gpt-6-terra" })
  expect(requests).toBe(2)
  const cached = event()
  await hook(cached)
  expect(cached.model).toEqual({ providerID: "openai", id: "gpt-6-terra" })
  expect(requests).toBe(2)
  messages = [{ type: "user", id: "b", text: "another task" }]
  await hook(event("low"))
  now = 320
  const expired = event()
  await hook(expired)
  expect(expired.model).toEqual({ providerID: "openai", id: "gpt-6-terra" })
  expect(requests).toBe(3)
})
