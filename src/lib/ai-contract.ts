import { z } from "zod";
import type { SourceVersion } from "./program-memory";

export const aiSourceSchema = z.object({
  id: z.string().min(1).max(200),
  title: z.string().min(1).max(300),
  sourceDate: z.string().max(80),
  version: z.number().int().positive(),
  passages: z
    .array(
      z.object({
        id: z.string().min(1).max(200),
        locator: z.string().max(300),
        text: z.string().max(50_000),
        origin: z.enum(["ai-transcription"]).optional(),
      }),
    )
    .max(100),
});
export const aiRequestSchema = z
  .object({
    mode: z.enum(["ask", "analyze", "requirements"]),
    question: z.string().trim().min(1).max(2000),
    sources: z.array(aiSourceSchema).min(1).max(40),
  })
  .superRefine((value, ctx) => {
    if ((value.mode === "analyze" || value.mode === "requirements") && value.sources.length !== 1)
      ctx.addIssue({
        code: "custom",
        message: "Analyze one document at a time.",
      });
    if (new Set(value.sources.map((s) => s.id)).size !== value.sources.length)
      ctx.addIssue({ code: "custom", message: "Duplicate source IDs." });
    if (value.sources.length > 12)
      ctx.addIssue({
        code: "custom",
        message: "Select fewer documents (12 per request).",
      });
    // One request must finish inside the server's 150-second budget; the ask path selects documents first.
    if (JSON.stringify(value).length > 80_000)
      ctx.addIssue({
        code: "custom",
        message: "Select fewer documents (80,000 character limit per request).",
      });
  });
export type AIRequest = z.infer<typeof aiRequestSchema>;

export const documentSummarySchema = z.object({
  readable: z.boolean(),
  type: z.string().min(1).max(120),
  summary: z.string().min(1).max(900),
  suggestedConnection: z.string().max(300).nullable(),
});
export const aiRequirementSchema = z.object({
  statement: z.string().min(1).max(200),
  comparator: z.enum(["min", "max"]),
  threshold: z.number().finite(),
  unit: z.string().max(12),
  sourceId: z.string().min(1).max(200),
  passageId: z.string().max(200),
  quote: z.string().trim().min(1).max(1500),
  locator: z.string().min(1).max(300),
});
export const aiFindingSchema = z.object({
  title: z.string().min(1).max(160),
  kind: z.enum(["Result", "Decision", "Risk", "Change", "Lesson", "Question"]),
  statement: z.string().min(1).max(600),
  limitation: z.string().min(1).max(300),
  sourceId: z.string().min(1).max(200),
  passageId: z.string().max(200),
  quote: z.string().trim().min(1).max(600),
  eventDate: z.string().max(20).nullable().optional(),
  placeInQuote: z.string().max(80).nullable().optional(),
  locator: z.string().min(1).max(300),
});
/** One provider call may propose this many findings. A document analysed in sections may keep more. */
export const MAX_FINDINGS_PER_CALL = 8;
export const aiOutputSchema = z.object({
  requirements: z.array(aiRequirementSchema).max(8).optional(),
  document: documentSummarySchema.nullable().optional(),
  findings: z.array(aiFindingSchema).max(MAX_FINDINGS_PER_CALL),
  nextSteps: z.array(z.string().min(1).max(500)).max(4),
});
/** The merged result of a sectioned analysis: same shape, a higher ceiling. */
export function aiMergedOutputSchema(maxFindings: number) {
  return aiOutputSchema.extend({
    findings: z
      .array(aiFindingSchema)
      .max(Math.max(MAX_FINDINGS_PER_CALL, maxFindings)),
  });
}
// New provider responses must include the document field; old saved responses remain readable.
export const aiProviderOutputSchema = aiOutputSchema.extend({
  document: documentSummarySchema.nullable(),
  requirements: z.array(aiRequirementSchema).max(8),
});
export type AIOutput = z.infer<typeof aiOutputSchema>;
/** A suggestion the validator would not keep, kept for the reviewer to see instead of discarding the whole answer. */
export type RejectedFinding = {
  title: string;
  reason: "unknown-source" | "quote-not-in-source" | "chunk-failed" | "document-limit";
  quote: string;
};
export type AIResult = AIOutput & {
  runId: string;
  model: string;
  generatedAt: string;
  transcription: boolean;
  /** Suggestions dropped by the validator. Present so the interface can say what was not kept. */
  rejected?: RejectedFinding[];
};

// Return only source fields intended for the provider; never send the full store.
export function aiSource(
  source: SourceVersion,
): z.infer<typeof aiSourceSchema> {
  return {
    id: source.id,
    title: source.title,
    version: source.version,
    sourceDate: source.sourceDate,
    passages: source.passages,
  };
}

export function validateAIOutput(
  raw: unknown,
  request: AIRequest,
  transcription: boolean,
  options?: { maxFindings?: number },
): { output: AIOutput; rejected: RejectedFinding[] } {
  const cap = options?.maxFindings ?? MAX_FINDINGS_PER_CALL;
  const schema =
    cap > MAX_FINDINGS_PER_CALL ? aiMergedOutputSchema(cap) : aiOutputSchema;
  const output = schema.parse(raw) as AIOutput;
  if (output.document?.readable === false && output.findings.length)
    throw new Error("Unreadable documents cannot produce findings.");
  const rejected: RejectedFinding[] = [];
  const kept = output.findings.filter((finding) => {
    // A place is kept only when those exact words appear in the quoted passage. Otherwise it is dropped, never guessed.
    const place = (finding.placeInQuote ?? "").trim();
    finding.placeInQuote = place && finding.quote.includes(place) ? place : null;
    const source = request.sources.find((s) => s.id === finding.sourceId);
    if (!source) {
      rejected.push({ title: finding.title, reason: "unknown-source", quote: finding.quote });
      return false;
    }
    if (!transcription) {
      const passage = source.passages.find((p) => p.id === finding.passageId);
      if (!passage || !passage.text.includes(finding.quote)) {
        rejected.push({ title: finding.title, reason: "quote-not-in-source", quote: finding.quote });
        return false;
      }
      finding.locator = passage.locator;
    }
    return true;
  });
  output.findings = kept;
  if (request.mode !== "requirements" && output.requirements?.length)
    throw new Error("Requirements are only returned in requirements mode.");
  if (request.mode === "requirements" && output.findings.length)
    throw new Error("Requirements mode returns requirements, not findings.");
  // Drop any suggestion whose quote or number cannot be checked against the source text.
  if (output.requirements) {
    output.requirements = output.requirements.filter((req) => {
      const source = request.sources.find((s) => s.id === req.sourceId);
      const passage = source?.passages.find((p) => p.id === req.passageId);
      if (!source || !passage || !passage.text.includes(req.quote)) return false;
      if (!req.quote.replace(/,/g, "").includes(String(req.threshold))) return false;
      req.locator = passage.locator;
      return true;
    });
  }
  return { output, rejected };
}
