import type { Plugin } from "@opencode/plugin"
import { Effect, Layer, Option } from "effect"
import type { CatalogModel, Connection, ModelRef, ProviderID } from "../domain"
import { noticeRpc, type Notice } from "../notice"
import { Host } from "../services"

type Context = Plugin.Context
type SwitchInput = Parameters<Context["session"]["switchModel"]>[0]
type IntegrationID = Parameters<Context["integration"]["get"]>[0]["integrationID"]
type ConnectionInfo = Awaited<ReturnType<Context["integration"]["get"]>>["data"]["connections"][number]

const attempt = <A>(operation: string, run: () => Promise<A>) =>
  Effect.tryPromise({
    try: run,
    catch: (cause) => new Host.HostError({ operation, message: cause instanceof Error ? cause.message : String(cause) }),
  })

const selection = (ref: { providerID: string; id: string; variant?: string } | null | undefined) =>
  Option.fromNullishOr(ref).pipe(Option.map(({ providerID, id, variant }): Host.SelectedModel =>
    variant === undefined ? { providerID, id } : { providerID, id, variant }))

const connection = (info: ConnectionInfo): Connection => ({
  id: info.type === "credential" ? info.id : `env:${info.name}`,
  needsAuth: info.status?.status === "needs_auth",
})

// Notices travel as RPC events because a server plugin cannot show toasts; without the channel they are only logged.
const noticeChannel = (ctx: Context) =>
  Effect.acquireRelease(
    attempt("rpc.register", () => ctx.rpc.register(noticeRpc, {})),
    (registration) => attempt("rpc.dispose", () => registration.dispose()).pipe(
      Effect.ignoreCause({ log: "Warn", message: "notice channel disposal failed" }),
    ),
  ).pipe(
    Effect.tapError((error) => Effect.logWarning("notices will only be logged").pipe(Effect.annotateLogs({ error: error.message }))),
    Effect.option,
  )

export const layer = (ctx: Context) =>
  Layer.effect(Host.Service, Effect.gen(function* () {
    const channel = yield* noticeChannel(ctx)

    const listModels = attempt("model.list", () => ctx.model.list()).pipe(
      Effect.map(({ data }) => data as readonly CatalogModel[]),
    )

    const agentModel = (agentID: string) =>
      attempt("agent.get", () => ctx.agent.get({ agentID })).pipe(Effect.map(({ data }) => selection(data?.model)))

    const defaultModel = attempt("model.default", () => ctx.model.default()).pipe(
      Effect.map(({ data }) => selection(data && { providerID: data.providerID, id: data.id })),
    )

    const effectiveModel = Effect.fn("Host.effectiveModel")(function* (sessionID: string) {
      const session = yield* attempt("session.get", () => ctx.session.get({ sessionID: sessionID as SwitchInput["sessionID"] }))
      if (session.model) return selection(session.model)
      const fromAgent = session.agent ? yield* agentModel(session.agent) : Option.none()
      return Option.isSome(fromAgent) ? fromAgent : yield* defaultModel
    })

    const hasUserHistory = (sessionID: string) =>
      attempt("session.context", () => ctx.session.context({ sessionID: sessionID as SwitchInput["sessionID"] })).pipe(
        Effect.map((messages) => messages.some((message) => message.type === "user")),
      )

    const switchModel = (sessionID: string, ref: ModelRef) =>
      attempt("session.switchModel", () => ctx.session.switchModel({
        sessionID: sessionID as SwitchInput["sessionID"],
        model: ref as SwitchInput["model"],
      })).pipe(Effect.asVoid)

    const notify = (notice: Notice) =>
      Effect.logWarning(notice.message).pipe(
        Effect.annotateLogs({ sessionID: notice.sessionID ?? "" }),
        Effect.andThen(Option.match(channel, {
          onNone: () => Effect.void,
          onSome: (registration) => attempt("rpc.emit", () => registration.events.emit("notice", notice)).pipe(
            Effect.ignoreCause({ log: "Warn", message: "notice delivery failed" }),
          ),
        })),
      )

    // Each provider's integration shares its ID; OpenCode lists the active connection first.
    const activeConnection = (provider: ProviderID) =>
      attempt("integration.get", () => ctx.integration.get({ integrationID: provider as IntegrationID })).pipe(
        Effect.map(({ data }) => Option.map(Option.fromNullishOr(data.connections[0]), connection)),
      )

    return Host.Service.of({ listModels, effectiveModel, hasUserHistory, switchModel, notify, activeConnection })
  }))
