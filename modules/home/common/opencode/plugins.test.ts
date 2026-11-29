import { test, expect, mock, spyOn } from "bun:test"
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs"
import net from "node:net"
import http from "node:http"
import { tmpdir } from "node:os"
import path from "node:path"

// Only the host registration surface is mocked; RTK subprocesses and the
// newline-delimited Herdr socket transport below are real.
mock.module("@opencode/plugin", () => ({ Plugin: { define: (definition: unknown) => definition } }))
mock.module("@opencode/plugin/tui", () => ({ Plugin: { define: (definition: unknown) => definition } }))
mock.module("solid-js", () => ({ createEffect: (effect: () => void) => effect() }))
const rtk = (await import("./plugins/rtk")).default
const browserstack = (await import("./plugins/browserstack-env")).default
const github = (await import("./plugins/github-gh-auth")).default
const herdr = (await import("./plugins/herdr-agent-state/tui")).default
const { createD3Auto } = await import("./plugins/d3-auto")

test("D3 Auto caches model and effort per admitted turn, validates current inventory and bypasses wakes", async () => {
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
  await createD3Auto((server.address() as net.AddressInfo).port).setup({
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
    expect(fallback).toEqual(event())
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

test("D3 Auto revalidates delayed and cached decisions and never caches explicit effort", async () => {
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
  await createD3Auto((server.address() as net.AddressInfo).port).setup({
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

test("D3 Auto shares the turn deadline with deferred effort", async () => {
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
  await createD3Auto(8000, 160, deps).setup({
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

test("RTK delegates shell rewrites, and leaves non-shell/empty/no-match commands alone", async () => {
  let hook: any
  await rtk.setup({
    tool: {
      hook: async (name: string, callback: any) => {
        expect(name).toBe("execute.before")
        hook = callback
      },
    },
  } as any)
  const event = { tool: "shell", input: { command: "git status", description: "keep" } }
  await hook(event)
  expect(event.input).toEqual({ command: "rtk git status", description: "keep" })
  for (const event of [
    { tool: "read", input: { command: "git status" } },
    { tool: "shell", input: { command: "" } },
    { tool: "shell", input: { command: "printf hello" } },
    { tool: "shell", input: null },
  ]) {
    const before = structuredClone(event)
    await hook(event)
    expect(event).toEqual(before)
  }
})

test("RTK failures (including nonzero exit with stdout) pass through", async () => {
  const directory = mkdtempSync("/tmp/rtk-plugin-")
  const oldPath = process.env.PATH
  try {
    let hook: any
    await rtk.setup({
      tool: {
        hook: async (_: string, callback: any) => {
          hook = callback
        },
      },
    } as any)
    const executable = path.join(directory, "rtk")
    writeFileSync(executable, "#!/bin/sh\nprintf 'must-not-use-this'\nexit 1\n")
    chmodSync(executable, 0o755)
    process.env.PATH = directory
    const event = { tool: "bash", input: { command: "git status" } }
    await hook(event)
    expect(event.input.command).toBe("git status")
    rmSync(executable)
    await hook(event)
    expect(event.input.command).toBe("git status")
  } finally {
    process.env.PATH = oldPath
    rmSync(directory, { recursive: true, force: true })
  }
})

test("BrowserStack needs both credentials; transform changes only disabled", async () => {
  const username = process.env.BROWSERSTACK_USERNAME
  const key = process.env.BROWSERSTACK_ACCESS_KEY
  try {
    for (const [user, access] of [
      [undefined, undefined],
      ["fixture", undefined],
      [undefined, "fixture"],
      ["fixture", "fixture"],
    ]) {
      if (user) process.env.BROWSERSTACK_USERNAME = user
      else delete process.env.BROWSERSTACK_USERNAME
      if (access) process.env.BROWSERSTACK_ACCESS_KEY = access
      else delete process.env.BROWSERSTACK_ACCESS_KEY
      const server = { type: "local", command: ["custom"], environment: { KEEP: "yes" }, disabled: false }
      const other = { type: "remote", url: "https://fixture.invalid" }
      let registered = false
      await browserstack.setup({
        mcp: {
          transform: async (callback: any) => {
            registered = true
            callback({
              update: (name: string, update: any) => {
                expect(name).toBe("browserstack")
                update(server)
              },
            })
            // A replayable transform must not add or reset anything else.
            callback({ update: (_: string, update: any) => update(server) })
          },
        },
      } as any)
      expect(registered).toBe(!(user && access))
      expect(server).toEqual({
        type: "local",
        command: ["custom"],
        environment: { KEEP: "yes" },
        disabled: !(user && access),
      })
      expect(other).toEqual({ type: "remote", url: "https://fixture.invalid" })
    }
  } finally {
    if (username === undefined) delete process.env.BROWSERSTACK_USERNAME
    else process.env.BROWSERSTACK_USERNAME = username
    if (key === undefined) delete process.env.BROWSERSTACK_ACCESS_KEY
    else process.env.BROWSERSTACK_ACCESS_KEY = key
  }
})

test("GitHub uses gh only as a missing-PAT fallback and preserves server overrides on replay", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "github-plugin-"))
  const oldPath = process.env.PATH
  const pat = process.env.GITHUB_PAT_TOKEN
  const executable = path.join(directory, "gh")
  const managed = {
    type: "remote",
    url: "https://api.githubcopilot.com/mcp/",
    oauth: false,
    headers: { Authorization: "Bearer ", KEEP: "yes" },
    disabled: false,
  }
  try {
    delete process.env.GITHUB_PAT_TOKEN
    process.env.PATH = directory
    writeFileSync(
      executable,
      '#!/bin/sh\n[ "$*" = "auth token --hostname github.com" ] || exit 1\nprintf "fixture-token\\n"\n',
    )
    chmodSync(executable, 0o755)
    let transform: any
    await github.setup({
      mcp: {
        transform: async (callback: any) => {
          transform = callback
        },
      },
    } as any)
    expect(transform).toBeFunction()
    const apply = (servers: Record<string, any>) =>
      transform({
        update: (name: string, update: any) => {
          if (servers[name]) update(servers[name])
        },
      })
    const servers = { github: structuredClone(managed), other: structuredClone(managed) }
    apply(servers)
    apply(servers)
    expect(servers.github).toEqual({
      ...managed,
      headers: { ...managed.headers, Authorization: "Bearer fixture-token" },
    })
    expect(servers.other).toEqual(managed)
    const fresh = { github: structuredClone(managed) }
    apply(fresh)
    expect(fresh.github).toEqual(servers.github)
    for (const override of [
      { disabled: true },
      { url: "https://custom.example/mcp" },
      { oauth: undefined },
      { oauth: { client_id: "custom" } },
      { headers: { Authorization: "Bearer explicit-pat" } },
      { headers: { Authorization: "Basic explicit" } },
      { headers: { Authorization: "Bearer {env:GITHUB_PAT_TOKEN}" } },
      { headers: { authorization: "Bearer explicit" } },
      { headers: { Authorization: "Bearer ", authorization: "Bearer explicit" } },
      { headers: {} },
      { headers: undefined },
      { type: "local", command: ["custom"] },
    ]) {
      const github = { ...structuredClone(managed), ...override }
      const before = structuredClone(github)
      apply({ github })
      expect(github).toEqual(before)
    }
    apply({}) // An absent server is never created.
    process.env.GITHUB_PAT_TOKEN = "explicit-env-pat"
    await github.setup({
      mcp: {
        transform: async () => {
          throw new Error("must not register with explicit PAT")
        },
      },
    } as any)
  } finally {
    if (pat === undefined) delete process.env.GITHUB_PAT_TOKEN
    else process.env.GITHUB_PAT_TOKEN = pat
    process.env.PATH = oldPath
    rmSync(directory, { recursive: true, force: true })
  }
})

test("GitHub missing/failed gh and invalid output leave config alone without leaking secrets", async () => {
  const directory = mkdtempSync(path.join(tmpdir(), "github-plugin-"))
  const oldPath = process.env.PATH
  const pat = process.env.GITHUB_PAT_TOKEN
  const logs = ["log", "info", "warn", "error", "debug"] as const
  const spies = logs.map((method) => spyOn(console, method).mockImplementation(() => {}))
  try {
    delete process.env.GITHUB_PAT_TOKEN
    process.env.PATH = directory
    const ctx = {
      mcp: {
        transform: async () => {
          throw new Error("must not register on failure")
        },
      },
    }
    await github.setup(ctx as any) // gh is missing.
    for (const script of [
      'printf "fixture-secret-stdout"; printf "fixture-secret-stderr" >&2; exit 1',
      'printf ""',
      'printf "fixture-token\\ninjected-header"',
    ]) {
      writeFileSync(path.join(directory, "gh"), `#!/bin/sh\n${script}\n`)
      chmodSync(path.join(directory, "gh"), 0o755)
      await github.setup(ctx as any)
    }
    for (const spy of spies) expect(spy).not.toHaveBeenCalled()
  } finally {
    for (const spy of spies) spy.mockRestore()
    if (pat === undefined) delete process.env.GITHUB_PAT_TOKEN
    else process.env.GITHUB_PAT_TOKEN = pat
    process.env.PATH = oldPath
    rmSync(directory, { recursive: true, force: true })
  }
})

function terminal(sessionID: string) {
  let route: any = { type: "session", sessionID }
  let listener: any
  let render: any
  const sessions = new Map<string, any>([[sessionID, { id: sessionID }]])
  let stopped = false
  let unregistered = false
  const ctx = {
    data: {
      listen(callback: any) {
        listener = callback
        return () => {
          stopped = true
        }
      },
      session: {
        get: (id: string) => sessions.get(id),
        root: (id: string): string =>
          sessions.get(id)?.parentID ? ctx.data.session.root(sessions.get(id).parentID) : id,
        family: (id: string) => [id],
        status: () => "idle",
        permission: { list: () => [] },
        form: { list: () => [] },
      },
    },
    ui: {
      router: { current: () => route },
      slot(claim: any) {
        expect(claim.append).toBe("app")
        render = claim.render
        render()
        return () => {
          unregistered = true
        }
      },
    },
  }
  return {
    ctx,
    event(type: string, data: any) {
      if (type === "session.created") sessions.set(data.sessionID, { id: data.sessionID, ...data })
      listener({ details: { type, data } })
    },
    select(id: string) {
      route = { type: "session", sessionID: id }
      render()
    },
    cleanup: () => ({ stopped, unregistered }),
  }
}

test("Herdr stays inert outside a Herdr terminal", () => {
  const previous = process.env.HERDR_ENV
  process.env.HERDR_ENV = "0"
  try {
    expect(herdr.setup({} as any)).toBeUndefined()
  } finally {
    if (previous === undefined) delete process.env.HERDR_ENV
    else process.env.HERDR_ENV = previous
  }
})

test("Herdr is pane-local: root/child states, other-root exclusion, socket protocol and cleanup", async () => {
  const directory = mkdtempSync("/tmp/herdr-plugin-")
  const socketPath = path.join(directory, "socket")
  const env = {
    HERDR_ENV: process.env.HERDR_ENV,
    HERDR_SOCKET_PATH: process.env.HERDR_SOCKET_PATH,
    HERDR_PANE_ID: process.env.HERDR_PANE_ID,
  }
  const requests: any[] = []
  let holdResponse = false
  const server = net.createServer((socket) => {
    let text = ""
    socket.on("data", (chunk) => {
      text += chunk
      if (!text.includes("\n")) return
      requests.push(JSON.parse(text.trim()))
      if (!holdResponse) socket.end("{}\n")
    })
  })
  await new Promise<void>((resolve) => server.listen(socketPath, resolve))
  const wait = async (count: number) => {
    for (let attempt = 0; requests.length < count && attempt < 200; attempt++) await Bun.sleep(5)
    expect(requests.length).toBe(count)
  }
  let disposeA: any
  let disposeB: any
  try {
    process.env.HERDR_ENV = "1"
    process.env.HERDR_SOCKET_PATH = socketPath
    process.env.HERDR_PANE_ID = "pane-a"
    const a = terminal("root-a")
    disposeA = herdr.setup(a.ctx as any)
    process.env.HERDR_PANE_ID = "pane-b"
    const b = terminal("root-b")
    disposeB = herdr.setup(b.ctx as any)
    await wait(4)
    const emit = (type: string, data: any) => {
      a.event(type, data)
      b.event(type, data)
    }
    emit("session.created", { sessionID: "root-a" })
    await wait(5)
    expect(requests[4].params.session_start_source).toBe("new")
    emit("session.execution.started", { sessionID: "root-a" })
    await wait(6)
    emit("session.created", { sessionID: "child-a", parentID: "root-a" })
    a.select("child-a")
    emit("permission.asked", { sessionID: "child-a", id: "per-fixture" })
    await wait(7)
    emit("session.execution.succeeded", { sessionID: "root-a" })
    emit("session.execution.failed", { sessionID: "unrelated" })
    await Bun.sleep(30)
    expect(requests.length).toBe(7)
    emit("permission.replied", { sessionID: "child-a", requestID: "per-fixture" })
    await wait(8)
    emit("form.created", { form: { sessionID: "child-a", id: "form-fixture" } })
    await wait(9)
    emit("form.cancelled", { sessionID: "child-a", id: "form-fixture" })
    await wait(10)
    emit("session.execution.succeeded", { sessionID: "root-a" })
    await wait(11)
    emit("session.execution.failed", { sessionID: "root-a" })
    await wait(12)
    emit("session.execution.interrupted", { sessionID: "root-a" })
    await wait(13)
    expect(requests.slice(5).map((r) => r.params.state)).toEqual([
      "working",
      "blocked",
      "working",
      "blocked",
      "working",
      "idle",
      "blocked",
      "idle",
    ])
    for (const request of requests.slice(4)) {
      expect(request.params.pane_id).toBe("pane-a")
      expect(request.params.agent_session_id).toBe("root-a")
      expect(request.params.source).toBe("herdr:opencode")
      expect(request.params.agent).toBe("opencode")
    }
    const sequence = requests.filter((r) => r.params.pane_id === "pane-a").map((r) => r.params.seq)
    expect(sequence.every((seq, i) => i === 0 || seq > sequence[i - 1])).toBe(true)
    // Route selection, rather than unrelated session.created, owns new roots.
    a.select("unhydrated-child")
    await Bun.sleep(30)
    expect(requests.length).toBe(13)
    emit("session.created", { sessionID: "new-root" })
    a.select("new-root")
    await wait(15)
    expect(requests[13].params).toMatchObject({ agent_session_id: "new-root", session_start_source: "new" })
    // Dispose while a real socket is awaiting its response, not only after
    // queued requests have settled. server.close below must still complete.
    holdResponse = true
    emit("session.execution.started", { sessionID: "new-root" })
    await wait(16)
    disposeA()
    disposeB()
    expect(a.cleanup()).toEqual({ stopped: true, unregistered: true })
    expect(b.cleanup()).toEqual({ stopped: true, unregistered: true })
    emit("session.execution.started", { sessionID: "new-root" })
    await Bun.sleep(30)
    expect(requests.length).toBe(16)
  } finally {
    disposeA?.()
    disposeB?.()
    for (const [name, value] of Object.entries(env)) {
      if (value === undefined) delete process.env[name]
      else process.env[name] = value
    }
    await new Promise<void>((resolve) => server.close(() => resolve()))
    rmSync(directory, { recursive: true, force: true })
  }
})
