import assert from "node:assert/strict";
import test from "node:test";
import { extractFinalReportClaimUnits } from "../weekly-report/final-report-claim-units.js";
import { splitFinalReportClaimSpans } from "../weekly-report/final-report-claim-spans.js";

const markdown = [
  "# 周报",
  "## 本周趋势判断",
  "- **趋势 1｜无标签检测趋成熟**",
  "  - 变化：两篇研究分别测试。跨城结果为 R²=0.75。",
  "",
  "  - 适用边界：只在已测数据集成立。",
  "  - 补充：两篇研究分别测试。"
].join("\n");

const unit = extractFinalReportClaimUnits(markdown).units[0];

test("splits every nonblank line into exact stable source spans", () => {
  const result = splitFinalReportClaimSpans({ unit, markdown });
  assert.equal(result.status, "ready");
  assert.equal(result.spans.length, 5);
  assert.equal(result.spans[0].text, "- **趋势 1｜无标签检测趋成熟**");
  assert.ok(result.spans.some((span) => span.text.includes("R²=0.75")));
  assert.deepEqual(result.spans, splitFinalReportClaimSpans({ unit, markdown }).spans);
  assert.equal(new Set(result.spans.map((span) => span.spanId)).size, result.spans.length);
  const lines = markdown.split("\n");
  for (const span of result.spans) {
    assert.equal(span.unitId, unit.unitId);
    assert.equal(lines[span.lineNumber - 1].slice(span.startOffset, span.endOffset), span.text);
  }
});

test("does not silently split periods inside numbers or repeated text identities", () => {
  const result = splitFinalReportClaimSpans({ unit, markdown });
  assert.equal(result.status, "ready");
  const change = result.spans.filter((span) => span.lineNumber === 4);
  assert.equal(change.length, 2);
  assert.equal(change[1].text, "跨城结果为 R²=0.75。");
  const repeated = result.spans.filter((span) => span.text.includes("两篇研究分别测试。"));
  assert.equal(repeated.length, 2);
  assert.notEqual(repeated[0].spanId, repeated[1].spanId);
});

test("rejects stale, oversized, or missing source lines without truncation", () => {
  assert.equal(splitFinalReportClaimSpans({ unit: { ...unit, text: "旧稿" }, markdown }).status, "incomplete");
  assert.equal(splitFinalReportClaimSpans({ unit: { ...unit, text: "x".repeat(8001) }, markdown }).status, "incomplete");
  assert.equal(splitFinalReportClaimSpans({ unit: { ...unit, lineEnd: 999 }, markdown }).status, "incomplete");
  assert.equal(splitFinalReportClaimSpans({ unit, markdown: markdown.slice(0, -1) }).status, "incomplete");
});
