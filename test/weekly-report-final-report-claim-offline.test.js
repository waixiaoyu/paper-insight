import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import {
  formatFinalReportClaimPilotSummary,
  runOfflineFinalReportClaimPilot
} from "../scripts/run-final-report-claim-evaluation-offline.mjs";

const traceId = "fixture-trace";
const paperId = "2610.34965";
const markdown = "# 周报\n## 报告导读\n两篇研究处理不同问题。\n## 本周研究观察\n- **观察 1｜方法**\n  - 发现：两篇研究方法不同。";
const draftField = (text) => ({ text, evidenceRefs: ["method:0"] });

const makeTrace = async () => {
  const root = await mkdtemp(join(tmpdir(), "claim-pilot-"));
  const trace = join(root, traceId);
  await mkdir(trace);
  const draft = {
    paperId,
    paperDraft: {
      paperId,
      researchProblem: draftField("研究不同问题。"),
      methodFramework: draftField("提出独立方法。"),
      experimentsAndResults: draftField("实验测得差异。"),
      limitationsAndConstraints: [draftField("仅受控验证。")],
      readingValue: {
        whyWorthReading: draftField("理解方法差异。"),
        evidenceBoundary: draftField("不外推真实部署。")
      }
    }
  };
  const evidence = {
    paper: { id: paperId },
    evidenceCard: {
      paperId,
      method: { sources: [{ sourceId: `${paperId}:S1:U000`, section: "Method", excerpt: "source" }] }
    }
  };
  await Promise.all([
    writeFile(join(trace, "assembled-report.json"), JSON.stringify({ markdown })),
    writeFile(join(trace, "selection-artifacts.json"), JSON.stringify({ selected: [{ paper: { id: paperId, title: "Paper" } }] })),
    writeFile(join(trace, "paper-drafts.json"), JSON.stringify({ succeeded: [draft] })),
    writeFile(join(trace, "evidence-artifacts.json"), JSON.stringify({ succeeded: [evidence] }))
  ]);
  return { root, trace };
};

test("offline claim pilot isolates a failed unit and runs two independent rounds", async () => {
  const { root, trace } = await makeTrace();
  const before = await readdir(trace);
  const outputPath = join(root, "new-diagnostic.json");
  let requests = 0;
  const result = await runOfflineFinalReportClaimPilot({
    traceRoot: root, traceIds: [traceId], rounds: 2, outputPath,
    callModel: async (prompt) => {
      requests += 1;
      const unitId = JSON.parse(prompt).unit.unitId;
      return JSON.stringify({
        unitId: requests <= 2 ? "wrong-unit" : unitId,
        verdict: "no_target_issue", findings: []
      });
    }
  });
  assert.equal(result.reports[0].rounds.length, 2);
  assert.equal(result.reports[0].rounds[0].status, "incomplete");
  assert.equal(result.reports[0].rounds[0].failedUnits.length, 1);
  assert.equal(result.reports[0].rounds[0].units.filter((unit) => unit.status === "completed").length, 1);
  assert.equal(result.reports[0].rounds[1].status, "completed");
  assert.equal(requests, 5);
  assert.deepEqual(await readdir(trace), before);
  assert.equal(JSON.parse(await readFile(outputPath, "utf8")).reports.length, 1);
});

test("offline claim pilot refuses stale repaired artifacts without model calls", async () => {
  const { root, trace } = await makeTrace();
  await writeFile(join(trace, "repair-result.json"), "{}");
  let requests = 0;
  const result = await runOfflineFinalReportClaimPilot({
    traceRoot: root, traceIds: [traceId], rounds: 2,
    outputPath: join(root, "stale-diagnostic.json"),
    callModel: async () => { requests += 1; throw new Error("should not run"); }
  });
  assert.equal(requests, 0);
  assert.deepEqual(result.reports[0].rounds.map((round) => round.reason), ["artifact_version_unverified", "artifact_version_unverified"]);
});

test("offline claim pilot never overwrites an existing diagnostic", async () => {
  const { root } = await makeTrace();
  const outputPath = join(root, "existing-diagnostic.json");
  await writeFile(outputPath, "keep this file");
  await assert.rejects(runOfflineFinalReportClaimPilot({
    traceRoot: root, traceIds: [traceId], rounds: 1, outputPath,
    callModel: async (prompt) => JSON.stringify({ unitId: JSON.parse(prompt).unit.unitId, verdict: "no_target_issue", findings: [] })
  }), { code: "EEXIST" });
  assert.equal(await readFile(outputPath, "utf8"), "keep this file");
});

