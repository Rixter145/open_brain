#!/usr/bin/env node
/**
 * Captures a thought to Open Brain using pass credentials.
 * Usage: node scripts/capture-thought.mjs "content" [--source echidna] [--topics a,b,c]
 *
 * This is the canonical capture path — same creds as the MCP server (pass wrapper),
 * same embedding pipeline (dist/embeddings.js) and same save (dist/db.js).
 */
import 'dotenv/config';
import pg from 'pg';
import { execSync } from 'child_process';

const dbUrl = execSync('pass openbrain/db_url', { encoding: 'utf8' }).trim();
const pool = new pg.Pool({ connectionString: dbUrl });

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

// The server's own save, so the model check and the exact copy refusal hold here too.
const { insertThought, setDatabase } = await import('../dist/db.js');
setDatabase(pool);
const { id } = await insertThought({ content, embedding: vec, source, topics });
console.log(`✓ ${id}`);
await pool.query(
  'UPDATE thoughts SET memory_type = $2, provenance = $3, confidence = $4, scope = $5 WHERE id = $1',
  [id, 'worklog', 'agent_written', 0.95, 'global']
);
await pool.end();
