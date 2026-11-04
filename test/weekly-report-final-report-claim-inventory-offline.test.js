import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runOfflineFinalReportClaimInventoryComparison } from "../scripts/run-final-report-claim-inventory-offline.mjs";

const traceId = "weekly-report-trace-aa043006-d961-480f-8390-2646b3e97faa";
const caseIds = ["maturity_claim_from_two_domains"];
const paperIds = ["2610.01223", "2609.20129"];
const markdown = [
  "# 周报", "## 本周趋势判断", "- **趋势 2｜无标签异常检测趋成熟（发展中）**",
  "  - 变化：两篇研究测试了不同对象。"
].join("\n");
const field = (text) => ({ text, evidenceRefs: ["method:0"] });

const makeTrace = async () => {
  const traceRoot = await mkdtemp(join(tmpdir(), "claim-inventory-ab-"));
  const directory = join(traceRoot, traceId);
  await mkdir(directory);
  const selected = paperIds.map((id) => ({ paper: { id, title: `Paper ${id}` } }));
  const succeeded = paperIds.map((paperId) => ({ paperId, paperDraft: { paperId,
    researchProblem: field("研究异常检测。"), methodFramework: field("提出无标签方法。"),
    experimentsAndResults: field("在数据集上比较。"),
    limitationsAndConstraints: [field("仅在已测数据上成立。")],
    readingValue: { whyWorthReading: field("说明方法边界。"), evidenceBoundary: field("不外推未测场景。") }
  } }));
  const evidence = paperIds.map((paperId) => ({ paper: { id: paperId }, evidenceCard: {
    paperId, method: { sources: [{ sourceId: `${paperId}:S1:U000`,
      section: "Method", excerpt: `source ${paperId}` }] }
  } }));
  await Promise.all([
    writeFile(join(directory, "assembled-report.json"), JSON.stringify({ markdown })),
    writeFile(join(directory, "selection-artifacts.json"), JSON.stringify({ selected })),
    writeFile(join(directory, "paper-drafts.json"), JSON.stringify({ succeeded })),
    writeFile(join(directory, "evidence-artifacts.json"), JSON.stringify({ succeeded: evidence }))
  ]);
  return { traceRoot, directory };
};

const noIssue = async (prompt, options) => {
  const request = JSON.parse(prompt);
  if (options.role === "final_report_claim_inventory") return JSON.stringify({
    unitId: request.unit.unitId,
    spans: request.spans.map(({ spanId }) => ({
      spanId, claims: [], noTargetReason: "该段没有目标跨论文断言。"
    }))
  });
  return JSON.stringify({ unitId: request.unit.unitId,
    verdict: "no_target_issue", findings: [] });
};

test("paired inventory comparison alternates order and preserves the Trace", async () => {
  const { traceRoot, directory } = await makeTrace();
  const before = await readdir(directory);
  const outputPath = join(traceRoot, "new-diagnostic.json");
  const roles = [];
  const result = await runOfflineFinalReportClaimInventoryComparison({
    traceRoot, caseIds, rounds: 2, outputPath,
    callModel: async (prompt, options) => {
      roles.push(options.role);
      assert.ok(JSON.stringify(JSON.parse(prompt)).includes(markdown.split("\n")[2]));
      return noIssue(prompt, options);
    }
  });
  assert.deepEqual(result.reports[0].rounds.map((round) => round.callOrder), [
    ["control", "experiment"], ["experiment", "control"]
  ]);
  assert.deepEqual(roles, [
    "final_report_claim_evaluation", "final_report_claim_inventory",
    "final_report_claim_inventory", "final_report_claim_evaluation"
  ]);
  assert.equal(result.callsUsed, 4);
  assert.deepEqual(result.reports[0].rounds[0].control.comparison.unassessed, []);
  assert.deepEqual(result.reports[0].rounds[0].experiment.comparison.unassessed, []);
  assert.deepEqual(result.reports[0].rounds[0].control.comparison.missed, caseIds);
  assert.equal(result.reports[0].rounds[0].experiment.inventoryCoverage.status, "missed");
  assert.equal(result.reports[0].rounds[0].experiment.missStage, "inventory");
  assert.equal(JSON.parse(await readFile(outputPath, "utf8")).scope, "claim_inventory_ab");
  assert.deepEqual(await readdir(directory), before);
});

