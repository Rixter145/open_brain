// A real Postgres with pgvector in-process, and the server reached over the MCP protocol.
// Only the embedding model is stood in for: it needs a key and the network.
import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { vector } from "@electric-sql/pglite-pgvector";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { setDatabase } from "../src/db.ts";
import { createServer } from "../src/server.ts";

process.env.EMBEDDING_PROVIDER = "google";

/** Counts words into buckets, so notes sharing words point the same way. */
export async function embed(text: string): Promise<number[]> {
  const out = new Array<number>(768).fill(0);
  for (const word of text.toLowerCase().match(/[a-z]+/g) ?? []) {
    let hash = 0;
    for (const c of word) hash = (hash * 31 + c.charCodeAt(0)) % 768;
    out[hash]! += 1;
  }
  out[767]! += 0.01;
  return out;
}

export const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), "utf8");

/** PGlite runs several statements only through exec(), and parameters only through query(). */
export function adapt(db: PGlite) {
  return {
    async query(text: string, values?: unknown[]): Promise<{ rows: any[] }> {
      if (values?.length) return db.query(text, values);
      const results = await db.exec(text);
      return results.at(-1) ?? { rows: [] };
    },
    release() {},
  };
}

// Each instance holds hundreds of megabytes; tests in one file run one after another.
let previous: PGlite | undefined;

/** The tables as they were before the upgrade, for a 768-number model. */
export async function oldDatabase(): Promise<PGlite> {
  await previous?.close();
  const db = (previous = await PGlite.create({ extensions: { vector } }));
  await db.exec(read("schema-ollama.sql"));
  return db;
}

export async function brain() {
  const db = await oldDatabase();
  await db.exec(read("migrations/001-search-and-retirement.sql"));
  const connection = adapt(db);
  setDatabase({ connect: async () => connection });

  const server = createServer(embed);
  const client = new Client({ name: "test", version: "1" });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(a), client.connect(b)]);

  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const res = (await client.callTool({ name, arguments: args })) as { content: { text: string }[] };
    return res.content[0]!.text;
  };
  const save = async (content: string, extra: Record<string, unknown> = {}) => {
    const answer = await call("capture_thought", { content, ...extra });
    const id = /Captured thought \(id: ([0-9a-f-]{36})\)/.exec(answer)?.[1];
    if (!id) throw new Error(answer);
    return id;
  };
  /** Ids of the results, in order. */
  const found = async (name: "search_brain" | "list_recent", args: Record<string, unknown> = {}) =>
    [...(await call(name, args)).matchAll(/· id: ([0-9a-f-]{36})/g)].map((m) => m[1]!);
  const age = (id: string, days: number) =>
    db.query(
      "UPDATE thoughts SET created_at = created_at - make_interval(days => $2::int), expires_at = expires_at - make_interval(days => $2::int) WHERE id = $1",
      [id, days]
    );
  const row = async (id: string) =>
    (await db.query<any>("SELECT invalidated_at, retired_reason, replaced_by, project, type, private FROM thoughts WHERE id = $1", [id]))
      .rows[0];
  return { db, client, call, save, found, age, row };
}
