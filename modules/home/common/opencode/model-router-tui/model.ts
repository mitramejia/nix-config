type Message = { type: string; model?: { providerID?: string; id?: string; variant?: string } }

// A prior turn is not evidence of the model serving a newly admitted prompt.
export function routedModel(messages: readonly Message[] | undefined): string {
  if (!messages) return "unknown"
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (message.type === "user" || message.type === "synthetic") return "unknown"
    if (message.type !== "assistant") continue
    const model = message.model
    if (!model?.providerID || !model.id || model.id === "auto") return "unknown"
    return `${model.providerID}/${model.id}${model.variant ? `#${model.variant}` : ""}`
  }
  return "unknown"
}
