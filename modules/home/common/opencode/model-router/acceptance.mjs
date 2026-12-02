import assert from "node:assert/strict"
import { spawn } from "node:child_process"
import { copyFileSync, readFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs"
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
const managedSources = process.argv.slice(3)
const routerFiles = ["config.ts", "index.ts", "plugin.ts", "policy.ts", "routing.ts", "transport.ts"]
const managedDestinations = ["plugins/model-router.ts", ...routerFiles.map(file => `model-router/${file}`)]
// Create a writable destination directory rather than copying a read-only Nix store directory.
mkdirSync(path.join(config, "model-router"))
for (const file of routerFiles) {
  copyFileSync(new URL(`./${file}`, import.meta.url), path.join(config, "model-router", file))
}

let classifierRequests = []
let dispatches = []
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
    // The assertion concerns the actual outbound model, not generated text.
    res.writeHead(400, { "content-type": "application/json" })
    res.end(JSON.stringify({ error: { message: "fixture intentionally stops inference" } }))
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

try {
  await listen(classifier, 0)
  await listen(provider, 0)
  writeFileSync(path.join(config, "model-router/plugin.ts"),
    pluginSource.replace("export default createModelRouter()", `export default createModelRouter(${classifier.address().port})`))
  const baseURL = `http://127.0.0.1:${provider.address().port}/v1`
  writeFileSync(path.join(config, "opencode.json"), JSON.stringify({
    plugins: [],
    providers: { openai: { settings: { apiKey: "fixture-only", baseURL } } },
  }))
  const env = {
    PATH: process.env.PATH, HOME: path.join(root, "home"), TMPDIR: root,
    XDG_CONFIG_HOME: path.join(root, "config"), XDG_DATA_HOME: path.join(root, "data"),
    XDG_STATE_HOME: path.join(root, "state"), XDG_CACHE_HOME: path.join(root, "cache"),
    OPENCODE_CONFIG_DIR: config, OPENCODE_DISABLE_MODELS_FETCH: "true", OPENCODE_PASSWORD: "fixture-only",
  }
  if (managedSources.length) {
    assert.equal(managedSources.length, managedDestinations.length)
    for (const [source, destination] of managedSources.map((source, i) => [source,
      managedDestinations[i]])) {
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
    for (const file of routerFiles) {
      copyFileSync(new URL(`./${file}`, import.meta.url), path.join(config, "model-router", file))
    }
    writeFileSync(path.join(config, "plugins/model-router.ts"), adapterSource)
    writeFileSync(path.join(config, "model-router/plugin.ts"),
      pluginSource.replace("export default createModelRouter()", `export default createModelRouter(${classifier.address().port})`))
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
  rmSync(root, { recursive: true, force: true })
}
