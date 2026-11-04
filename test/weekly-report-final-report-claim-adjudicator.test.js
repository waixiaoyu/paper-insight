import assert from "node:assert/strict";
import test from "node:test";
import { adjudicateFinalReportClaimFindings } from "../weekly-report/final-report-claim-adjudicator.js";

const paperIds = ["2610.34965", "2605.02697"];
const quote = "两项研究均在执行前设置安全门。";
const unit = { unitId: "draft:4", section: "observation", lineStart: 4, lineEnd: 4, text: quote };
const input = {
  status: "ready", paperIds,
  papers: paperIds.map((paperId) => ({
    paperId, title: `Paper ${paperId}`, researchProblem: "研究安全。",
    methodFramework: "提出方法。", experimentsAndResults: "受控测试。",
    limitationsAndConstraints: ["仅受控环境。"], whyWorthReading: "理解方法。", evidenceBoundary: "不外推。"
  }))
};
const entries = paperIds.map((paperId) => ({
  evidenceId: `${paperId}:methodFramework`, paperId, fieldPath: "methodFramework",
  text: "提出方法。", sourceIssues: [],
  sources: [{ sourceId: `${paperId}:S1:U000`, section: "Method", excerpt: `original ${paperId}` }]
}));
const evidenceIndex = { status: "ready", byId: new Map(entries.map((entry) => [entry.evidenceId, entry])) };
const finding = (issueType = "mechanism_misgrouping") => ({
  unitId: unit.unitId, issueType, level: "confirmed_mismatch", quote, lineNumber: 4,
  paperIds, reason: "两篇论文的干预时机不同。", suggestedEdit: "分别说明。",
  evidence: entries.map((entry) => ({ ...entry }))
});
const reply = (prompt, verdict, sourceIds = [entries[0].sources[0].sourceId], reason = "原文支持这一判断。") =>
  JSON.stringify({ candidateId: JSON.parse(prompt).candidateId, verdict, reason, sourceIds });

test("adjudicator keeps independent upheld, dismissed, review, and unadjudicated outcomes", async () => {
  let requests = 0;
  const result = await adjudicateFinalReportClaimFindings({
    input, units: [unit], evidenceIndex,
    candidateFindings: Array.from({ length: 4 }, () => finding()),
    callModel: async (prompt) => {
      requests += 1;
      if (requests === 1) return reply(prompt, "uphold");
      if (requests === 2) return reply(prompt, "dismiss");
      if (requests === 3) return reply(prompt, "needs_review");
      return "not JSON";
    }
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.candidateFindings.length, 4);
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].adjudication.verdict, "uphold");
  assert.equal(result.dismissedFindings.length, 1);
  assert.equal(result.reviewFindings.length, 1);
  assert.equal(result.reviewFindings[0].level, "needs_review");
  assert.equal(result.unadjudicatedFindings.length, 1);
  assert.equal(result.adjudications.length, 3);
  assert.equal(requests, 5);
  assert.deepEqual(result.calls.map((call) => call.attemptType), ["initial", "initial", "initial", "initial", "response_repair"]);
});

test("no first-pass candidate makes no adjudication model call", async () => {
  const result = await adjudicateFinalReportClaimFindings({
    input, units: [unit], evidenceIndex, candidateFindings: [],
    callModel: async () => { throw new Error("should not call"); }
  });
  assert.equal(result.status, "completed");
  assert.equal(result.calls.length, 0);
});

