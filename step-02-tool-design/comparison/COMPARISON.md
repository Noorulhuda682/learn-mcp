# Why the good tools get called correctly

This file compares one badly designed tool with the good tool it replaces. The bad tool is in
[`bad-tool.ts`](bad-tool.ts). It is not registered in the server, so no client can call it.
The four good tools are in `src/tools/`.

## The two designs

| | Bad: `notes` | Good: `get_note` |
|---|---|---|
| Name | `notes`. It does not say what the tool does. | `get_note`. A verb and a noun that match what the user says. |
| Description | None. The model gets only the name and schema. | "Return one note's full title and body, given its ID. Use this when you already have the ID... If you only have the title or topic, use list_notes first." |
| Input | `action: string` and `data: any`. Any value is accepted. | `id`: a required string that must match `note_<13 digits>_<8 hex>`, with a message that says where to copy it from. |
| Operations | Four operations behind one tool, chosen by a string. | One operation per tool. |
| Output | Plain text, `"ok"` or `"null"`. No IDs, no structure. | `structuredContent` with the note, and a text summary. |
| Annotations | None. The host treats it as a write, and does not know whether it is destructive. | `readOnlyHint: true`, so a read can be told apart from a write. |
| Errors | A thrown `bad action`. A missing note returns `"null"`, and a delete says `"ok"` when nothing was deleted. | `isError: true` with a message that names the next tool to use. |

## Why the good version is called correctly more often

**1. The model chooses from names and descriptions.** Claude and ChatGPT read the tool list
before they decide. A name like `notes` gives no reason to pick it over any other tool. `get_note`
matches a request to read a note, and its description says when to use it and what to use
instead. This is the point of [lesson 17.2](https://agentfactory.panaversity.org/building-ai-workers/connectors-and-mcp/a-tool-is-its-description/).

**2. One tool with an `action` string forces the model to guess.** The model has to know that the
strings are `list`, `get`, `create` and `delete`, and that `data` means a limit, an ID or an object
depending on the action. Nothing in the schema says so. Each good tool has one job and a schema for
exactly that job, so a wrong argument is rejected before it runs.

**3. Loose input lets bad values through.** `data: any` accepts a limit of 500, an empty title or a
missing `body`. The good tools reject these with a message the model can fix, such as "limit must be
50 or fewer", and the model retries with a valid value.

**4. Mixing reads and writes stops the host from helping.** Clients use `readOnlyHint` and
`destructiveHint` to decide when to ask the user first. The bad tool carries no hints, so the host
must assume the worst. The good tools say which are safe to run without a prompt, and which delete
data.

**5. Replies with no IDs end the conversation.** After `create_note`, the model needs the new ID to
read or delete the note. `"ok"` gives it nothing, so the model guesses, asks the user, or repeats the
create. The good version returns the note with its ID in `structuredContent`.

**6. Silent successes and crashes teach the model the wrong thing.** A delete that says `"ok"` when
nothing was removed makes the model report success for a delete that never happened. A thrown
`bad action` gives the model no list of valid actions, so it cannot recover. The good tools return
recoverable errors that name the next step.

## What this comparison does not show

I did not measure how often each design is called correctly. The points above are reasoned from how
the tools are described and how the model reads them. The step 7 test measures this: five prompts,
worded the way a user would word them, tried in Claude and ChatGPT. If a good tool is not picked,
change the words in its name or the start of its description, and try again.
