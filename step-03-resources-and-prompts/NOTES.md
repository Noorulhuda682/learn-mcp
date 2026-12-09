Live `/mcp` URL: https://learn-mcp-step-03.noorulhuda682.workers.dev/mcp

# Step 03 notes: resources, prompts and skills

## Client checks (to finish)

I checked the live endpoint with curl: creating a note, reading a note by its `note://` address, listing resources and listing prompts all work. I have not yet checked these in each client. Fill in the results after you test.

| Check                                                                 | Result                                                                                                                                                                                                               |
| --------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| claude.ai: note attached as a resource                                | _The "Learn Mcp Step 03" server lists no resources, and it has no saved notes either. Only its four tools (create, list, get, delete notes) are visible to me. So there's currently nothing that could be attached._ |
| claude.ai: `summarize_notes` run from the slash menu                  | _Yes, the prompt works in claude.ai. The prompt text came through as an attachment, I ran it against the server, and it found and summarized the one test note correctly._                                           |
| Claude Desktop: same two checks                                       | _works as per above two points /checkes_                                                                                                                                                                             |
| ChatGPT (custom MCP server): how it shows resources and prompts today | _Notes connector successfully exposed note operations. We tested creating, listing, reading and deleting notes. Resource and prompt visibility not verified._                                                        |
| MCP Inspector: resources and prompts, if a client doesn't show them   | _We are getting resources and prompts in MCP Inspector_                                                                                                                                                              |

Screenshots go in this step's folder as `claude.png` and `chatgpt.png`, each showing a note attached as a resource and a prompt being run.

## What this server offers now

| Feature                                                | MCP primitive     | Who decides it is used                               |
| ------------------------------------------------------ | ----------------- | ---------------------------------------------------- |
| `list_notes`, `get_note`, `create_note`, `delete_note` | Tools             | The model                                            |
| `note://{id}` (one address per note)                   | Resource template | The app (the user attaches it, or the host picks it) |
| `summarize_notes` (optional `tag`)                     | Prompt            | The user (picked from a slash menu)                  |

The tools stay tools because they take parameters the model chooses, and two of them change data. The notes are also resources, so a host can attach one without the model calling a tool.

## Why MCP prompts are rarely used today

- **The user has to find them.** A prompt only helps when the host shows it, usually in a slash menu. Hosts differ in whether and how they show prompts, so a prompt may be invisible in one client and visible in another.
- **The user has to remember them.** A prompt is a saved message. Someone has to know it exists, pick it, and fill in its arguments before anything useful happens.
- **The model does not reason about them.** The model sees a prompt only after the user sends it. It cannot decide on its own that a prompt fits the task.
- **Maintainers say they have mostly fallen out of use.** The step README says this. I did not check it against a source in this session.

## How a skill served over MCP differs (step 10)

- **Who picks it.** A prompt is picked by the user. A skill is picked by the model, when the skill's description matches the task. The user approves installing it, and the client applies the extension's rules before loading it.
- **When it loads.** A prompt loads when the user sends it. A skill loads on demand, when the model needs the procedure, instead of the user remembering it.
- **Why it works better across clients.** A skill is text the model reads, served as a `skill://` resource. Any client that supports the Skills extension gets the same playbook without a slash menu. Support is still rolling out (step 10 says Anthropic's public beta is in Claude, and ChatGPT has partial support), so a server must keep its tools working without skills.

## Why `tag` is a text match for now

Notes have no tag field. The `tag` argument does a plain search: the model keeps notes whose title or body contains the word or phrase (ignoring capital letters). The prompt's description says so. A real tag field would change `create_note`, `list_notes` and every stored note, so it is a separate decision.

## What I did not verify

- Whether claude.ai, Claude Desktop or ChatGPT show this server's resources and prompts. That is the client checks table above.
- The Skills extension details. I took them from the step 10 README and did not check the extension spec.

## Review of the whole server

### Each feature, and why it has that shape

| Feature                           | Shape    | Why                                                                                                                                                                                                                |
| --------------------------------- | -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_notes`                      | Tool     | The model decides when to look at the notes, and it pages with `cursor`. A resource list can't page here (see below), so the tool stays.                                                                           |
| `get_note`                        | Tool     | Same data as `note://{id}`, kept as a tool so a host that doesn't attach resources can still read a note. It is the fallback for the resource.                                                                     |
| `create_note`                     | Tool     | It has side effects, and the model chooses the title and body.                                                                                                                                                     |
| `delete_note`                     | Tool     | It has side effects and is destructive. Tools are the right shape here. A confirmation step belongs in step 16 (elicitation).                                                                                      |
| `note://{id}` (template and list) | Resource | The note is data with a stable address that a host can attach without the model calling anything. The list is capped at 50 and isn't paged, because the SDK doesn't pass the cursor to a template's list callback. |
| `summarize_notes`                 | Prompt   | The user picks it from a menu and fills in the optional `tag`. It builds one message and reads no note.                                                                                                            |

### Suggested moves

1. **Move the tag filter out of the prompt into a `search_notes` tool.** The prompt asks the model to match `tag` by reading up to 20 notes. That misses matches in any note beyond those 20. A tool filters the whole store on the server and returns matching summaries, so the model reads only what matches. Step 8's pgvector search is the natural home for it.
2. **Fix the prompt's "most recent" step.** The prompt says to stop after 5 pages and then take notes "from the end of the list". With more notes than 5 pages hold, the notes from the end of those pages aren't the most recent overall. It needs either a sort the server does (see move 1), or paging to the last page of the list.
3. **Make the resource list cheaper.** `listNotes` reads every note body to build summaries, so one `resources/list` costs up to 50 KV reads. KV's `list()` can carry metadata, so summaries can be stored there, or the list can read less.
4. **Keep `get_note` and the resource.** They look redundant, but the resource is for hosts that attach data and the tool is for models. Removing either one would remove a path for one kind of host.
5. **Accept that list-changed is best-effort.** It reaches only live `subscriptions/listen` streams on the same Worker instance, so clients should still re-read the list. The code doesn't say this yet, so add a comment at the `notify.resourcesChanged()` calls, or leave it to this note and the step 3 explanation.

### What is fine as it is

- Tool annotations match what each tool does.
- The prompt's `tag` is the user's own text, placed in the user's own message. It is not a new trust boundary here, but it should stay one line and short, as it is now.
- Nothing is kept in memory between requests. The notes live in KV.

## Deployed

- Live endpoint: `https://learn-mcp-step-03.noorulhuda682.workers.dev/mcp` (Worker `learn-mcp-step-03`, KV namespace `learn-mcp-step-03-notes`).
- **There is no sign-in yet.** Anyone with this URL can read, create and delete notes. Do not store real client notes here until step 4 adds Better Auth.
- A smoke-test note titled "Deploy check" was created on the live server. Delete it with `delete_note` when you no longer need it.
- Right after a write, `resources/read` on the new `note://` address works at once, but `resources/list` can lag by up to about a minute. KV's list is eventually consistent. Clients should not expect a new note in the list straight away.

## Reflection

_Write these three lines yourself, in your own words. The checklist requires them, so they must be your work, not Claude's._

- **What I learned:** `learned about the three primitives over mcp server`
- **What was hard and how I got past it:** `resource was a little hard to understand and test with tool calls but finally overcome it with readme instructions`
- **What I will learn next on my own:** `will try to learn and polish tools , resources and prompts setup for a complex mcp system`
