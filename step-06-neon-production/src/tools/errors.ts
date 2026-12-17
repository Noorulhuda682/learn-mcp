import { DamagedNoteError } from "../notes/store";

// A recoverable tool error: the model sees the message and can retry or change its call.
// Returning this, rather than throwing, keeps the failure inside the tool's reply.
export function toolError(text: string) {
  return { isError: true as const, content: [{ type: "text" as const, text }] };
}

// Turns an unexpected storage failure into a reply the model can act on. The details go to
// the Worker log (see `wrangler tail`), not to the model, so no internal messages leak out.
// `nextStep` tells the model what to do before it tries again.
export function storageFailure(tool: string, err: unknown, nextStep: string) {
  if (err instanceof DamagedNoteError) {
    return toolError(
      `${err.message} Other notes are not affected. Tell the user this note cannot be read, and do not guess what it said.`,
    );
  }
  console.error(`${tool} failed:`, err instanceof Error ? err.message : String(err));
  return toolError(`${tool} could not finish because the notes store did not respond. ${nextStep}`);
}
