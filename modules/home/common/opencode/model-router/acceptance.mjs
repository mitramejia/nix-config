import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { chmodSync, copyFileSync, readdirSync, readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
import http from "node:http"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"

assert.equal(process.env.MODEL_ROUTER_ACCEPTANCE, "1", "Set MODEL_ROUTER_ACCEPTANCE=1 to run this isolated fixture")
const binary = process.argv[2] || "opencode"
const root = mkdtempSync(path.join(process.env.TMPDIR || os.tmpdir(), "model-router-"))
const project = path.join(root, "project")
const config = path.join(root, "config", "opencode")
mkdirSync(path.join(config, "plugins"), { recursive: true })
mkdirSync(project)
const pluginSource = readFileSync(fileURLToPath(new URL("./plugin.ts", import.meta.url)), "utf8")
const adapterSource = readFileSync(fileURLToPath(new URL("../plugins/model-router.ts", import.meta.url)), "utf8")
writeFileSync(path.join(config, "plugins/model-router.ts"), adapterSource)
// Installed `destination=source` pairs, e.g. `model-router/plugin.ts=/nix/store/…`, to run as managed symlinks.
const managedSources = process.argv.slice(3).map(pair => pair.split(/=(.*)/s).slice(0, 2))
// The router's runtime sources, as in files.nix: every TypeScript file except tests.
const routerDirectory = fileURLToPath(new URL(".", import.meta.url))
const routerFiles = readdirSync(routerDirectory, { recursive: true, encoding: "utf8" })
  .filter(file => file.endsWith(".ts") && !file.endsWith(".test.ts"))
  .sort()
const managedDestinations = ["plugins/model-router.ts", ...routerFiles.map(file => `model-router/${file}`)]
// Writable copies: sources may be read-only Nix store files, and plugin.ts is overwritten below.
function installRouterFiles() {
  for (const file of routerFiles) {
    const destination = path.join(config, "model-router", file)
    mkdirSync(path.dirname(destination), { recursive: true })
    copyFileSync(path.join(routerDirectory, file), destination)
    chmodSync(destination, 0o644)
  }
}
installRouterFiles()

let classifierRequests = []
let dispatches = []
let claudeDispatches = []
let openaiLoginExpired = false
let classifierMode = "select"
let target = "gpt-6-luna"
const classifier = http.createServer((req, res) => {
  let body = ""
  req.on("data", chunk => body += chunk)
  req.on("end", () => {
    let parsed
    try { parsed = JSON.parse(body) } catch { parsed = null }
    if (req.url !== "/v1/systemone" || req.method !== "POST") {
      res.writeHead(404).end()
      return
    }
    classifierRequests.push({ method: req.method, url: req.url, body: parsed })
    res.setHeader("content-type", "application/json")
    const criteria = Object.entries(parsed.questions.route.criteria)
    const chosen = criteria.find(([, description]) => description.includes(target))
      ?? criteria.find(([, description]) => description.startsWith("high reasoning effort:"))
      ?? criteria[0]
    res.end(JSON.stringify({ model: classifierMode === "invalid" ? "wrong" : "vllm-sr/d3-lite", answers: { route: { type: "choice", choice: chosen[0] } } }))
  })
})
const provider = http.createServer((req, res) => {
  let body = ""
  req.on("data", chunk => body += chunk)
  req.on("end", () => {
    try { dispatches.push({ url: req.url, body: JSON.parse(body) }) } catch {}
    // The assertion concerns the actual outbound model, not generated text. The failover scenario rejects the login.
    const [status, error] = openaiLoginExpired
      ? [401, { message: "Incorrect API key provided", type: "invalid_request_error", code: "invalid_api_key" }]
      : [400, { message: "fixture intentionally stops inference" }]
    res.writeHead(status, { "content-type": "application/json" })
    res.end(JSON.stringify({ error }))
  })
})
// Serves the failover target: Claude Auto's provider, backed by the Anthropic Messages protocol.
const sse = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`
const claude = http.createServer((req, res) => {
  let body = ""
  req.on("data", chunk => body += chunk)
  req.on("end", () => {
    const parsed = JSON.parse(body)
    claudeDispatches.push({ url: req.url, body: parsed })
    res.writeHead(200, { "content-type": "text/event-stream" })
    res.end([
      sse("message_start", { type: "message_start", message: {
        id: "msg_fixture", type: "message", role: "assistant", model: parsed.model, content: [],
        stop_reason: null, stop_sequence: null, usage: { input_tokens: 5, output_tokens: 0 },
      } }),
      sse("content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      sse("content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "FROM-CLAUDE-FIXTURE" } }),
      sse("content_block_stop", { type: "content_block_stop", index: 0 }),
      sse("message_delta", { type: "message_delta", delta: { stop_reason: "end_turn", stop_sequence: null }, usage: { output_tokens: 3 } }),
      sse("message_stop", { type: "message_stop" }),
    ].join(""))
  })
})
const listen = (server, port) => new Promise((resolve, reject) => {
  server.once("error", reject)
  server.listen(port, "127.0.0.1", resolve)
})
const close = server => new Promise(resolve => server.listening ? server.close(resolve) : resolve())

async function waitForAutoCatalog(url, headers, request = fetch, attempts = 150, delay = 100, now = Date.now) {
  let text = ""
  const deadline = now() + 15000
  for (let attempt = 0; attempt < attempts; attempt++) {
    const remaining = deadline - now()
    if (remaining <= 0) break
    const response = await request(url, { headers, signal: AbortSignal.timeout(remaining) })
    text = await response.text()
    assert(response.ok, `managed catalog: ${response.status} ${text}`)
    if (JSON.parse(text).data.some(model => model.providerID === "openai" && model.id === "auto")) return
    if (attempt + 1 < attempts) await new Promise(resolve => setTimeout(resolve, Math.max(0, Math.min(delay, deadline - now()))))
  }
  assert.fail(`managed catalog missing openai/auto: ${text}`)
}

const matchesPrompt = (message, prompt) => message.content === prompt ||
  (Array.isArray(message.content) && message.content.some(part => part.text === prompt))

assert(matchesPrompt({ content: "prompt" }, "prompt"))
assert(matchesPrompt({ content: [{ text: "prompt" }] }, "prompt"))
assert(!matchesPrompt({ content: "other prompt" }, "prompt"))
assert(!matchesPrompt({ content: [{ text: "other prompt" }] }, "prompt"))

// Verify the readiness loop against both delayed initialization and a missing plugin.
let catalogReads = 0
await waitForAutoCatalog("fixture", {}, async () => ({
  ok: true, text: async () => JSON.stringify({ data: ++catalogReads === 1 ? [] : [{ providerID: "openai", id: "auto" }] }),
}), 2, 0)
assert.equal(catalogReads, 2)
await assert.rejects(waitForAutoCatalog("fixture", {}, async () => ({
  ok: true, text: async () => '{"data":[]}',
}), 2, 0), /missing openai\/auto/)
let clock = 0
let deadlineReads = 0
await assert.rejects(waitForAutoCatalog("fixture", {}, async () => {
  deadlineReads++
  clock += 8000
  return { ok: true, text: async () => '{"data":[]}' }
}, 150, 0, () => clock), /missing openai\/auto/)
assert.equal(deadlineReads, 2)

function fixturePlugin() {
  const production = "export default createModelRouter()"
  assert(pluginSource.includes(production), "plugin.ts must end with the production default export")
  return pluginSource.replace(production,
    `export default createModelRouter({ classifier: { port: ${classifier.address().port}, budgetMs: 5000 } })`)
}

try {
  await listen(classifier, 0)
  await listen(provider, 0)
  await listen(claude, 0)
  writeFileSync(path.join(config, "model-router/plugin.ts"),
    fixturePlugin())
  const baseURL = `http://127.0.0.1:${provider.address().port}/v1`
  writeFileSync(path.join(config, "opencode.json"), JSON.stringify({
    plugins: [],
    providers: {
      openai: { settings: { apiKey: "fixture-only", baseURL } },
      // The router's providers are openai and claude-agent; this fixture stands in for the Claude Agent SDK.
      "claude-agent": {
        name: "Claude Agent", package: "@opencode/ai/providers/anthropic",
        settings: { apiKey: "fixture-only", baseURL: `http://127.0.0.1:${claude.address().port}/v1` },
        models: { sonnet: { name: "Sonnet", capabilities: { tools: true, input: ["text"], output: ["text"] } } },
      },
    },
  }))
  const env = {
    PATH: process.env.PATH, HOME: path.join(root, "home"), TMPDIR: root,
    XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"),
    XDG_STATE_HOME: path.join(root, "state"), XDG_CACHE_HOME: path.join(root, "cache"),
    OPENCODE_CONFIG_DIR: config, OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_PASSWORD: "fixture-only",
  }
  if (managedSources.length) {
    assert.deepEqual(managedSources.map(([destination]) => destination).sort(), [...managedDestinations].sort(),
      "the managed router files must match the router's sources")
    for (const [destination, source] of managedSources) {
      rmSync(path.join(config, destination))
      symlinkSync(source, path.join(config, destination))
    }
    const child = spawn(binary, ["serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], {
      cwd: project, env, stdio: ["pipe", "pipe", "pipe"],
    })
    const closed = new Promise(resolve => child.once("close", resolve))
    try {
      const url = await new Promise((resolve, reject) => {
        let output = ""
        const timer = setTimeout(() => reject(new Error("managed server startup timed out")), 15000)
        child.once("error", reject)
        child.once("close", code => reject(new Error(`managed server exited ${code}`)))
        child.stdout.on("data", chunk => {
          output += chunk
          for (const line of output.split("\n")) {
            try {
              const candidate = new URL(JSON.parse(line).url)
              if (candidate.hostname === "127.0.0.1" && candidate.port) {
                clearTimeout(timer)
                resolve(candidate.origin)
                return
              }
            } catch {}
          }
        })
      })
      // A first request activates the location; the model registry may populate afterward.
      await waitForAutoCatalog(`${url}/api/model?location[directory]=${encodeURIComponent(project)}`, {
        authorization: `Basic ${Buffer.from("opencode:fixture-only").toString("base64")}`,
      })
      console.log("PASS managed symlink catalog: openai/auto")
    } finally {
      child.stdin.end()
      const timer = setTimeout(() => child.kill("SIGKILL"), 5000)
      await closed
      clearTimeout(timer)
    }
    for (const destination of managedDestinations) {
      rmSync(path.join(config, destination))
    }
    installRouterFiles()
    writeFileSync(path.join(config, "plugins/model-router.ts"), adapterSource)
    writeFileSync(path.join(config, "model-router/plugin.ts"),
      fixturePlugin())
  }
  async function run(model, prompt) {
    classifierRequests = []
    dispatches = []
    const child = spawn(binary, ["--standalone", "run", "--format", "json", "--model", model, prompt], {
      cwd: project, env, stdio: ["ignore", "pipe", "pipe"],
    })
    let output = ""
    child.stdout.on("data", chunk => output += chunk)
    child.stderr.on("data", chunk => output += chunk)
    const timer = setTimeout(() => child.kill("SIGKILL"), 60000)
    const exit = await new Promise((resolve, reject) => {
      child.once("error", reject)
      child.once("close", (code, signal) => resolve({ code, signal }))
    }).finally(() => clearTimeout(timer))
    return { exit, output, classifierRequests, dispatches }
  }
  const cases = [
    { name: "catalog", mode: "select", model: "openai/auto", expected: "gpt-6-luna", effort: "high" },
    { name: "fallback", mode: "invalid", model: "openai/auto", expected: "gpt-6.1-terra", count: 1 },
    { name: "bypass", mode: "small", model: "openai/gpt-6.1-terra", expected: "gpt-6.1-terra", count: 0 },
  ]
  let failures = 0
  for (const test of cases) {
    classifierMode = test.mode
    target = test.expected
    const prompt = `Synthetic model router acceptance ${test.name}; respond with OK.`
    const result = await run(test.model, prompt)
    try {
      if (test.count !== undefined) assert.equal(result.classifierRequests.length, test.count, JSON.stringify(result))
      else assert(result.classifierRequests.length > 0, JSON.stringify(result))
      if (result.classifierRequests.length) {
        assert.equal(result.classifierRequests[0].url, "/v1/systemone")
        assert.equal(result.classifierRequests[0].body.state, prompt)
      }
      assert(result.dispatches.some(item =>
        item.body.model === test.expected && JSON.stringify(item.body).includes(prompt)), JSON.stringify(result))
      if (test.effort) assert.equal(result.dispatches.find(item =>
        item.body.model === test.expected && item.body.input?.some(message =>
          matchesPrompt(message, prompt)))?.body.reasoning?.effort, test.effort, JSON.stringify(result))
      console.log(`PASS ${test.name}: dispatched ${test.expected}${test.effort ? ` effort=${test.effort}` : ""}`)
    } catch (error) {
      failures++
      console.error(`FAIL ${test.name}: ${error.message}`)
    }
  }
  classifierMode = "select"
  target = "gpt-6-luna"
  classifierRequests = []
  dispatches = []
  const child = spawn(binary, ["serve", "--stdio", "--hostname", "127.0.0.1", "--port", "0"], {
    cwd: project, env, stdio: ["pipe", "pipe", "pipe"],
  })
  let stderr = ""
  child.stderr.on("data", chunk => stderr += chunk)
  const closed = new Promise(resolve => child.once("close", (code, signal) => resolve({ code, signal })))
  try {
    const url = await new Promise((resolve, reject) => {
      let output = ""
      const timer = setTimeout(() => finish(new Error(`server startup timed out: ${stderr}`)), 15000)
      function finish(error, url) {
        clearTimeout(timer)
        child.stdout.off("data", onData)
        child.off("error", onError)
        child.off("close", onClose)
        if (error) reject(error)
        else resolve(url)
      }
      function onError(error) { finish(error) }
      function onClose(code) { finish(new Error(`server exited ${code}: ${stderr}`)) }
      function onData(chunk) {
        output += chunk
        const lines = output.split("\n")
        output = lines.pop()
        for (const line of lines) {
          try {
            const url = new URL(JSON.parse(line).url)
            if (url.protocol === "http:" && url.hostname === "127.0.0.1" && url.port) {
              finish(null, url.origin)
              return
            }
          } catch {}
        }
      }
      child.stdout.on("data", onData)
      child.once("error", onError)
      child.once("close", onClose)
    })
    const location = `?location[directory]=${encodeURIComponent(project)}`
    async function api(route, body) {
      const headers = { authorization: `Basic ${Buffer.from("opencode:fixture-only").toString("base64")}` }
      const response = await fetch(`${url}${route}${location}`, body === undefined ? { headers, signal: AbortSignal.timeout(15000) } : {
        method: "POST", headers: { ...headers, "content-type": "application/json" }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000),
      })
      const text = await response.text()
      assert(response.ok, `${route}: ${response.status} ${text}`)
      return text ? JSON.parse(text).data : null
    }
    async function waitForDispatch(id, count) {
      const deadline = Date.now() + 15000
      while (Date.now() < deadline) {
        if (dispatches.length >= count) {
          // The provider has rejected the request; wait for the session to become idle.
          const context = await api(`/api/session/${id}/context`)
          if (Array.isArray(context) && context.at(-1)?.type === "idle") return
        }
        await new Promise(resolve => setTimeout(resolve, 50))
      }
      throw new Error(`dispatch/idle timeout: ${JSON.stringify({ context: await api(`/api/session/${id}/context`), stderr })}`)
    }
    async function create(model) {
      const created = await api("/api/session", { title: "fixture", model })
      const id = created.id ?? created.session?.id
      assert(id, `missing session ID: ${JSON.stringify(created)}`)
      return id
    }
    // A session already past its first prompt is never classified, even after switching to auto.
    const explicit = await create({ id: "gpt-6.1-terra", providerID: "openai" })
    await api(`/api/session/${explicit}/prompt`, { text: "A historical prompt sent using explicit Terra" })
    await waitForDispatch(explicit, 1)
    assert.equal(classifierRequests.length, 0)
    await api(`/api/session/${explicit}/model`, { model: { id: "auto", providerID: "openai" } })
    await api(`/api/session/${explicit}/synthetic`, { text: "New automatic event, not a user prompt" })
    await waitForDispatch(explicit, 2)
    assert.equal(classifierRequests.length, 0, "synthetic wake must not classify a historical prompt")
    assert.equal(dispatches.at(-1).body.model, "gpt-6.1-terra")
    await api(`/api/session/${explicit}/prompt`, { text: "A later real prompt on auto" })
    await waitForDispatch(explicit, 3)
    assert.equal(classifierRequests.length, 0, "a later turn must not be classified")
    assert.equal(dispatches.at(-1).body.model, "gpt-6.1-terra")
    console.log("PASS synthetic wake and later turns are not classified")
    // A new auto session is pinned by its first real prompt, which that pinned model answers.
    const routed = await create({ id: "auto", providerID: "openai" })
    const prompt = "A first real user prompt"
    await api(`/api/session/${routed}/prompt`, { text: prompt })
    await waitForDispatch(routed, 4)
    assert.equal(classifierRequests.length, 2, "one model and one effort question")
    assert.equal(classifierRequests[0].body.state, prompt)
    assert.equal(dispatches.at(-1).body.model, "gpt-6-luna")
    assert(JSON.stringify(dispatches.at(-1).body).includes(prompt))
    const pinned = await api(`/api/session/${routed}/context`)
    assert.deepEqual(pinned.map(message => message.type), ["model-switched", "user", "assistant", "idle"])
    assert.equal(pinned.findLast(message => message.type === "assistant")?.model?.id, "gpt-6-luna")
    await api(`/api/session/${routed}/prompt`, { text: "Second prompt in the pinned session" })
    await waitForDispatch(routed, 5)
    assert.equal(classifierRequests.length, 2, "the pinned session is not reclassified")
    assert.equal(dispatches.at(-1).body.model, "gpt-6-luna")
    console.log("PASS first prompt pins the session and later turns reuse it")
    classifierMode = "invalid"
    const fallback = await create({ id: "auto", providerID: "openai" })
    await api(`/api/session/${fallback}/prompt`, { text: "Classifier fallback prompt" })
    await waitForDispatch(fallback, 6)
    const failed = await api(`/api/session/${fallback}/context`)
    assert.equal(failed.findLast(message => message.type === "assistant")?.model?.id, "gpt-6.1-terra")
    console.log("PASS classifier failure pins the alias backing model")
    // Last: the expired login marks OpenAI down for every later session on this server.
    const notices = []
    const subscription = new AbortController()
    const events = await fetch(`${url}/api/event`, {
      headers: { authorization: `Basic ${Buffer.from("opencode:fixture-only").toString("base64")}` },
      signal: subscription.signal,
    })
    assert(events.ok, `/api/event: ${events.status}`)
    const collecting = (async () => {
      const decoder = new TextDecoder()
      let buffer = ""
      for await (const chunk of events.body) {
        const frames = (buffer + decoder.decode(chunk, { stream: true })).split("\n\n")
        buffer = frames.pop()
        for (const line of frames.flatMap(frame => frame.split("\n")).filter(line => line.startsWith("data:"))) {
          const event = JSON.parse(line.slice(5))
          if (event.type === "rpc.local.model-router.notice") notices.push(event.data)
        }
      }
    })().catch(error => {
      if (!subscription.signal.aborted) throw error
    })
    try {
      classifierMode = "select"
      target = "gpt-6-luna"
      openaiLoginExpired = true
      const sent = { openai: dispatches.length, claude: claudeDispatches.length }
      const session = await create({ id: "auto", providerID: "openai" })
      const failoverPrompt = "Failover prompt after the OpenAI login expired"
      await api(`/api/session/${session}/prompt`, { text: failoverPrompt })
      const deadline = Date.now() + 15000
      let context = []
      while (Date.now() < deadline && (context.at(-1)?.type !== "idle" || notices.length === 0)) {
        await new Promise(resolve => setTimeout(resolve, 50))
        context = await api(`/api/session/${session}/context`)
      }
      const summary = JSON.stringify({ context, notices, stderr: stderr.slice(-2000) })
      // Routing pins Luna before the prompt; the failed request is retried on Claude within the same turn.
      assert.deepEqual(context.map(message => message.type), ["model-switched", "user", "model-switched", "assistant", "idle"], summary)
      const answer = context.find(message => message.type === "assistant")
      assert.equal(`${answer.model.providerID}/${answer.model.id}`, "claude-agent/sonnet", summary)
      assert.equal(answer.error, undefined, summary)
      assert.equal(context.at(-1).error, undefined, summary)
      assert(JSON.stringify(answer.content).includes("FROM-CLAUDE-FIXTURE"), summary)
      assert(dispatches.slice(sent.openai).some(item =>
        item.body.model === "gpt-6-luna" && JSON.stringify(item.body).includes(failoverPrompt)), summary)
      assert(claudeDispatches.slice(sent.claude).some(item =>
        item.body.model === "sonnet" && JSON.stringify(item.body).includes(failoverPrompt)), summary)
      assert.deepEqual(notices, [{
        level: "warning", title: "Model router failover", message: "OpenAI login expired — switched to Sonnet", sessionID: session,
      }], summary)
      console.log("PASS an expired login fails over to Claude in the same turn and publishes a notice")
      // OpenAI is now down: a new Codex Auto session starts on Claude without classifying or a failing request.
      notices.length = 0
      classifierRequests = []
      const before = { openai: dispatches.length, claude: claudeDispatches.length }
      const diverted = await create({ id: "auto", providerID: "openai" })
      const divertPrompt = "New session while the OpenAI login is still expired"
      await api(`/api/session/${diverted}/prompt`, { text: divertPrompt })
      const divertDeadline = Date.now() + 15000
      let divertContext = []
      while (Date.now() < divertDeadline && (divertContext.at(-1)?.type !== "idle" || notices.length === 0)) {
        await new Promise(resolve => setTimeout(resolve, 50))
        divertContext = await api(`/api/session/${diverted}/context`)
      }
      const divertSummary = JSON.stringify({ context: divertContext, notices, stderr: stderr.slice(-2000) })
      assert.deepEqual(divertContext.map(message => message.type), ["model-switched", "user", "assistant", "idle"], divertSummary)
      const divertAnswer = divertContext.find(message => message.type === "assistant")
      assert.equal(`${divertAnswer.model.providerID}/${divertAnswer.model.id}`, "claude-agent/sonnet", divertSummary)
      assert.equal(divertAnswer.error, undefined, divertSummary)
      assert.equal(classifierRequests.length, 0, divertSummary)
      assert.equal(dispatches.length, before.openai, divertSummary)
      assert(claudeDispatches.slice(before.claude).some(item =>
        item.body.model === "sonnet" && JSON.stringify(item.body).includes(divertPrompt)), divertSummary)
      assert.deepEqual(notices, [{
        level: "warning", title: "Model router failover", message: "OpenAI login expired — using Sonnet", sessionID: diverted,
      }], divertSummary)
      console.log("PASS a new session on a down provider's alias is diverted to Claude and publishes a notice")
    } finally {
      subscription.abort()
      await collecting
    }
  } catch (error) {
    failures++
    console.error(`FAIL API session routing: ${error.message}`)
  } finally {
    child.stdin.end()
    const timer = setTimeout(() => child.kill("SIGKILL"), 5000)
    await closed
    clearTimeout(timer)
  }
  if (failures) process.exitCode = 1
} finally {
  await close(classifier)
  await close(provider)
  await close(claude)
  rmSync(root, { recursive: true, force: true })
}
