import {
  buildFinalReportClaimAdjudicationInput,
  buildFinalReportClaimAdjudicationPrompt
} from "./final-report-claim-adjudication-input.js";
import { assertsNumericCorrection } from "./final-report-claim-evaluator.js";

const VERDICTS = new Set(["uphold", "dismiss", "needs_review"]);
const durationSince = (startedAt) => Math.max(0, Date.now() - startedAt);
export const assertsPairedNumericCorrection = (reason) => {
  const withoutPaperIds = String(reason).replace(/\b\d{4}\.\d{4,5}(?:v\d+)?\b/giu, "");
  const clauses = withoutPaperIds.split(/(?:[，,。；\n]|但是|但|而|却)/u);
  const report = /(?:报告|稿件|正文|最终稿)\s*(?:写|称|记载|标注|给出|记为)\s*(.*)/u;
  const source = /(?:原文|来源|论文)\s*(?:写|称|记载|标注|给出|记为)\s*(.*)/u;
  const oneNumber = (clause, pattern) => {
    const values = clause.match(pattern)?.[1]?.match(/\d+(?:\.\d+)?/gu) || [];
    return values.length === 1 ? values[0] : null;
  };
  for (let index = 0; index < clauses.length - 1; index += 1) {
    const left = oneNumber(clauses[index], report);
    const right = oneNumber(clauses[index + 1], source);
    if (left !== null && right !== null && left !== right) return true;
    const inverseLeft = oneNumber(clauses[index], source);
    const inverseRight = oneNumber(clauses[index + 1], report);
    if (inverseLeft !== null && inverseRight !== null && inverseLeft !== inverseRight) return true;
  }
  return false;
};

const validateFinalReportClaimAdjudicationResponse = (raw, candidate) => {
  let parsed;
  try {
    parsed = raw && typeof raw === "object" && !Array.isArray(raw)
      ? raw
      : JSON.parse(String(raw || "").trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, ""));
  } catch {
    return { valid: false, reason: "复核响应不是完整的 JSON 对象。" };
  }
  if (!parsed || Array.isArray(parsed) || parsed.candidateId !== candidate.candidateId
    || !VERDICTS.has(parsed.verdict)) {
    return { valid: false, reason: "候选编号或复核判断类型不符合要求。" };
  }
  const reason = String(parsed.reason || "").trim();
  if (!/[\u3400-\u9fff]/u.test(reason)) {
    return { valid: false, reason: "复核缺少中文原因。" };
  }
  if (assertsNumericCorrection(reason) || assertsPairedNumericCorrection(reason)) {
    return { valid: false, reason: "独立数字或指标纠错不在本次复核范围。" };
  }
  if (!Array.isArray(parsed.sourceIds) || !parsed.sourceIds.length
    || parsed.sourceIds.some((id) => typeof id !== "string")
    || new Set(parsed.sourceIds).size !== parsed.sourceIds.length) {
    return { valid: false, reason: "复核缺少有效且不重复的原文编号。" };
  }
  const used = parsed.sourceIds.map((id) => candidate.sourcesById.get(id));
  if (used.some((source) => !source)) {
    return { valid: false, reason: "复核引用了未提供的原文编号。" };
  }
  if (parsed.verdict === "uphold" && candidate.finding.issueType === "unsupported_trend"
    && candidate.finding.paperIds.some((paperId) => !used.some((source) => source.paperId === paperId))) {
    return { valid: false, reason: "趋势判断缺少所涉论文各自的原文来源。" };
  }
  return { valid: true, value: {
    candidateId: candidate.candidateId, verdict: parsed.verdict,
    reason, sourceIds: parsed.sourceIds
  } };
};

export const adjudicateFinalReportClaimFindings = async ({
  input, units, evidenceIndex, candidateFindings = [], callModel, signal
} = {}) => {
  const startedAt = Date.now();
  const findings = [];
  const reviewFindings = [];
  const dismissedFindings = [];
  const unadjudicatedFindings = [];
  const adjudications = [];
  const calls = [];
  const base = () => ({
    scope: "claim_pilot", candidateFindings, findings, reviewFindings,
    dismissedFindings, unadjudicatedFindings, adjudications, calls,
    durationMs: durationSince(startedAt)
  });
  if (!Array.isArray(candidateFindings) || !Array.isArray(units)
    || (candidateFindings.length && typeof callModel !== "function")) {
    return { ...base(), status: "incomplete", reason: "invalid_input" };
  }

  for (const [ordinal, finding] of candidateFindings.entries()) {
    const candidate = buildFinalReportClaimAdjudicationInput({
      finding, unit: units.find((unit) => unit.unitId === finding.unitId),
      input, evidenceIndex, ordinal
    });
    if (ordinal >= 20 || candidate.status !== "ready") {
      unadjudicatedFindings.push({
        ...finding, candidateId: candidate.candidateId,
        reason: ordinal >= 20 ? "candidate_limit_exceeded" : candidate.reason
      });
      continue;
    }
    let accepted;
    let repairReason = "";
    for (const attemptType of ["initial", "response_repair"]) {
      if (signal?.aborted) {
        const error = new Error("成稿候选复核已取消。");
        error.name = "AbortError";
        throw error;
      }
      const request = buildFinalReportClaimAdjudicationPrompt({ candidate, repairReason });
      if (request.status !== "ready") {
        repairReason = request.reason;
        break;
      }
      const callStartedAt = Date.now();
      let raw;
      try {
        raw = await callModel(request.prompt, {
          role: "final_report_claim_adjudication", attemptType, signal
        });
      } catch (error) {
        if (error?.name === "AbortError") throw error;
        repairReason = "ModelCallError";
        calls.push({ candidateId: candidate.candidateId, attemptType,
          durationMs: durationSince(callStartedAt), errorName: "ModelCallError" });
        break;
      }
      const checked = validateFinalReportClaimAdjudicationResponse(raw, candidate);
      calls.push({ candidateId: candidate.candidateId, attemptType,
        durationMs: durationSince(callStartedAt),
        ...(checked.valid ? {} : { validationReason: checked.reason }) });
      if (checked.valid) {
        accepted = checked.value;
        break;
      }
      repairReason = checked.reason;
    }
    if (!accepted) {
      unadjudicatedFindings.push({ ...finding, candidateId: candidate.candidateId, reason: repairReason });
      continue;
    }
    adjudications.push(accepted);
    const retained = { ...finding, candidateId: candidate.candidateId, adjudication: accepted };
    if (accepted.verdict === "uphold") findings.push(retained);
    else if (accepted.verdict === "dismiss") dismissedFindings.push(retained);
    else reviewFindings.push({ ...retained, level: "needs_review" });
  }
  return { ...base(), status: unadjudicatedFindings.length ? "incomplete" : "completed" };
};
