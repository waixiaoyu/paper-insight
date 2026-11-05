import assert from "node:assert/strict";
import test from "node:test";
import {
  planFinalReportClaimBatches,
  validateFinalReportClaimBatchResponse
} from "../weekly-report/final-report-claim-batch.js";

const makeFixture = (count = 5) => {
  const sentences = Array.from({ length: count }, (_, index) => `共同判断${index + 1}。`);
  const markdown = sentences.join("\n");
  const unit = { unitId: "unit-1", section: "trend", text: markdown,
    lineStart: 1, lineEnd: count };
  const spanResults = sentences.map((text, index) => ({
    unitId: unit.unitId, spanId: `span-${index + 1}`, text, lineNumber: index + 1
  }));
  const claims = spanResults.map((span, index) => ({
    spanId: span.spanId, quote: span.text,
    claimKind: index % 2 ? "trend_or_status" : "other_cross_paper",
    paperIds: ["p1", "p2"]
  }));
  const inventory = { status: "completed", unitId: unit.unitId, spanResults, claims };
  const input = { status: "ready", markdown, paperIds: ["p1", "p2", "unrelated"],
    papers: [
      { paperId: "p1", title: "A", methodFramework: "方法甲" },
      { paperId: "p2", title: "B", methodFramework: "方法乙" },
      { paperId: "unrelated", title: "Not relevant" }
    ] };
  const items = ["p1", "p2", "unrelated"].map((paperId) => ({
    evidenceId: `${paperId}:methodFramework`, paperId, fieldPath: "methodFramework",
    text: `${paperId} 的方法证据`, sourceIssues: [],
    sources: [{ sourceId: `${paperId}:S1:U000`, excerpt: "原文局部" }]
  }));
  const evidenceIndex = { status: "ready", items,
    byId: new Map(items.map((item) => [item.evidenceId, item])) };
  return { unit, inventory, input, evidenceIndex };
};

test("batch planner keeps claim order, caps at four, and scopes papers", () => {
  const fixture = makeFixture();
  const planned = planFinalReportClaimBatches(fixture);
  assert.equal(planned.status, "ready");
  assert.deepEqual(planned.batches.map((batch) => batch.claimIds.length), [4, 1]);
  assert.equal(planned.claimResults.length, 0);
  assert.equal(planned.batches.every((batch) => batch.prompt.length <= 30_000), true);
  const payload = JSON.parse(planned.batches[0].prompt);
  assert.equal(payload.unit.unitId, fixture.unit.unitId);
  assert.equal(payload.unit.text, fixture.unit.text);
  assert.equal(payload.claims[0].spanId, "span-1");
  assert.deepEqual(payload.claims[0].paperIds, ["p1", "p2"]);
  assert.deepEqual(payload.claims[0].evidenceIds,
    ["p1:methodFramework", "p2:methodFramework"]);
  assert.equal(payload.papers.some((paper) => paper.paperId === "unrelated"), false);
  assert.equal(payload.evidence.some((item) => item.paperId === "unrelated"), false);
  const again = planFinalReportClaimBatches(fixture);
  assert.deepEqual(again.batches.map((batch) => batch.claimIds),
    planned.batches.map((batch) => batch.claimIds));
});

test("batch planner splits by actual serialized request size and keeps later claims", () => {
  const fixture = makeFixture(3);
  const single = planFinalReportClaimBatches({ ...fixture, inventory: {
    ...fixture.inventory, claims: fixture.inventory.claims.slice(0, 1)
  } });
  const limit = single.batches[0].prompt.length;
  const planned = planFinalReportClaimBatches({ ...fixture, maxPromptChars: limit });
  assert.deepEqual(planned.batches.map((batch) => batch.claimIds.length), [1, 1, 1]);
  const oversized = planFinalReportClaimBatches({ ...fixture, maxPromptChars: limit - 1 });
  assert.equal(oversized.claimResults[0].reason, "input_budget_exceeded");
  assert.equal(oversized.batches.length + oversized.claimResults.length, 3);
});

