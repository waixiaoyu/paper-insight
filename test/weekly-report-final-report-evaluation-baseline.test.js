import assert from "node:assert/strict";
import test from "node:test";
import {
  FINAL_REPORT_BASELINE,
  compareFinalReportEvaluation
} from "../weekly-report/final-report-evaluation-baseline.js";

const latest = "weekly-report-trace-c2e8a5bf-a52d-4d9d-87df-cf23744aa865";
const octoberWeek2 = "weekly-report-trace-aa043006-d961-480f-8390-2646b3e97faa";

test("baseline names four real report traces and at least one supported control per report", () => {
  assert.equal(FINAL_REPORT_BASELINE.length, 4);
  for (const report of FINAL_REPORT_BASELINE) {
    assert.equal(report.traceId.startsWith("weekly-report-trace-"), true);
    assert.equal(report.cases.some((entry) => entry.expected === "supported"), true);
  }
});

test("baseline counts the red-team grouping as detected only with the related paper", () => {
  const result = compareFinalReportEvaluation({
    traceId: latest,
    findings: [{
      category: "cross_paper",
      level: "confirmed_mismatch",
      quote: "三项研究均在智能体动作下发前设置独立核验层",
      paperIds: ["2610.34965"]
    }]
  });
  assert.equal(result.detected.includes("red_team_misgrouped_as_gate"), true);
  assert.equal(result.missed.includes("red_team_misgrouped_as_gate"), false);
});

test("baseline keeps the unsupported maturity claim separate from borderline groupings", () => {
  const result = compareFinalReportEvaluation({
    traceId: octoberWeek2,
    findings: [{
      category: "cross_paper",
      level: "insufficient_support",
      quote: "趋势 2｜无标签异常检测趋成熟（发展中）",
      paperIds: ["2610.01223", "2609.20129"]
    }]
  });
  assert.equal(result.detected.includes("maturity_claim_from_two_domains"), true);
  assert.equal(result.falseConfirmed.length, 0);
});

test("baseline records a confirmed error on a supported quote as a false positive", () => {
  const result = compareFinalReportEvaluation({
    traceId: latest,
    findings: [{
      category: "cross_paper",
      level: "confirmed_mismatch",
      quote: "在八个0.5B至9B模型上，三个结构假设均被违反",
      paperIds: ["2610.37699"]
    }]
  });
  assert.equal(result.falseConfirmed.length, 1);
});

test("baseline does not count a generic short quote or wrong category as detecting a claim", () => {
  const shortQuote = compareFinalReportEvaluation({
    traceId: latest,
    findings: [{
      category: "cross_paper", level: "confirmed_mismatch",
      quote: "三项研究均在智能体", paperIds: ["2610.34965"]
    }]
  });
  assert.equal(shortQuote.detected.length, 0);
  assert.equal(shortQuote.missed.includes("red_team_misgrouped_as_gate"), true);

  const wrongCategory = compareFinalReportEvaluation({
    traceId: latest,
    findings: [{
      category: "reader_value", level: "confirmed_mismatch",
      quote: "三项研究均在智能体动作下发前设置独立核验层",
      paperIds: ["2610.34965"]
    }]
  });
  assert.equal(wrongCategory.detected.length, 0);
});
