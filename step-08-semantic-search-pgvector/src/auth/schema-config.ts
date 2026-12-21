// Used only by `npx auth generate` and `npx auth migrate`. The CLI reads the plugin
// list from this file to write the D1 schema, so it must build the same auth
// instance as the Worker. The CLI compares against a live database, so it gets an
// empty in-memory SQLite database here instead of D1. Nothing is written to D1 by
// this file, and the Worker never imports it.
import { DatabaseSync } from "node:sqlite";
import { createAuth, type AuthEnv } from "./create-auth";

export const auth = createAuth(
  {
    BETTER_AUTH_URL: "http://localhost:8787",
    BETTER_AUTH_SECRET: "schema-generation-only-not-a-secret",
  } as AuthEnv,
  new DatabaseSync(":memory:") as never,
);
