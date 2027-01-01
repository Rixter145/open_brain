import pg from "pg";
import pgvector from "pgvector/pg";
import { embeddingModel } from "./embeddings.js";
import {
  DATE_PATTERN,
  PROGRESS_DAYS,
  STOP_WORDS,
  finishes,
  projectKey,
  queryNumbers,
  type Kind,
} from "./notes.js";

export interface ThoughtRow {
  id: string;
  content: string;
  people: string[];
  topics: string[];
  type: string | null;
  action_items: string[];
  source: string | null;
  created_at: Date;
  project: string | null;
  private: boolean;
  replaced_by: string | null;
  /** Null while the note is active. */
  retired_reason: string | null;
  /** Cosine similarity to the query, on search results only. */
  match?: number;
  /** True when the note holds every number in the query. */
  exact?: boolean;
}

export interface Filters {
  project?: string;
  kind?: Kind;
  /** YYYY-MM-DD, inclusive, UTC. */
  since?: string;
  until?: string;
  includePrivate?: boolean;
}

export interface Saved extends ThoughtRow {
  retired: { id: string; reason: string }[];
  /** An older active note close enough that this one may replace it. */
  similar: string | null;
}

export class DuplicateThoughtError extends Error {
  constructor(public readonly id: string) {
    super(`This exact note is already saved (id: ${id}). Nothing was stored.`);
  }
}

const SIMILAR_AT = 0.92;
// Each ranking contributes at least this many candidates, so filters and merging still fill the limit.
const MIN_DEPTH = 40;

export interface Client {
  query(text: string, values?: unknown[]): Promise<{ rows: any[]; rowCount?: number | null; affectedRows?: number }>;
  release(): void;
}
export interface Database {
  connect(): Promise<Client>;
}

let database: Database | null = null;

export function setDatabase(next: Database | null): void {
  database = next;
}

function getDatabase(): Database {
  if (!database) {
    const url = process.env.DATABASE_URL;
    if (!url) throw new Error("DATABASE_URL is required");
    database = new pg.Pool({ connectionString: url, max: 5 }) as unknown as Database;
  }
  return database;
}

async function withClient<T>(run: (client: Client) => Promise<T>): Promise<T> {
  const client = await getDatabase().connect();
  try {
    return await run(client);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === "42703" || code === "42P01") {
      throw new Error(`The database is not up to date: run "npm run migrate". (${(err as Error).message})`);
    }
    throw err;
  } finally {
    client.release();
  }
}

const COLUMNS =
  "id, content, people, topics, type, action_items, source, created_at, project, private, replaced_by, retired_reason";

// A progress note past its date is hidden at once, whether or not a save has swept it yet.
const ACTIVE = "invalidated_at IS NULL AND (expires_at IS NULL OR expires_at > now())";

/**
 * Two models can share a vector size, and ranking one model's query against the other's notes
 * returns plausible nonsense without any error. A database therefore names its model once.
 */
async function assertModel(client: Client, adopt: boolean): Promise<void> {
  const configured = embeddingModel();
  const stored = (await client.query("SELECT value FROM brain_meta WHERE key = 'embedding_model'")).rows[0]?.value;
  if (stored === configured) return;
  if (stored) {
    throw new Error(
      `Embedding model mismatch: this database holds ${stored} notes but the server is set to ${configured}. ` +
        "Fix EMBEDDING_PROVIDER; nothing was searched or saved."
    );
  }
  if ((await client.query("SELECT 1 FROM thoughts LIMIT 1")).rows.length) {
    throw new Error('The database does not record its embedding model: run "npm run migrate".');
  }
  if (adopt) {
    await client.query("INSERT INTO brain_meta (key, value) VALUES ('embedding_model', $1) ON CONFLICT DO NOTHING", [
      configured,
    ]);
  }
}

async function retire(client: Client, ids: string[], reason: string, replacedBy: string | null): Promise<string[]> {
  if (!ids.length) return [];
  const res = await client.query(
    `UPDATE thoughts
        SET invalidated_at = now(), updated_at = now(), retired_reason = $2, replaced_by = $3
      WHERE id = ANY($1::uuid[]) AND invalidated_at IS NULL
      RETURNING id`,
    [ids, reason, replacedBy]
  );
  return res.rows.map((r) => r.id as string);
}

async function retireExpired(client: Client): Promise<void> {
  await client.query(
    `UPDATE thoughts SET invalidated_at = now(), updated_at = now(), retired_reason = 'expired'
      WHERE invalidated_at IS NULL AND expires_at <= now()`
  );
}

