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
    COUNT(*) FILTER (WHERE active) AS active,
    COUNT(*) FILTER (WHERE NOT active) AS invalidated,
    MIN(created_at) FILTER (WHERE active) AS oldest,
    MAX(created_at) FILTER (WHERE active) AS newest
  FROM (
    SELECT created_at, invalidated_at IS NULL AND (expires_at IS NULL OR expires_at > now()) AS active
    FROM thoughts
  ) AS notes
`);

const s = stats.rows[0];
console.log(`Active:      ${s.active}`);
console.log(`Invalidated: ${s.invalidated}`);
console.log(`Oldest:      ${s.oldest ? new Date(s.oldest).toLocaleDateString() : 'N/A'}`);
console.log(`Newest:      ${s.newest ? new Date(s.newest).toLocaleDateString() : 'N/A'}`);

await client.end();