test("a repaired Trace is refused without a model request", async () => {
  const { traceRoot, directory } = await makeTrace();
  await writeFile(join(directory, "repair-result.json"), "{}");
  let calls = 0;
  const result = await runOfflineFinalReportClaimInventoryComparison({ traceRoot, caseIds, rounds: 1,
    outputPath: join(traceRoot, "stale-diagnostic.json"),
    callModel: async () => { calls += 1; throw new Error("should not call"); } });
  assert.equal(calls, 0);
  assert.equal(result.reports[0].rounds[0].control.status, "incomplete");
  assert.equal(result.reports[0].rounds[0].experiment.status, "incomplete");
});

test("a selected-paper and Evidence Card version conflict is refused before either arm calls the model", async () => {
  const { traceRoot, directory } = await makeTrace();
  const selectionPath = join(directory, "selection-artifacts.json");
  const evidencePath = join(directory, "evidence-artifacts.json");
  const selection = JSON.parse(await readFile(selectionPath, "utf8"));
  selection.selected[0].reviewResult = { paperId: `${paperIds[0]}v1` };
  const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
  evidence.succeeded[0].paper.id = `${paperIds[0]}v2`;
  await writeFile(selectionPath, JSON.stringify(selection));
  await writeFile(evidencePath, JSON.stringify(evidence));
  let calls = 0;
  const result = await runOfflineFinalReportClaimInventoryComparison({ traceRoot, caseIds,
    rounds: 1, outputPath: join(traceRoot, "version-conflict.json"),
    callModel: async () => { calls += 1; throw new Error("should not call"); } });
  assert.equal(calls, 0);
  assert.equal(result.reports[0].rounds[0].control.reason, "paper_version_mismatch");
  assert.equal(result.reports[0].rounds[0].experiment.reason, "paper_version_mismatch");
});

test("exclusive output creation leaves an existing diagnostic untouched", async () => {
  const { traceRoot } = await makeTrace();
  const outputPath = join(traceRoot, "existing.json");
  await writeFile(outputPath, "keep");
  await assert.rejects(runOfflineFinalReportClaimInventoryComparison({
    traceRoot, caseIds, rounds: 1, outputPath, callModel: noIssue
  }), { code: "EEXIST" });
  assert.equal(await readFile(outputPath, "utf8"), "keep");
});

test("model errors are redacted and call exhaustion is not a clean arm", async () => {
  const { traceRoot } = await makeTrace();
  const errorPath = join(traceRoot, "error.json");
  const errored = await runOfflineFinalReportClaimInventoryComparison({
    traceRoot, caseIds, rounds: 1, outputPath: errorPath,
    callModel: async () => { throw new Error("Authorization: Bearer example-token"); }
  });
  assert.equal(errored.reports[0].rounds[0].control.status, "incomplete");
  assert.equal((await readFile(errorPath, "utf8")).includes("example-token"), false);
  const exhausted = await runOfflineFinalReportClaimInventoryComparison({
    traceRoot, caseIds, rounds: 2, maxCalls: 1,
    outputPath: join(traceRoot, "exhausted.json"), callModel: noIssue
  });
  assert.equal(exhausted.callsUsed, 1);
  assert.equal(exhausted.reports[0].rounds.length, 2);
  assert.equal(exhausted.reports[0].rounds[0].experiment.reason, "call_budget_exceeded");
  assert.equal(exhausted.reports[0].rounds[1].control.status, "incomplete");
});