const firstPassWithCandidate = (prompt) => {
  const { unit } = JSON.parse(prompt);
  if (unit.section !== "observation") {
    return JSON.stringify({ unitId: unit.unitId, verdict: "no_target_issue", findings: [] });
  }
  return JSON.stringify({ unitId: unit.unitId, verdict: "finding", findings: [{
    issueType: "mechanism_misgrouping", level: "insufficient_support",
    quote: "两篇研究方法不同。", paperIds: [paperId],
    evidenceIds: [`${paperId}:methodFramework`],
    reason: "需要核对两篇研究的方法关系。", suggestedEdit: "分别描述方法。"
  }] });
};

test("offline claim pilot keeps first-pass candidates separate from dismissed adjudications", async () => {
  const { root, trace } = await makeTrace();
  const before = await readdir(trace);
  const outputPath = join(root, "two-stage-diagnostic.json");
  const result = await runOfflineFinalReportClaimPilot({
    traceRoot: root, traceIds: [traceId], rounds: 2, outputPath,
    callModel: async (prompt, options) => options.role === "final_report_claim_adjudication"
      ? JSON.stringify({
        candidateId: JSON.parse(prompt).candidateId, verdict: "dismiss",
        reason: "原文只支持不同方法的主题并列。", sourceIds: [`${paperId}:S1:U000`]
      })
      : firstPassWithCandidate(prompt)
  });
  for (const round of result.reports[0].rounds) {
    assert.equal(round.status, "completed");
    assert.equal(round.candidateFindings.length, 1);
    assert.equal(round.candidateFindings[0].quote, "两篇研究方法不同。");
    assert.equal(round.findings.length, 0);
    assert.equal(round.dismissedFindings.length, 1);
    assert.equal(round.dismissedFindings[0].quote, "两篇研究方法不同。");
    assert.ok(round.firstPassComparison);
    assert.ok(round.comparison);
    assert.equal(round.calls.filter((call) => call.stage === "candidate").length, 2);
    assert.equal(round.calls.filter((call) => call.stage === "adjudication").length, 1);
    assert.ok(round.stageDurationsMs.firstPass >= 0);
    assert.ok(round.stageDurationsMs.adjudication >= 0);
    assert.equal(round.units[1].candidateFindings.length, 1);
    assert.equal(Object.hasOwn(round.units[1], "findings"), false);
  }
  assert.deepEqual(await readdir(trace), before);
  const saved = JSON.parse(await readFile(outputPath, "utf8")).reports[0].rounds[0];
  assert.equal(saved.findings.length, 0);
  assert.equal(saved.candidateFindings[0].quote, "两篇研究方法不同。");
});

test("offline claim pilot records a redacted incomplete adjudication without changing traces", async () => {
  const { root, trace } = await makeTrace();
  const before = await readdir(trace);
  const outputPath = join(root, "error-diagnostic.json");
  const result = await runOfflineFinalReportClaimPilot({
    traceRoot: root, traceIds: [traceId], rounds: 1, outputPath,
    callModel: async (prompt, options) => {
      if (options.role !== "final_report_claim_adjudication") return firstPassWithCandidate(prompt);
      throw new Error("Authorization: Bearer example-token");
    }
  });
  const round = result.reports[0].rounds[0];
  assert.equal(round.status, "incomplete");
  assert.equal(round.candidateFindings.length, 1);
  assert.equal(round.unadjudicatedFindings.length, 1);
  assert.equal(round.findings.length, 0);
  assert.equal(round.calls.at(-1).errorName, "ModelCallError");
  assert.doesNotMatch(await readFile(outputPath, "utf8"), /example-token|Authorization|Bearer/u);
  assert.deepEqual(await readdir(trace), before);
});

test("console summary reports all false warnings, not only confirmed mismatches", () => {
  const summary = formatFinalReportClaimPilotSummary({
    traceId,
    rounds: [{
      round: 1, status: "completed",
      firstPassComparison: { detected: [] },
      comparison: { detected: [], missed: [], falseWarnings: ["supported_control"], falseConfirmed: [] },
      failedUnits: [], unadjudicatedFindings: [], calls: [], durationMs: 10
    }]
  });
  assert.match(summary, /误报 1/u);
  assert.match(summary, /明确错配误报 0/u);
});
