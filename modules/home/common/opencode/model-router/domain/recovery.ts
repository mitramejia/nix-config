// A provider's active OpenCode connection: a stored credential's ID or an env var's name, and whether OpenCode
// reports that it needs a new sign-in.
export type Connection = Readonly<{ id: string; needsAuth: boolean }>

// The login events that can bring a provider back. Only `credential.switched` names its integration (whose ID is the
// provider's) and the newly active credential; removing the last credential switches to `null`.
export type LoginEvent =
  | Readonly<{ type: "credential.switched"; integrationID: string; credentialID: string | null }>
  | Readonly<{ type: "integration.updated" }>

// A provider recovers only when its login is fixed: a newly active credential that needs no sign-in, or a
// connection that needed a sign-in and no longer does. A removal, or a connection newly needing sign-in, never does.
export function recovers(event: LoginEvent, before: Connection | undefined, now: Connection | undefined): boolean {
  if (!now || now.needsAuth) return false
  if (event.type === "credential.switched") return now.id === event.credentialID
  return before?.needsAuth === true
}
