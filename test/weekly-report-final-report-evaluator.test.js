import assert from "node:assert/strict";
import test from "node:test";
import {
  buildFinalReportEvaluationPrompt,
  evaluateFinalReport
} from "../weekly-report/final-report-evaluator.js";

const quote = "三项研究均在智能体动作下发前设置独立核验层";
const readyInput = {
  status: "ready",
  markdown: `# 周报\n${quote}。`,
  paperIds: ["2610.34965", "2610.38120"],
  papers: [
    { paperId: "2610.34965", researchProblem: "自动红队攻击生成", methodFramework: "批评与提案分离", experimentsAndResults: "攻击成功率上升", limitationsAndConstraints: [], whyWorthReading: "红队评估", evidenceBoundary: "没有防护效果实验" },
    { paperId: "2610.38120", researchProblem: "动作风险门控", methodFramework: "动作执行前检查", experimentsAndResults: "风险下降", limitationsAndConstraints: [], whyWorthReading: "防护机制", evidenceBoundary: "单一基准" }
  ],
  editorialPlan: { claim: "不要传给后评估" }
};

const finding = (patch = {}) => ({
  category: "cross_paper",
  level: "confirmed_mismatch",
  quote,
  lineNumber: 2,
  paperIds: ["2610.34965", "2610.38120"],
  evidence: [
    { paperId: "2610.34965", excerpt: "批评与提案分离" },
    { paperId: "2610.38120", excerpt: "动作执行前检查" }
  ],
  reason: "第一篇研究攻击生成，并未设置执行前防护层。",
  suggestedEdit: "将第一篇从执行前防护的共同结论中移出。",
  ...patch
});

test("final evaluator reviews exact Markdown and returns a source-bound finding", async () => {
  const prompts = [];
  const result = await evaluateFinalReport({
    input: readyInput,
    callModel: async (prompt) => {
      prompts.push(prompt);
      return JSON.stringify({ findings: [finding()] });
    }
  });
  assert.equal(result.status, "completed");
  assert.equal(result.findings[0].quote, quote);
  assert.deepEqual(result.findings[0].paperIds, ["2610.34965", "2610.38120"]);
  assert.equal(JSON.parse(prompts[0]).finalMarkdown, readyInput.markdown);
  assert.equal(prompts[0].includes("批评与提案分离"), true);
  assert.equal(prompts[0].includes("不要传给后评估"), false);
  assert.equal(result.calls.length, 1);
});

test("final evaluator never accepts a fabricated quote as a confirmed finding", async () => {
  const result = await evaluateFinalReport({
    input: readyInput,
    callModel: async () => JSON.stringify({ findings: [finding({ quote: "最终稿没有这一句" })] })
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "invalid_response");
  assert.equal(result.calls.length, 2);
});

test("final evaluator rejects unselected paper IDs and unsupported excerpts", async () => {
  const unselected = await evaluateFinalReport({
    input: readyInput,
    callModel: async () => JSON.stringify({ findings: [finding({ paperIds: ["2610.00000"] })] })
  });
  assert.equal(unselected.status, "incomplete");

  const unsupported = await evaluateFinalReport({
    input: readyInput,
    callModel: async () => JSON.stringify({ findings: [finding({ evidence: [
      { paperId: "2610.34965", excerpt: "报告中不存在的原文证据" }
    ] })] })
  });
  assert.equal(unsupported.status, "incomplete");
});

test("final evaluator repairs response format once using errors but not raw output", async () => {
  const prompts = [];
  const result = await evaluateFinalReport({
    input: readyInput,
    callModel: async (prompt) => {
      prompts.push(prompt);
      return prompts.length === 1 ? "BROKEN_RESPONSE" : JSON.stringify({ findings: [] });
    }
  });
  assert.equal(result.status, "completed");
  assert.equal(result.findings.length, 0);
  assert.equal(prompts.length, 2);
  assert.equal(prompts[1].includes("BROKEN_RESPONSE"), false);
  assert.match(prompts[1], /JSON|格式/u);
});

test("final evaluator records model failure as incomplete and propagates cancellation", async () => {
  const unavailable = await evaluateFinalReport({
    input: readyInput,
    callModel: async () => { throw new Error("fetch failed"); }
  });
  assert.equal(unavailable.status, "incomplete");
  assert.equal(unavailable.reason, "model_error");

  const abort = new Error("cancelled");
  abort.name = "AbortError";
  await assert.rejects(
    evaluateFinalReport({ input: readyInput, callModel: async () => { throw abort; } }),
    { name: "AbortError" }
  );
});

test("final evaluator does not call model for incomplete input", async () => {
  const result = await evaluateFinalReport({
    input: { status: "incomplete", reason: "missing_markdown", detail: "最终稿为空" },
    callModel: async () => { throw new Error("must not call"); }
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "missing_markdown");
  assert.deepEqual(result.calls, []);
});

test("final evaluator includes deterministic defects in a completed result", async () => {
  const affiliation = "- 发表单位：A. Author is with the University of Surrey";
  const result = await evaluateFinalReport({
    input: {
      ...readyInput,
      markdown: `# 周报\n### 1. A Study\n${affiliation}`
    },
    callModel: async () => JSON.stringify({ findings: [] })
  });
  assert.equal(result.status, "completed");
  assert.equal(result.findings.length, 1);
  assert.equal(result.findings[0].quote, affiliation);
  assert.deepEqual(result.findings[0].paperIds, ["2610.34965"]);
});

test("final evaluator locates a repeated quote by its validated line number", async () => {
  const repeatedInput = {
    ...readyInput,
    markdown: `# 周报\n${quote}\n## 研究观察\n${quote}`
  };
  const result = await evaluateFinalReport({
    input: repeatedInput,
    callModel: async () => JSON.stringify({ findings: [finding({ lineNumber: 4 })] })
  });
  assert.equal(result.status, "completed");
  assert.equal(result.findings[0].lineNumber, 4);

  const wrongLine = await evaluateFinalReport({
    input: repeatedInput,
    callModel: async () => JSON.stringify({ findings: [finding({ lineNumber: 3 })] })
  });
  assert.equal(wrongLine.status, "incomplete");
  assert.equal(wrongLine.reason, "invalid_response");
});

test("final evaluator derives the position of a uniquely occurring quote", async () => {
  const result = await evaluateFinalReport({
    input: readyInput,
    callModel: async () => JSON.stringify({ findings: [finding({ lineNumber: 999 })] })
  });
  assert.equal(result.status, "completed");
  assert.equal(result.findings[0].lineNumber, 2);
});

test("final evaluator prompt requires a per-paper mechanism comparison for each cross-paper claim", () => {
  const prompt = JSON.parse(buildFinalReportEvaluationPrompt(readyInput));
  assert.match(prompt.rules.join(" "), /每条跨论文.*逐篇.*研究对象.*干预位置.*结果指标/u);
  assert.match(prompt.rules.join(" "), /共同断言/u);
  assert.match(prompt.rules.join(" "), /明确相反.*confirmed_mismatch.*无法判断.*insufficient_support/u);
});
