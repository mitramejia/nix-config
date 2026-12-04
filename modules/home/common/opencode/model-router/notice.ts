// User-facing router notices, shared by the server plugin (which emits them) and the TUI (which shows them).
// Dependency-free so both runtimes can load it.

export type NoticeLevel = "info" | "warning"

export type Notice = Readonly<{ level: NoticeLevel; title?: string; message: string; sessionID?: string }>

// A server plugin has no toast API; it publishes notices as RPC events that the TUI plugin subscribes to.
export const noticeRpc = {
  id: "local.model-router",
  methods: {},
  events: {
    notice: {
      schema: {
        type: "object",
        properties: {
          level: { type: "string", enum: ["info", "warning"] },
          title: { type: "string" },
          message: { type: "string" },
          sessionID: { type: "string" },
        },
        required: ["level", "message"],
      },
    },
  },
} as const

export function parseNotice(data: unknown): Notice | undefined {
  if (typeof data !== "object" || data === null) return undefined
  const { level, title, message, sessionID } = data as Record<string, unknown>
  if ((level !== "info" && level !== "warning") || typeof message !== "string") return undefined
  return {
    level, message,
    ...(typeof title === "string" ? { title } : {}),
    ...(typeof sessionID === "string" ? { sessionID } : {}),
  }
}

const providerLabels: Readonly<Record<string, string>> = { openai: "OpenAI", "claude-agent": "Claude" }

const providerLabel = (providerID: string) => providerLabels[providerID] ?? providerID

export type FailoverFacts = Readonly<{
  sessionID: string
  kind: "AuthExpired" | "Unavailable" | "RateLimited" | "Other"
  fromProviderID: string
  toName: string
}>

const cause = ({ kind, fromProviderID }: FailoverFacts) => {
  const from = providerLabel(fromProviderID)
  return kind === "AuthExpired" ? `${from} login expired` : `${from} is unavailable`
}

const failoverTitle = "Model router failover"

// A request failed and the session moved to the other provider mid-turn.
export const failoverNotice = (facts: FailoverFacts): Notice =>
  ({ level: "warning", title: failoverTitle, message: `${cause(facts)} — switched to ${facts.toName}`, sessionID: facts.sessionID })

// A new session started on the other provider because its alias's provider was already down.
export const divertNotice = (facts: FailoverFacts): Notice =>
  ({ level: "warning", title: failoverTitle, message: `${cause(facts)} — using ${facts.toName}`, sessionID: facts.sessionID })
