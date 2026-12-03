type Message = { type: string; model?: { providerID?: string; id?: string; variant?: string } }

// A prior turn is not evidence of the model serving a newly admitted prompt.
export function routedModel(messages: readonly Message[] | undefined): string {
  if (!messages) return "unknown (no messages)"
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.type === "user" || message.type === "synthetic") return "pending (awaiting response)"
    if (message.type !== "assistant") continue
    const model = message.model
    if (!model?.providerID || !model.id) return "unknown (response has no model)"
    // The alias itself means the router did not switch this response to a real model.
    if (model.id === "auto") return `${model.providerID}/auto (not routed)`
    return `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`
  }
  return "unknown (no response yet)"
}
