#!/usr/bin/env node
/**
 * Captures a thought to Open Brain using pass credentials.
 * Usage: node scripts/capture-thought.mjs "content" [--source echidna] [--topics a,b,c]
 *
 * This is the canonical capture path — same creds as the MCP server (pass wrapper),
 * same embedding pipeline (dist/embeddings.js), direct insert.
 */
import 'dotenv/config';
import pg from 'pg';
import { execSync } from 'child_process';

const dbUrl = execSync('pass openbrain/db_url', { encoding: 'utf8' }).trim();
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

const args = process.argv.slice(2);
const contentArg = args.find(a => !a.startsWith('--'));
const sourceIdx = args.indexOf('--source');
const topicsIdx = args.indexOf('--topics');

const content = contentArg || '(empty thought)';
const source = sourceIdx >= 0 ? args[sourceIdx + 1] : 'echidna';
const topics = topicsIdx >= 0 ? args[topicsIdx + 1].split(',').map(t => t.trim()) : ['general'];

// No fallback: a zero vector would be stored as a note that search can never find.
// If embedding fails, the error stops the script before any insert.
const { embed } = await import('../dist/embeddings.js');
const vec = await embed(content);
const embedding = '[' + vec.join(',') + ']';

const result = await client.query(
  `INSERT INTO thoughts (content, embedding, memory_type, provenance, confidence, scope, source, topics)
   VALUES ($1, $2::vector, $3, $4, $5, $6, $7, $8)
   RETURNING id`,
  [content, embedding, 'worklog', 'agent_written', 0.95, 'global', source, topics]
);
console.log(`✓ ${result.rows[0].id}`);
await client.end();