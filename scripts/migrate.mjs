#!/usr/bin/env node
/**
 * Upgrade an existing database: write a backup of every note, then apply the migrations in one
 * transaction and record which embedding model the notes were indexed with.
 * Usage: npm run build && node scripts/migrate.mjs <backup-folder>
 * The backup holds every note, including private ones. Keep it outside any repository.
 */
import "dotenv/config";
import pg from "pg";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const MIGRATION = join(dirname(fileURLToPath(import.meta.url)), "..", "migrations", "001-search-and-retirement.sql");

/** Row count and a digest of every note's text, to show the upgrade changed none. */
export async function textFingerprint(client) {
  const res = await client.query(
    "SELECT count(*)::int AS notes, md5(coalesce(string_agg(id::text || md5(content), '' ORDER BY id), '')) AS digest FROM thoughts"
  );
  return res.rows[0];
}

export async function backup(client, folder) {
  const columns = await client.query(
    "SELECT column_name FROM information_schema.columns WHERE table_name = 'thoughts' AND table_schema = current_schema() AND is_generated = 'NEVER' ORDER BY ordinal_position"
  );
  const list = columns.rows
    .map((r) => (r.column_name === "embedding" ? "embedding::text AS embedding" : `"${r.column_name}"`))
    .join(", ");
  const rows = (await client.query(`SELECT ${list} FROM thoughts ORDER BY created_at, id`)).rows;
  mkdirSync(folder, { recursive: true });
  const file = join(folder, `thoughts-backup-${new Date().toISOString().replace(/[:.]/g, "-")}.jsonl`);
  writeFileSync(file, rows.map((r) => JSON.stringify(r)).join("\n") + "\n", { flag: "wx", mode: 0o600 });
  return { file, notes: rows.length };
}

/**
 * The configured model is recorded only if it reproduces the stored vectors. Recording the wrong
 * one would lock every correct client out.
 */
async function checkModel(client, embed, model) {
  const rows = (
    await client.query("SELECT content, embedding::text AS embedding FROM thoughts ORDER BY created_at DESC LIMIT 5")
  ).rows;
  const scores = [];
  for (const row of rows) {
    const a = await embed(row.content);
    const b = JSON.parse(row.embedding);
    if (a.length !== b.length) throw new Error(`${model} gives ${a.length} numbers; stored notes have ${b.length}.`);
    const dot = (x, y) => x.reduce((sum, v, i) => sum + v * y[i], 0);
    scores.push(dot(a, b) / Math.sqrt(dot(a, a) * dot(b, b)));
  }
  scores.sort((x, y) => x - y);
  const median = scores[Math.floor(scores.length / 2)];
  if (median !== undefined && median < 0.9) {
    throw new Error(
      `${model} does not match the model the newest notes were indexed with (similarity ${median.toFixed(2)}). Fix EMBEDDING_PROVIDER.`
    );
  }
}

async function storedModel(client) {
  const known = await client.query("SELECT to_regclass('brain_meta') IS NOT NULL AS known");
  if (!known.rows[0].known) return undefined;
  return (await client.query("SELECT value FROM brain_meta WHERE key = 'embedding_model'")).rows[0]?.value;
}

export async function migrate(client, { embed, model }) {
  // Embedding calls go over the network and can hang, so they run before anything is locked.
  if (!(await storedModel(client))) await checkModel(client, embed, model);
  await client.query("BEGIN");
  try {
    // Locked before the first reading, so a note saved meanwhile cannot look like a changed text.
    await client.query("LOCK TABLE thoughts IN ACCESS EXCLUSIVE MODE");
    const before = await textFingerprint(client);
    await client.query(readFileSync(MIGRATION, "utf8"));
    const stored = await storedModel(client);
    if (!stored) {
      await client.query("INSERT INTO brain_meta (key, value) VALUES ('embedding_model', $1)", [model]);
    }
    const after = await textFingerprint(client);
    if (after.notes !== before.notes || after.digest !== before.digest) {
      throw new Error("Note texts changed during the migration; rolled back.");
    }
    await client.query("COMMIT");
    return { notes: after.notes, digest: after.digest, model: stored ?? model };
  } catch (err) {
    await client.query("ROLLBACK");
    throw err;
  }
}

async function main() {
  const folder = process.argv[2];
  if (!folder) throw new Error("Usage: node scripts/migrate.mjs <backup-folder>");
  if (!process.env.DATABASE_URL?.trim()) throw new Error("DATABASE_URL is missing");
  const { embed, embeddingModel } = await import("../dist/embeddings.js");
  const client = new pg.Client({ connectionString: process.env.DATABASE_URL });
  await client.connect();
  try {
    const saved = await backup(client, folder);
    console.log(`Backed up ${saved.notes} notes to ${saved.file}`);
    const done = await migrate(client, { embed, model: embeddingModel() });
    console.log(`Migrated ${done.notes} notes; texts unchanged; embedding model ${done.model}.`);
  } finally {
    await client.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => {
    console.error("FAIL:", err.message);
    process.exit(1);
  });
}
