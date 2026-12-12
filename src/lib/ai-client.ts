"use client";

import { useEffect, useState } from "react";
import { aiSource, type AIRequest, type AIResult } from "./ai-contract";
import {
  chunkPassages,
  mergeAnalyses,
  MAX_FINDINGS_PER_DOCUMENT,
} from "./analysis-sections";
import { analysisSaveMessage, analysisSaveProblem } from "./analysis-save";
import { getCapturedFile } from "./browser-file-store";
import { useMemoryStore } from "@/stores/program-memory-store";
import { useDemoStore } from "@/stores/demo-store";
import type { SourceVersion } from "./program-memory";
import type { ConnectRequest, ConnectResult } from "./ai-connect-contract";

/** A timed-out request may still have reached the AI service, so say so and do not suggest an instant retry. */
function timeoutError(e: unknown): never {
  if (e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError"))
    throw Object.assign(
      new Error("No answer after about 2.5 minutes. The request may still have reached the AI service and may have used some free quota. Your file is saved. Wait a few minutes, then try again once."),
      { code: "timeout" as const },
    );
  throw e;
}

export function aiProviderName(provider?: string) {
  if (provider === "gemini") return "Google Gemini";
  if (provider === "openai") return "OpenAI";
  return "the AI provider";
}

export function useAIStatus() {
  const [status, setStatus] = useState({
    ready: false,
    model: "",
    provider: "",
    message: "Checking AI connection…",
  });
  useEffect(() => {
    if (process.env.NEXT_PUBLIC_WEBSITE_HOME === "/") {
      setStatus({
        ready: false,
        model: "",
        provider: "",
        message: "Live AI requires the server app; this is the static demo.",
      });
      return;
    }
    const controller = new AbortController();
    fetch("/api/ai", { signal: controller.signal, cache: "no-store" })
      .then(async (response) => {
        const data = await response.json();
        if (!response.ok) throw new Error(data.error || "AI unavailable");
        setStatus(data.ready ? data : { ...data, provider: "" });
      })
      .catch((error) => {
        if (!controller.signal.aborted)
          setStatus({
            ready: false,
            model: "",
            provider: "",
            message: error instanceof Error ? error.message : "AI unavailable",
          });
      });
    return () => controller.abort();
  }, []);
  return status;
}

export async function requestAI(
  request: AIRequest,
  file?: File,
): Promise<AIResult> {
  let body: BodyInit = JSON.stringify(request);
  if (file) {
    const form = new FormData();
    form.set("request", body);
    form.set("file", file);
    body = form;
  }
  const response = await fetch("/api/ai", {
    method: "POST",
    body,
    headers: file ? undefined : { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(160_000),
  }).catch(timeoutError);
  const data = await response.json();
  if (!response.ok)
    throw Object.assign(
      new Error(data.error || "AI request failed. Please retry."),
      { code: typeof data.code === "string" ? data.code : "provider" },
    );
  return data as AIResult;
}

export async function analyzeSource(source: SourceVersion) {
  let file: File | undefined;
  if (!source.passages.length) {
    const blob = await getCapturedFile(source.id);
    if (!blob)
      throw new Error(
        "Original file unavailable in this browser. Upload it again to analyze.",
      );
    file = new File([blob], source.originalFileName || source.title, {
      type: source.mimeType,
    });
  }
  const question =
    ["program-design","protocol","irb","sop","questionnaire"].includes(source.category??"")
      ? "Read this program design or protocol. Summarize its objectives, planned outcomes and evidence requirements. Cite the source for each finding. In nextSteps propose the key deliverables and specific documents to collect for tracking, mentioning deadlines only when explicitly stated. Treat plans as plans, not achieved outcomes. Do not invent dates, commitments or requirements; identify missing information for human review."
      : "Extract the significant outcome evidence, financial context, risks, qualitative insights and missing information from this document.";
  // A document with no extracted passages is read as a file; anything else is split so one call always fits.
  const sections = file ? [] : chunkPassages(source.passages);
  let result: AIResult;
  if (file || sections.length <= 1) {
    result = await requestAI(
      { mode: "analyze", sources: [aiSource(source)], question },
      file,
    );
  } else {
    const parts: AIResult[] = [];
    const failures: NonNullable<AIResult["rejected"]> = [];
    let firstError: unknown;
    for (let i = 0; i < sections.length; i += 1) {
      try {
        parts.push(
          await requestAI({
            mode: "analyze",
            sources: [{ ...aiSource(source), passages: sections[i] }],
            question,
          }),
        );
      } catch (error) {
        firstError = firstError ?? error;
        failures.push({
          title: `Section ${i + 1} of ${sections.length} was not analysed`,
          reason: "chunk-failed",
          quote: "",
        });
      }
    }
    if (!parts.length) throw firstError;
    result = mergeAnalyses(parts);
    result.rejected = [...(result.rejected ?? []), ...failures];
  }
  // Chunk passage ids carry a -cN suffix; the stored source only knows the original passage id.
  const known = new Set(source.passages.map((p) => p.id));
  for (const finding of result.findings) {
    const original = finding.passageId.replace(/-c\d+$/, "");
    if (!known.has(finding.passageId) && known.has(original)) finding.passageId = original;
  }
  // Say what actually stopped the save. The role is checked here, so it is never guessed.
  const store = useMemoryStore.getState();
  const problem = analysisSaveProblem({
    role: useDemoStore.getState().role,
    storedSource: store.sources.find((item) => item.id === source.id),
    snapshot: source,
    result,
    eventIds: store.events.map((event) => event.id),
    maxFindings: MAX_FINDINGS_PER_DOCUMENT,
  });
  if (problem || !store.addAIAnalysis(source, result))
    throw new Error(analysisSaveMessage(problem ?? "unknown"));
  return result;
}

/** Ask the AI for explicit numeric agreement requirements. Suggestions only; a reviewer must confirm each one. */
export async function suggestRequirements(source: SourceVersion) {
  if (!source.passages.some((p) => p.text.trim()))
    throw new Error("This document has no readable text in the browser yet. Analyze it first, then suggest requirements.");
  return requestAI({
    mode: "requirements",
    sources: [aiSource(source)],
    question:
      "List the explicit, measurable requirements or conditions in this agreement as requirements, each with an exact quotation. Do not list anything without a stated number.",
  });
}

/** One AI call over approved findings. Returns proposals only; nothing is saved until a reviewer accepts. */
export async function requestConnections(request: ConnectRequest): Promise<ConnectResult> {
  const response = await fetch("/api/ai", {
    method: "POST",
    body: JSON.stringify(request),
    headers: { "Content-Type": "application/json" },
    signal: AbortSignal.timeout(160_000),
  }).catch(timeoutError);
  const data = await response.json();
  if (!response.ok) throw new Error(data.error || "AI request failed. Please retry.");
  return data as ConnectResult;
}
