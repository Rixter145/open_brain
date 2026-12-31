-- Adds what combined search, filters and retirement need. It adds columns, an index and a
-- one-row settings table; it never rewrites a note's text. Safe to run more than once.
-- A note's kind uses the existing "type" column.

ALTER TABLE thoughts ADD COLUMN IF NOT EXISTS project TEXT;
ALTER TABLE thoughts ADD COLUMN IF NOT EXISTS private BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE thoughts ADD COLUMN IF NOT EXISTS replaced_by UUID REFERENCES thoughts(id) ON DELETE SET NULL;
ALTER TABLE thoughts ADD COLUMN IF NOT EXISTS retired_reason TEXT;
ALTER TABLE thoughts ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ;
-- NULL means the note was saved before the model was recorded per note.
ALTER TABLE thoughts ADD COLUMN IF NOT EXISTS embedding_model TEXT;
-- "simple" keeps every word and number as written, so names and issue numbers stay searchable.
ALTER TABLE thoughts ADD COLUMN IF NOT EXISTS search_words tsvector
  GENERATED ALWAYS AS (to_tsvector('simple', content)) STORED;
CREATE INDEX IF NOT EXISTS thoughts_search_words_idx ON thoughts USING gin (search_words);

CREATE TABLE IF NOT EXISTS brain_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
-- Hosted Postgres often exposes public tables over a web API; the server connects as owner.
ALTER TABLE brain_meta ENABLE ROW LEVEL SECURITY;
