#!/usr/bin/env node
/**
 * Quick Open Brain stats.
 * Usage: node scripts/brain-stats.mjs
 */
import 'dotenv/config';
import pg from 'pg';
import { execSync } from 'child_process';

const dbUrl = execSync('pass openbrain/db_url', { encoding: 'utf8' }).trim();
const client = new pg.Client({ connectionString: dbUrl });
await client.connect();

const stats = await client.query(`
  SELECT
    COUNT(*) FILTER (WHERE invalidated_at IS NULL) AS active,
    COUNT(*) FILTER (WHERE invalidated_at IS NOT NULL) AS invalidated,
    MIN(created_at) FILTER (WHERE invalidated_at IS NULL) AS oldest,
    MAX(created_at) FILTER (WHERE invalidated_at IS NULL) AS newest
  FROM thoughts
`);

const s = stats.rows[0];
console.log(`Active:      ${s.active}`);
console.log(`Invalidated: ${s.invalidated}`);
console.log(`Oldest:      ${s.oldest ? new Date(s.oldest).toLocaleDateString() : 'N/A'}`);
console.log(`Newest:      ${s.newest ? new Date(s.newest).toLocaleDateString() : 'N/A'}`);

await client.end();