// Reproduces the survey-CSV failure: a document long enough to be analysed in
// sections can legitimately return more findings than one provider call allows.
// mergeAnalyses keeps up to MAX_FINDINGS_PER_DOCUMENT, but the saved result was
// re-validated against the per-call schema (max 8), which throws and is reported
// to the officer as "The source or your role changed during analysis."
const assert = require('node:assert/strict');
const { chunkPassages, mergeAnalyses, MAX_FINDINGS_PER_DOCUMENT } = require('../src/lib/analysis-sections.ts');
const { aiSource, validateAIOutput } = require('../src/lib/ai-contract.ts');

const line = (i) =>
  `R${String(i).padStart(2, '0')} respondent ${i} reported that the irrigation kits cut water-carrying time from three hours to under one hour, and that the cooperative signed its first written supply contract for thirty tonnes of millet at a fixed price.`;
const rows = Array.from({ length: 220 }, (_, i) => line(i + 1));
const source = {
  id: 'upload-survey',
  title: 'CSO survey',
  version: 1,
  sourceDate: '2026-12-11',
  passages: [{ id: 'p1', locator: 'Survey responses', text: rows.join('\n') }],
};

const chunks = chunkPassages(source.passages);
assert.ok(chunks.length > 1, `expected a sectioned document, got ${chunks.length} section(s)`);

const results = chunks.map((chunk, s) => ({
  document: s === 0 ? { readable: true, type: 'survey', summary: 'Survey of CSOs.', suggestedConnection: null } : null,
  findings: Array.from({ length: 8 }, (_, f) => ({
    title: `Finding ${s + 1}.${f + 1}`,
    kind: 'Result',
    statement: 'Water-carrying time fell and a first supply contract was signed.',
    limitation: 'Self-reported by the respondent.',
    sourceId: source.id,
    passageId: chunk[0].id,
    quote: chunk[0].text.slice(f * 180, f * 180 + 140),
    locator: chunk[0].locator,
  })),
  nextSteps: ['Check the contract against the buyer file.'],
  requirements: [],
  runId: `run-${s + 1}`,
  model: 'gemini-3.6-flash',
  generatedAt: new Date().toISOString(),
  transcription: false,
}));

const merged = mergeAnalyses(results);
// Same passage-id fix-up analyzeSource applies before saving.
const known = new Set(source.passages.map((p) => p.id));
for (const finding of merged.findings) {
  const original = finding.passageId.replace(/-c\d+$/, '');
  if (!known.has(finding.passageId) && known.has(original)) finding.passageId = original;
}

assert.ok(
  merged.findings.length > 8,
  `expected more than 8 merged findings to exercise the cap, got ${merged.findings.length}`,
);

const request = { mode: 'analyze', question: 'Analyze', sources: [aiSource(source)] };
console.log(`sections=${chunks.length} merged=${merged.findings.length} cap=${MAX_FINDINGS_PER_DOCUMENT}`);

// The provider-facing path keeps its one-call ceiling.
assert.throws(
  () => validateAIOutput(merged, request, false),
  /findings/,
  'one provider call still may not return more than the per-call limit',
);

// The saved path allows a sectioned document to keep up to the per-document cap.
const kept = validateAIOutput(merged, request, false, { maxFindings: MAX_FINDINGS_PER_DOCUMENT }).output.findings;
console.log(`kept=${kept.length}`);
assert.ok(kept.length > 8, 'a sectioned document must be able to keep more than one call worth of findings');
assert.ok(kept.length <= MAX_FINDINGS_PER_DOCUMENT, 'kept findings must respect the per-document cap');
console.log('OK: sectioned analysis saves up to the per-document cap');