export async function insertThought(params: {
  content: string;
  embedding: number[];
  people?: string[];
  topics?: string[];
  type?: string | null;
  action_items?: string[];
  source?: string | null;
  project?: string | null;
  private?: boolean;
  replaces?: string[];
}): Promise<Saved> {
  const project = params.project?.trim() ? projectKey(params.project) : null;
  const replaces = [...new Set(params.replaces ?? [])];
  const vector = pgvector.toSql(params.embedding);

  return withClient(async (client) => {
    await client.query("BEGIN");
    try {
      // Saves take turns, so two copies of one note cannot both pass the duplicate check.
      await client.query("SELECT pg_advisory_xact_lock(hashtext('open_brain_save'))");
      await assertModel(client, true);
      await retireExpired(client);

      if (replaces.length) {
        const known = await client.query("SELECT id FROM thoughts WHERE id = ANY($1::uuid[])", [replaces]);
        const missing = replaces.filter((id) => !known.rows.some((r) => r.id === id.toLowerCase()));
        if (missing.length) throw new Error(`No note with id ${missing.join(", ")}. Nothing was stored.`);
      }

      const copy = await client.query(
        `SELECT id FROM thoughts
          WHERE ${ACTIVE} AND btrim(content, E' \\t\\r\\n') = btrim($1, E' \\t\\r\\n') AND NOT (id = ANY($2::uuid[]))
          LIMIT 1`,
        [params.content, replaces]
      );
      if (copy.rows[0]) throw new DuplicateThoughtError(copy.rows[0].id);

      const inserted = await client.query(
        `INSERT INTO thoughts
           (content, embedding, people, topics, type, action_items, source, project, private, embedding_model, expires_at)
         VALUES ($1, $2::vector, $3::text[], $4::text[], $5, $6::text[], $7, $8, $9, $10,
                 CASE WHEN $5 = 'progress' THEN now() + make_interval(days => $11::int) END)
         RETURNING ${COLUMNS}`,
        [
          params.content,
          vector,
          params.people ?? [],
          params.topics ?? [],
          params.type ?? null,
          params.action_items ?? [],
          params.source ?? null,
          project,
          params.private ?? false,
          embeddingModel(),
          PROGRESS_DAYS,
        ]
      );
      const row = inserted.rows[0] as ThoughtRow;
      if (!row) throw new Error("Insert failed");

      const retired = (await retire(client, replaces, "replaced", row.id)).map((id) => ({ id, reason: "replaced" }));
      // A note already retired for another reason still gets the link to its successor.
      await client.query("UPDATE thoughts SET replaced_by = $2 WHERE id = ANY($1::uuid[]) AND replaced_by IS NULL", [
        replaces,
        row.id,
      ]);

      if (params.type === "result" && project) {
        const open = await client.query(
          `SELECT id, content FROM thoughts WHERE ${ACTIVE} AND type = 'progress' AND project = $1`,
          [project]
        );
        const done = open.rows.filter((r) => finishes(params.content, r.content)).map((r) => r.id as string);
        for (const id of await retire(client, done, "final-result", row.id)) {
          retired.push({ id, reason: "final-result" });
        }
      }

      const nearest = await client.query(
        `SELECT id, 1 - (embedding <=> $1::vector) AS match FROM thoughts
          WHERE ${ACTIVE} AND id <> $2 AND ($3 OR NOT private)
          ORDER BY embedding <=> $1::vector LIMIT 1`,
        [vector, row.id, row.private]
      );
      const similar = Number(nearest.rows[0]?.match) >= SIMILAR_AT ? (nearest.rows[0].id as string) : null;

      await client.query("COMMIT");
      return { ...row, retired, similar };
    } catch (err) {
      await client.query("ROLLBACK");
      throw err;
    }
  });
}

/** Soft-delete. Returns 0 when the id is missing or already retired. */
export async function invalidateThought(id: string, options: { replacedBy?: string } = {}): Promise<number> {
  const { replacedBy } = options;
  return withClient(async (client) => {
    if (replacedBy) {
      if (replacedBy.toLowerCase() === id.toLowerCase()) throw new Error("A note cannot replace itself.");
      const found = await client.query("SELECT 1 FROM thoughts WHERE id = $1::uuid", [replacedBy]);
      if (!found.rows.length) throw new Error(`No note with id ${replacedBy}. Nothing was retired.`);
    }
    return (await retire(client, [id], replacedBy ? "replaced" : "manual", replacedBy ?? null)).length;
  });
}

