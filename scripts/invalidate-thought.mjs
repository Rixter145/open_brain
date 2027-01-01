#!/usr/bin/env node
/**
 * Invalidates thoughts by UUID (soft-delete).
 * Usage: node scripts/invalidate-thought.mjs uuid1 uuid2 uuid3
 */
import 'dotenv/config';
import pg from 'pg';
import { execSync } from 'child_process';

const dbUrl = execSync('pass openbrain/db_url', { encoding: 'utf8' }).trim();
const pool = new pg.Pool({ connectionString: dbUrl });
const { invalidateThought, setDatabase } = await import('../dist/db.js');
setDatabase(pool);

const uuids = process.argv.slice(2);
if (uuids.length === 0) {
  console.error('Usage: node scripts/invalidate-thought.mjs uuid1 uuid2 ...');
  process.exit(1);
}

let retired = 0;
for (const id of uuids) {
  const done = await invalidateThought(id);
  retired += done;
  console.log(done ? `✓ Invalidated: ${id}` : `- Not found or already retired: ${id}`);
}

await pool.end();
console.log(`Done — ${retired} thought(s) invalidated.`);
