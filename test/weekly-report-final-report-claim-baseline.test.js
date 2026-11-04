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
  const september = FINAL_REPORT_CLAIM_PILOT_BASELINE.find((report) => report.traceId.includes("0eb4b116"));
  assert.ok(september.cases.some((entry) => entry.id === "chart_cross_city_r2_control"));
  assert.ok(september.cases.some((entry) => entry.id === "apiot_guard_result_control"));
  const octoberFive = FINAL_REPORT_CLAIM_PILOT_BASELINE.find((report) => report.traceId === latest);
  const octoberTwo = FINAL_REPORT_CLAIM_PILOT_BASELINE.find((report) => report.traceId.includes("aa043006"));
  assert.ok(octoberFive.cases.some((entry) => entry.id === "different_consensus_results_control" && entry.expected === "supported"));
  assert.ok(octoberTwo.cases.some((entry) => entry.id === "anomaly_performance_question_control" && entry.expected === "supported"));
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
  assert.deepEqual(incomplete.unassessed, [
    "red_team_misgrouped_as_gate", "consensus_scope_control", "different_consensus_results_control"
  ]);
  assert.deepEqual(incomplete.missed, []);

  const complete = compareFinalReportClaimPilot({
    traceId: latest,
    unitResults: [
      { unitId: "clear", status: "completed", text: clearQuote },
      { unitId: "control", status: "completed", text: controlQuote },
      { unitId: "consensus", status: "completed", text: "两文共同说明经典谱分析对LLM群体的预测力需要按智能体自身的偏移与消息依赖重新校准" }
    ],
    findings: []
  });
  assert.deepEqual(complete.missed, ["red_team_misgrouped_as_gate"]);
  assert.deepEqual(complete.unassessed, []);
});

test("a valid finding survives an incomplete parent while other cases remain unassessed", () => {
  const comparison = compareFinalReportClaimPilot({ traceId: latest,
    unitResults: [{ unitId: "partial", status: "incomplete", text: `${clearQuote}。${controlQuote}。` }],
    findings: [{ unitId: "partial", issueType: "mechanism_misgrouping",
      level: "confirmed_mismatch", quote: clearQuote, paperIds: ["2610.34965"] }] });
  assert.ok(comparison.detected.includes("red_team_misgrouped_as_gate"));
  assert.ok(comparison.unassessed.includes("consensus_scope_control"));
  assert.equal(comparison.missed.length, 0);
});

test("unadjudicated candidates are unassessed rather than missed or clean", () => {
  const consensus = "两文共同说明经典谱分析对LLM群体的预测力需要按智能体自身的偏移与消息依赖重新校准";
  const comparison = compareFinalReportClaimPilot({
    traceId: latest,
    unitResults: [
      { unitId: "clear", status: "completed", text: clearQuote },
      { unitId: "consensus", status: "completed", text: consensus },
      { unitId: "control", status: "completed", text: controlQuote }
    ],
    findings: [],
    unadjudicatedFindings: [
      { unitId: "clear", quote: clearQuote },
      { unitId: "consensus", quote: consensus }
    ]
  });
  assert.ok(comparison.unassessed.includes("red_team_misgrouped_as_gate"));
  assert.ok(comparison.unassessed.includes("different_consensus_results_control"));
  assert.ok(!comparison.missed.includes("red_team_misgrouped_as_gate"));
  assert.ok(!comparison.falseWarnings.includes("different_consensus_results_control"));
  assert.ok(!comparison.unassessed.includes("consensus_scope_control"));
});

test("a completed finding is not hidden by another unresolved candidate on the same quote", () => {
  const comparison = compareFinalReportClaimPilot({
    traceId: latest,
    unitResults: [
      { unitId: "clear", status: "completed", text: clearQuote },
      { unitId: "control", status: "completed", text: controlQuote }
    ],
    findings: [
      { unitId: "clear", issueType: "mechanism_misgrouping", level: "confirmed_mismatch",
        quote: clearQuote, paperIds: ["2610.34965"] },
      { unitId: "control", issueType: "mechanism_misgrouping", level: "insufficient_support",
        quote: controlQuote, paperIds: ["2610.34965"] }
    ],
    unadjudicatedFindings: [
      { unitId: "clear", quote: clearQuote },
      { unitId: "control", quote: controlQuote }
    ]
  });
  assert.ok(comparison.detected.includes("red_team_misgrouped_as_gate"));
  assert.ok(comparison.falseWarnings.includes("consensus_scope_control"));
  assert.ok(!comparison.unassessed.includes("red_team_misgrouped_as_gate"));
  assert.ok(!comparison.unassessed.includes("consensus_scope_control"));
});

test("pilot comparison reports a confirmed error on a supported control", () => {
  const comparison = compareFinalReportClaimPilot({
    traceId: latest,
    unitResults: [{ unitId: "control", status: "completed", text: controlQuote }],
    findings: [{ unitId: "control", level: "confirmed_mismatch", quote: controlQuote, paperIds: ["2610.37699"] }]
  });
  assert.deepEqual(comparison.falseConfirmed, ["consensus_scope_control"]);
  assert.deepEqual(comparison.falseWarnings, ["consensus_scope_control"]);
});

test("pilot comparison tracks softer false warnings on source-supported numbers", () => {
  const comparison = compareFinalReportClaimPilot({
    traceId: "weekly-report-trace-0eb4b116-e987-4cf4-b0b7-6a05b6651a18",
    unitResults: [{ unitId: "trend", status: "completed", text: "跨城掩码恢复取得 R²=0.75" }],
    findings: [{ unitId: "trend", issueType: "unsupported_trend", level: "insufficient_support", quote: "跨城掩码恢复取得 R²=0.75", paperIds: ["2609.08482"] }]
  });
  assert.deepEqual(comparison.falseWarnings, ["chart_cross_city_r2_control"]);
  assert.deepEqual(comparison.falseConfirmed, []);
});

test("pilot comparison does not credit a different claim in the same observation", () => {
  const comparison = compareFinalReportClaimPilot({
    traceId: "weekly-report-trace-d243b3e4-34eb-4e2a-a8ee-5eb21af49ccb",
    unitResults: [{ unitId: "observation", status: "completed", text: "三项工作采用同一机制思路。三者均把安全或正确性约束从模型推理转移到外部运行时机制。" }],
    findings: [{ unitId: "observation", issueType: "mechanism_misgrouping", level: "insufficient_support", quote: "三者均把安全或正确性约束从模型推理转移到外部运行时机制。", paperIds: ["2610.20780"] }]
  });
  assert.deepEqual(comparison.borderline, []);
});

test("clear trend requires all labeled papers, not just one plus an unrelated paper", () => {
  const comparison = compareFinalReportClaimPilot({
    traceId: "weekly-report-trace-aa043006-d961-480f-8390-2646b3e97faa",
    unitResults: [{ unitId: "trend", status: "completed", text: "无标签异常检测趋成熟" }],
    findings: [{
      unitId: "trend", issueType: "unsupported_trend", level: "insufficient_support",
      quote: "无标签异常检测趋成熟", paperIds: ["2610.01223", "2610.00430"]
    }]
  });
  assert.deepEqual(comparison.detected, []);
  assert.deepEqual(comparison.missed, ["maturity_claim_from_two_domains"]);
});
