import { Effect, Option } from "effect"
import { routerConfig } from "../config"
import {
  isProvider, providers, recovers, type CatalogModel, type Connection, type LoginEvent, type ModelRef, type ProviderFailure,
  type ProviderID,
} from "../domain"
import { divertNotice, failoverNotice } from "../notice"
import { Host, ProviderHealth, RouteDecision, Router, routeTarget, SessionPins } from "../services"
import type { Aliases } from "./aliases"

type Selection = Readonly<{ providerID: string; id: string; variant?: string }>

type PromptEvent = Readonly<{ sessionID: string; prompt: Readonly<{ text: string }> }>

type RetryEvent = Readonly<{ sessionID: string; model: Selection; error: ProviderFailure; attempt: number }>

type RetryNow = Readonly<{ retry: true; delay: 0 }>

const retryNow: RetryNow = { retry: true, delay: 0 }

// Sessions that already failed over in their current turn; a new prompt starts a new turn.
class FailoverTurns {
  readonly #sessions = new Set<string>()

  constructor(private readonly capacity = routerConfig.maxPinnedSessions) {}

  has(sessionID: string) {
    return this.#sessions.has(sessionID)
  }

  mark(sessionID: string) {
    this.#sessions.delete(sessionID)
    this.#sessions.add(sessionID)
    if (this.#sessions.size > this.capacity) this.#sessions.delete(this.#sessions.values().next().value!)
  }

  reset(sessionID: string) {
    this.#sessions.delete(sessionID)
  }
}

const sameModel = (a: Selection | undefined, b: Selection) => a?.providerID === b.providerID && a.id === b.id

const explicitEffort = ({ variant }: Selection) => (variant && variant !== "default" ? variant : undefined)

const modelName = (models: readonly CatalogModel[], ref: ModelRef) =>
  models.find((item) => item.providerID === ref.providerID && item.id === ref.id)?.name ?? ref.id

export const makeHandlers = (aliases: Aliases) => {
  const turns = new FailoverTurns()
  const owner = (selection: Option.Option<Selection>) => aliases.owner(Option.getOrUndefined(selection))

  // Only a session's first real prompt is classified; restarts never reroute later turns.
  const decide = (sessionID: string, alias: ProviderID, text: string, effort: string | undefined) =>
    Effect.gen(function* () {
      const host = yield* Host.Service
      if (yield* host.hasUserHistory(sessionID)) return RouteDecision.Skipped({ reason: "UserHistory" })
      const router = yield* Router.Service
      return yield* router.route({
        sessionID, alias, text, explicitEffort: effort, backing: aliases.backings(), models: yield* host.listModels,
      })
    })

  // Runs before the prompt is admitted, so a switch applies to this same message.
  const onPrompt = Effect.fn("ModelRouter.prompt")(
    function* ({ sessionID, prompt }: PromptEvent) {
      turns.reset(sessionID)
      const host = yield* Host.Service
      const pins = yield* SessionPins.Service
      const current = yield* host.effectiveModel(sessionID)
      const alias = owner(current)
      if (!alias || Option.isNone(current)) return
      // Concurrent first prompts share one decision; a re-committed alias gets its earlier pin back.
      let decided = false
      const compute = decide(sessionID, alias, prompt.text, explicitEffort(current.value)).pipe(
        Effect.tap(() => Effect.sync(() => { decided = true })),
      )
      const decision = prompt.text.trim()
        ? Option.some(yield* pins.getOrCompute(sessionID, alias, compute))
        : Option.flatMap(yield* pins.get(sessionID), (pin) => pin.alias === alias ? Option.some(pin.decision) : Option.none())
      const target = Option.getOrUndefined(Option.flatMap(decision, (value) => Option.fromNullishOr(routeTarget(value))))
      // A manual model change made while deciding wins.
      if (!target || !owner(yield* host.effectiveModel(sessionID))) return
      yield* host.switchModel(sessionID, target)
      // Only the prompt that made a divert announces it, and it counts as this turn's failover.
      if (!decided || Option.isNone(decision) || decision.value._tag !== "Diverted") return
      const { from, to, kind } = decision.value
      turns.mark(sessionID)
      const toName = modelName(yield* host.listModels, to)
      yield* host.notify(divertNotice({ sessionID, kind, fromProviderID: from.providerID, toName }))
    },
    (effect, { sessionID }) => Effect.annotateLogs(effect, { sessionID }),
  )

  // The session is the router's while it runs on an owned alias or on the model the router pinned; yields that alias.
  const owningAlias = Effect.fnUntraced(function* (sessionID: string, model: Selection) {
    const alias = aliases.owner(model)
    if (alias) return Option.some(alias)
    const pin = yield* (yield* SessionPins.Service).get(sessionID)
    return Option.map(Option.filter(pin, ({ decision }) => sameModel(routeTarget(decision), model)), ({ alias }) => alias)
  })

  // At most one failover per turn, so a session never bounces back to the provider that just failed.
  const onRetry = Effect.fn("ModelRouter.retry")(
    function* (event: RetryEvent) {
      const { sessionID, model } = event
      if (!isProvider(model.providerID) || turns.has(sessionID)) return Option.none<RetryNow>()
      const alias = yield* owningAlias(sessionID, model)
      if (Option.isNone(alias)) return Option.none<RetryNow>()
      const host = yield* Host.Service
      const router = yield* Router.Service
      const models = yield* host.listModels
      const failing: ModelRef = { providerID: model.providerID, id: model.id, ...(model.variant ? { variant: model.variant } : {}) }
      const result = yield* router.failover({
        sessionID, failing, models, error: event.error, attempt: event.attempt, backing: aliases.backings(),
      })
      if (Option.isNone(result)) return Option.none<RetryNow>()
      const { to, kind } = result.value
      yield* host.switchModel(sessionID, to)
      turns.mark(sessionID)
      yield* (yield* SessionPins.Service).set(sessionID, { alias: alias.value, decision: result.value })
      yield* host.notify(failoverNotice({ sessionID, kind, fromProviderID: model.providerID, toName: modelName(models, to) }))
      return Option.some(retryNow)
    },
    (effect, { sessionID }) => Effect.annotateLogs(effect, { sessionID }),
  )

  // The connection last seen per provider, so a cleared sign-in request can be told from an unrelated change.
  const seen = new Map<ProviderID, Connection>()

  // A fixed login brings its provider back before the cooldown ends. Pins that failed over away from it go too, so
  // a session put back on its alias routes normally instead of returning to the failover target.
  const recheck = (event: LoginEvent, provider: ProviderID) =>
    Effect.gen(function* () {
      const now = Option.getOrUndefined(yield* (yield* Host.Service).activeConnection(provider))
      const before = seen.get(provider)
      if (now) seen.set(provider, now)
      else seen.delete(provider)
      if (!recovers(event, before, now)) return
      yield* (yield* ProviderHealth.Service).recover(provider)
      yield* (yield* SessionPins.Service).drop(({ decision }) =>
        (decision._tag === "FailedOver" || decision._tag === "Diverted") && decision.from.providerID === provider)
      yield* Effect.logInfo("login fixed; provider recovered")
    }).pipe(
      Effect.catchTag("HostError", (error) =>
        Effect.logWarning("connection check failed").pipe(Effect.annotateLogs({ error: error.message }))),
      Effect.annotateLogs({ provider }),
    )

  const onLoginEvent = Effect.fn("ModelRouter.login")(function* (event: LoginEvent) {
    const affected = event.type === "integration.updated"
      ? providers
      : providers.filter((provider) => provider === event.integrationID)
    yield* Effect.forEach(affected, (provider) => recheck(event, provider), { discard: true })
  })

  return { onPrompt, onRetry, onLoginEvent }
}
