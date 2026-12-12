import { aiSource, validateAIOutput, type AIResult } from "./ai-contract";
import type { SourceVersion } from "./program-memory";

/**
 * Why an analysis cannot be saved, or null when it can.
 * Shared by the store (which refuses the save) and the client (which says what went wrong),
 * so the officer is never told to "return to Program Manager" when the role never changed.
 */
export type AnalysisSaveProblem =
  | "role"
  | "missing-source"
  | "source-changed"
  | "duplicate-run"
  | "invalid-output"
  | "nothing-kept";

export function analysisSaveProblem(input: {
  role: string;
  storedSource: SourceVersion | undefined;
  snapshot: SourceVersion;
  result: AIResult;
  eventIds: string[];
  /** A sectioned analysis may keep more findings than one provider call allows. */
  maxFindings: number;
}): AnalysisSaveProblem | null {
  const { role, storedSource: source, snapshot, result } = input;
  if (role !== "program") return "role";
  if (!source) return "missing-source";
  if (JSON.stringify(aiSource(source)) !== JSON.stringify(aiSource(snapshot)))
    return "source-changed";
  if (input.eventIds.includes(result.runId)) return "duplicate-run";
  let kept: AIResult["findings"];
  try {
    kept = validateAIOutput(
      result,
      { mode: "analyze", question: "Analyze", sources: [aiSource(source)] },
      result.transcription,
      { maxFindings: input.maxFindings },
    ).output.findings;
  } catch {
    return "invalid-output";
  }
  if (!kept.length) return "nothing-kept";
  if (result.transcription && source.passages.length) return "invalid-output";
  return null;
}

/** What the officer is told. Each case names the real cause and the one action that fixes it. */
export function analysisSaveMessage(
  problem: AnalysisSaveProblem | "unknown",
): string {
  switch (problem) {
    case "role":
      return "Only Program Manager mode can save an analysis. Switch the demo role back to Program Manager, then analyse again.";
    case "missing-source":
      return "This document is no longer in the program's evidence, so the analysis was not saved.";
    case "source-changed":
      return "The document changed while it was being analysed, so nothing was saved. Analyse it again.";
    case "duplicate-run":
      return "This analysis was already saved.";
    case "nothing-kept":
      return "The analysis came back, but none of its findings matched the document text word for word, so nothing was saved. Run it again, or add a finding by hand.";
    case "invalid-output":
      return "The analysis came back in a shape the app could not check, so nothing was saved. Run it again.";
    default:
      return "The analysis was not saved. Run it again.";
  }
}
