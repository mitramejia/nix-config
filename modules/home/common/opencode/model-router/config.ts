// Local defaults and protocol bounds. No credentials are stored here.
export const routerConfig = {
  port: 18791,
  budgetMs: 5000,
  maxPinnedSessions: 256,
  classifier: "vllm-sr/d3-lite",
  maxOptions: 8,
  maxState: 4000,
  maxDescription: 300,
  maxResponse: 1024 * 1024,
} as const

// D3 choice IDs are limited to o1–o8; invalid local edits should fail early.
function validateConfig(config: typeof routerConfig): void {
  if (!Number.isInteger(config.port) || config.port < 1 || config.port > 65535 ||
      !Number.isInteger(config.maxOptions) || config.maxOptions < 2 || config.maxOptions > 8 ||
      [config.budgetMs, config.maxPinnedSessions, config.maxState, config.maxDescription, config.maxResponse]
        .some((value) => !Number.isSafeInteger(value) || value < 1) ||
      !config.classifier) {
    throw new Error("Invalid model router configuration")
  }
}

validateConfig(routerConfig)
