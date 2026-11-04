import assert from "node:assert/strict";
import test from "node:test";
import {
  buildStructuredFinalReportClaimPrompt,
  adjudicateStructuredFinalReportClaimCandidate
} from "../weekly-report/final-report-claim-structured-adjudicator.js";

const quote = "两文共同说明经典谱分析需要按偏移重新校准。";
const sources = [
  { paperId: "2610.37699", sourceId: "2610.37699:S1:U000", section: "Results", excerpt: "source A" },
  { paperId: "2610.34357", sourceId: "2610.34357:S1:U000", section: "Method", excerpt: "source B" }
];
const candidate = { status: "ready", candidateId: "candidate-1",
  finding: { issueType: "mechanism_misgrouping", quote,
    paperIds: sources.map((source) => source.paperId) },
  promptBase: { candidateId: "candidate-1",
    unit: { unitId: "u1", section: "trend", text: quote },
    hypothesis: { issueType: "mechanism_misgrouping", quote,
      paperIds: sources.map((source) => source.paperId), reason: "核对共同结论。" },
    drafts: sources.map((source) => ({ paperId: source.paperId, methodFramework: "方法摘要。" })),
    selectedPapers: sources.map((source) => ({ paperId: source.paperId, title: source.paperId })),
    sources },
  sourcesById: new Map(sources.map((source) => [source.sourceId, source])) };
const valid = (overrides = {}) => ({ candidateId: candidate.candidateId,
  verdict: "dismiss", assertedClaim: `稿件声称：${quote}`,
  paperChecks: sources.map((source) => ({ paperId: source.paperId,
    researchObject: "LLM 群体", interventionLocation: "不适用", metric: "预测力",
    resultDirection: "需要按偏移调整", applicabilityBoundary: "已测群体",
    sourceIds: [source.sourceId] })),
  comparison: "两篇分别处理偏移与消息依赖，结果指标不同，不构成对共同结论的反例。",
  reason: "局部原文支持有限的共同归纳，不能把不同指标解释成直接矛盾。",
  sourceIds: sources.map((source) => source.sourceId), ...overrides });

test("structured adjudication preserves a source-bound per-paper comparison", async () => {
  const result = await adjudicateStructuredFinalReportClaimCandidate({ candidate,
    callModel: async (prompt, options) => {
      assert.equal(options.role, "final_report_claim_structured_adjudication");
      const request = JSON.parse(prompt);
      assert.equal(request.hypothesis.quote, quote);
      assert.equal(request.sources.length, 2);
      assert.equal(Object.hasOwn(request, "expected"), false);
      return JSON.stringify(valid());
    } });
  assert.equal(result.status, "completed");
  assert.equal(result.verdict, "dismiss");
  assert.equal(result.paperChecks.length, 2);
  assert.equal(result.calls.length, 1);
});

test("needs_review remains a separate judgment when excerpts cannot resolve the comparison", async () => {
  const result = await adjudicateStructuredFinalReportClaimCandidate({ candidate,
    callModel: async () => JSON.stringify(valid({ verdict: "needs_review",
      comparison: "现有局部原文缺少相同任务上的预测指标，无法比较。",
      reason: "缺少相同任务和指标的原文结果，需要人工核对。" })) });
  assert.equal(result.status, "completed");
  assert.equal(result.verdict, "needs_review");
});

test("missing rows, foreign sources and ungrounded judgments receive one repair then fail", async () => {
  const variants = [
    valid({ paperChecks: valid().paperChecks.slice(0, 1) }),
    valid({ paperChecks: [valid().paperChecks[0], valid().paperChecks[0]] }),
    valid({ paperChecks: valid().paperChecks.map((row, index) => index
      ? { ...row, sourceIds: [sources[0].sourceId] } : row) }),
    valid({ sourceIds: ["invented-source"] }),
    valid({ candidateId: "wrong" }),
    valid({ comparison: "" }),
    valid({ reason: "English only" }),
    valid({ assertedClaim: "另一处断言" }),
    valid({ verdict: "approved" }),
    valid({ reason: "报告写准确率 75%，原文写准确率 62%，应改为 62%。" }),
    valid({ assertedClaim: `稿件声称：${quote} 另有报告 AUROC 应为 0.8 的数字纠错。` }),
    valid({ paperChecks: valid().paperChecks.map((row, index) => index ? row : {
      ...row, resultDirection: "报告写准确率 75%，原文写准确率 62%，应改为 62%。"
    }) })
  ];
  for (const response of variants) {
    let calls = 0;
    const result = await adjudicateStructuredFinalReportClaimCandidate({ candidate,
      callModel: async () => { calls += 1; return JSON.stringify(response); } });
    assert.equal(result.status, "unadjudicated");
    assert.equal(calls, 2);
  }
});

test("trend uphold requires a source for every involved paper", async () => {
  const trend = { ...candidate, finding: { ...candidate.finding, issueType: "unsupported_trend" } };
  const result = await adjudicateStructuredFinalReportClaimCandidate({ candidate: trend,
    callModel: async () => JSON.stringify(valid({ verdict: "uphold", sourceIds: [sources[0].sourceId] })) });
  assert.equal(result.status, "unadjudicated");
});

test("one format repair carries only the validation problem", async () => {
  const requests = [];
  const result = await adjudicateStructuredFinalReportClaimCandidate({ candidate,
    callModel: async (prompt) => {
      requests.push(JSON.parse(prompt));
      return requests.length === 1 ? "{" : JSON.stringify(valid());
    } });
  assert.equal(result.status, "completed");
  assert.equal(requests.length, 2);
  assert.match(requests[1].responseFormatProblem, /JSON/u);
  assert.equal(JSON.stringify(requests[1]).includes("raw response"), false);
});

test("unsafe, oversized or failed model calls never expose raw content", async () => {
  const unsafe = buildStructuredFinalReportClaimPrompt({ candidate: { ...candidate,
    promptBase: { ...candidate.promptBase, sources: [{ ...sources[0], excerpt: "Authorization: Bearer example-token" }] } } });
  assert.equal(unsafe.reason, "sensitive_input");
  const oversized = buildStructuredFinalReportClaimPrompt({ candidate: { ...candidate,
    promptBase: { ...candidate.promptBase, drafts: [{ paperId: sources[0].paperId,
      methodFramework: "x".repeat(31_000) }] } } });
  assert.equal(oversized.reason, "input_budget_exceeded");
  const failed = await adjudicateStructuredFinalReportClaimCandidate({ candidate,
    callModel: async () => { throw new Error("Authorization: Bearer example-token"); } });
  assert.equal(failed.status, "unadjudicated");
  assert.equal(failed.calls[0].errorName, "ModelCallError");
  assert.equal(JSON.stringify(failed).includes("example-token"), false);
});
