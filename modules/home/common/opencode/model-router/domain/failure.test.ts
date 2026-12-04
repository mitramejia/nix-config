import { expect, test } from "bun:test"
import { classifyFailure, type FailureKind, type ProviderFailure } from "./failure"

const headroomAuth = '{"type":"error","error":{"type":"server_error","message":"Upstream returned 401"}}'

test.each<[string, ProviderFailure, FailureKind]>([
  ["provider.auth type", { type: "provider.auth", message: "invalid key" }, "AuthExpired"],
  ["unknown 401", { type: "provider.unknown", status: 401 }, "AuthExpired"],
  ["unknown 403", { type: "provider.unknown", status: 403 }, "AuthExpired"],
  ["untyped 403", { status: 403 }, "AuthExpired"],
  ["Headroom 500 wrapping upstream 401", { type: "provider.internal", message: "Internal Server Error", status: 500, response: { body: headroomAuth } }, "AuthExpired"],
  ["upstream 403 in message", { type: "provider.internal", message: "Upstream returned 403", status: 502 }, "AuthExpired"],
  ["expired OAuth token", { type: "provider.internal", message: "OAuth token has expired" }, "AuthExpired"],
  ["5xx authentication error body", { type: "provider.unknown", status: 503, response: { body: '{"error":{"type":"authentication_error"}}' } }, "AuthExpired"],
  ["provider.rate-limit type", { type: "provider.rate-limit", message: "slow down" }, "RateLimited"],
  ["unknown 429", { type: "provider.unknown", status: 429 }, "RateLimited"],
  ["generic 502", { type: "provider.internal", message: "Bad Gateway", status: 502 }, "Unavailable"],
  ["upstream 404 is not auth", { type: "provider.internal", message: "Upstream returned 404", status: 500 }, "Unavailable"],
  ["unknown 503", { type: "provider.unknown", status: 503 }, "Unavailable"],
  ["untyped 503", { status: 503 }, "Unavailable"],
  ["provider.internal without status", { type: "provider.internal", message: "overloaded" }, "Unavailable"],
  ["provider-side transport", { type: "provider.transport", message: "socket hang up" }, "Unavailable"],
  ["local network loss", { type: "provider.transport", message: "Can't reach api.openai.com. Check the network connection. (getaddrinfo ENOTFOUND)" }, "Other"],
  ["local network loss, unknown host", { type: "provider.transport", message: "Can't reach the provider. Check the network connection. (fetch failed)" }, "Other"],
  ["timeout", { type: "provider.timeout", message: "timed out" }, "Unavailable"],
  ["invalid request", { type: "provider.invalid-request", message: "bad", status: 400 }, "Other"],
  ["content filter", { type: "provider.content-filter", message: "refused" }, "Other"],
  ["quota", { type: "provider.quota", message: "out of credit", status: 402 }, "Other"],
  ["non-5xx auth wording is not auth", { type: "provider.invalid-request", message: "authentication header malformed", status: 400 }, "Other"],
  ["unknown without status", { type: "provider.unknown", message: "odd" }, "Other"],
  ["tool failure", { type: "tool.execution", message: "exit 1" }, "Other"],
])("%s", (_name, error, kind) => {
  expect(classifyFailure(error)).toBe(kind)
})

// OpenCode gives a 403 these types when its codes or body say more than the status does.
test.each<[string, FailureKind]>([
  ["provider.content-filter", "Other"],
  ["provider.quota", "Other"],
  ["provider.chatgpt-limit", "Other"],
  ["provider.chatgpt-workspace-limit", "Other"],
  ["provider.free-limit", "Other"],
  ["provider.invalid-request", "Other"],
  ["provider.invalid-output", "Other"],
  ["provider.unsupported-operation", "Other"],
  ["provider.rate-limit", "RateLimited"],
  ["provider.auth", "AuthExpired"],
])("a 403 typed %s is %s", (type, kind) => {
  expect(classifyFailure({ type, status: 403, message: "Forbidden" })).toBe(kind)
})
