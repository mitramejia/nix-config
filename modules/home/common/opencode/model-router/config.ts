import fs from "node:fs"
import os from "node:os"
import path from "node:path"

// Local defaults and protocol bounds. No credentials are stored here: the
// classifier's bearer key is minted 0600 by its service at start, and this is
// only where both sides agree the file lives (DECISION_API_KEY overrides it).
const stateHome = process.env.XDG_STATE_HOME || path.join(os.homedir(), ".local/state")
const configHome = process.env.XDG_CONFIG_HOME || path.join(os.homedir(), ".config")

// The classifier name is set once, in classifier.json beside this file. The
// classifier service and acceptance.mjs read the same file.
const classifierName: unknown = JSON.parse(fs.readFileSync(new URL("./classifier.json", import.meta.url), "utf8")).classifier

export const routerConfig = {
  port: 18791,
  apiKeyFile: path.join(stateHome, "decision-model-server", "api-key"),
  apiKeyEnv: "DECISION_API_KEY",
  // Written by Home Manager from `private.modelRouter`; absent means nothing is disabled.
  restrictionsFile: path.join(configHome, "opencode", "model-router", "restrictions.json"),
  // One line per routed session, outside the repo. `fileEnv` moves the log (and its salt, as
  // `<file>.salt`) so tests never append to the operator's own; `textEnv` set to `1` adds the prompt
  // text, which is off by default and stays on this machine.
  decisionLog: {
    file: path.join(stateHome, "model-router", "decisions.jsonl"),
    saltFile: path.join(stateHome, "model-router", "fingerprint-salt"),
    fileEnv: "MODEL_ROUTER_DECISION_LOG",
    textEnv: "MODEL_ROUTER_LOG_PROMPTS",
  },
  budgetMs: 5000,
  maxPinnedSessions: 256,
  classifier: typeof classifierName === "string" ? classifierName : "",
  maxOptions: 8,
  // A prompt over maxStateHead + maxStateTail characters reaches the classifier as its first
  // maxStateHead, then stateSeparator, then its last maxStateTail (cutState in services/D3.ts), so a
  // question asked after a pasted log or spec survives. Latency follows tokens, not characters: the
  // first 2000 characters of dense log text took d3-lite 3.1 s for one question (~6.4 s for the
  // router's two, past the 5 s budget) against 1.2 s for prose. On 3 paste-then-ask prompts the first
  // 2000 got 1/3 right in 6.4 s, the first 1000 1/3 in 2.4 s, and 600 + 400 3/3 in 2.4 s (MIT-212).
  // At 1000 characters, p95 over real first prompts was 1.9 s on d3-lite and 2.6 s on d3.1-nano
  // (MIT-178). benchmark_runner.py mirrors the cut; its tests and Classifier.test.ts share a fixture.
  maxStateHead: 600,
  maxStateTail: 400,
  stateSeparator: "\n…\n",
  maxDescription: 300,
  maxResponse: 1024 * 1024,
} as const

// D3 choice IDs are limited to o1–o8; invalid local edits should fail early.
function validateConfig(config: typeof routerConfig): void {
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535 ||
      !Number.isInteger(config.maxOptions) || config.maxOptions < 2 || config.maxOptions > 8 ||
      [config.budgetMs, config.maxPinnedSessions, config.maxStateHead, config.maxStateTail, config.maxDescription, config.maxResponse]
        .some((value) => !Number.isSafeInteger(value) || value < 1) ||
      !config.stateSeparator || !config.classifier || !path.isAbsolute(config.apiKeyFile) || !path.isAbsolute(config.restrictionsFile) || !config.apiKeyEnv ||
      !path.isAbsolute(config.decisionLog.file) || !path.isAbsolute(config.decisionLog.saltFile) ||
      !config.decisionLog.fileEnv || !config.decisionLog.textEnv) {
    throw new Error("Invalid model router configuration")
  }
}

validateConfig(routerConfig)
