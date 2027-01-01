// Fixed rules about note text. No model judges a note: retirement and number matching
// must give the same answer every time and be explainable from the text alone.

export const KINDS = ["decision", "preference", "lesson", "result", "progress"] as const;
export type Kind = (typeof KINDS)[number];

export const PROGRESS_DAYS = 30;

/** One spelling per project, so "open_brain", "Open Brain" and "open-brain" match. */
export function projectKey(project: string): string {
  return project.trim().toLowerCase().replace(/[\s_-]+/g, "-");
}

// A date's digits are not numbers anyone asks for, and notes start with one. Postgres reads this too.
export const DATE_PATTERN = "\\d{4}-\\d\\d-\\d\\d(?:[T ]\\d\\d:\\d\\d(?::\\d\\d(?:\\.\\d+)?)?Z?)?";

const withoutDates = (text: string) => text.replace(new RegExp(DATE_PATTERN, "g"), " ");

/** Issue and pull request numbers a note names, in the order it names them. */
export function issueNumbers(content: string): string[] {
  const found = withoutDates(content).matchAll(/(?:#|\b(?:PR|pull request|issue)\s+#?|\/(?:pull|issues)\/)(\d+)\b/gi);
  return [...new Set([...found].map((m) => m[1]!))];
}

/**
 * A note is about the first number it names; later ones are often blockers or what comes next.
 * A result also finishes any number it says it closes or fixes.
 */
export function finishes(result: string, progress: string): boolean {
  const subject = issueNumbers(progress)[0];
  const closed = result.matchAll(/\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)\s+(?:#|(?:PR|pull request|issue)\s+#?)(\d+)\b/gi);
  return subject !== undefined && [issueNumbers(result)[0], ...[...closed].map((m) => m[1])].includes(subject);
}

/** Numbers in a search query that a result has to hold exactly. A lone digit needs its "#". */
export function queryNumbers(query: string): string[] {
  const found = withoutDates(query).matchAll(/#(\d+)|\b(\d{2,})\b/g);
  return [...new Set([...found].map((m) => (m[1] ?? m[2])!))];
}

// Words that match nearly every note and would drown the ones that identify it.
export const STOP_WORDS = [
  "a", "an", "and", "are", "at", "be", "by", "did", "do", "does", "for", "how", "i", "in", "is",
  "it", "me", "my", "of", "on", "or", "our", "s", "should", "that", "the", "this", "to", "was",
  "we", "what", "when", "where", "which", "who", "with",
];
