#!/usr/bin/env node
/**
 * Searches Open Brain.
 * Usage: node scripts/search-brain.mjs "query" [--limit 5] [--include-private]
 */
import 'dotenv/config';
import pg from 'pg';
import { execSync } from 'child_process';

const dbUrl = execSync('pass openbrain/db_url', { encoding: 'utf8' }).trim();
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

const args = process.argv.slice(2);
const query = args.find(a => !a.startsWith('--'));
const limitIdx = args.indexOf('--limit');
const limit = limitIdx >= 0 ? parseInt(args[limitIdx + 1]) : 5;

const result = await client.query(
  `SELECT id, created_at, source, topics, substring(content, 1, 200) as snippet
   FROM thoughts
   WHERE invalidated_at IS NULL
   AND (expires_at IS NULL OR expires_at > now())
   AND ($3 OR NOT private)
   AND content ILIKE $1
   ORDER BY created_at DESC
   LIMIT $2`,
  [`%${query}%`, limit, args.includes('--include-private')]
);

for (const row of result.rows) {
  const date = new Date(row.created_at).toLocaleString('en-US', {
    month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit'
  });
  console.log(`#${row.id.slice(0, 8)} | ${date} | ${row.source}`);
  console.log(`  ${row.snippet}`);
  console.log(`  topics: [${row.topics.join(', ')}]`);
  console.log();
}
console.log(`(${result.rows.length} results)`);
await client.end();