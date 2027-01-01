import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import { embed as defaultEmbed } from "./embeddings.js";
import {
  insertThought,
  invalidateThought,
  restoreThought,
  setPrivate,
  getThought,
  searchThoughts,
  listRecentThoughts,
  getBrainStats,
  formatThoughtForOutput,
} from "./db.js";
import { KINDS, PROGRESS_DAYS } from "./notes.js";

/** Sent to every client when it connects, so there is one copy to maintain. */
export const RULES = `Open Brain is long-term memory shared by many agents. Follow these rules.

1. Look first. Search once before starting work, and before saying something is unknown.
2. Ask precisely. Use the project name and exact numbers. Use list_recent for questions about time.
3. Prefer the newest. Check a note's date, and check the live source before acting on a status.
4. Save what lasts: decisions, preferences, lessons and final results. One fact per note, starting with project, date and kind. Pass project and kind, and private for family or health notes.
5. Retire what is stale. Search for the older note first, and name it in replaces when you save. Mark any progress note as kind progress; it expires after ${PROGRESS_DAYS} days.
6. Never save secrets, tests or automatic status lines.

Private notes are returned only with include_private; set it only when the question is about personal matters.`;

const id = z.string().uuid();
const day = z
  .string()
  .regex(/^\d{4}-\d\d-\d\d$/, "Use YYYY-MM-DD")
  .optional();

const filters = {
  project: z.string().optional().describe("Only this project. Older notes without a project match if they name it."),
  kind: z.enum(KINDS).optional().describe("Only this kind. Notes saved without a kind are left out."),
  since: day.describe("Only notes saved on or after this date (YYYY-MM-DD, UTC)"),
  until: day.describe("Only notes saved on or before this date (YYYY-MM-DD, UTC)"),
  include_private: z.boolean().optional().describe("Also return private notes. Only for personal questions."),
};

const text = (value: string) => ({ content: [{ type: "text" as const, text: value }] });

async function answer(run: () => Promise<string>) {
  try {
    return text(await run());
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ...text(`Error: ${message}`), isError: true };
  }
}