test("batch validator freezes valid rows and isolates duplicate, missing, and unknown IDs", () => {
  const fixture = makeFixture(4);
  const batch = planFinalReportClaimBatches(fixture).batches[0];
  const [first, second, third, fourth] = batch.claimIds;
  const checked = validateFinalReportClaimBatchResponse({ rows: [
    { claimId: first, verdict: "no_target_issue", findings: [] },
    { claimId: second, verdict: "not_cross_paper", findings: [] },
    { claimId: third, verdict: "no_target_issue", findings: [] },
    { claimId: third, verdict: "no_target_issue", findings: [] },
    { claimId: "unknown", verdict: "no_target_issue", findings: [] }
  ] }, batch, fixture);
  assert.deepEqual([...checked.rows.keys()], [first, second]);
  assert.equal(checked.invalid.has(third), true);
  assert.equal(checked.invalid.has(fourth), true);
  assert.deepEqual(checked.extraRows, ["unknown_claim_id"]);
  assert.equal(checked.rows.get(first).verdict, "no_target_issue");
});

test("unknown model-supplied IDs never enter diagnostics", () => {
  const fixture = makeFixture(1);
  const batch = planFinalReportClaimBatches(fixture).batches[0];
  const checked = validateFinalReportClaimBatchResponse({ rows: [
    { claimId: batch.claimIds[0], verdict: "no_target_issue", findings: [] },
    { claimId: "Authorization: Bearer example-token", verdict: "finding", findings: [] }
  ] }, batch, fixture);
  assert.equal(checked.rows.size, 1);
  assert.doesNotMatch(JSON.stringify(checked.extraRows), /example-token|Bearer/u);
});

test("malformed whole-batch JSON invalidates only requested IDs", () => {
  const fixture = makeFixture(2);
  const batch = planFinalReportClaimBatches(fixture).batches[0];
  const checked = validateFinalReportClaimBatchResponse("{", batch, fixture);
  assert.deepEqual([...checked.invalid.keys()], batch.claimIds);
  assert.equal(checked.rows.size, 0);
});

test("one finding cannot cite another claim, paper, or ungrounded evidence", () => {
  const fixture = makeFixture(2);
  const batch = planFinalReportClaimBatches(fixture).batches[0];
  const [first, second] = batch.claimIds;
  const valid = {
    issueType: "mechanism_misgrouping", level: "confirmed_mismatch",
    quote: "共同判断1。", paperIds: ["p1", "p2"],
    evidenceIds: ["p1:methodFramework", "p2:methodFramework"],
    reason: "两篇论文的方法并不相同。", suggestedEdit: "分别描述两篇论文的方法。"
  };
  const cases = [
    [{ ...valid, quote: "共同判断2。" }, "findings[0].quote"],
    [{ ...valid, paperIds: ["p1", "unrelated"] }, "findings[0].paperIds"],
    [{ ...valid, evidenceIds: ["p1:methodFramework", "unrelated:methodFramework"] },
      "findings[0].evidenceIds"],
    [{ ...valid, reason: "将 AUROC=0.7 改为 0.8。" }, "findings[0].reason"]
  ];
  for (const [finding, expectedField] of cases) {
    const checked = validateFinalReportClaimBatchResponse({ rows: [
      { claimId: first, verdict: "finding", findings: [finding] },
      { claimId: second, verdict: "no_target_issue", findings: [] }
    ] }, batch, fixture);
    assert.equal(checked.invalid.get(first).fieldPath, expectedField);
    assert.equal(checked.rows.has(second), true);
  }
  const withoutSource = { ...fixture, evidenceIndex: { ...fixture.evidenceIndex,
    byId: new Map([...fixture.evidenceIndex.byId].map(([id, item]) => [id,
      id === "p1:methodFramework" ? { ...item, sourceIssues: ["source_mismatch"] } : item])) } };
  const checked = validateFinalReportClaimBatchResponse({ rows: [
    { claimId: first, verdict: "finding", findings: [valid] },
    { claimId: second, verdict: "no_target_issue", findings: [] }
  ] }, batch, withoutSource);
  assert.equal(checked.invalid.get(first).fieldPath, "findings[0].evidenceIds");
  assert.equal(checked.rows.has(second), true);
});

test("sensitive batch input never becomes a model request", () => {
  const fixture = makeFixture(1);
  fixture.input.papers[0].methodFramework = "Authorization: Bearer example-token";
  const planned = planFinalReportClaimBatches(fixture);
  assert.equal(planned.batches.length, 0);
  assert.equal(planned.claimResults[0].reason, "sensitive_input");
  assert.doesNotMatch(JSON.stringify(planned), /example-token/u);
});
