import type { Tenant } from "./tenant";

// Every KV key for a note starts with the company and the user who owns it:
//   org:<orgId>:user:<userId>:note:<noteId>
// Lists use only this prefix, so a user never sees another user's keys, even in the
// same company. Build keys only here, never by hand, so the format stays in one place.
export function userNotesPrefix(tenant: Tenant): string {
  return `org:${tenant.orgId}:user:${tenant.userId}:note:`;
}

export function noteKey(tenant: Tenant, noteId: string): string {
  return userNotesPrefix(tenant) + noteId;
}