export function createServer(embed: (value: string) => Promise<number[]> = defaultEmbed): McpServer {
  const server = new McpServer({ name: "open-brain", version: "1.1.0" }, { instructions: RULES });

  server.registerTool(
    "capture_thought",
    {
      title: "Capture thought",
      description:
        "Save one lasting fact: a decision, preference, lesson or final result, starting with project, date and kind. " +
        "Search first, and name any note this makes stale in replaces. Never save secrets, tests or status lines. " +
        "An exact copy of an active note is refused.",
      inputSchema: {
        content: z.string().describe("The note to save"),
        source: z.string().optional().describe("Where this note came from (e.g. cursor, claude)"),
        project: z.string().optional().describe("Project the note belongs to"),
        kind: z
          .enum(KINDS)
          .optional()
          .describe(
            `A result also retires this project's progress notes about the same issue or pull request; progress notes expire after ${PROGRESS_DAYS} days`
          ),
        private: z.boolean().optional().describe("Family or health notes: hidden unless a search asks for private notes"),
        replaces: z.array(id).optional().describe("Ids of notes this one makes stale; they are retired and linked to it"),
      },
    },
    async ({ content, source, project, kind, private: isPrivate, replaces }) =>
      answer(async () => {
        const saved = await insertThought({
          content,
          embedding: await embed(content),
          source: source ?? null,
          project,
          type: kind ?? null,
          private: isPrivate,
          replaces,
        });
        const lines = [`Captured thought (id: ${saved.id}).`];
        for (const note of saved.retired) lines.push(`Retired ${note.id} (${note.reason}).`);
        if (saved.similar) {
          lines.push(
            `A close older note exists: ${saved.similar}. If this one replaces it, call invalidate_thought with that id and replaced_by ${saved.id}.`
          );
        }
        return lines.join("\n");
      })
  );

  server.registerTool(
    "invalidate_thought",
    {
      title: "Invalidate thought",
      description:
        "Retire a stale note by id. It leaves search and lists but stays stored and can be restored. Name the newer note in replaced_by.",
      inputSchema: {
        id: id.describe("Note id from search_brain / list_recent / capture_thought"),
        replaced_by: id.optional().describe("Id of the newer note that makes this one stale"),
      },
    },
    async ({ id: noteId, replaced_by }) =>
      answer(async () =>
        (await invalidateThought(noteId, { replacedBy: replaced_by })) > 0
          ? `Invalidated thought ${noteId}. It will no longer appear in search or recent lists.`
          : `No active thought ${noteId} (already invalidated or not found).`
      )
  );

  server.registerTool(
    "restore_thought",
    {
      title: "Restore thought",
      description: "Bring a retired note back into search and lists. A restored note no longer expires by age.",
      inputSchema: { id: id.describe("Id of the retired note") },
    },
    async ({ id: noteId }) =>
      answer(async () =>
        (await restoreThought(noteId)) > 0
          ? `Restored thought ${noteId}.`
          : `No retired thought ${noteId} (already active or not found).`
      )
  );

  server.registerTool(
    "set_private",
    {
      title: "Set private",
      description:
        "Mark saved notes private, or not private again, by id. A private note is hidden unless a " +
        "search or list asks for private notes. The text is not changed.",
      inputSchema: {
        ids: z.array(id).min(1).max(50).describe("Note ids from search_brain / list_recent / capture_thought"),
        private: z.boolean().describe("true hides the notes from ordinary searches; false shows them again"),
      },
    },
    async ({ ids, private: isPrivate }) =>
      answer(async () => {
        const { changed, unchanged, missing } = await setPrivate(ids, isPrivate);
        const state = isPrivate ? "private" : "not private";
        const lines: string[] = [];
        if (changed.length) lines.push(`Now ${state}: ${changed.join(", ")}`);
        if (unchanged.length) lines.push(`Already ${state}: ${unchanged.join(", ")}`);
        if (missing.length) lines.push(`No note with id: ${missing.join(", ")}`);
        return lines.join("\n");
      })
  );

  server.registerTool(
    "search_brain",
    {
      title: "Search brain",
      annotations: { readOnlyHint: true },
      description:
        "Search by meaning and words; search before starting work or saying something is unknown. Put the project name and exact " +
        "issue or pull request numbers in the query: notes holding every number come first. Newer notes rank a little higher; " +
        "check dates. A match score only compares results within one answer. Long notes are cut: use read_thought.",
      inputSchema: {
        query: z.string().describe("What to search for"),
        limit: z.number().int().min(1).max(50).optional().default(10),
        ...filters,
      },
    },
    async ({ query, limit, include_private, ...rest }) =>
      answer(async () => {
        const notes = await searchThoughts(await embed(query), limit, {
          ...rest,
          includePrivate: include_private,
          query,
        });
        return notes.length
          ? notes.map((n) => formatThoughtForOutput(n, { preview: true })).join("\n\n---\n\n")
          : "No matching thoughts found.";
      })
  );

  server.registerTool(
    "read_thought",
    {
      title: "Read thought",
      annotations: { readOnlyHint: true },
      description: "Read one note whole by id, including a retired one and what replaced it.",
      inputSchema: {
        id: id.describe("Note id"),
        include_private: filters.include_private,
      },
    },
    async ({ id: noteId, include_private }) =>
      answer(async () => {
        const note = await getThought(noteId);
        if (!note) return `No thought ${noteId}.`;
        if (note.private && !include_private) return `Thought ${noteId} is private. Pass include_private to read it.`;
        return formatThoughtForOutput(note);
      })
  );

  server.registerTool(
    "list_recent",
    {
      title: "List recent thoughts",
      annotations: { readOnlyHint: true },
      description:
        "List notes newest first, for questions about time: last N days, or between two dates. Long notes are cut: use read_thought.",
      inputSchema: {
        limit: z.number().int().min(1).max(100).optional().default(20),
        days: z.number().min(1).optional().describe("Only notes from the last N days"),
        ...filters,
      },
    },
    async ({ limit, days, include_private, ...rest }) =>
      answer(async () => {
        const notes = await listRecentThoughts(limit, days, { ...rest, includePrivate: include_private });
        return notes.length
          ? notes.map((n) => formatThoughtForOutput(n, { preview: true })).join("\n\n---\n\n")
          : "No thoughts in this range.";
      })
  );

  server.registerTool(
    "brain_stats",
    {
      title: "Brain stats",
      annotations: { readOnlyHint: true },
      description: "See how many notes are in your Open Brain and recent activity (last 7 and 30 days).",
      inputSchema: {},
    },
    async () =>
      answer(async () => {
        const stats = await getBrainStats();
        return `Total thoughts: ${stats.total}\nLast 7 days: ${stats.last_7_days}\nLast 30 days: ${stats.last_30_days}`;
      })
  );

  return server;
}