/** Turns the private mark on or off, on active and retired notes alike. Ids come back lower-cased. */
export async function setPrivate(
  ids: string[],
  isPrivate: boolean
): Promise<{ changed: string[]; unchanged: string[]; missing: string[] }> {
  const asked = [...new Set(ids.map((id) => id.toLowerCase()))];
  return withClient(async (client) => {
    const updated = await client.query(
      `UPDATE thoughts SET private = $2, updated_at = now()
        WHERE id = ANY($1::uuid[]) AND private <> $2
        RETURNING id`,
      [asked, isPrivate]
    );
    const known = await client.query("SELECT id FROM thoughts WHERE id = ANY($1::uuid[])", [asked]);
    const changed = asked.filter((id) => updated.rows.some((r) => r.id === id));
    const found = asked.filter((id) => known.rows.some((r) => r.id === id));
    return {
      changed,
      unchanged: found.filter((id) => !changed.includes(id)),
      missing: asked.filter((id) => !found.includes(id)),
    };
  });
}

/** Brings a retired note back. It no longer expires by age: someone chose to keep it. */
export async function restoreThought(id: string): Promise<number> {
  return withClient(async (client) => {
    const res = await client.query(
      `UPDATE thoughts
          SET invalidated_at = NULL, retired_reason = NULL, replaced_by = NULL, expires_at = NULL, updated_at = now()
        WHERE id = $1::uuid AND (invalidated_at IS NOT NULL OR expires_at <= now())
        RETURNING id`,
      [id]
    );
    return res.rows.length;
  });
}

export async function getThought(id: string): Promise<ThoughtRow | null> {
  return withClient(async (client) => {
    const res = await client.query(
      `SELECT ${COLUMNS}, (invalidated_at IS NOT NULL) AS retired, (expires_at <= now()) AS expired
         FROM thoughts WHERE id = $1::uuid`,
      [id]
    );
    const row = res.rows[0];
    if (!row) return null;
    const { retired, expired, ...note } = row;
    // Retired before reasons were recorded, or past its date and not swept yet.
    if (!note.retired_reason) note.retired_reason = retired ? "manual" : expired ? "expired" : null;
    return note as ThoughtRow;
  });
}

/** Conditions shared by search and recent lists. Appends its parameters to `values`. */
function where(filters: Filters, values: unknown[]): string {
  const param = (value: unknown) => `$${values.push(value)}`;
  const parts = [ACTIVE];
  if (!filters.includePrivate) parts.push("NOT private");
  if (filters.project) {
    const p = param(projectKey(filters.project));
    // Notes saved before projects were recorded can only be matched by what they say.
    parts.push(`(project = ${p} OR (project IS NULL AND strpos(regexp_replace(lower(content), '[\\s_-]+', '-', 'g'), ${p}) > 0))`);
  }
  if (filters.kind) parts.push(`type = ${param(filters.kind)}`);
  if (filters.since) parts.push(`created_at >= (${param(filters.since)}::date)::timestamp AT TIME ZONE 'UTC'`);
  if (filters.until) parts.push(`created_at < (${param(filters.until)}::date + 1)::timestamp AT TIME ZONE 'UTC'`);
  return parts.join(" AND ");
}

/**
 * Meaning and word rankings merged by reciprocal rank, lifted mildly for newer notes, with notes
 * holding every number in the query ahead of the rest. Without `query` it ranks by meaning only.
 * It reads every matching row rather than the vector index, which at this size is quick and
 * never returns fewer than asked when filters narrow the rows.
 */
