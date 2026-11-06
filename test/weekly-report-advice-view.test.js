import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { weeklyReportAdviceView } from "../public/weekly-report-advice-view.js";

test("advice view distinguishes historical, running, clean, and incomplete outcomes", () => {
  assert.match(weeklyReportAdviceView({ status: "not_started" }).title, /没有自动评估/u);
  assert.match(weeklyReportAdviceView({ status: "running", checkedUnits: 1,
    uncheckedUnits: 2 }).detail, /1.*3/u);
  const clean = weeklyReportAdviceView({ status: "completed", checkedUnits: 3,
    uncheckedUnits: 0, findings: [] });
  assert.match(clean.title, /未发现目标问题/u);
  assert.match(clean.detail, /不代表整稿通过/u);
  const incomplete = weeklyReportAdviceView({ status: "incomplete", checkedUnits: 1,
    uncheckedUnits: 2, reason: "call_budget_exceeded", findings: [] });
  assert.match(incomplete.title, /未完成/u);
  assert.match(incomplete.detail, /2.*未检查/u);
  assert.doesNotMatch(incomplete.title + incomplete.detail, /允许发布|质量门通过/u);
  assert.match(weeklyReportAdviceView({ status: "incomplete",
    reason: "connection_failed" }).detail, /无法连接本地服务/u);
  assert.match(weeklyReportAdviceView({ status: "incomplete",
    reason: "record_unavailable" }).detail, /记录.*不存在|记录.*清理/u);
});

test("advice view keeps findings and evidence as plain text fields", () => {
  const view = weeklyReportAdviceView({ status: "completed", checkedUnits: 1,
    uncheckedUnits: 0, findings: [{ level: "needs_review",
      quote: "<img src=x onerror=alert(1)>", paperIds: ["2610.18927"],
      reason: "两篇机制不同。", suggestedEdit: "分别写。",
      sources: [{ paperId: "2610.18927", section: "Method",
        excerpt: "<script>不能执行</script>" }] }] });
  assert.equal(view.findings[0].quote, "<img src=x onerror=alert(1)>");
  assert.equal(view.findings[0].sources[0].excerpt, "<script>不能执行</script>");
  assert.equal(view.findings[0].levelLabel, "需要复核");
  assert.match(view.title, /1 条/u);
});

test("starting a new report hides the previous report's advice before polling the new Job", async () => {
  const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  const start = source.indexOf("async function generateReadingListForReport(");
  const jobAssigned = source.indexOf("state.readingListJobId = job.jobId;", start);
  const nextLines = source.slice(jobAssigned, jobAssigned + 350);
  assert.ok(start >= 0 && jobAssigned > start);
  assert.match(nextLines, /stopWeeklyReportAdviceMonitoring\(\)/u);
  assert.match(nextLines, /weeklyReportAdvice\.hidden\s*=\s*true/u);
  assert.match(source, /error\?\.status\s*===\s*404\s*\?\s*"record_unavailable"/u);
});
