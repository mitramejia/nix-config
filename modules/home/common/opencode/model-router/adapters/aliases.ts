import type { Plugin } from "@opencode/plugin"
import { candidates, isProvider, providers, type CatalogModel, type ProviderID } from "../domain"

type ModelEditor = Parameters<Parameters<Plugin.Context["model"]["transform"]>[0]>[0]

type Selection = Readonly<{ providerID: string; id: string }>

const aliasNames: Readonly<Record<ProviderID, string>> = { openai: "Codex Auto", "claude-agent": "Claude Auto" }

// The `auto` aliases this plugin injected, keyed by provider, with the real model each one clones.
export class Aliases {
  readonly #backing = new Map<ProviderID, string>()

  owner(ref: Selection | undefined): ProviderID | undefined {
    return ref?.id === "auto" && isProvider(ref.providerID) && this.#backing.has(ref.providerID) ? ref.providerID : undefined
  }

  backings(): Partial<Record<ProviderID, string>> {
    return Object.fromEntries(this.#backing)
  }

  // A native `auto` wins independently per provider. Claude Auto is backed by Sonnet; Codex Auto by its first family.
  readonly inject = (models: ModelEditor): void => {
    this.#backing.clear()
    for (const provider of providers) {
      const available = candidates(models.list(provider) as readonly CatalogModel[], false, provider)
      const backing = (provider === "claude-agent" && available.find((item) => /sonnet/.test(item.id))) || available[0]
      const base = backing && models.get(provider, backing.id)
      if (!base || models.get(provider, "auto")) continue
      models.update(provider, "auto", (model) => {
        Object.assign(model, structuredClone(base), { name: aliasNames[provider] })
        this.#backing.set(provider, base.id)
      })
    }
  }
}
