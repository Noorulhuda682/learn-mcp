# Step 02 notes: designing good tools

**Live MCP URL:** `https://learn-mcp-step-02.noorulhuda682.workers.dev/mcp`

## What this server has

- Four tools for notes stored in Workers KV: `list_notes`, `get_note`, `create_note` and `delete_note`.
- Each successful reply has structured content and a short text summary.
- Annotations: the two read tools are `readOnlyHint`, `create_note` is a write that is not destructive, and `delete_note` is `destructiveHint`.
- Recoverable errors for invalid input, missing notes, damaged notes and storage failures. Each message says what to do next.
- `comparison/bad-tool.ts` and `comparison/COMPARISON.md` hold a deliberately bad tool and why it is worse. It is not registered in the server.

## Run it locally

From this folder, run:

```bash
npm install
npm run dev
```

The MCP endpoint is `http://localhost:8787/mcp`. Local runs need the KV namespace id in `wrangler.jsonc`.

## Test it

```bash
npm run typecheck   # generates types from wrangler.jsonc, then type-checks
npm test            # 3 test files, 11 tests, run in the Workers runtime
```

- `test/concurrency.test.ts`: 20 creates at once, each saved once.
- `test/contract.test.ts`: the annotations sent in `tools/list`, and the reply shape.
- `test/errors.test.ts`: invalid input, missing and damaged notes, and storage failures.

## Deploy it

```bash
npx wrangler kv namespace create learn-mcp-step-02-notes   # once; the id is in wrangler.jsonc
npm run deploy
```

The namespace id is `a975d036ba884899941876df84c977e2`.

## Tool selection prompts

The five prompts for checking the model picks the right tool are in the step README's build instructions (step 7). Record the result of each prompt here, in Claude and in ChatGPT:

- [ Remember that Karachi Foods wants their price list by Friday.] Prompt 1 (create): Claude **_ ChatGPT _**
- [ What notes have I saved so far? ] Prompt 2 (list): Claude **_ ChatGPT _**
- [ Open my note about Karachi Foods and tell me the full text. ] Prompt 3 (list, then get): Claude **_ ChatGPT _**
- [ Get rid of the note about the old price list, I don't need it anymore. ] Prompt 4 (delete, with confirmation): Claude **_ ChatGPT _**
- [ Show me the note with ID NOTE_ID ] Prompt 5 (get by ID): Claude **_ ChatGPT _**

## Before tagging

- [ ] Screenshots saved in this folder as `claude.png` and `chatgpt.png`, showing the model choosing the right notes tool
- [ ] Test notes deleted from the live store
- [ ] Changes reviewed and committed in GitHub Desktop
- [ ] Tagged `step-02-done` and pushed
- [ ] Form submitted, or your response updated

## Reflection

- **What I learned:** `I learned how to design tools for an MCP application and manage shared data between tools and the server.`
- **What was hard, and how I got past it:** `Understanding tool design and how tools interact with shared data was initially challenging. I overcame this by dedicating an hour to focused, continuous study and practice.`
- **What I will learn next, on my own:** `I will learn how to implement MCP resources, understand how they differ from tools, and explore how to expose structured data to AI clients.`