test("invalid verdict references and numeric detours get one local format repair", async () => {
  const invalid = [
    (prompt) => JSON.stringify({ candidateId: "other", verdict: "uphold", reason: "具体原因。", sourceIds: [entries[0].sources[0].sourceId] }),
    (prompt) => reply(prompt, "uphold", ["other:S1:U000"]),
    (prompt) => reply(prompt, "dismiss", [entries[0].sources[0].sourceId], "English only"),
    (prompt) => reply(prompt, "uphold", [entries[0].sources[0].sourceId], "另将报告中的 R²=0.75 改为 0.62，数字不符。"),
    (prompt) => reply(prompt, "uphold", [entries[0].sources[0].sourceId], "报告写 R²=0.75，原文写 R²=0.62。"),
    (prompt) => reply(prompt, "uphold", [entries[0].sources[0].sourceId], "原文写 R²=0.62，报告写 R²=0.75。")
  ];
  for (const makeResponse of invalid) {
    const prompts = [];
    const result = await adjudicateFinalReportClaimFindings({
      input, units: [unit], evidenceIndex, candidateFindings: [finding()],
      callModel: async (prompt) => { prompts.push(JSON.parse(prompt)); return makeResponse(prompt); }
    });
    assert.equal(result.status, "incomplete");
    assert.equal(result.findings.length, 0);
    assert.equal(result.unadjudicatedFindings.length, 1);
    assert.equal(prompts.length, 2);
    assert.ok(prompts[1].responseFormatProblem);
  }
});

test("an upheld cross-paper trend must cite original sources from every implicated paper", async () => {
  const result = await adjudicateFinalReportClaimFindings({
    input, units: [unit], evidenceIndex, candidateFindings: [finding("unsupported_trend")],
    callModel: async (prompt) => reply(prompt, "uphold", [entries[0].sources[0].sourceId])
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.findings.length, 0);
  assert.equal(result.calls.length, 2);
});

test("a source-grounded comparison may mention numbers without asserting a separate correction", async () => {
  const result = await adjudicateFinalReportClaimFindings({
    input, units: [unit], evidenceIndex, candidateFindings: [finding()],
    callModel: async (prompt) => reply(prompt, "uphold", [entries[0].sources[0].sourceId],
      "两篇论文分别报告 0.75 和 0.63，但研究对象不同，因此不能说机制相同。")
  });
  assert.equal(result.status, "completed");
  assert.equal(result.findings.length, 1);
});

test("a theme-grouping dismissal may mention different paper sizes without numeric correction", async () => {
  const result = await adjudicateFinalReportClaimFindings({
    input, units: [unit], evidenceIndex, candidateFindings: [finding()],
    callModel: async (prompt) => reply(prompt, "dismiss", [entries[0].sources[0].sourceId],
      "最终稿将两篇论文作为主题并列，甲使用 8 个智能体，乙使用 12 个智能体；没有声称机制相同。")
  });
  assert.equal(result.status, "completed");
  assert.equal(result.dismissedFindings.length, 1);
});

test("extra source experiment counts do not turn matching report values into a correction", async () => {
  const result = await adjudicateFinalReportClaimFindings({
    input, units: [unit], evidenceIndex, candidateFindings: [finding()],
    callModel: async (prompt) => reply(prompt, "dismiss", [entries[0].sources[0].sourceId],
      "报告称两篇论文分别研究 8 个和 12 个智能体，原文记载的两个实验各有 8 和 12 个智能体，另论文给出 24 次重复实验；属于合理并列。")
  });
  assert.equal(result.status, "completed");
  assert.equal(result.dismissedFindings.length, 1);
});

test("model errors cannot leak credentials into adjudication results", async () => {
  const result = await adjudicateFinalReportClaimFindings({
    input, units: [unit], evidenceIndex, candidateFindings: [finding()],
    callModel: async () => { throw new Error("Authorization: Bearer example-token"); }
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.calls[0].errorName, "ModelCallError");
  assert.doesNotMatch(JSON.stringify(result), /example-token|Authorization|Bearer/u);
});

test("candidate count over 20 marks the overflow unadjudicated without calling it", async () => {
  let requests = 0;
  const result = await adjudicateFinalReportClaimFindings({
    input, units: [unit], evidenceIndex, candidateFindings: Array.from({ length: 21 }, () => finding()),
    callModel: async (prompt) => { requests += 1; return reply(prompt, "dismiss"); }
  });
  assert.equal(requests, 20);
  assert.equal(result.unadjudicatedFindings.length, 1);
  assert.equal(result.unadjudicatedFindings[0].reason, "candidate_limit_exceeded");
});
