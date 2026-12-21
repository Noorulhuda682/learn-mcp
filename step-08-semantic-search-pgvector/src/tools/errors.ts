import { DamagedNoteError } from "../notes/store";
import { TenantDatabaseUnavailableError } from "../tenant/router";

// A recoverable tool error: the model sees the message and can retry or change its call.
// Returning this, rather than throwing, keeps the failure inside the tool's reply.
export function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

// Log fields start with org:<orgId>: (see AGENTS.md, multi-tenancy) so an
// operator can filter one company's failures in `wrangler tail` without reading
// another company's entries. When a caller has no tenant (for example a unit
// test of the helper itself), the prefix is omitted.
function logPrefix(orgId?: string): string {
  return orgId ? `org:${orgId}:` : "";
}

// Turns an unexpected storage failure into a reply the model can act on. The details go to
// the Worker log (see `wrangler tail`), not to the model, so no internal messages leak out.
// `nextStep` tells the model what to do before it tries again.
export function storageFailure(tool: string, err: unknown, nextStep: string, orgId?: string) {
  if (err instanceof DamagedNoteError) {
    return toolError(
      `${err.message} Other notes are not affected. Tell the user this note cannot be read, and do not guess what it said.`,
    );
  }
  console.error(
    `${logPrefix(orgId)}${tool} failed:`,
    err instanceof Error ? err.message : String(err),
  );
  return toolError(`${tool} could not finish because the notes store did not respond. ${nextStep}`);
}

// Same idea for company data and auth-database operations, without naming the notes store.
export function serviceFailure(tool: string, err: unknown, nextStep: string, orgId?: string) {
  console.error(
    `${logPrefix(orgId)}${tool} failed:`,
    err instanceof Error ? err.message : String(err),
  );
  return toolError(`${tool} could not finish because the company service did not respond. ${nextStep}`);
}

// Handles a missing Hyperdrive binding or a failed tenant-database transaction.
// Internal error details stay in the Worker log; the model gets a recoverable reply.
export function databaseFailure(tool: string, err: unknown, nextStep: string, orgId?: string) {
  if (err instanceof TenantDatabaseUnavailableError) {
    return toolError(
      `The database for your company is not configured (${err.binding} is missing). Tell the user an administrator must provision the company's database before this can work.`,
    );
  }
  return serviceFailure(tool, err, nextStep, orgId);
}
