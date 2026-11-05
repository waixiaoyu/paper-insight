import { buildFinalReportClaimPrompt, evaluateFinalReportClaimUnits } from "./final-report-claim-evaluator.js";
import { redactTraceValue } from "./trace-store.js";

const durationSince = (startedAt) => Math.max(0, Date.now() - startedAt);

export const evaluateInventoriedFinalReportClaimUnit = async ({
  unit, inventory, input, evidenceIndex, callModel, signal
} = {}) => {
  const startedAt = Date.now();
  const candidateFindings = [];
  const claimResults = [];
  const calls = [];
  const unitResult = (status) => ({
    unitId: unit?.unitId, status, section: unit?.section,
    lineStart: unit?.lineStart, lineEnd: unit?.lineEnd, text: unit?.text,
    verdict: inventory?.claims?.length ? "claim_results" : "no_target_issue",
    findings: candidateFindings
  });
  const result = (status) => ({ status, unitResult: unitResult(status), candidateFindings,
    claimResults, calls, durationMs: durationSince(startedAt) });
  if (!unit?.unitId || inventory?.status !== "completed" || inventory.unitId !== unit.unitId
    || !Array.isArray(inventory.claims) || !Array.isArray(inventory.spanResults)
    || input?.status !== "ready" || evidenceIndex?.status !== "ready"
    || typeof callModel !== "function") return result("incomplete");

  const spans = new Map(inventory.spanResults.map((span) => [span.spanId, span]));
  const selected = new Set(input.paperIds);
  for (const [ordinal, claim] of inventory.claims.entries()) {
    const span = spans.get(claim.spanId);
    const ids = claim.paperIds;
    if (!span || !span.text.includes(claim.quote) || !Array.isArray(ids)
      || ids.length < 2 || new Set(ids).size !== ids.length
      || ids.some((id) => !selected.has(id))) {
      claimResults.push({ spanId: claim.spanId, status: "incomplete", reason: "invalid_claim_mapping" });
      continue;
    }
    const scopedIds = new Set(ids);
    const scopedInput = {
      ...input,
      paperIds: input.paperIds.filter((id) => scopedIds.has(id)),
      papers: input.papers.filter((paper) => scopedIds.has(paper.paperId)),
      artifactIdentities: input.artifactIdentities?.filter((_, index) => scopedIds.has(input.paperIds[index]))
    };
    const scopedEvidence = {
      ...evidenceIndex,
      items: evidenceIndex.items.filter((item) => scopedIds.has(item.paperId)),
      byId: new Map([...evidenceIndex.byId].filter(([, item]) => scopedIds.has(item.paperId))),
      artifactIdentitiesByPaperId: new Map([...evidenceIndex.artifactIdentitiesByPaperId]
        .filter(([paperId]) => scopedIds.has(paperId)))
    };
    if (scopedInput.papers.length !== scopedInput.paperIds.length
      || scopedInput.paperIds.length !== ids.length) {
      claimResults.push({ spanId: claim.spanId, status: "incomplete", reason: "missing_paper_draft" });
      continue;
    }
    const claimUnit = { unitId: `${span.spanId}:${ordinal}`, section: unit.section,
      lineStart: span.lineNumber, lineEnd: span.lineNumber, text: span.text,
      contextText: unit.text, targetQuote: claim.quote };
    const initialPrompt = buildFinalReportClaimPrompt({
      unit: claimUnit, input: scopedInput, evidenceIndex: scopedEvidence
    });
    if (initialPrompt.length > 30_000 || redactTraceValue(initialPrompt) !== initialPrompt) {
      claimResults.push({ spanId: claim.spanId, status: "incomplete",
        reason: initialPrompt.length > 30_000 ? "input_budget_exceeded" : "sensitive_input" });
      continue;
    }
    let evaluated;
    try {
      evaluated = await evaluateFinalReportClaimUnits({ input: scopedInput,
        units: [claimUnit], evidenceIndex: scopedEvidence,
        callModel: async (prompt, options) => {
          if (prompt.length > 30_000 || redactTraceValue(prompt) !== prompt) {
            const error = new Error("Experimental claim prompt was refused.");
            error.name = "PromptGuardError";
            throw error;
          }
          return callModel(prompt, options);
        }, signal });
    } catch (error) {
      if (error?.name === "AbortError") {
        error.completedCalls = [...calls, ...(error.completedCalls || [])];
      }
      throw error;
    }
    calls.push(...evaluated.calls.map((call) => ({ spanId: claim.spanId, ...call })));
    claimResults.push({ spanId: claim.spanId, status: evaluated.status,
      unitResult: evaluated.units[0], reason: evaluated.failedUnits[0]?.reason });
    candidateFindings.push(...evaluated.findings.map((finding) => ({
      ...finding, unitId: unit.unitId, spanId: claim.spanId
    })));
  }
  return result(claimResults.some((entry) => entry.status !== "completed") ? "incomplete" : "completed");
};