export async function searchThoughts(
  queryEmbedding: number[],
  limit: number = 10,
  options: Filters & { query?: string } = {}
): Promise<ThoughtRow[]> {
  const query = options.query ?? "";
  const values: unknown[] = [
    pgvector.toSql(queryEmbedding),
    query,
    queryNumbers(query),
    STOP_WORDS,
    Math.max(MIN_DEPTH, limit),
    limit,
    DATE_PATTERN,
  ];
  const conditions = where(options, values);
  return withClient(async (client) => {
    await assertModel(client, false);
    const res = await client.query(
      `WITH base AS (
         -- An all-zero vector has no direction: its distance is NaN, which Postgres sorts above every number.
         SELECT ${COLUMNS}, search_words, coalesce(nullif(1 - (embedding <=> $1::vector), 'NaN'), 0) AS match,
                cardinality($3::text[]) > 0 AND
                  (SELECT bool_and(regexp_replace(content, $7, ' ', 'g') ~ ('(^|[^0-9])' || n || '([^0-9]|$)'))
                     FROM unnest($3::text[]) AS n) AS exact
           FROM thoughts WHERE ${conditions}
       ),
       size AS (SELECT count(*)::float8 AS notes, greatest(avg(length(content)), 1)::float8 AS average FROM base),
       terms AS (
         SELECT lexeme FROM unnest(to_tsvector('simple', $2)) WHERE lexeme <> ALL($4::text[])
       ),
       uses AS (
         SELECT b.id, w.lexeme, cardinality(w.positions)::float8 AS times, length(b.content)::float8 AS size
           FROM base b, LATERAL unnest(b.search_words) AS w
          WHERE w.lexeme IN (SELECT lexeme FROM terms)
       ),
       spread AS (SELECT lexeme, count(*)::float8 AS notes FROM uses GROUP BY lexeme),
       words AS (
         -- BM25: a rare word counts for more, and a long note is not favoured for its length.
         SELECT u.id, sum(ln(1 + (s.notes - d.notes + 0.5) / (d.notes + 0.5))
                          * u.times * 2.2 / (u.times + 1.2 * (0.25 + 0.75 * u.size / s.average))) AS score
           FROM uses u JOIN spread d USING (lexeme) CROSS JOIN size s
          GROUP BY u.id
       ),
       by_meaning AS (SELECT id, row_number() OVER (ORDER BY match DESC, created_at DESC) AS place FROM base),
       by_words AS (
         SELECT b.id, row_number() OVER (ORDER BY w.score DESC, b.created_at DESC) AS place
           FROM words w JOIN base b USING (id)
       )
       SELECT ${COLUMNS.split(", ").map((c) => `b.${c}`).join(", ")}, b.match, b.exact
         FROM base b
         LEFT JOIN by_meaning m ON m.id = b.id AND (m.place <= $5 OR b.exact)
         LEFT JOIN by_words w ON w.id = b.id AND (w.place <= $5 OR b.exact)
        WHERE m.id IS NOT NULL OR w.id IS NOT NULL
        ORDER BY b.exact DESC,
                 (coalesce(1.0 / (60 + m.place), 0) + coalesce(1.0 / (60 + w.place), 0))
                   * (1 + 0.5 * exp(-greatest(extract(epoch FROM now() - b.created_at), 0) / 86400 / 45)) DESC,
                 b.created_at DESC
        LIMIT $6`,
      values
    );
    return res.rows.map((r) => ({ ...r, match: Number(r.match) }) as ThoughtRow);
  });
}

export async function listRecentThoughts(
  limit: number = 20,
  days?: number,
  filters: Filters = {}
): Promise<ThoughtRow[]> {
  const values: unknown[] = [limit];
  let conditions = where(filters, values);
  if (days != null) conditions += ` AND created_at >= now() - ($${values.push(days)}::text || ' days')::interval`;
  return withClient(async (client) => {
    const res = await client.query(
      `SELECT ${COLUMNS} FROM thoughts WHERE ${conditions} ORDER BY created_at DESC LIMIT $1`,
      values
    );
    return res.rows as ThoughtRow[];
  });
}

export async function getBrainStats(): Promise<{
  total: number;
  last_7_days: number;
  last_30_days: number;
}> {
  return withClient(async (client) => {
    const res = await client.query(
      `SELECT
         count(*)::text AS total,
         count(*) FILTER (WHERE created_at >= now() - interval '7 days')::text AS last_7,
         count(*) FILTER (WHERE created_at >= now() - interval '30 days')::text AS last_30
       FROM thoughts
       WHERE ${ACTIVE}`
    );
    const row = res.rows[0];
    return {
      total: parseInt(row?.total ?? "0", 10),
      last_7_days: parseInt(row?.last_7 ?? "0", 10),
      last_30_days: parseInt(row?.last_30 ?? "0", 10),
    };
  });
}

const PREVIEW = 600;

export function formatThoughtForOutput(t: ThoughtRow, options: { preview?: boolean } = {}): string {
  const meta: string[] = [];
  if (t.project) meta.push(`Project: ${t.project}`);
  if (t.type) meta.push(`Kind: ${t.type}`);
  if (t.private) meta.push("Private");
  if (t.match !== undefined) meta.push(`Match: ${t.match.toFixed(2)}`);
  if (t.exact) meta.push("Holds every number asked");
  if (t.retired_reason) meta.push(`Retired: ${t.retired_reason}`);
  if (t.replaced_by) meta.push(`Replaced by: ${t.replaced_by}`);
  if (t.people?.length) meta.push(`People: ${t.people.join(", ")}`);
  if (t.topics?.length) meta.push(`Topics: ${t.topics.join(", ")}`);
  if (t.action_items?.length) meta.push(`Action items: ${t.action_items.join("; ")}`);
  const metaLine = meta.length ? `[${meta.join(" | ")}]\n` : "";
  const content =
    options.preview && t.content.length > PREVIEW
      ? `${t.content.slice(0, PREVIEW)}… [cut; read_thought shows all of it]`
      : t.content;
  return `${metaLine}${content}\n— ${new Date(t.created_at).toISOString().slice(0, 10)}${t.source ? ` (${t.source})` : ""} · id: ${t.id}`;
}
