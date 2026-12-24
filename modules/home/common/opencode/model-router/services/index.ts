import { Layer } from "effect"
import { defaultPolicy, noRestriction, type Restriction, type RoutingPolicy } from "../domain"
import * as Classifier from "./Classifier"
import * as DecisionLog from "./DecisionLog"
import * as ProviderHealth from "./ProviderHealth"
import * as Router from "./Router"
import * as SessionPins from "./SessionPins"

export * as Classifier from "./Classifier"
export { ClassifierInvalidAnswer, ClassifierTimeout, ClassifierUnavailable, type ClassifierError } from "./ClassifierError"
export * as DecisionLog from "./DecisionLog"
export * as Host from "./Host"
export * as ProviderHealth from "./ProviderHealth"
export { RouteDecision, routeTarget } from "./RouteDecision"
export * as Router from "./Router"
export * as SessionPins from "./SessionPins"

export type RouterOptions = Readonly<{
  classifier?: Classifier.Options
  policy?: RoutingPolicy
  maxPinnedSessions?: number
  restriction?: Restriction
  // Overridable so a test can capture entries instead of appending to a file.
  decisionLog?: Layer.Layer<DecisionLog.Service>
}>

// Every router service except Host, which the OpenCode adapter provides, over a given classifier.
export const makeRouterLayer = (
  classifier: Layer.Layer<Classifier.Service>,
  {
    policy = defaultPolicy, maxPinnedSessions, restriction = noRestriction, decisionLog = DecisionLog.layer(),
  }: Omit<RouterOptions, "classifier"> = {},
) =>
  Router.layer(policy, restriction).pipe(
    Layer.provideMerge(Layer.mergeAll(classifier, decisionLog, ProviderHealth.layer(policy), SessionPins.layer(maxPinnedSessions))),
  )
