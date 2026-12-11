import type { AIResult } from "./ai-contract";
import type { SourceVersion } from "./program-memory";

/** One analysis call must always fit the output limit, so long documents are analysed in sections. */
export const ANALYSIS_CHUNK_CHARS = 12_000;
/** A merged document analysis never proposes more than this many findings for review. */
export const MAX_FINDINGS_PER_DOCUMENT = 24;

/** Split passages into sections of at most `limit` characters, never cutting a passage id that a citation needs. */
export function chunkPassages(
  passages: SourceVersion["passages"],
  limit = ANALYSIS_CHUNK_CHARS,
): SourceVersion["passages"][] {
  const chunks: SourceVersion["passages"][] = [];
  let current: SourceVersion["passages"] = [];
  let size = 0;
  const flush = () => {
    if (current.length) {
      chunks.push(current);
      current = [];
      size = 0;
    }
  };
  for (const passage of passages) {
    if (passage.text.length > limit) {
      flush();
      let rest = passage.text;
      let part = 0;
      while (rest.length) {
        let cut = rest.lastIndexOf("\n", limit);
        if (cut < limit / 2) cut = limit;
        chunks.push([
          { ...passage, id: `${passage.id}-c${part + 1}`, text: rest.slice(0, cut) },
        ]);
        rest = rest.slice(cut);
        part += 1;
      }
      continue;
    }
    if (size + passage.text.length > limit) flush();
    current.push(passage);
    size += passage.text.length;
  }
  flush();
  return chunks;
}

const quoteKey = (quote: string) => quote.replace(/\s+/g, " ").trim().toLowerCase();

/** Merge section results into one analysis: drop duplicate quotations, keep every rejection visible. */
export function mergeAnalyses(results: AIResult[]): AIResult {
  const seen = new Set<string>();
  const findings: AIResult["findings"] = [];
  const rejected: NonNullable<AIResult["rejected"]> = [];
  const nextSteps: string[] = [];
  let document: AIResult["document"] = null;
  for (const result of results) {
    if (!document && result.document) document = result.document;
    for (const finding of result.findings) {
      const key = quoteKey(finding.quote);
      if (seen.has(key)) continue;
      if (findings.length >= MAX_FINDINGS_PER_DOCUMENT) {
        rejected.push({
          title: finding.title,
          reason: "document-limit",
          quote: finding.quote,
        });
        continue;
      }
      seen.add(key);
      findings.push(finding);
    }
    rejected.push(...(result.rejected ?? []));
    for (const step of result.nextSteps)
      if (!nextSteps.includes(step)) nextSteps.push(step);
  }
  const first = results[0];
  return {
    ...first,
    document,
    findings,
    nextSteps: nextSteps.slice(0, 4),
    rejected,
    runId: first.runId,
    generatedAt: new Date().toISOString(),
  };
}

