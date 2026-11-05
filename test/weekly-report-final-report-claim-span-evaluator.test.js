import assert from "node:assert/strict";
import test from "node:test";
import { buildFinalReportClaimEvidence } from "../weekly-report/final-report-claim-evidence.js";
import { splitFinalReportClaimSpans } from "../weekly-report/final-report-claim-spans.js";
import { evaluateInventoriedFinalReportClaimUnit } from "../weekly-report/final-report-claim-span-evaluator.js";

const paperIds = ["2610.34965", "2605.02697", "2601.00001"];
const markdown = [
  "# 周报", "## 本周研究观察", "- **观察 1｜机制**",
  "  - 发现：两项研究均在执行前设置安全门。第三项也讨论执行边界。"
].join("\n");
const unit = { unitId: "u1", section: "observation", lineStart: 3, lineEnd: 4,
  text: "- **观察 1｜机制**\n  - 发现：两项研究均在执行前设置安全门。第三项也讨论执行边界。" };
const spans = splitFinalReportClaimSpans({ unit, markdown }).spans;
const input = { status: "ready", markdown, paperIds,
  papers: paperIds.map((paperId) => ({ paperId, title: paperId })),
  artifactIdentities: paperIds.map((paperId) => [paperId]) };
const paperDrafts = paperIds.map((paperId) => ({ paperId, paperDraft: {
  paperId, methodFramework: { text: `论文 ${paperId} 的方法。`, evidenceRefs: ["method:0"] }
} }));
const evidenceIndex = buildFinalReportClaimEvidence({ input, paperDrafts,
  evidenceEntries: paperIds.map((paperId) => ({ paper: { id: paperId }, evidenceCard: {
    paperId, method: { sources: [{ sourceId: `${paperId}:S1:U000`, section: "Method", excerpt: `source ${paperId}` }] }
  } })) });
const firstQuote = "两项研究均在执行前设置安全门。";
const secondQuote = "第三项也讨论执行边界。";
const inventory = { status: "completed", unitId: unit.unitId,
  spanResults: spans.map((span) => ({ ...span, claims: [], noTargetReason: "该句不是目标断言。" })),
  claims: [
    { spanId: spans[1].spanId, quote: firstQuote, claimKind: "shared_mechanism", paperIds: paperIds.slice(0, 2) },
    { spanId: spans[2].spanId, quote: secondQuote, claimKind: "other_cross_paper", paperIds: paperIds.slice(1) }
  ] };
const finding = () => ({ issueType: "mechanism_misgrouping", level: "confirmed_mismatch",
  quote: firstQuote, paperIds: paperIds.slice(0, 2),
  evidenceIds: paperIds.slice(0, 2).map((id) => `${id}:methodFramework`),
  reason: "两项研究并非都在执行前干预。", suggestedEdit: "分别描述干预位置。" });

test("inventoried claims see only their papers and retain full parent context", async () => {
  const requests = [];
  const result = await evaluateInventoriedFinalReportClaimUnit({ unit, inventory, input, evidenceIndex,
    callModel: async (prompt) => {
      const request = JSON.parse(prompt);
      requests.push(request);
      assert.equal(request.parentUnitText, unit.text);
      assert.ok(request.rules.some((rule) => rule.includes("findings.quote")
        && rule.includes("targetQuote")));
      assert.deepEqual(request.papers.map((paper) => paper.paperId), request.selectedPaperIds);
      assert.ok(request.selectedPapers.every((paper) => request.selectedPaperIds.includes(paper.paperId)));
      assert.ok(request.evidence.every((item) => request.selectedPaperIds.includes(item.paperId)));
      return JSON.stringify(request.targetQuote === firstQuote
        ? { unitId: request.unit.unitId, verdict: "finding", findings: [finding(request)] }
        : { unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] });
    } });
  assert.equal(result.status, "completed");
  assert.equal(requests.length, 2);
  assert.deepEqual(requests[0].selectedPaperIds, paperIds.slice(0, 2));
  assert.deepEqual(requests[1].selectedPaperIds, paperIds.slice(1));
  assert.equal(result.candidateFindings.length, 1);
  assert.equal(result.candidateFindings[0].unitId, unit.unitId);
  assert.equal(result.candidateFindings[0].spanId, spans[1].spanId);
  assert.equal(result.unitResult.lineStart, unit.lineStart);
});

test("one failed claim does not erase an earlier valid finding", async () => {
  const result = await evaluateInventoriedFinalReportClaimUnit({ unit, inventory, input, evidenceIndex,
    callModel: async (prompt) => {
      const request = JSON.parse(prompt);
      if (request.targetQuote === secondQuote) throw new Error("model failed");
      return JSON.stringify({ unitId: request.unit.unitId, verdict: "finding", findings: [finding(request)] });
    } });
  assert.equal(result.status, "incomplete");
  assert.equal(result.candidateFindings.length, 1);
  assert.equal(result.claimResults[1].status, "incomplete");
  assert.equal(result.unitResult.status, "incomplete");
});

test("empty completed inventory makes no evaluation request", async () => {
  const result = await evaluateInventoriedFinalReportClaimUnit({ unit,
    inventory: { ...inventory, claims: [] }, input, evidenceIndex,
    callModel: async () => { throw new Error("not called"); } });
  assert.equal(result.status, "completed");
  assert.equal(result.calls.length, 0);
  assert.deepEqual(result.candidateFindings, []);
});

test("unmapped claim paper is incomplete, not clean", async () => {
  const result = await evaluateInventoriedFinalReportClaimUnit({ unit,
    inventory: { ...inventory, claims: [{ ...inventory.claims[0], paperIds: [paperIds[0], "missing"] }] },
    input, evidenceIndex, callModel: async () => { throw new Error("not called"); } });
  assert.equal(result.status, "incomplete");
  assert.equal(result.claimResults[0].status, "incomplete");
});

test("oversized or sensitive scoped requests stop before model invocation", async () => {
  let calls = 0;
  const callModel = async () => { calls += 1; throw new Error("should not call"); };
  const oversized = await evaluateInventoriedFinalReportClaimUnit({ unit,
    inventory: { ...inventory, claims: [inventory.claims[0]] }, input,
    evidenceIndex: { ...evidenceIndex, items: evidenceIndex.items.map((item) => ({
      ...item, text: "x".repeat(31_000)
    })) }, callModel });
  assert.equal(oversized.status, "incomplete");
  assert.equal(oversized.claimResults[0].reason, "input_budget_exceeded");
  const unsafe = await evaluateInventoriedFinalReportClaimUnit({ unit,
    inventory: { ...inventory, claims: [inventory.claims[0]] },
    input: { ...input, papers: input.papers.map((paper, index) => index
      ? paper : { ...paper, title: "Authorization: Bearer example-token" }) },
    evidenceIndex, callModel });
  assert.equal(unsafe.status, "incomplete");
  assert.equal(unsafe.claimResults[0].reason, "sensitive_input");
  assert.equal(calls, 0);
});
