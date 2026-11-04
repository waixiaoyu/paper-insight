import assert from "node:assert/strict";
import test from "node:test";
import {
  FINAL_REPORT_CLAIM_PILOT_BASELINE,
  compareFinalReportClaimPilot
} from "../weekly-report/final-report-claim-baseline.js";

const latest = "weekly-report-trace-c2e8a5bf-a52d-4d9d-87df-cf23744aa865";
const clearQuote = "三项研究均在智能体动作下发前设置独立核验层";
const controlQuote = "前一项结论限于实测的八个0.5B–9B指令微调模型";

test("pilot baseline covers four reports with in-section positives and controls", () => {
  assert.equal(FINAL_REPORT_CLAIM_PILOT_BASELINE.length, 4);
  assert.ok(FINAL_REPORT_CLAIM_PILOT_BASELINE.every((report) => report.cases.some((entry) => entry.expected === "supported")));
  assert.ok(FINAL_REPORT_CLAIM_PILOT_BASELINE.find((report) => report.traceId === latest)
    .cases.some((entry) => entry.id === "red_team_misgrouped_as_gate"));
});

test("pilot comparison detects a source-bound positive and keeps a clean control", () => {
  const comparison = compareFinalReportClaimPilot({
    traceId: latest,
    unitResults: [
      { unitId: "clear", status: "completed", text: `- 发现：${clearQuote}。` },
      { unitId: "control", status: "completed", text: `- 适用边界：${controlQuote}。` }
    ],
    findings: [{
      unitId: "clear", issueType: "mechanism_misgrouping", level: "confirmed_mismatch",
      quote: clearQuote, paperIds: ["2610.34965"]
    }]
  });
  assert.deepEqual(comparison.detected, ["red_team_misgrouped_as_gate"]);
  assert.deepEqual(comparison.missed, []);
  assert.deepEqual(comparison.falseConfirmed, []);
});

test("pilot comparison separates unassessed units from completed misses", () => {
  const incomplete = compareFinalReportClaimPilot({
    traceId: latest,
    unitResults: [{ unitId: "clear", status: "incomplete", text: clearQuote }],
    findings: []
  });
  assert.deepEqual(incomplete.unassessed, ["red_team_misgrouped_as_gate", "consensus_scope_control"]);
  assert.deepEqual(incomplete.missed, []);

  const complete = compareFinalReportClaimPilot({
    traceId: latest,
    unitResults: [
      { unitId: "clear", status: "completed", text: clearQuote },
      { unitId: "control", status: "completed", text: controlQuote }
    ],
    findings: []
  });
  assert.deepEqual(complete.missed, ["red_team_misgrouped_as_gate"]);
  assert.deepEqual(complete.unassessed, []);
});

test("pilot comparison reports a confirmed error on a supported control", () => {
  const comparison = compareFinalReportClaimPilot({
    traceId: latest,
    unitResults: [{ unitId: "control", status: "completed", text: controlQuote }],
    findings: [{ unitId: "control", level: "confirmed_mismatch", quote: controlQuote, paperIds: ["2610.37699"] }]
  });
  assert.deepEqual(comparison.falseConfirmed, ["consensus_scope_control"]);
});
