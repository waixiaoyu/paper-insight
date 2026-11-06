import { paperIdentityIssue } from "./final-report-claim-adjudication-input.js";
import { evaluateBatchedFinalReportClaimUnit } from "./final-report-claim-batch.js";
import { buildFinalReportClaimEvidence } from "./final-report-claim-evidence.js";
import { inventoryFinalReportClaimUnit } from "./final-report-claim-inventory.js";
import { splitFinalReportClaimSpans } from "./final-report-claim-spans.js";
import { extractFinalReportClaimUnits } from "./final-report-claim-units.js";
import { finalReportMarkdownSha256 } from "./final-report-advice-source.js";
import { buildFinalReportEvaluationInput } from "./final-report-evaluation-input.js";
import { redactTraceValue } from "./trace-store.js";

export const FINAL_REPORT_ADVICE_VERSION = "1";
const ARTIFACT_NAME = "post-publication-advice";
const MAX_MODEL_CALLS = 30;

const adviceBase = (job, markdownSha256 = "") => ({
  jobId: String(job?.jobId || ""),
  traceId: String(job?.traceId || ""),
  markdownSha256,
  evaluatorVersion: FINAL_REPORT_ADVICE_VERSION
});

const findingForDisplay = (finding) => {
  const sources = new Map();
  for (const evidence of finding.evidence || []) {
    for (const source of evidence.sources || []) {
      if (!sources.has(source.sourceId)) sources.set(source.sourceId, {
        paperId: evidence.paperId,
        evidenceId: evidence.evidenceId,
        sourceId: source.sourceId,
        section: String(source.section || ""),
        excerpt: String(source.excerpt || "").slice(0, 600)
      });
    }
  }
  return {
    unitId: finding.unitId,
    lineNumber: finding.lineNumber,
    issueType: finding.issueType,
    level: finding.level,
    quote: finding.quote,
    paperIds: finding.paperIds,
    reason: finding.reason,
    suggestedEdit: finding.suggestedEdit,
    sources: [...sources.values()]
  };
};

const incomplete = (base, reason, patch = {}) => ({
  ...base,
  status: "incomplete",
  reason,
  startedAt: patch.startedAt || new Date().toISOString(),
  completedAt: new Date().toISOString(),
  callsUsed: patch.callsUsed || 0,
  checkedUnits: patch.checkedUnits || 0,
  uncheckedUnits: patch.uncheckedUnits || 0,
  findings: patch.findings || []
});

