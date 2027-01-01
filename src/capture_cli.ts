#!/usr/bin/env node
/**
 * Agent-free Open Brain capture CLI.
 * Usage: node dist/capture_cli.js --content "..." [--source job_status_dashboard]
 * Prints one JSON line: {"ok":true,"id":"<uuid>"}
 */
import "dotenv/config";
import { embed } from "./embeddings.js";
import { insertThought } from "./db.js";

function parseArgs(argv: string[]): { content: string; source: string } {
  let content = "";
  let source = "cli";
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--content" && argv[i + 1]) {
      content = argv[++i] ?? "";
    } else if (a === "--source" && argv[i + 1]) {
      source = argv[++i] ?? "cli";
    } else if (a === "--help" || a === "-h") {
      console.error(
        "Usage: node dist/capture_cli.js --content <text> [--source <name>]"
      );
      process.exit(0);
    }
  }
  if (!content.trim()) {
    console.error("Error: --content is required");
    process.exit(1);
  }
  return { content, source };
}

async function main(): Promise<void> {
  const { content, source } = parseArgs(process.argv.slice(2));
  const vector = await embed(content);
  const row = await insertThought({
    content,
    embedding: vector,
    source,
  });
  console.log(JSON.stringify({ ok: true, id: row.id }));
}

main().catch((err) => {
  const msg = err instanceof Error ? err.message : String(err);
  console.error(msg);
  process.exit(1);
});
