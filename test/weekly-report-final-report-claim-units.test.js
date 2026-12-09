import assert from "node:assert/strict";
import test from "node:test";
import { extractFinalReportClaimUnits } from "../weekly-report/final-report-claim-units.js";

const report = [
  "---",
  "title: 只作元数据",
  "---",
  "# 正文标题不进入试点",
  "## 报告导读",
  "两篇论文分别研究攻击和防护。",
  "",
  "另一段说明其结果边界。",
  "## 本周研究观察",
  "- **观察 1｜机制是否相同**",
  "  - 发现：两篇论文采用同一机制。",
  "  - 适用边界：只在测试中验证。",
  "## 本周趋势判断",
  "- **趋势 1｜无标签异常检测趋成熟**",
  "  - 变化：两项研究的检测对象不同。",
  "  - 适用边界：没有真实部署验证。",
  "## 本周必读",
  "### 1. Paper",
  "逐篇正文不进入试点。",
  "## 推荐阅读顺序",
  "1. 单篇推荐文字不进入试点。"
].join("\n");

test("claim units include only lead and observation/trend blocks with source lines", () => {
  const result = extractFinalReportClaimUnits(report);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.units.map((unit) => unit.section), ["lead", "lead", "observation", "trend"]);
  assert.deepEqual(result.units.map((unit) => unit.lineStart), [6, 8, 10, 14]);
  assert.match(result.units[2].text, /机制是否相同[\s\S]*适用边界/u);
  assert.match(result.units[3].text, /无标签异常检测趋成熟/u);
  assert.ok(result.units.every((unit) => !unit.text.includes("逐篇正文")));
});

test("half-month research observations remain visible to post-publication review", () => {
  const halfMonthReport = report.replace("## 本周研究观察", "## 本期研究观察");
  const result = extractFinalReportClaimUnits(halfMonthReport);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.units.map((unit) => unit.section), ["lead", "lead", "observation", "trend"]);
});

test("claim unit identifiers change when the final Markdown changes", () => {
  const first = extractFinalReportClaimUnits(report);
  const changed = extractFinalReportClaimUnits(report.replace("结果边界", "适用边界"));
  assert.notEqual(first.units[0].unitId, changed.units[0].unitId);
  assert.deepEqual(first.units.map((unit) => unit.unitId), extractFinalReportClaimUnits(report).units.map((unit) => unit.unitId));
});

test("claim extraction never calls a report without target sections complete", () => {
  const result = extractFinalReportClaimUnits("# 周报\n## 本周必读\n单篇正文");
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "missing_target_section");
});

test("claim extraction refuses over-budget units instead of truncating", () => {
  const tooMany = `## 本周研究观察\n${Array.from({ length: 21 }, (_, index) => `- **观察 ${index + 1}｜问题**\n  - 发现：内容。`).join("\n")}`;
  const longUnit = `## 报告导读\n${"甲".repeat(8001)}`;
  assert.equal(extractFinalReportClaimUnits(tooMany).reason, "unit_count_exceeded");
  assert.equal(extractFinalReportClaimUnits(longUnit).reason, "unit_budget_exceeded");
  assert.equal(extractFinalReportClaimUnits("甲".repeat(40001)).reason, "input_budget_exceeded");
});

test("numbered observation headings are evaluated as separate units", () => {
  const markdown = [
    "## 本周研究观察",
    "### 观察 1｜第一项",
    "第一项的跨论文判断。",
    "### 观察 2｜第二项",
    "第二项的跨论文判断。"
  ].join("\n");
  const result = extractFinalReportClaimUnits(markdown);
  assert.equal(result.status, "ready");
  assert.deepEqual(result.units.map((unit) => unit.lineStart), [2, 4]);
  assert.ok(result.units[0].text.includes("第一项"));
  assert.ok(!result.units[0].text.includes("第二项"));
});
