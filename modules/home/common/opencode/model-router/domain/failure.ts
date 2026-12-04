export type FailureKind = "AuthExpired" | "Unavailable" | "RateLimited" | "Other"

export type ProviderFailure = Readonly<{
  type?: string
  message?: string
  status?: number
  response?: Readonly<{ body?: string }>
}>

// OpenCode's specific error types already weigh status, codes and body, so they are trusted as given.
const specific: ReadonlyMap<string | undefined, FailureKind> = new Map([
  ["provider.auth", "AuthExpired"],
  ["provider.rate-limit", "RateLimited"],
  ["provider.transport", "Unavailable"],
  ["provider.timeout", "Unavailable"],
])

// Only failures OpenCode could not pin down are read from their status and body.
const unclassified: ReadonlySet<string | undefined> = new Set([undefined, "provider.unknown", "provider.internal"])

// Proxies such as Headroom report an upstream credential failure as their own 5xx.
const upstreamAuth = /upstream returned 40[13]\b|token has expired|authentication|unauthorized/i

// OpenCode's wording for a transport failure it traced to this machine's network; failing over can't help.
const localNetwork = /^Can't reach .*Check the network connection\./

export function classifyFailure(error: ProviderFailure): FailureKind {
  const { type, status } = error
  if (type === "provider.transport" && localNetwork.test(error.message ?? "")) return "Other"
  const known = specific.get(type)
  if (known) return known
  if (!unclassified.has(type)) return "Other"
  if (status === 401 || status === 403) return "AuthExpired"
  if (status === 429) return "RateLimited"
  const serverSide = type === "provider.internal" || (status !== undefined && status >= 500)
  if (serverSide && upstreamAuth.test(`${error.message ?? ""}\n${error.response?.body ?? ""}`)) return "AuthExpired"
  return serverSide ? "Unavailable" : "Other"
}
