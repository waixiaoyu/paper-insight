import assert from "node:assert/strict";
import test from "node:test";
import { buildFinalReportClaimEvidence } from "../weekly-report/final-report-claim-evidence.js";
import { extractFinalReportClaimUnits } from "../weekly-report/final-report-claim-units.js";
import {
  buildFinalReportClaimPrompt,
  evaluateFinalReportClaimUnits,
  validateFinalReportClaimResponse
} from "../weekly-report/final-report-claim-evaluator.js";

const markdown = [
  "# 周报",
  "## 报告导读",
  "本期两项研究关注安全评估与防护。",
  "## 本周研究观察",
  "- **观察 1｜安全机制**",
  "  - 发现：两项研究均在执行前设置安全门。",
  "  - 适用边界：仅在受控任务验证。",
  "## 本周趋势判断",
  "- **趋势 1｜安全治理**",
  "  - 变化：安全研究已全面成熟。"
].join("\n");
const input = {
  status: "ready",
  markdown,
  paperIds: ["2610.34965", "2605.02697"],
  papers: [
    { paperId: "2610.34965", title: "The Target Agent Is Its Own Best Critic" },
    { paperId: "2605.02697", title: "Executor-Side Progressive Risk-Gated Actuation" }
  ]
};
const units = extractFinalReportClaimUnits(markdown).units;
const draft = (paperId, method, sourceField) => ({
  paperId,
  paperDraft: {
    paperId,
    researchProblem: { text: "研究智能体安全。", evidenceRefs: [] },
    methodFramework: { text: method, evidenceRefs: [`${sourceField}:0`] }
  }
});
const evidenceIndex = buildFinalReportClaimEvidence({
  input,
  paperDrafts: [
    draft("2610.34965", "失败后由批评者诊断攻击，再提出下一次攻击。", "method"),
    draft("2605.02697", "在执行前复核动作并设置门控。", "method")
  ],
  evidenceEntries: ["2610.34965", "2605.02697"].map((paperId) => ({
    paper: { id: paperId },
    evidenceCard: {
      paperId,
      method: { sources: [{ sourceId: `${paperId}:S1:U000`, section: "Method", excerpt: "method source" }] }
    }
  }))
});

const finding = (overrides = {}) => ({
  issueType: "mechanism_misgrouping",
  level: "confirmed_mismatch",
  quote: "两项研究均在执行前设置安全门。",
  paperIds: ["2610.34965", "2605.02697"],
  evidenceIds: ["2610.34965:methodFramework", "2605.02697:methodFramework"],
  reason: "红队论文在攻击失败后诊断，不是执行前门控。",
  suggestedEdit: "将红队论文与执行前门控工作分开表述。",
  ...overrides
});
const response = (unit, verdict, findings = []) => JSON.stringify({ unitId: unit.unitId, verdict, findings });

test("shared claim validation keeps quote, paper, evidence, language, and number guards", () => {
  const targetedUnit = { ...units[1], targetQuote: "两项研究均在执行前设置安全门。" };
  assert.equal(validateFinalReportClaimResponse(
    response(targetedUnit, "finding", [finding()]), targetedUnit, input, evidenceIndex
  ).valid, true);
  for (const [patch, fieldPath] of [
    [{ quote: "仅在受控任务验证。" }, "findings[0].quote"],
    [{ paperIds: ["2601.00001"] }, "findings[0].paperIds"],
    [{ evidenceIds: ["unknown"] }, "findings[0].evidenceIds"],
    [{ reason: "unsupported" }, "findings[0].reason"],
    [{ suggestedEdit: "将 R²=0.75 改为 0.62。" }, "findings[0].suggestedEdit"]
  ]) {
    const checked = validateFinalReportClaimResponse(
      response(targetedUnit, "finding", [finding(patch)]), targetedUnit, input, evidenceIndex
    );
    assert.equal(checked.valid, false);
    assert.equal(checked.fieldPath, fieldPath);
  }
});

test("claim evaluator preserves valid findings when a later unit fails", async () => {
  const seen = [];
  const result = await evaluateFinalReportClaimUnits({
    input, units, evidenceIndex,
    callModel: async (prompt) => {
      const unitId = JSON.parse(prompt).unit.unitId;
      seen.push(unitId);
      if (unitId === units[0].unitId) return response(units[0], "not_cross_paper");
      if (unitId === units[1].unitId) return response(units[1], "finding", [finding()]);
      throw new Error("model unavailable");
    }
  });
  assert.equal(result.scope, "claim_pilot");
  assert.equal(result.status, "incomplete");
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].lineNumber, 6);
  assert.equal(result.findings[0].evidence[0].sources[0].sourceId, "2610.34965:S1:U000");
  assert.deepEqual(result.failedUnits.map((entry) => entry.unitId), [units[2].unitId]);
  assert.deepEqual(seen, units.map((unit) => unit.unitId));
});

