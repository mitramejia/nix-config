import type { Plugin } from "@opencode/plugin"
import { aliasBacking, candidates, isProvider, providers, versionedName, type CatalogModel, type ProviderID } from "../domain"

type ModelEditor = Parameters<Parameters<Plugin.Context["model"]["transform"]>[0]>[0]

type Selection = Readonly<{ providerID: string; id: string }>

const aliasNames: Readonly<Record<ProviderID, string>> = { "claude-agent": "Model Router" }

// The `auto` aliases this plugin injected, keyed by provider, with the real model each one clones.
export class Aliases {
  readonly #backing = new Map<ProviderID, string>()

  owner(ref: Selection | undefined): ProviderID | undefined {
    return ref?.id === "auto" && isProvider(ref.providerID) && this.#backing.has(ref.providerID) ? ref.providerID : undefined
  }

  backings(): Partial<Record<ProviderID, string>> {
    return Object.fromEntries(this.#backing)
  }

  // Names first get the version their ID carries. Then a native `auto` wins independently per provider; each alias
  // clones its provider's backing family (Sonnet for Model Router), else its first available family, under its own name.
  readonly inject = (models: ModelEditor): void => {
    this.#backing.clear()
    for (const provider of providers) {
      for (const { id, name } of models.list(provider)) {
        const versioned = versionedName(id, name)
        if (versioned !== name) models.update(provider, id, (model) => { model.name = versioned })
      }
      const backing = aliasBacking(candidates(models.list(provider) as readonly CatalogModel[], false, provider), provider)
      const base = backing && models.get(provider, backing.id)
      if (!base || models.get(provider, "auto")) continue
      models.update(provider, "auto", (model) => {
        Object.assign(model, structuredClone(base), { name: aliasNames[provider] })
        this.#backing.set(provider, base.id)
      })
    }
  }
}
