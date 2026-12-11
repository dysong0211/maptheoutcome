import type { SourceVersion } from "./program-memory";

/**
 * One ask request must stay inside the server's 150-second budget. Sending every uploaded document
 * is what made a seven-document question time out, so the ask path selects the documents the question
 * is actually about and caps the characters sent.
 */
export const ASK_MAX_SOURCES = 6;
export const ASK_MAX_CHARS = 60_000;
/** Below this much remaining budget a further document is skipped rather than sent as a stub. */
const MIN_SOURCE_CHARS = 4_000;

const terms = (question: string) =>
  [...new Set((question.toLowerCase().match(/[a-z0-9]{4,}/g) ?? []))];

export type AskSelection = {
  chosen: SourceVersion[];
  omitted: SourceVersion[];
  chars: number;
};

/** Rank documents by how often the question's words appear in them, then fit as many as the budget allows. */
export function selectAskSources(
  question: string,
  sources: SourceVersion[],
  options: { maxSources?: number; maxChars?: number } = {},
): AskSelection {
  const maxSources = options.maxSources ?? ASK_MAX_SOURCES;
  const maxChars = options.maxChars ?? ASK_MAX_CHARS;
  const words = terms(question);
  const scored = sources
    .map((source, order) => {
      const text = source.passages.map((p) => p.text).join(" ").toLowerCase();
      const title = source.title.toLowerCase();
      let score = 0;
      for (const word of words) {
        const hits = text.split(word).length - 1;
        if (hits) score += Math.min(hits, 10);
        if (title.includes(word)) score += 5;
      }
      return { source, score, order };
    })
    .sort((a, b) => b.score - a.score || a.order - b.order);
  const chosen: SourceVersion[] = [];
  const omitted: SourceVersion[] = [];
  let used = 0;
  for (const { source } of scored) {
    if (chosen.length >= maxSources) {
      omitted.push(source);
      continue;
    }
    const cost = source.passages.reduce((total, p) => total + p.text.length, 0);
    if (used + cost <= maxChars) {
      chosen.push(source);
      used += cost;
      continue;
    }
    const remaining = maxChars - used;
    if (remaining < MIN_SOURCE_CHARS) {
      omitted.push(source);
      continue;
    }
    // Trim the last document to the remaining budget instead of dropping it entirely.
    let budget = remaining;
    const passages = [];
    for (const passage of source.passages) {
      if (budget <= 0) break;
      const text = passage.text.slice(0, budget);
      passages.push({ ...passage, text });
      budget -= text.length;
    }
    chosen.push({ ...source, passages });
    used = maxChars;
  }
  return { chosen, omitted, chars: used };
}
