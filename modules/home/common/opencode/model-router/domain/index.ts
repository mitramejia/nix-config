// Pure routing domain: no OpenCode, Effect, transport, or I/O dependencies.
export { candidates, type Candidate, type CatalogModel } from "./catalog"
export { decision } from "./effort"
export { classifyFailure, type FailureKind, type ProviderFailure } from "./failure"
export { defaultPolicy, divertTarget, eligibleProviders, failoverTarget, shouldFailover, type RoutingPolicy } from "./policy"
export { isProvider, providers, type ModelRef, type ProviderID } from "./provider"
export { recovers, type Connection, type LoginEvent } from "./recovery"
