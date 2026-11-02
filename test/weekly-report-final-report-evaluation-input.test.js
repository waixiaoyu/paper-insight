import assert from "node:assert/strict";
import test from "node:test";
import { buildFinalReportEvaluationInput } from "../weekly-report/final-report-evaluation-input.js";

const draft = (paperId) => ({
  paperId,
  paperDraft: {
    researchProblem: { text: "如何自动生成攻击？", evidenceRefs: ["problem:0"] },
    methodFramework: { text: "批评与提案分离。", evidenceRefs: ["method:0"] },
    experimentsAndResults: { text: "攻击成功率上升。", evidenceRefs: ["results:0"] },
    limitationsAndConstraints: [{ text: "仅验证攻击任务。", evidenceRefs: ["limitations:0"] }],
    readingValue: {
      whyWorthReading: { text: "用于红队评估。" },
      evidenceBoundary: { text: "未验证真实防护效果。" }
    },
    editorialPlan: { claim: "不能进入评估输入的生成阶段结论" }
  }
});

test("evaluation input keeps exact final Markdown and compact selected-paper evidence", () => {
  const selectedItems = [{ paper: { id: "2610.34965v2", title: "The Target Agent Is Its Own Best Critic" } }];
  const paperDrafts = [draft("2610.34965")];
  const markdown = "# 周报\n观察：两篇论文使用不同机制。";
  const result = buildFinalReportEvaluationInput({ markdown, selectedItems, paperDrafts });

  assert.equal(result.status, "ready");
  assert.equal(result.markdown, markdown);
  assert.deepEqual(result.paperIds, ["2610.34965"]);
  assert.equal(result.papers[0].title, "The Target Agent Is Its Own Best Critic");
  assert.equal(result.papers[0].methodFramework, "批评与提案分离。");
  assert.equal(result.papers[0].limitationsAndConstraints[0], "仅验证攻击任务。");
  assert.equal(result.papers[0].evidenceBoundary, "未验证真实防护效果。");
  assert.equal(JSON.stringify(result).includes("不能进入评估输入的生成阶段结论"), false);
  assert.deepEqual(paperDrafts, [draft("2610.34965")]);
});

test("evaluation input refuses selected-paper and draft identity mismatch", () => {
  const result = buildFinalReportEvaluationInput({
    markdown: "# 周报",
    selectedItems: [{ paper: { id: "2610.34965" } }],
    paperDrafts: [draft("2610.37699")]
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "artifact_mismatch");
});

test("evaluation input aligns arXiv URL identifiers with plain draft IDs", () => {
  const result = buildFinalReportEvaluationInput({
    markdown: "# 周报",
    selectedItems: [{ paper: { id: "https://arxiv.org/abs/2610.34965v2" } }],
    paperDrafts: [draft("2610.34965")]
  });
  assert.equal(result.status, "ready");
  assert.deepEqual(result.paperIds, ["2610.34965"]);
});

test("evaluation input refuses a draft whose inner paper identity differs", () => {
  const conflicting = draft("2610.34965");
  conflicting.paperDraft.paperId = "2610.38120";
  const result = buildFinalReportEvaluationInput({
    markdown: "# 周报",
    selectedItems: [{ paper: { id: "2610.34965" } }],
    paperDrafts: [conflicting]
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "artifact_mismatch");
});

test("evaluation input refuses missing paper evidence instead of recording a clean evaluation", () => {
  const result = buildFinalReportEvaluationInput({
    markdown: "# 周报",
    selectedItems: [{ paper: { id: "2610.34965" } }],
    paperDrafts: [{ paperId: "2610.34965" }]
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "missing_paper_artifact");
});

test("evaluation input refuses duplicate selected papers and empty final Markdown", () => {
  const duplicate = buildFinalReportEvaluationInput({
    markdown: "# 周报",
    selectedItems: [{ paper: { id: "2610.34965" } }, { paper: { id: "2610.34965v2" } }],
    paperDrafts: [draft("2610.34965"), draft("2610.34965")]
  });
  assert.equal(duplicate.status, "incomplete");
  assert.equal(duplicate.reason, "artifact_mismatch");

  const empty = buildFinalReportEvaluationInput({
    markdown: " ",
    selectedItems: [{ paper: { id: "2610.34965" } }],
    paperDrafts: [draft("2610.34965")]
  });
  assert.equal(empty.status, "incomplete");
  assert.equal(empty.reason, "missing_markdown");
});

test("evaluation input never silently truncates over-budget Markdown", () => {
  const result = buildFinalReportEvaluationInput({
    markdown: `# 周报\n${"研究".repeat(20_001)}`,
    selectedItems: [{ paper: { id: "2610.34965" } }],
    paperDrafts: [draft("2610.34965")]
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "input_budget_exceeded");
});

test("evaluation input refuses over-budget paper artifacts without truncation", () => {
  const largeDraft = draft("2610.34965");
  largeDraft.paperDraft.methodFramework.text = "方法".repeat(15_001);
  const result = buildFinalReportEvaluationInput({
    markdown: "# 周报",
    selectedItems: [{ paper: { id: "2610.34965" } }],
    paperDrafts: [largeDraft]
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "input_budget_exceeded");
});