export const runFinalReportAdvice = async ({ job, traceStore, callModel,
  maxCalls = MAX_MODEL_CALLS } = {}) => {
  if (!job?.jobId || !job?.traceId || !traceStore
    || !Number.isInteger(maxCalls) || maxCalls < 1 || maxCalls > MAX_MODEL_CALLS) {
    throw new TypeError("Invalid final report advice settings.");
  }
  const markdown = await traceStore.readResult(job.traceId);
  const base = adviceBase(job, finalReportMarkdownSha256(markdown));
  const startedAt = new Date().toISOString();
  const persist = async (record) => {
    const safe = redactTraceValue(record);
    await traceStore.writeJson(job.traceId, ARTIFACT_NAME, safe);
    return safe;
  };
  const fail = (reason, patch) => persist(incomplete(base, reason, { startedAt, ...patch }));

  if (job.state !== "publish") return fail("not_published");
  if (!markdown.trim()) return fail("missing_result");
  const source = await traceStore.readJson(job.traceId, "final-advice-source");
  if (!source) return fail("missing_source");
  if (source.markdownSha256 !== base.markdownSha256) return fail("version_mismatch");
  const evidenceArtifact = await traceStore.readJson(job.traceId, "evidence-artifacts");
  if (!evidenceArtifact) return fail("missing_evidence");
  const input = buildFinalReportEvaluationInput({ markdown,
    selectedItems: source.selectedItems, paperDrafts: source.paperDrafts });
  const extracted = extractFinalReportClaimUnits(markdown);
  const evidenceIndex = buildFinalReportClaimEvidence({ input,
    paperDrafts: source.paperDrafts, evidenceEntries: evidenceArtifact.succeeded });
  if (input.status !== "ready" || extracted.status !== "ready" || evidenceIndex.status !== "ready") {
    return fail(input.reason || extracted.reason || evidenceIndex.reason || "invalid_source");
  }
  for (const paperId of input.paperIds) {
    const identityIssue = paperIdentityIssue(paperId, input, evidenceIndex);
    if (identityIssue) return fail(identityIssue, { uncheckedUnits: extracted.units.length });
  }
  if (!evidenceIndex.items.length || evidenceIndex.items.some((item) =>
    item.sourceIssues.length || !item.sources.length)) {
    return fail("missing_source", { uncheckedUnits: extracted.units.length });
  }
  if (typeof callModel !== "function") return fail("model_unavailable",
    { uncheckedUnits: extracted.units.length });

  let callsUsed = 0;
  let checkedUnits = 0;
  let reason = "";
  const findings = [];
  const totalUnits = extracted.units.length;
  const persistProgress = () => persist({ ...base, status: "running", reason: "",
    startedAt, completedAt: "", callsUsed, checkedUnits,
    uncheckedUnits: totalUnits - checkedUnits, findings });
  await persistProgress();
  const budgetedCall = async (prompt, options) => {
    if (callsUsed >= maxCalls) {
      const error = new Error("Final report advice model-call budget exhausted.");
      error.name = "AbortError";
      error.code = "CALL_BUDGET_EXCEEDED";
      throw error;
    }
    callsUsed += 1;
    return callModel(prompt, options);
  };

  for (const unit of extracted.units) {
    if (callsUsed >= maxCalls) {
      reason ||= "call_budget_exceeded";
      break;
    }
    const split = splitFinalReportClaimSpans({ unit, markdown });
    if (split.status !== "ready") {
      reason ||= split.reason;
      await persistProgress();
      continue;
    }
    try {
      const inventory = await inventoryFinalReportClaimUnit({ unit, spans: split.spans,
        input, callModel: budgetedCall });
      if (inventory.status !== "completed") {
        reason ||= inventory.reason === "ModelCallError" ? "model_call_failed" :
          "inventory_incomplete";
        continue;
      }
      const evaluated = await evaluateBatchedFinalReportClaimUnit({ unit, inventory,
        input, evidenceIndex, callModel: budgetedCall });
      findings.push(...evaluated.candidateFindings.map(findingForDisplay));
      if (evaluated.status === "completed") checkedUnits += 1;
      else reason ||= callsUsed >= maxCalls ? "call_budget_exceeded" :
        evaluated.reason || "evaluation_incomplete";
    } catch (error) {
      reason ||= error?.code === "CALL_BUDGET_EXCEEDED" ? "call_budget_exceeded" :
        "model_call_failed";
    } finally {
      await persistProgress();
    }
  }
  return persist({ ...base, status: reason || checkedUnits !== totalUnits
    ? "incomplete" : "completed", reason,
  startedAt, completedAt: new Date().toISOString(), callsUsed, checkedUnits,
  uncheckedUnits: totalUnits - checkedUnits, findings });
};

export const readFinalReportAdvice = async ({ job, traceStore, isActive = () => false } = {}) => {
  if (!job?.jobId || !job?.traceId || !traceStore) {
    throw new TypeError("A weekly report Job and Trace store are required.");
  }
  const base = adviceBase(job);
  if (job.state !== "publish") return { ...base, status: "not_started",
    reason: "not_published", findings: [] };
  const markdown = await traceStore.readResult(job.traceId);
  const hash = finalReportMarkdownSha256(markdown);
  const record = await traceStore.readJson(job.traceId, ARTIFACT_NAME);
  if (!record) return { ...base, markdownSha256: hash,
    status: isActive(job.traceId) ? "running" : "not_started",
    reason: isActive(job.traceId) ? "" : "not_evaluated", findings: [] };
  if (!markdown || record.jobId !== job.jobId || record.traceId !== job.traceId
    || record.markdownSha256 !== hash || record.evaluatorVersion !== FINAL_REPORT_ADVICE_VERSION) {
    return incomplete({ ...base, markdownSha256: hash }, "version_mismatch");
  }
  if (record.status === "running" && !isActive(job.traceId)) {
    return { ...record, status: "incomplete", reason: "service_restarted",
      completedAt: new Date().toISOString() };
  }
  return record;
};
