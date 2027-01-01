# Open Brain – MCP server

One shared memory layer for Cursor, Claude, and any MCP client: thoughts stored in **Postgres + pgvector**, exposed via an **MCP server** with search, capture and retirement of stale notes.

- **Capture**: Save thoughts from any client; each is embedded and stored with its row id.
- **Retrieve**: Search by words and meaning together, list recent thoughts, or view stats. Results include the row id.
- **Retire**: Stale notes leave search and counts by [fixed rules](#retiring-stale-notes) or by id. They are never hard-deleted and can be restored.
- **Same brain everywhere**: One Postgres DB and one MCP server; point Cursor, Claude Desktop, and other clients at it.

## Prerequisites

- **Node.js** 18+
- **Postgres** 15+ with the **pgvector** extension (e.g. [Supabase](https://supabase.com) free tier, or self‑hosted).
- **OpenAI API key** (for embeddings), **Google AI Studio API key** (see [Using Google AI Studio](#using-google-ai-studio)), or **Ollama** for free local embeddings (see [Using Ollama](#using-ollama-free-embeddings) below).

## Finish setup on this machine

1. **Build** (in a terminal where Node/npm are available):
   ```bash
   cd open_brain
   npm install
   npm run build
   ```
2. **Env**: Edit `.env` in the project root and set `DATABASE_URL` and your embedding provider key (`OPENAI_API_KEY`, `GOOGLE_API_KEY`, or use `EMBEDDING_PROVIDER=ollama`).
3. **Database**: If you don’t have a DB yet, follow [Database setup](#1-database-setup) below (Supabase free tier is the easiest). Then create the tables with `npm run init-db`. A database that already holds notes is [upgraded](#upgrading-a-database) instead.
4. **Client**: Add the Open Brain MCP server in your MCP client (see [Connect clients](#3-connect-clients) below), then reload.

---

## Using Ollama (free embeddings)

To avoid paying for OpenAI, you can use **Ollama** with **nomic-embed-text** (runs locally, no API key).

1. **Install Ollama** from [ollama.com](https://ollama.com) and start it.
2. **Pull the embedding model:**  
   `ollama pull nomic-embed-text`
3. **In `.env`:** set `EMBEDDING_PROVIDER=ollama`. Optionally set `OLLAMA_HOST=http://localhost:11434` if Ollama runs elsewhere. You do **not** need `OPENAI_API_KEY`.
4. **Database:** The Ollama model uses **768 dimensions** (not 1536). If you already have a `thoughts` table from the OpenAI schema, drop it and re-run the Ollama schema:  
   In Supabase SQL Editor, run `DROP TABLE IF EXISTS thoughts; DROP TABLE IF EXISTS brain_meta;` then paste and run [schema-ollama.sql](schema-ollama.sql) and [migrations/001-search-and-retirement.sql](migrations/001-search-and-retirement.sql). Dropping the table deletes every note in it.
5. **Cursor MCP:** In the Open Brain server env, include `EMBEDDING_PROVIDER=ollama` (and optionally `OLLAMA_HOST`). No `OPENAI_API_KEY` needed.
6. Restart Cursor (or reload the window).

After that, capture and search use your local Ollama embeddings. You cannot mix OpenAI (1536) and Ollama (768) in the same table.

---

## Using Google AI Studio

To use **Google AI Studio (Gemini)** for embeddings instead of OpenAI:

1. **Get an API key** at [Google AI Studio](https://aistudio.google.com/app/apikey). Sign in, create or select a project, and create an API key.
2. **In `.env`:** set `EMBEDDING_PROVIDER=google` and `GOOGLE_API_KEY=your-key`. You do **not** need `OPENAI_API_KEY`.
3. **Database:** Google embeddings use **768 dimensions** (same as Ollama). Use the same schema: if you don’t already have a 768-dim table, run `npm run init-db`.
4. **Cursor MCP:** In the Open Brain server env, include `EMBEDDING_PROVIDER=google` and `GOOGLE_API_KEY`. No `OPENAI_API_KEY` needed.
5. Restart Cursor (or reload the window).

You cannot mix different embedding dimensions in the same table (OpenAI 1536 vs Ollama/Google 768).

---

## 1. Database setup

Open Brain needs **Postgres 15+** with the **pgvector** extension. The easiest way is [Supabase](https://supabase.com) (free tier, pgvector included).

### Option A: Supabase (recommended, free)

1. **Create an account**  
   Go to [supabase.com](https://supabase.com) and sign up (GitHub or email).

2. **Create a project**  
   - Click **New project**.  
   - Choose your **organization** (or create one).  
   - Set **Name** (e.g. `open-brain`), **Database password** (save it somewhere safe), and **Region**.  
   - Click **Create new project** and wait until it’s ready.

3. **Get the connection string**  
   - In the left sidebar: **Project Settings** (gear) → **Database**.  
   - Under **Connection string** choose **URI**.  
   - Copy the URI. It looks like:  
     `postgresql://postgres.[ref]:[YOUR-PASSWORD]@aws-0-[region].pooler.supabase.com:6543/postgres`  
   - Replace `[YOUR-PASSWORD]` with the database password you set in step 2.  
   - **If your password has special characters** (`@`, `#`, `/`, `%`, etc.), they must be URL-encoded in the URI. Run:  
     `node scripts/encode-password.mjs "YourPassword"`  
     and use the output in place of the password in the URL.  
   - Put this full URI in your `.env` as `DATABASE_URL`.

4. **Run the schema**  
   - In the left sidebar: **SQL Editor**.  
   - Click **New query**.  
   - Open [schema.sql](schema.sql) in this repo, copy its **entire** contents, paste into the editor, and click **Run** (or Ctrl+Enter).  
   - You should see “Success. No rows returned.” The `thoughts` table and vector index are now created.
   - Do the same with [migrations/001-search-and-retirement.sql](migrations/001-search-and-retirement.sql).

5. **Use the same `DATABASE_URL`** in your `.env` and in Cursor’s MCP config for the Open Brain server.

### Option B: Other Postgres (with pgvector)

If you use another host (e.g. Neon, Railway, or your own server):

- Ensure **pgvector** is enabled (run `CREATE EXTENSION IF NOT EXISTS vector;` if needed).
- Connection string format: `postgresql://USER:PASSWORD@HOST:PORT/DATABASE`.
- Run [schema.sql](schema.sql) and then [migrations/001-search-and-retirement.sql](migrations/001-search-and-retirement.sql) once (e.g. via `psql $DATABASE_URL -f schema.sql` or your host’s SQL runner).

## 2. Install and run the MCP server

```bash
cd open-brain
npm install
npm run build
```

Set environment variables (or use a `.env` file with something like `dotenv` if you add it):

- **`DATABASE_URL`** – Postgres connection string (e.g. `postgresql://user:pass@host:5432/dbname`).
- **`OPENAI_API_KEY`** – OpenAI API key for embeddings (default provider).
- **`GOOGLE_API_KEY`** – Google AI Studio API key when `EMBEDDING_PROVIDER=google` (get one at [Google AI Studio](https://aistudio.google.com/app/apikey)).
- **`EMBEDDING_PROVIDER`** – Optional. Set to `ollama`, `google`, or `gemini` to use that provider instead of OpenAI.

Run the server (stdio; clients will start it as a subprocess):

```bash
npm start
# or for development: npm run dev
```

## 3. Connect clients

Any MCP client (Cursor, Claude Desktop, etc.) can connect to Open Brain. Add a server entry that runs the built server and passes the required env.

**Server entry shape:** `command`: `"node"`, `args`: path to `dist/index.js` (absolute path, or relative to the workspace if your client uses this repo as the working directory). Include `env` with `DATABASE_URL` and your embedding provider key (`OPENAI_API_KEY`, or `GOOGLE_API_KEY` + `EMBEDDING_PROVIDER=google`, or use Ollama and set `EMBEDDING_PROVIDER=ollama`).

Example (replace the path and env values with your own):

```json
{
  "mcpServers": {
    "open-brain": {
      "command": "node",
      "args": ["/path/to/open_brain/dist/index.js"],
      "env": {
        "DATABASE_URL": "postgresql://user:password@host:5432/database",
        "GOOGLE_API_KEY": "your-key",
        "EMBEDDING_PROVIDER": "google"
      }
    }
  }
}
```

- **Cursor:** Settings → MCP, or project-level `.cursor/mcp.json` (see your client’s docs for config location).
- **Claude Desktop:** e.g. `%APPDATA%\\Claude\\claude_desktop_config.json` on Windows.
- **Abacus AI Deep Agent:** [MCP Servers How-to](https://abacus.ai/help/chatllm-ai-super-assistant/mcp-servers). Go to **Configure MCP** → paste the JSON below into **MCP JSON Config** (paste only the inner object; do not wrap in `mcpServers`). Replace `DATABASE_URL` and `OPENAI_API_KEY` with your values. The server runs in Abacus’s environment and needs no local files—only env vars.

**Abacus AI — copy this into MCP JSON Config:**  
Replace `@yourusername` with your npm scope if you published the package (or use the maintainer's published package name).

```json
{
  "open_brain": {
    "command": "npx",
    "args": ["-y", "@yourusername/open-brain"],
    "env": {
      "DATABASE_URL": "postgresql://user:password@host:5432/database",
      "OPENAI_API_KEY": "your-key"
    }
  }
}
```

For **Google** or **Ollama** embeddings, add `EMBEDDING_PROVIDER` and the matching key to `env` (see [Using Google AI Studio](#using-google-ai-studio), [Using Ollama](#using-ollama-free-embeddings)).

**Cursor / Claude Desktop** — use the same block but nest it under `mcpServers`: `{ "mcpServers": { "open_brain": { ... } } }`.

Restart the client after changing the config.

## MCP tools

| Tool | Purpose |
|------|--------|
| **capture_thought** | Save a note. Optional: `source`, `project`, `kind` (`decision`, `preference`, `lesson`, `result` or `progress`), `private`, `replaces` (ids of the notes this one makes out of date). An exact copy of an active note is refused. |
| **set_private** | Mark saved notes private, or not private again, by id (`ids`, up to 50, and `private`). The text is not changed. |
| **search_brain** | Search by words and meaning. Optional: `limit` (1 to 50, default 10), `project`, `kind`, `since`, `until`, `include_private`. |
| **list_recent** | Newest notes first. Optional: `limit` (1 to 100, default 20), `days`, and the same filters as search. |
| **read_thought** | One note in full by id. Search and the recent list cut long notes. |
| **brain_stats** | Count of active notes and activity in the last 7 and 30 days. |
| **invalidate_thought** | Retire a note by id, optionally naming the note that replaced it (`replaced_by`). |
| **restore_thought** | Bring a retired note back. A restored progress note does not expire again. |

`search_brain`, `list_recent`, `read_thought` and `brain_stats` are marked read-only (`readOnlyHint`), so a client can run them without asking first. All tools return plain text so any model can read the results. `private` is a filter for what agents see by default, not access control: anyone with the database can read every note.

### Search results

Search ranks notes by combining their rank by meaning with their rank by words, and lifts newer notes mildly. Notes holding every number in the query (such as `PR #12`) come first. Each result shows its id and a match score (how close its meaning is), which compares results within one answer only. A `project` filter also matches notes with no project whose text names it. Dates are `YYYY-MM-DD` in UTC.

### Retiring stale notes

Retirement follows fixed rules, with no AI. Each records its reason.

- A new note that names older ones in `replaces` retires them at once.
- A `result` note retires the `progress` notes of the same project about the same issue or pull request. A note is about the first number it names; a result also covers any number it says it closes or fixes.
- A `progress` note expires 30 days after it was saved.

Other notes never retire by age.

### Rules for agents

The server hands every client the same short rules in its instructions (`RULES` in [src/server.ts](src/server.ts)): look first, ask precisely, prefer the newest, save what lasts, retire what is stale, never save secrets.

## Upgrading a database

A database created before these features needs its migration once. It keeps every note's text, and clients on an older build keep working. An older build does not filter private notes, shows an expired progress note until a newer server saves something, and does not check the embedding model.

```bash
npm run migrate -- /path/outside/the/repository
```

It reads `DATABASE_URL` and the embedding settings from `.env`, writes every note (private ones included) to a backup file in that folder, then applies the change in one transaction. It records the embedding model only after that model reproduces the stored vectors. From then on the server refuses to search or save with a different model.

## Embedding model

By default the server uses **OpenAI `text-embedding-3-small`** (1536 dimensions). If `EMBEDDING_PROVIDER=ollama` (or `OPENAI_API_KEY` is unset and `OLLAMA_HOST` is set), it uses **Ollama `nomic-embed-text`** (768 dimensions). If `EMBEDDING_PROVIDER=google` or `gemini`, it uses **Google Gemini text-embedding** (768 dimensions via `outputDimensionality`). Use the matching schema: [schema.sql](schema.sql) for OpenAI (1536 dims), [schema-ollama.sql](schema-ollama.sql) for Ollama or Google (768 dims). Do not change the embedding model without re-embedding existing rows. After re-embedding, record the new model too, or the server refuses to search and save: `UPDATE brain_meta SET value = 'google:gemini-embedding-001' WHERE key = 'embedding_model';` (the value is the provider and model: `google:gemini-embedding-001`, `ollama:nomic-embed-text` or `openai:text-embedding-3-small`).

## Project layout

- `schema.sql` – Postgres + pgvector schema for OpenAI (1536 dims). `schema-ollama.sql` for Ollama/Google (768 dims). Both include `updated_at` and `invalidated_at` for soft-delete support.
- `src/index.ts` – Starts the MCP server over stdio. `src/server.ts` – its tools and the rules for agents.
- `src/db.ts` – Postgres queries: save, search, recent list, stats, retire, restore and the private mark. `src/notes.ts` – kinds, project names and numbers.
- `migrations/` – Changes on top of the schema files. `test/` – `npm test`, against an in-process Postgres.
- `src/embeddings.ts` – Embedding calls (OpenAI, Google Gemini, or Ollama, env-driven).
- `src/capture_cli.ts` – agent-free capture: `node dist/capture_cli.js --content "..." [--source name]` embeds and inserts one thought, then prints `{"ok":true,"id":"..."}`.
- `scripts/` – `init-db.mjs` (create schema), `migrate.mjs` (back up and upgrade), `test-env.mjs` (validate config), `test-save.mjs` (insert test thought), `encode-password.mjs` (URL-encode a DB password with special chars), and the helper scripts below.

## Helper scripts

These read `DATABASE_URL` from the local password store (`pass openbrain/db_url`) when they run, so the URL is not kept in a file. Run them from the repo root after `npm run build`.

- `node scripts/brain-stats.mjs` – active and invalidated counts, and the oldest and newest active dates. A progress note past its date counts as invalidated.
- `node scripts/capture-thought.mjs "text" [--source name] [--topics a,b]` – embeds the text with the configured `EMBEDDING_PROVIDER` and saves it as the server does, so a model other than the database's and an exact copy are refused. If embedding fails, nothing is inserted.
- `node scripts/invalidate-thought.mjs <uuid> [<uuid> ...]` – soft-deletes thoughts by id and records that it was done by hand. A note already retired is left as it is.
- `node scripts/search-brain.mjs "text" [--limit n] [--include-private]` – case-insensitive text match on the active notes, leaving out private notes unless asked. It is not semantic search; use the `search_brain` tool for meaning-based search.

`capture-thought.mjs` writes the `memory_type`, `provenance`, `confidence` and `scope` columns, which `schema.sql` does not create. Use it only with a table that has them.

## Publishing to npm

npm rejects unscoped `open-brain` as too similar to an existing package. To publish so clients can use `npx @yourusername/open-brain` (e.g. Abacus AI):

1. In [package.json](package.json), set `"name": "@yourusername/open-brain"` (replace `yourusername` with your npm scope).
2. Log in: `npm login` (username, password, email, OTP if 2FA enabled).
3. From the repo root: `npm publish --access=public`.

The `prepublishOnly` script builds before publish; the package includes only `dist/`. A pre-built package may also be available on npm; see the npx config above and use that package name if you prefer not to build from source.

## History

- 2026-12-31: Search by meaning alone, and retirement only by hand, were replaced by the search and retirement rules above, as approved in [issue #3](https://github.com/Rixter145/open_brain/issues/3).
- 2026-12-31: The suggestion to extract people, topics, type and action items with a language model was removed: `type` now holds a note's kind (same issue). The server does not fill the other three.
