import type { Tenant } from "./tenant";

// Every tenant-scoped name starts with the company, so two companies can never
// share a KV entry, a cache entry, a log field, a Durable Object or a queue
// message. Build keys and names only here, never by hand, so the format stays
// in one place.
//
//   tenantKey(tenant, "settings")            -> org:<orgId>:settings
//   tenantKey(tenant, "user", id, "draft")   -> org:<orgId>:user:<id>:draft
//
// Empty or missing parts are rejected: silently dropping a part could turn one
// company's key into another company's key.
export function tenantKey(tenant: Pick<Tenant, "orgId">, ...parts: Array<string | number>): string {
  if (!tenant.orgId) throw new Error("tenantKey requires a non-empty orgId.");
  const cleanParts = parts.map((part) => String(part));
  if (cleanParts.some((part) => part.length === 0)) {
    throw new Error("tenantKey parts must not be empty.");
  }
  return cleanParts.length === 0 ? `org:${tenant.orgId}` : `org:${tenant.orgId}:${cleanParts.join(":")}`;
}

// Every KV key for a note starts with the company and the user who owns it:
//   org:<orgId>:user:<userId>:note:<noteId>
// Lists use only this prefix, so a user never sees another user's keys, even in
// the same company. Preserves the format the notes tests assert.
export function userNotesPrefix(tenant: Tenant): string {
  return tenantKey(tenant, "user", tenant.userId, "note") + ":";
}

export function noteKey(tenant: Tenant, noteId: string): string {
  return userNotesPrefix(tenant) + noteId;
}

// Durable Object names are per user inside a company. Company-wide objects use
// tenantKey(tenant) (or tenantKey(tenant, "company")) instead.
export function tenantObjectName(tenant: Tenant): string {
  if (!tenant.userId) throw new Error("tenantObjectName requires a non-empty userId.");
  return tenantKey(tenant, "user", tenant.userId);
}

// Carried by every queue message, Workflow run, task and event. The handler
// re-checks membership and role from the database before acting on it.
export type TenantEnvelope = {
  orgId: string;
  userId: string;
  requestId: string;
};

export function tenantEnvelope(tenant: Pick<Tenant, "orgId" | "userId">, requestId: string): TenantEnvelope {
  if (!tenant.orgId || !tenant.userId || !requestId) {
    throw new Error("tenantEnvelope requires orgId, userId and requestId.");
  }
  return { orgId: tenant.orgId, userId: tenant.userId, requestId };
}
