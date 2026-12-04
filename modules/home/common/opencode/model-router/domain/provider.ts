export const providers = ["openai", "claude-agent"] as const

export type ProviderID = (typeof providers)[number]

export type ModelRef = Readonly<{ providerID: ProviderID; id: string; variant?: string }>

export const isProvider = (id: string): id is ProviderID => (providers as readonly string[]).includes(id)
