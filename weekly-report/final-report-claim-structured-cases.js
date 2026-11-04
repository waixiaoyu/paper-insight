import { buildFinalReportClaimAdjudicationInput } from "./final-report-claim-adjudication-input.js";

const ISSUE_TYPES = new Set(["mechanism_misgrouping", "unsupported_trend"]);
const LEVELS = new Set(["confirmed_mismatch", "insufficient_support", "needs_review"]);
const incomplete = (caseId, reason) => ({ status: "incomplete", caseId, reason });

export const buildFrozenFinalReportClaimCandidate = ({
  selector, units, input, evidenceIndex
} = {}) => {
  const caseId = String(selector?.caseId || "");
  const quote = String(selector?.quote || "");
  const paperIds = selector?.paperIds;
  const evidenceIds = selector?.evidenceIds;
  if (!caseId || !quote || input?.status !== "ready" || evidenceIndex?.status !== "ready"
    || !Array.isArray(units) || !ISSUE_TYPES.has(selector.issueType)
    || !LEVELS.has(selector.level) || !Array.isArray(paperIds) || !paperIds.length
    || !Array.isArray(evidenceIds) || !evidenceIds.length
    || new Set(paperIds).size !== paperIds.length
    || new Set(evidenceIds).size !== evidenceIds.length
    || paperIds.some((paperId) => !input.paperIds.includes(paperId))) {
    return incomplete(caseId, "invalid_frozen_selector");
  }
  const matches = units.filter((unit) => ["lead", "observation", "trend"].includes(unit.section)
    && unit.text.includes(quote));
  if (matches.length !== 1) return incomplete(caseId, "target_unit_ambiguous");
  const unit = matches[0];
  const markdownLines = input.markdown.split(/\r?\n/u);
  const originalLines = markdownLines.slice(unit.lineStart - 1, unit.lineEnd);
  if (originalLines.filter((line) => line.trim()).join("\n") !== unit.text
    || originalLines.filter((line) => line.includes(quote)).length !== 1
    || unit.text.indexOf(quote) !== unit.text.lastIndexOf(quote)) {
    return incomplete(caseId, "quote_source_mismatch");
  }
  const evidence = [];
  for (const evidenceId of evidenceIds) {
    const item = evidenceIndex.byId?.get(evidenceId);
    if (!item || !paperIds.includes(item.paperId) || item.sourceIssues?.length
      || !item.sources?.length || item.sources.some((source) => !source.sourceId || !source.excerpt)) {
      return incomplete(caseId, "frozen_source_unavailable");
    }
    evidence.push({ evidenceId, paperId: item.paperId, fieldPath: item.fieldPath,
      excerpt: item.text, sources: item.sources.map(({ sourceId, section, excerpt }) => ({
        sourceId, section, excerpt
      })) });
  }
  const finding = { unitId: unit.unitId, category: "cross_paper",
    issueType: selector.issueType, level: selector.level, quote,
    lineNumber: unit.lineStart + originalLines.findIndex((line) => line.includes(quote)),
    paperIds, evidence,
    reason: "核对这处跨论文断言与所引局部原文是否一致。",
    suggestedEdit: "根据逐篇原文确定是否需要局部修改。" };
  const candidate = buildFinalReportClaimAdjudicationInput({
    finding, unit, input, evidenceIndex, ordinal: 0
  });
  if (candidate.status !== "ready") return incomplete(caseId, candidate.reason);
  return { status: "ready", caseId, expected: selector.expected,
    unit, finding, candidate };
};
