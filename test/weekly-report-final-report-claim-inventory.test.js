import assert from "node:assert/strict";
import test from "node:test";
import { splitFinalReportClaimSpans } from "../weekly-report/final-report-claim-spans.js";
import {
  buildFinalReportClaimInventoryPrompt,
  inventoryFinalReportClaimUnit
} from "../weekly-report/final-report-claim-inventory.js";

const markdown = "## 本周趋势判断\n- **趋势 1｜无标签检测趋成熟**\n  - 变化：两篇论文在不同对象上测试。";
const unit = { unitId: "u1", section: "trend", lineStart: 2, lineEnd: 3,
  text: "- **趋势 1｜无标签检测趋成熟**\n  - 变化：两篇论文在不同对象上测试。" };
const spans = splitFinalReportClaimSpans({ unit, markdown }).spans;
const input = { status: "ready", paperIds: ["2610.01223", "2609.20129"],
  papers: [
    { paperId: "2610.01223", title: "A", methodFramework: "方法 A" },
    { paperId: "2609.20129", title: "B", methodFramework: "方法 B" }
  ] };
const valid = () => ({ unitId: unit.unitId, spans: spans.map((span, index) => ({
  spanId: span.spanId,
  claims: index ? [] : [{ quote: "无标签检测趋成熟", claimKind: "trend_or_status", paperIds: input.paperIds }],
  noTargetReason: index ? "这一段只说明研究对象。" : ""
})) });

test("inventory classifies every exact span and retains its source position", async () => {
  const result = await inventoryFinalReportClaimUnit({ unit, spans, input,
    callModel: async (prompt, options) => {
      assert.equal(options.role, "final_report_claim_inventory");
      const request = JSON.parse(prompt);
      assert.equal(request.unit.text, unit.text);
      assert.equal(request.spans.length, spans.length);
      assert.equal(request.papers.length, 2);
      return JSON.stringify(valid());
    } });
  assert.equal(result.status, "completed");
  assert.equal(result.claims.length, 1);
  assert.equal(result.claims[0].spanId, spans[0].spanId);
  assert.equal(result.spanResults[0].lineNumber, 2);
  assert.equal(result.calls.length, 1);
});

test("inventory prompt treats single-paper enumerations as non-target spans", () => {
  const request = buildFinalReportClaimInventoryPrompt({ unit, spans, input });
  assert.equal(request.status, "ready");
  const rules = JSON.parse(request.prompt).rules;
  assert.ok(rules.some((rule) => rule.includes("单篇事实")
    && rule.includes("claims") && rule.includes("一项")));
});

test("invalid inventory receives one local format repair with a reason", async () => {
  const prompts = [];
  const result = await inventoryFinalReportClaimUnit({ unit, spans, input,
    callModel: async (prompt) => {
      prompts.push(JSON.parse(prompt));
      return prompts.length === 1 ? JSON.stringify({ unitId: unit.unitId, spans: [valid().spans[0]] })
        : JSON.stringify(valid());
    } });
  assert.equal(result.status, "completed");
  assert.equal(prompts.length, 2);
  assert.match(prompts[1].responseFormatProblem, /逐段|覆盖/u);
  assert.equal(JSON.stringify(prompts[1]).includes("raw model output"), false);
});

test("invalid inventory identifies the failing claim field without retaining its value", async () => {
  const response = valid();
  response.spans[0].claims[0].quote = "not in span";
  const prompts = [];
  const result = await inventoryFinalReportClaimUnit({ unit, spans, input,
    callModel: async (prompt) => {
      prompts.push(JSON.parse(prompt));
      return prompts.length === 1 ? JSON.stringify(response) : JSON.stringify(valid());
    } });
  assert.equal(result.status, "completed");
  assert.equal(result.calls[0].validationField, "spans[0].claims[0].quote");
  assert.match(result.calls[0].validationReason, /引文/u);
  assert.match(prompts[1].responseFormatProblem, /spans\[0\]\.claims\[0\]\.quote/u);
  assert.equal(JSON.stringify(result).includes("not in span"), false);
});

test("inventory diagnostics distinguish claim kind, paper mapping and span coverage", async () => {
  const cases = [
    { field: "spans[0].claims[0].claimKind", change: (response) => {
      response.spans[0].claims[0].claimKind = "invented";
    } },
    { field: "spans[0].claims[0].paperIds", change: (response) => {
      response.spans[0].claims[0].paperIds = ["unknown", input.paperIds[1]];
    } },
    { field: "spans", change: (response) => {
      response.spans.pop();
    } }
  ];
  for (const entry of cases) {
    const response = valid();
    entry.change(response);
    const result = await inventoryFinalReportClaimUnit({ unit, spans, input,
      callModel: async () => JSON.stringify(response) });
    assert.equal(result.status, "incomplete");
    assert.equal(result.calls[0].validationField, entry.field);
  }
});

test("missing, duplicate, foreign, or ambiguous claims never become clean", async () => {
  const variants = [
    { ...valid(), spans: [valid().spans[0]] },
    { ...valid(), spans: [valid().spans[0], valid().spans[0]] },
    { ...valid(), spans: valid().spans.map((row, index) => index ? row : {
      ...row, claims: [{ ...row.claims[0], paperIds: ["unknown", "2609.20129"] }]
    }) },
    { ...valid(), spans: valid().spans.map((row, index) => index ? row : {
      ...row, claims: [{ ...row.claims[0], quote: "not in span" }]
    }) },
    { ...valid(), spans: valid().spans.map((row, index) => index ? {
      ...row, noTargetReason: ""
    } : row) }
  ];
  for (const response of variants) {
    let calls = 0;
    const result = await inventoryFinalReportClaimUnit({ unit, spans, input,
      callModel: async () => { calls += 1; return JSON.stringify(response); } });
    assert.equal(result.status, "incomplete");
    assert.equal(calls, 2);
    assert.equal(result.claims.length, 0);
  }
});

test("unsafe or oversized inputs are rejected before model calls", async () => {
  let calls = 0;
  const callModel = async () => { calls += 1; return JSON.stringify(valid()); };
  const unsafe = await inventoryFinalReportClaimUnit({ unit, spans,
    input: { ...input, papers: [{ ...input.papers[0], title: "Authorization: Bearer example-token" }, input.papers[1]] }, callModel });
  assert.equal(unsafe.status, "incomplete");
  assert.equal(unsafe.reason, "sensitive_input");
  const tooLong = buildFinalReportClaimInventoryPrompt({ unit, spans,
    input: { ...input, papers: [{ ...input.papers[0], methodFramework: "x".repeat(31_000) }, input.papers[1]] } });
  assert.equal(tooLong.reason, "input_budget_exceeded");
  assert.equal(calls, 0);
});

test("model failures and malformed JSON remain incomplete without raw error text", async () => {
  const failed = await inventoryFinalReportClaimUnit({ unit, spans, input,
    callModel: async () => { throw new Error("Authorization: Bearer example-token"); } });
  assert.equal(failed.status, "incomplete");
  assert.equal(failed.calls.length, 1);
  assert.equal(JSON.stringify(failed).includes("example-token"), false);
  const malformed = await inventoryFinalReportClaimUnit({ unit, spans, input,
    callModel: async () => "{" });
  assert.equal(malformed.status, "incomplete");
  assert.equal(malformed.calls.length, 2);
});
