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
  // The first 2000 characters of the prompt fit the 5 s budget on CPU: d3-lite's p95 decision was
  // 8.9 s at 4000 and 3.9 s at 2000 (MIT-178). benchmark_runner.py mirrors it; a test keeps them equal.
  maxState: 2000,
  maxDescription: 300,
  maxResponse: 1024 * 1024,
} as const

// D3 choice IDs are limited to o1–o8; invalid local edits should fail early.
function validateConfig(config: typeof routerConfig): void {
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535 ||
      !Number.isInteger(config.maxOptions) || config.maxOptions < 2 || config.maxOptions > 8 ||
      [config.budgetMs, config.maxPinnedSessions, config.maxState, config.maxDescription, config.maxResponse]
        .some((value) => !Number.isSafeInteger(value) || value < 1) ||
      !config.classifier || !path.isAbsolute(config.apiKeyFile) || !path.isAbsolute(config.restrictionsFile) || !config.apiKeyEnv ||
      !path.isAbsolute(config.decisionLog.file) || !path.isAbsolute(config.decisionLog.saltFile) ||
      !config.decisionLog.fileEnv || !config.decisionLog.textEnv) {
    throw new Error("Invalid model router configuration")
  }
}

validateConfig(routerConfig)
