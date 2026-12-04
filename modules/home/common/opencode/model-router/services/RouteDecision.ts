import { Data, Schema } from "effect"
import type { FailureKind, ModelRef } from "../domain"
import type { ClassifierError } from "./ClassifierError"

export class NoCandidates extends Schema.TaggedError<NoCandidates>()("NoCandidates", {
  alias: Schema.String,
}) {}

export type FallbackCause = ClassifierError | NoCandidates

export type SkipReason = "UserHistory" | "NoFallbackModel"

// The outcome pinned to a session: a classified model, the alias's backing model, a new session sent past a
// provider already known to be down, a provider failover after a failed request, or no switch.
export type RouteDecision = Data.TaggedEnum<{
  Routed: { readonly ref: ModelRef }
  Fallback: { readonly ref: ModelRef; readonly cause: FallbackCause }
  Diverted: { readonly from: ModelRef; readonly to: ModelRef; readonly kind: FailureKind }
  FailedOver: { readonly from: ModelRef; readonly to: ModelRef; readonly kind: FailureKind }
  Skipped: { readonly reason: SkipReason }
}>

export const RouteDecision = Data.taggedEnum<RouteDecision>()

export type FailedOver = Data.TaggedEnum.Value<RouteDecision, "FailedOver">

// The model a session should run on, if the decision switches it.
export const routeTarget = RouteDecision.$match({
  Routed: ({ ref }) => ref,
  Fallback: ({ ref }) => ref,
  Diverted: ({ to }) => to,
  FailedOver: ({ to }) => to,
  Skipped: () => undefined,
})
