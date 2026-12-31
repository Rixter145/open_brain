#!/usr/bin/env node
/**
 * Invalidates thoughts by UUID (soft-delete).
 * Usage: node scripts/invalidate-thought.mjs uuid1 uuid2 uuid3
 */
import 'dotenv/config';
import pg from 'pg';
import { execSync } from 'child_process';

const dbUrl = execSync('pass openbrain/db_url', { encoding: 'utf8' }).trim();
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

const uuids = process.argv.slice(2);
if (uuids.length === 0) {
  console.error('Usage: node scripts/invalidate-thought.mjs uuid1 uuid2 ...');
  process.exit(1);
}

for (const id of uuids) {
  await client.query('UPDATE thoughts SET invalidated_at = NOW() WHERE id = $1', [id]);
  console.log(`✓ Invalidated: ${id}`);
}

await client.end();
console.log(`Done — ${uuids.length} thought(s) invalidated.`);