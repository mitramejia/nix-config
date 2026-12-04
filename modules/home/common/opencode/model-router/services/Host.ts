import { Context, type Effect, type Option, Schema } from "effect"
import type { CatalogModel, Connection, ModelRef, ProviderID } from "../domain"
import type { Notice } from "../notice"

export class HostError extends Schema.TaggedError<HostError>()("HostError", {
  operation: Schema.String,
  message: Schema.String,
}) {}

// A session's selection may name any provider, not only those the router owns.
export type SelectedModel = Readonly<{ providerID: string; id: string; variant?: string }>

// The OpenCode capabilities the router needs; implemented by the plugin adapter.
export interface Interface {
  readonly listModels: Effect.Effect<readonly CatalogModel[], HostError>
  // Stored session model, else its agent's model, else the configured default.
  readonly effectiveModel: (sessionID: string) => Effect.Effect<Option.Option<SelectedModel>, HostError>
  readonly hasUserHistory: (sessionID: string) => Effect.Effect<boolean, HostError>
  readonly switchModel: (sessionID: string, ref: ModelRef) => Effect.Effect<void, HostError>
  readonly notify: (notice: Notice) => Effect.Effect<void>
  // The provider's active OpenCode connection, if it has one.
  readonly activeConnection: (provider: ProviderID) => Effect.Effect<Option.Option<Connection>, HostError>
}

export class Service extends Context.Service<Service, Interface>()("model-router/Host") {}