test("a model-side abort is not reported as call-budget exhaustion", async () => {
  const { traceRoot } = await makeTrace();
  const result = await runOfflineFinalReportClaimInventoryComparison({ traceRoot,
    caseIds, rounds: 1, maxCalls: 60, outputPath: join(traceRoot, "abort.json"),
    callModel: async () => { const error = new Error("request cancelled");
      error.name = "AbortError"; throw error; } });
  assert.equal(result.reports[0].rounds[0].control.reason, "model_aborted");
  assert.equal(result.reports[0].rounds[0].experiment.reason, "model_aborted");
  assert.equal(result.callsUsed, 2);
});

test("inventory comparison cannot raise its stage call cap above 60", async () => {
  const { traceRoot } = await makeTrace();
  await assert.rejects(runOfflineFinalReportClaimInventoryComparison({ traceRoot,
    caseIds, rounds: 1, maxCalls: 61, outputPath: join(traceRoot, "over-cap.json"),
    callModel: noIssue }), { name: "RangeError" });
});

test("a partial valid finding is retained but the case remains unassessed for acceptance", async () => {
  const { traceRoot } = await makeTrace();
  const result = await runOfflineFinalReportClaimInventoryComparison({ traceRoot, caseIds,
    rounds: 1, outputPath: join(traceRoot, "partial.json"),
    callModel: async (prompt, options) => {
      const request = JSON.parse(prompt);
      if (options.role === "final_report_claim_inventory") return JSON.stringify({
        unitId: request.unit.unitId,
        spans: request.spans.map(({ spanId }, index) => ({ spanId,
          claims: [{ quote: index ? "两篇研究测试了不同对象。" : "无标签异常检测趋成熟",
            claimKind: index ? "other_cross_paper" : "trend_or_status", paperIds }],
          noTargetReason: "" }))
      });
      if (options.role === "final_report_claim_evaluation" && request.targetQuote) {
        if (request.targetQuote.includes("两篇研究")) throw new Error("model unavailable");
        return JSON.stringify({ unitId: request.unit.unitId, verdict: "finding", findings: [{
          issueType: "unsupported_trend", level: "insufficient_support",
          quote: "无标签异常检测趋成熟", paperIds,
          evidenceIds: paperIds.map((id) => `${id}:methodFramework`),
          reason: "两篇研究的对象不同，不能推出整个领域趋成熟。",
          suggestedEdit: "只描述已测方法的结果。"
        }] });
      }
      return JSON.stringify({ unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] });
    } });
  const experiment = result.reports[0].rounds[0].experiment;
  assert.equal(experiment.status, "incomplete");
  assert.equal(experiment.candidateFindings.length, 1);
  assert.deepEqual(experiment.observedComparison.detected, caseIds);
  assert.deepEqual(experiment.comparison.detected, []);
  assert.deepEqual(experiment.comparison.unassessed, caseIds);
  assert.equal(result.status, "incomplete");
});

test("a listed target with no finding is attributed to claim evaluation, not inventory", async () => {
  const { traceRoot } = await makeTrace();
  const result = await runOfflineFinalReportClaimInventoryComparison({ traceRoot, caseIds,
    rounds: 1, outputPath: join(traceRoot, "listed-but-missed.json"),
    callModel: async (prompt, options) => {
      const request = JSON.parse(prompt);
      if (options.role === "final_report_claim_inventory") return JSON.stringify({
        unitId: request.unit.unitId,
        spans: request.spans.map(({ spanId }, index) => ({ spanId,
          claims: index ? [] : [{ quote: "无标签异常检测趋成熟",
            claimKind: "trend_or_status", paperIds }],
          noTargetReason: index ? "本段说明研究边界。" : "" }))
      });
      return JSON.stringify({ unitId: request.unit.unitId,
        verdict: "no_target_issue", findings: [] });
    } });
  const experiment = result.reports[0].rounds[0].experiment;
  assert.equal(experiment.status, "completed");
  assert.equal(experiment.inventoryCoverage.status, "listed");
  assert.deepEqual(experiment.comparison.missed, caseIds);
  assert.equal(experiment.missStage, "claim_evaluation");
});
