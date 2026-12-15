import { env } from "cloudflare:workers";
import { Note, type NoteSummary } from "./note";
import type { Tenant } from "../tenant/tenant";
import { noteKey, userNotesPrefix } from "../tenant/keys";

// Notes live in Workers KV, not in this module's variables. Cloudflare can run many copies
// of this Worker, and each copy starts with empty variables. A note saved in one copy would
// be invisible to the next request, which may land on another copy. KV is shared by all copies.
// Every key starts with the company and user (see src/tenant/keys.ts), so one user's notes
// never mix with another's, and a list asks KV only for the caller's own prefix.

// Thrown when a stored value cannot be read as a note. The tools turn it into a message
// that tells the model not to guess the contents.
export class DamagedNoteError extends Error {
  constructor(readonly noteId: string) {
    super(`Stored note ${noteId} is damaged and cannot be read.`);
    this.name = "DamagedNoteError";
  }
}

export async function putNote(tenant: Tenant, note: Note): Promise<void> {
  await env.NOTES.put(noteKey(tenant, note.id), JSON.stringify(note));
}

// Returns null when this user has no note with this ID. A note that belongs to someone
// else is simply not found under this user's keys. Throws DamagedNoteError when a value
// exists but is not a valid note, so a corrupt note is never reported as missing.
export async function getNote(tenant: Tenant, id: string): Promise<Note | null> {
  const raw = await env.NOTES.get(noteKey(tenant, id), "text");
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

// Returns false when there was nothing to delete. It checks the raw key, not the parsed note,
// so a damaged note can still be deleted.
export async function deleteNote(tenant: Tenant, id: string): Promise<boolean> {
  const key = noteKey(tenant, id);
  // KV's delete succeeds even when the key does not exist, so check first.
  if ((await env.NOTES.get(key)) === null) return false;
  await env.NOTES.delete(key);
  return true;
}

// One page of this user's note summaries, oldest first. KV pages by key, so the cursor comes
// straight from KV and the caller passes it back unchanged for the next page.
// A damaged note is logged and skipped, so one bad value does not hide the others.
export async function listNotes(
  tenant: Tenant,
  limit: number,
  cursor?: string,
): Promise<{ notes: NoteSummary[]; nextCursor?: string }> {
  const prefix = userNotesPrefix(tenant);
  const page = await env.NOTES.list({ prefix, limit, cursor });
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

// Saves a brand-new note for this user, with a fresh ID. The ID starts with the creation
// time in milliseconds, so newer notes sort after older ones in KV's key order.
export async function createNewNote(tenant: Tenant, title: string, body: string): Promise<Note> {
  const ms = Date.now().toString().padStart(13, "0");
  const id = `note_${ms}_${crypto.randomUUID().slice(0, 8)}`;
  const note: Note = { id, title, body, createdAt: new Date().toISOString() };
  await putNote(tenant, note);
  return note;
}