test("experimental claim target is optional and a finding cannot quote another sentence", async () => {
  const ordinary = JSON.parse(buildFinalReportClaimPrompt({ unit: units[1], input, evidenceIndex }));
  assert.equal(Object.hasOwn(ordinary, "parentUnitText"), false);
  assert.equal(Object.hasOwn(ordinary, "targetQuote"), false);
  assert.equal(Object.hasOwn(ordinary, "papers"), false);
  const targetedUnit = { ...units[1], contextText: units[1].text,
    targetQuote: "两项研究均在执行前设置安全门。" };
  const targeted = JSON.parse(buildFinalReportClaimPrompt({ unit: targetedUnit, input, evidenceIndex }));
  assert.equal(targeted.parentUnitText, units[1].text);
  assert.equal(targeted.targetQuote, targetedUnit.targetQuote);
  assert.equal(targeted.papers.length, 2);
  const result = await evaluateFinalReportClaimUnits({ input, units: [targetedUnit], evidenceIndex,
    callModel: async () => response(targetedUnit, "finding", [finding({ quote: "仅在受控任务验证。" })]) });
  assert.equal(result.status, "incomplete");
  assert.equal(result.findings.length, 0);
});

test("experimental response repair stops when the full prompt exceeds its budget", async () => {
  const targetedUnit = { ...units[1], contextText: units[1].text,
    targetQuote: "两项研究均在执行前设置安全门。" };
  const baseEvidence = { ...evidenceIndex,
    items: evidenceIndex.items.map((item, index) => index ? item : { ...item, text: "" }) };
  const baseLength = buildFinalReportClaimPrompt({ unit: targetedUnit, input,
    evidenceIndex: baseEvidence }).length;
  const paddedEvidence = { ...baseEvidence,
    items: baseEvidence.items.map((item, index) => index
      ? item : { ...item, text: "x".repeat(29_990 - baseLength) }) };
  let modelCalls = 0;
  const result = await evaluateFinalReportClaimUnits({ input, units: [targetedUnit],
    evidenceIndex: paddedEvidence,
    callModel: async () => { modelCalls += 1; return "{"; } });
  assert.equal(modelCalls, 1);
  assert.equal(result.status, "incomplete");
  assert.equal(result.failedUnits[0].reason, "input_budget_exceeded");
});

test("claim evaluator retries only the invalid unit with a specific validation reason", async () => {
  const prompts = [];
  const result = await evaluateFinalReportClaimUnits({
    input, units: [units[1]], evidenceIndex,
    callModel: async (prompt) => {
      prompts.push(JSON.parse(prompt));
      return prompts.length === 1
        ? response(units[1], "finding", [finding({ evidenceIds: ["unknown"] })])
        : response(units[1], "finding", [finding()]);
    }
  });
  assert.equal(result.status, "completed");
  assert.equal(result.calls.length, 2);
  assert.match(prompts[1].responseFormatProblem, /证据编号/u);
  assert.equal(result.findings.length, 1);
});

test("claim evaluator identifies malformed response fields without retaining invalid values", async () => {
  const variants = [
    { response: { unitId: "wrong", verdict: "no_target_issue", findings: [] }, field: "unitId" },
    { response: { unitId: units[1].unitId, verdict: "invented", findings: [] }, field: "verdict" },
    { response: { unitId: units[1].unitId, verdict: "finding", findings: "invalid" }, field: "findings" },
    { response: { unitId: units[1].unitId, verdict: "finding",
      findings: [finding({ quote: "not from final report" })] }, field: "findings[0].quote" }
  ];
  for (const entry of variants) {
    const prompts = [];
    const result = await evaluateFinalReportClaimUnits({ input, units: [units[1]], evidenceIndex,
      callModel: async (prompt) => {
        prompts.push(JSON.parse(prompt));
        return prompts.length === 1 ? JSON.stringify(entry.response)
          : response(units[1], "no_target_issue");
      } });
    assert.equal(result.status, "completed");
    assert.equal(result.calls[0].validationField, entry.field);
    assert.ok(prompts[1].responseFormatProblem.includes(entry.field));
    assert.equal(JSON.stringify(result).includes("not from final report"), false);
  }
});

