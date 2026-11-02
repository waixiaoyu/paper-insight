import assert from "node:assert/strict";
import test from "node:test";
import { findFinalReportPresentationDefects } from "../weekly-report/final-report-presentation.js";

test("presentation check pinpoints a raw author-affiliation sentence to the paper", () => {
  const quote = "- 发表单位：Z. Liu and Y. Ma are with the University of Surrey";
  const result = findFinalReportPresentationDefects({
    markdown: `# 周报\n### 1. A Study\n${quote}`,
    paperIds: ["2610.34965"]
  });
  assert.equal(result.length, 1);
  assert.equal(result[0].quote, quote);
  assert.equal(result[0].lineNumber, 3);
  assert.deepEqual(result[0].paperIds, ["2610.34965"]);
  assert.equal(result[0].level, "presentation_defect");
  assert.match(result[0].reason, /作者|单位/u);
});

test("presentation check catches wrapper labels but leaves normal affiliations alone", () => {
  const result = findFinalReportPresentationDefects({
    markdown: [
      "### 1. A Study",
      "- 发表单位：原文单位（University of California）",
      "### 2. B Study",
      "- 发表单位：斯坦福大学（Stanford University）"
    ].join("\n"),
    paperIds: ["2610.34965", "2610.38120"]
  });
  assert.equal(result.length, 1);
  assert.deepEqual(result[0].paperIds, ["2610.34965"]);
});
