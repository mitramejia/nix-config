// Classifier health: warn once per outage, after a grace period for service startup.
export type Health = { failures: number; warned: boolean }
export type Step = { state: Health; event?: "down" | "recovered" }

export const initialHealth: Health = { failures: 0, warned: false }

// The classifier runs as a systemd user service on NixOS and a launchd agent on macOS.
const statusCommands: Record<string, string> = {
  linux: "systemctl --user status decision-model-server",
  darwin: "launchctl print gui/$UID/org.nix-community.home.decision-model-server",
}

export function statusCommand(platform: string = process.platform): string | undefined {
  return statusCommands[platform]
}

export function shouldPoll(platform: string = process.platform): boolean {
  return statusCommand(platform) !== undefined
}

export function step(state: Health, ok: boolean, threshold = 4): Step {
  if (ok) return { state: initialHealth, event: state.warned ? "recovered" : undefined }
  const failures = state.failures + 1
  if (state.warned || failures < threshold) return { state: { ...state, failures } }
  return { state: { failures, warned: true }, event: "down" }
}

export async function probe(port: number, timeoutMs = 2000): Promise<boolean> {
  try {
    return (await fetch(`http://127.0.0.1:${port}/health`, { signal: AbortSignal.timeout(timeoutMs) })).ok
  } catch {
    return false
  }
}
