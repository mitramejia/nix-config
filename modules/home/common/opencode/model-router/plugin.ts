import { Plugin } from "@opencode/plugin"
import { Cause, Effect, Layer, ManagedRuntime, Option } from "effect"
import { Aliases } from "./adapters/aliases"
import * as HostLive from "./adapters/HostLive"
import { loadRestriction } from "./adapters/restrictions"
import { makeHandlers } from "./adapters/session"
import type { LoginEvent } from "./domain"
import { Classifier, makeRouterLayer, type RouterOptions } from "./index"

export type ModelRouterOptions = RouterOptions & Readonly<{ classifierLayer?: Layer.Layer<Classifier.Service> }>

// A fixed login may bring a provider back before its cooldown ends. `credential.updated` is left out: it reports
// removals and renames, and a new credential that becomes active also emits `credential.switched`.
const loginEvents = ["integration.updated", "credential.switched"] as const

export function createModelRouter({ classifierLayer, ...options }: ModelRouterOptions = {}) {
  return Plugin.define({
    id: "local.model-router",
    async setup(ctx) {
      const aliases = new Aliases()
      const handlers = makeHandlers(aliases)
      const runtime = ManagedRuntime.make(Layer.mergeAll(
        makeRouterLayer(classifierLayer ?? Classifier.layer(options.classifier), {
          ...options,
          restriction: options.restriction ?? loadRestriction(),
        }),
        HostLive.layer(ctx),
      ))
      type Services = ManagedRuntime.ManagedRuntime.Services<typeof runtime>

      // Hook failures are logged and leave OpenCode's own behaviour unchanged.
      const run = <A, E>(name: string, effect: Effect.Effect<A, E, Services>, unchanged: A) =>
        runtime.runPromise(effect.pipe(Effect.catchCause((cause) =>
          Effect.logWarning(`${name} failed`).pipe(Effect.annotateLogs({ cause: Cause.pretty(cause) }), Effect.as(unchanged)))))

      await ctx.model.transform(aliases.inject)
      await ctx.session.hook("prompt", (event) => run("prompt hook", handlers.onPrompt(event), undefined))
      // Unscoped: the router decides which failing sessions it owns. Local hooks run after built-ins, so this decision wins.
      await ctx.session.hook("retry", async (event) => {
        const decision = await run("retry hook", handlers.onRetry(event), Option.none())
        if (Option.isSome(decision)) event.decision = decision.value
      })

      // Disposing the runtime interrupts this fiber, which aborts the subscription.
      runtime.runFork(Effect.tryPromise({
        try: async (signal) => {
          for await (const event of ctx.event.subscribe({ types: loginEvents, signal })) {
            const login: LoginEvent = event.type === "credential.switched"
              ? { type: event.type, integrationID: event.data.integrationID, credentialID: event.data.credentialID }
              : { type: event.type }
            await run("provider recovery", handlers.onLoginEvent(login), undefined)
          }
        },
        catch: (cause) => cause,
      }).pipe(Effect.catchCause((cause) =>
        Effect.logWarning("event subscription ended").pipe(Effect.annotateLogs({ cause: Cause.pretty(cause) })))))

      return () => runtime.dispose()
    },
  })
}

export default createModelRouter()
