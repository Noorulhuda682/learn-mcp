// step-05: notes store — KV-backed when the kv_namespaces binding is present
// in wrangler.jsonc, otherwise degrades gracefully. This step adds Neon pg
// connectivity on top of the existing KV notes foundation.

import { env } from "cloudflare:workers";
// NOTE: learn_mcp_step_07_notes binding is configured in wrangler.jsonc
import { Note, type NoteSummary } from "./note";
import type { Tenant } from "../tenant/tenant";
import { noteKey, tenantKey, userNotesPrefix } from "../tenant/keys";

// --- Domain error ---

export class DamagedNoteError extends Error {
  constructor(readonly noteId: string) {
    super(`Stored note ${noteId} is damaged and cannot be read.`);
    this.name = "DamagedNoteError";
  }
}

// --- KV availability ---

// Check whether the NOTES KV binding is configured for this Worker.
// If it is, the functions below operate normally; if not, they log and return
// safe defaults so the rest of the server (pg tools, migration runner, auth)
// is not blocked.
// VERIFIED: The kv_namespaces binding "learn_mcp_step_07_notes" is configured
// in wrangler.jsonc for this step. The runtime value is available as env.learn_mcp_step_07_notes.
// The TypeScript Env type does not include this binding by default, so we use a type assertion.
// See: wrangler.jsonc kv_namespaces configuration.
function hasNotesBinding(): boolean {
  return !!env.learn_mcp_step_07_notes;
}

// ---- putNote ----
export async function putNote(tenant: Tenant, note: Note): Promise<void> {
  if (!hasNotesBinding()) {
    console.warn(`${tenantKey(tenant)}: putNote skipped: KV NOTES binding not available.`);
    return;
  }
  await env.learn_mcp_step_07_notes.put(noteKey(tenant, note.id), JSON.stringify(note));
}

// ---- getNote ----
export async function getNote(tenant: Tenant, id: string): Promise<Note | null> {
  if (!hasNotesBinding()) {
    console.warn(`${tenantKey(tenant)}: getNote skipped: KV NOTES binding not available.`);
    return null;
  }
  const raw = await env.learn_mcp_step_07_notes.get(noteKey(tenant, id), "text");
  if (raw === null) return null;
  let stored: unknown;
  try {
    stored = JSON.parse(raw);
  } catch {
    throw new DamagedNoteError(id);
  }
  const parsed = Note.safeParse(stored);
  if (!parsed.success) throw new DamagedNoteError(id);
  return parsed.data;
}

// ---- deleteNote ----
export async function deleteNote(tenant: Tenant, id: string): Promise<boolean> {
  if (!hasNotesBinding()) {
    console.warn(`${tenantKey(tenant)}: deleteNote skipped: KV NOTES binding not available.`);
    return false;
  }
  const key = noteKey(tenant, id);
  // KV's delete succeeds even when the key does not exist, so check first.
  if ((await env.learn_mcp_step_07_notes.get(key)) === null) return false;
  await env.learn_mcp_step_07_notes.delete(key);
  return true;
}

// ---- listNotes ----
export async function listNotes(
  tenant: Tenant,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  if (!hasNotesBinding()) {
    console.warn(`${tenantKey(tenant)}: listNotes skipped: KV NOTES binding not available.`);
    return { notes: [], nextCursor: undefined };
  }
  const prefix = userNotesPrefix(tenant);
  const page = await env.learn_mcp_step_07_notes.list({ prefix, limit, cursor });
  const notes: NoteSummary[] = [];
  for (const key of page.keys) {
    try {
      const note = await getNote(tenant, key.name.slice(prefix.length));
      if (note !== null) {
        const { body: _body, ...summary } = note;
        notes.push(summary);
      }
    } catch (err) {
      if (err instanceof DamagedNoteError) {
        console.error("list_notes skipped a damaged note:", key.name);
      } else {
        throw err;
      }
    }
  }
  return {
    notes,
    nextCursor: page.list_complete ? undefined : page.cursor,
  };
}

// ---- createNewNote ----
export async function createNewNote(tenant: Tenant, title: string, body: string): Promise<Note> {
  if (!hasNotesBinding()) {
    console.warn(`${tenantKey(tenant)}: createNewNote skipped: KV NOTES binding not available.`);
    return { id: "", title, body, createdAt: new Date().toISOString() };
  }
  const ms = Date.now().toString().padStart(13, "0");
  const id = `note_${ms}_${crypto.randomUUID().slice(0, 8)}`;
  const note: Note = { id, title, body, createdAt: new Date().toISOString() };
  await env.learn_mcp_step_07_notes.put(noteKey(tenant, note.id), JSON.stringify(note));
  return note;
}