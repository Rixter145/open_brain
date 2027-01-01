// Intent: the upgrade takes a backup first, changes no note text, leaves clients that send only
// the old parameters working, and hands the six shared rules to every client.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { adapt, brain, embed, oldDatabase } from "./brain.ts";
// @ts-expect-error plain script
import { backup, migrate, textFingerprint } from "../scripts/migrate.mjs";

const NOTES = ["Water the fern weekly.", "shop 2026-05-01 decision: prices include tax\n\nSecond paragraph."];

async function seeded() {
  const db = await oldDatabase();
  for (const content of NOTES) {
    await db.query("INSERT INTO thoughts (content, embedding) VALUES ($1, $2::vector)", [
      content,
      JSON.stringify(await embed(content)),
    ]);
  }
  return db;
}

test("the upgrade backs up every note first and changes no text, however often it runs", async (t) => {
  const folder = mkdtempSync(join(tmpdir(), "brain-backup-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const db = await seeded();
  const client = adapt(db);
  const before = await textFingerprint(client);

  const saved = await backup(client, folder);
  const lines = readFileSync(saved.file, "utf8").trim().split("\n").map((line) => JSON.parse(line));
  assert.deepEqual(lines.map((l) => l.content).sort(), [...NOTES].sort());

  const model = "google:gemini-embedding-001";
  await migrate(client, { embed, model });
  await migrate(client, { embed, model });
  assert.deepEqual(await textFingerprint(client), before);
  assert.equal((await db.query("SELECT 1 FROM thoughts WHERE invalidated_at IS NOT NULL")).rows.length, 0);

  // A build from before the upgrade inserts without naming the new columns.
  await db.query("INSERT INTO thoughts (content, embedding, source) VALUES ('old client', $1::vector, 'x')", [
    JSON.stringify(await embed("old client")),
  ]);
});

test("the upgrade refuses a model that does not reproduce the stored vectors, and changes nothing", async () => {
  const db = await seeded();
  const otherModel = async (text: string) => (await embed(text)).reverse();
  await assert.rejects(migrate(adapt(db), { embed: otherModel, model: "ollama:nomic-embed-text" }), /does not match/);
  const columns = await db.query("SELECT 1 FROM information_schema.columns WHERE table_name = 'thoughts' AND column_name = 'project'");
  assert.equal(columns.rows.length, 0);
});

test("no embedding call is made while the upgrade holds its lock", async () => {
  const db = await seeded();
  const client = adapt(db);
  let open = false;
  const watched = {
    ...client,
    async query(text: string, values?: unknown[]) {
      if (text === "BEGIN") open = true;
      const result = await client.query(text, values);
      if (text === "COMMIT" || text === "ROLLBACK") open = false;
      return result;
    },
  };
  let calls = 0;
  const watchedEmbed = async (text: string) => {
    calls++;
    assert.equal(open, false, "embedding called inside the transaction");
    return embed(text);
  };
  await migrate(watched, { embed: watchedEmbed, model: "google:gemini-embedding-001" });
  assert.equal(calls, NOTES.length);
});

test("calls that send only the parameters from before the upgrade still answer", async () => {
  const b = await brain();
  const saved = await b.call("capture_thought", { content: "met a friend for coffee", source: "hermes" });
  const id = /id: ([0-9a-f-]{36})/.exec(saved)![1]!;
  assert.deepEqual(await b.found("search_brain", { query: "coffee" }), [id]);
  assert.deepEqual(await b.found("search_brain", { query: "coffee", limit: 25 }), [id]);
  assert.deepEqual(await b.found("list_recent", { limit: 5, days: 7 }), [id]);
  assert.match(await b.call("brain_stats"), /Total thoughts: 1/);
  assert.match(await b.call("invalidate_thought", { id }), /^Invalidated/);
});

test("every client is handed the six rules when it connects", async () => {
  const b = await brain();
  const rules = b.client.getInstructions()!;
  for (const rule of ["Look first", "Ask precisely", "Prefer the newest", "Save what lasts", "Retire what is stale", "Never save secrets"]) {
    assert.ok(rules.includes(rule), rule);
  }
  // Some clients ignore instructions, so the two tools that matter most repeat the core of it.
  const tools = new Map((await b.client.listTools()).tools.map((t) => [t.name, t.description!]));
  assert.match(tools.get("search_brain")!, /search before starting work/);
  assert.match(tools.get("capture_thought")!, /Never save secrets/);
});