test("a cross-paper finding cannot smuggle an unrelated numeric correction into its explanation", async () => {
  const prompts = [];
  const result = await evaluateFinalReportClaimUnits({
    input, units: [units[1]], evidenceIndex,
    callModel: async (prompt) => {
      prompts.push(JSON.parse(prompt));
      const base = finding();
      return response(units[1], "finding", [prompts.length === 1
        ? { ...base, reason: `${base.reason} 另将报告中的 R²=0.75 改为 0.62，原文数字不符。` }
        : base]);
    }
  });
  assert.equal(result.status, "completed");
  assert.equal(result.calls.length, 2);
  assert.match(prompts[1].responseFormatProblem, /数字|指标/u);
  assert.doesNotMatch(result.findings[0].reason, /R²|0\.75/u);
});

test("claim evaluator never confirms an unknown, foreign, unsupported or unquoted finding", async () => {
  const invalid = [
    finding({ evidenceIds: ["unknown"] }),
    finding({ paperIds: ["2601.00001"] }),
    finding({ quote: "最终稿没有这一句" }),
    finding({ evidenceIds: ["2610.34965:researchProblem", "2605.02697:methodFramework"] })
  ];
  for (const item of invalid) {
    let attempts = 0;
    const result = await evaluateFinalReportClaimUnits({
      input, units: [units[1]], evidenceIndex,
      callModel: async () => { attempts += 1; return response(units[1], "finding", [item]); }
    });
    assert.equal(result.status, "incomplete");
    assert.equal(result.findings.length, 0);
    assert.equal(attempts, 2);
  }
});

test("claim evaluator labels clean results as pilot coverage, not report approval", async () => {
  const result = await evaluateFinalReportClaimUnits({
    input, units: [units[0]], evidenceIndex,
    callModel: async () => response(units[0], "no_target_issue")
  });
  assert.equal(result.status, "completed");
  assert.equal(result.scope, "claim_pilot");
  assert.equal(result.findings.length, 0);
  assert.equal(result.units[0].text, units[0].text);
  assert.equal(result.units[0].lineStart, units[0].lineStart);
  assert.equal(Object.hasOwn(result, "passed"), false);
});

test("model errors cannot place credentials in diagnostic results", async () => {
  const result = await evaluateFinalReportClaimUnits({
    input, units: [units[0]], evidenceIndex,
    callModel: async () => {
      const error = new Error("Authorization: Bearer example-token");
      error.name = "Bearer example-token";
      throw error;
    }
  });
  assert.equal(result.status, "incomplete");
  assert.doesNotMatch(JSON.stringify(result), /example-token|Authorization|Bearer/u);
});

test("a one-paper result discrepancy cannot be reported as a cross-paper trend", async () => {
  let attempts = 0;
  const result = await evaluateFinalReportClaimUnits({
    input, units: [units[2]], evidenceIndex,
    callModel: async () => {
      attempts += 1;
      return response(units[2], "finding", [finding({
        issueType: "unsupported_trend", level: "insufficient_support",
        quote: "安全研究已全面成熟。",
        paperIds: ["2610.34965"], evidenceIds: ["2610.34965:methodFramework"]
      })]);
    }
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.findings.length, 0);
  assert.equal(attempts, 2);
});

test("claim prompt contains only pilot issue types and draft evidence identifiers", () => {
  const prompt = JSON.parse(buildFinalReportClaimPrompt({ unit: units[1], input, evidenceIndex }));
  assert.deepEqual(prompt.issueTypes, ["mechanism_misgrouping", "unsupported_trend"]);
  assert.ok(prompt.evidence.some((entry) => entry.evidenceId === "2610.34965:methodFramework"));
  assert.ok(prompt.evidence.every((entry) => !Object.hasOwn(entry, "sources")));
  assert.deepEqual(prompt.selectedPapers[0], {
    paperId: "2610.34965", title: "The Target Agent Is Its Own Best Critic"
  });
  assert.equal(Object.hasOwn(prompt, "finalMarkdown"), false);
  assert.match(prompt.rules.join(" "), /小标题本身/u);
  assert.match(prompt.rules.join(" "), /逐篇稿件.*未写.*不代表.*原文/u);
  assert.match(prompt.rules.join(" "), /不同研究对象.*不等于.*同一机制|主题归组.*不是.*机制错归/u);
  assert.match(prompt.rules.join(" "), /数字.*错误.*不在.*范围|不得.*数字.*核对/u);
  assert.match(prompt.rules.join(" "), /领域级成熟度.*不因.*弱化修饰.*视为已受支持/u);
});
