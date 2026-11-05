import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runOfflineFinalReportClaimBatchComparison } from
  "../scripts/run-final-report-claim-batch-offline.mjs";
import { loadCase } from "../scripts/run-final-report-claim-inventory-offline.mjs";

const traceId = "weekly-report-trace-aa043006-d961-480f-8390-2646b3e97faa";
const caseId = "maturity_claim_from_two_domains";
const paperIds = ["2610.01223", "2609.20129"];
const markdown = ["# 周报", "## 本周趋势判断",
  "- **趋势 2｜无标签异常检测趋成熟（发展中）**",
  "  - 变化：两篇研究测试了不同对象。"].join("\n");
const field = (text) => ({ text, evidenceRefs: ["method:0"] });

const makeTrace = async () => {
  const traceRoot = await mkdtemp(join(tmpdir(), "claim-batch-ab-"));
  const directory = join(traceRoot, traceId);
  await mkdir(directory);
  const selected = paperIds.map((id) => ({ paper: { id, title: `Paper ${id}` } }));
  const succeeded = paperIds.map((paperId) => ({ paperId, paperDraft: { paperId,
    researchProblem: field("研究异常检测。"), methodFramework: field("提出无标签方法。"),
    experimentsAndResults: field("在数据集上比较。"),
    limitationsAndConstraints: [field("仅在已测数据上成立。")],
    readingValue: { whyWorthReading: field("说明方法边界。"),
      evidenceBoundary: field("不外推未测场景。") }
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

const cleanModel = async (prompt, options) => {
  const request = JSON.parse(prompt);
  if (options.role === "final_report_claim_inventory") return { unitId: request.unit.unitId,
    spans: request.spans.map(({ spanId, text }) => ({ spanId,
      claims: [{ quote: text, claimKind: "trend_or_status", paperIds }],
      noTargetReason: "" })) };
  if (options.role === "final_report_claim_batch_evaluation") return { rows:
    request.claims.map(({ claimId }) => ({ claimId, verdict: "no_target_issue", findings: [] })) };
  return { unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] };
};

const restoreTraceSnapshot = async () => {
  const snapshot = JSON.parse(await readFile(new URL(
    "./fixtures/final-report-claim-batch-trace.json", import.meta.url), "utf8"));
  assert.equal(snapshot.schemaVersion, 1);
  const traceRoot = await mkdtemp(join(tmpdir(), "claim-batch-real-trace-"));
  for (const trace of snapshot.traces) {
    const directory = join(traceRoot, trace.traceId);
    await mkdir(directory);
    for (const [name, artifact] of Object.entries(trace.artifacts)) {
      await writeFile(join(directory, name), JSON.stringify(artifact));
    }
  }
  return { traceRoot, snapshot };
};

test("real Trace snapshot supports four-claim batch and a fifth sequential batch", async () => {
  const { traceRoot, snapshot } = await restoreTraceSnapshot();
  assert.equal(snapshot.traces.length, 2);
  for (const caseId of ["red_team_misgrouped_as_gate",
    "different_consensus_results_control", "maturity_claim_from_two_domains"]) {
    const loaded = await loadCase(traceRoot, caseId);
    assert.equal(loaded.status, "ready", `${caseId}: ${loaded.reason}`);
  }
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: ["red_team_misgrouped_as_gate"], phase: "cost", maxCalls: 20,
    outputPath: join(traceRoot, "real-trace-fixed-response.json"),
    callModel: async (prompt, options) => {
      const request = JSON.parse(prompt);
      if (options.role === "final_report_claim_inventory") return { unitId: request.unit.unitId,
        spans: request.spans.map((span, index) => ({ spanId: span.spanId,
          claims: index < 5 ? [{ quote: span.text,
            claimKind: "other_cross_paper", paperIds: request.selectedPaperIds.slice(0, 2) }] : [],
          noTargetReason: index < 5 ? "" : "该段没有目标跨论文断言。" })) };
      if (options.role === "final_report_claim_batch_evaluation") return { rows:
        request.claims.map(({ claimId }) => ({ claimId,
          verdict: "no_target_issue", findings: [] })) };
      return { unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] };
    } });
  assert.equal(result.reports[0].inventory.claims.length, 5);
  assert.equal(result.reports[0].status, "completed");
  assert.equal(result.reports[0].perClaim.calls.length, 5);
  assert.equal(result.reports[0].batched.calls.length, 2);
  assert.equal(result.callsUsed, result.callLedger.length);
});

test("all three versioned real Trace cases complete a fixed-response semantic round", async () => {
  const { traceRoot } = await restoreTraceSnapshot();
  let actualCalls = 0;
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    phase: "semantic", rounds: 1, maxCalls: 20,
    outputPath: join(traceRoot, "three-real-cases.json"),
    callModel: async (prompt, options) => {
      actualCalls += 1;
      const request = JSON.parse(prompt);
      if (options.role === "final_report_claim_inventory") return {
        unitId: request.unit.unitId,
        spans: request.spans.map((span, index) => ({ spanId: span.spanId,
          claims: index < 2 ? [{ quote: span.text,
            claimKind: "other_cross_paper", paperIds: request.selectedPaperIds.slice(0, 2) }] : [],
          noTargetReason: index < 2 ? "" : "该段没有目标跨论文断言。" }))
      };
      if (options.role === "final_report_claim_batch_evaluation") return { rows:
        request.claims.map(({ claimId }) => ({ claimId,
          verdict: "no_target_issue", findings: [] })) };
      return { unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] };
    } });
  assert.equal(result.status, "completed");
  assert.equal(result.reports.length, 3);
  assert.equal(result.callsUsed, actualCalls);
  assert.equal(result.callLedger.length, actualCalls);
  assert.equal(result.reports.every((report) => report.rounds[0].experiment.status === "completed"), true);
});

test("cost phase shares one inventory and uses fewer grouped calls", async () => {
  const { traceRoot } = await makeTrace();
  const outputPath = join(traceRoot, "cost.json");
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "cost", maxCalls: 20, callModel: cleanModel, outputPath });
  assert.equal(result.status, "completed");
  assert.equal(result.callsUsed, result.callLedger.length);
  assert.equal(result.reports[0].inventory.status, "completed");
  assert.ok(result.reports[0].perClaim.calls.length > result.reports[0].batched.calls.length);
  assert.equal(result.callLedger.filter((entry) => entry.stage === "final_report_claim_inventory").length, 1);
  assert.equal(JSON.parse(await readFile(outputPath, "utf8")).scope, "claim_batch_offline");
});

test("semantic phase alternates order and keeps borderline as an advisory distribution", async () => {
  const { traceRoot } = await makeTrace();
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "semantic", rounds: 2,
    outputPath: join(traceRoot, "semantic.json"), callModel: cleanModel });
  assert.deepEqual(result.reports[0].rounds.map((round) => round.callOrder), [
    ["control", "experiment"], ["experiment", "control"]
  ]);
  assert.equal(result.reports[0].label, "borderline");
  assert.equal(result.callsUsed, result.callLedger.length);
  assert.equal(result.reports[0].rounds[0].experiment.status, "completed");
  assert.equal(result.reports[0].rounds[0].experiment.assessment, "no_target_issue");
  assert.equal(Object.hasOwn(result, "publishDecision"), false);
});

test("budget and version failures remain incomplete and never look clean", async () => {
  const { traceRoot, directory } = await makeTrace();
  const capped = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "semantic", rounds: 2, maxCalls: 1,
    outputPath: join(traceRoot, "capped.json"), callModel: cleanModel });
  assert.equal(capped.status, "incomplete");
  assert.equal(capped.callsUsed, 1);
  assert.equal(capped.callLedger.length, 1);
  assert.equal(capped.reports[0].rounds[0].experiment.status, "incomplete");
  const selectionPath = join(directory, "selection-artifacts.json");
  const evidencePath = join(directory, "evidence-artifacts.json");
  const selection = JSON.parse(await readFile(selectionPath, "utf8"));
  selection.selected[0].reviewResult = { paperId: `${paperIds[0]}v1` };
  const evidence = JSON.parse(await readFile(evidencePath, "utf8"));
  evidence.succeeded[0].paper.id = `${paperIds[0]}v2`;
  await writeFile(selectionPath, JSON.stringify(selection));
  await writeFile(evidencePath, JSON.stringify(evidence));
  const stale = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "cost", outputPath: join(traceRoot, "stale.json"),
    callModel: async () => { throw new Error("must not call"); } });
  assert.equal(stale.callsUsed, 0);
  assert.equal(stale.reports[0].reason, "paper_version_mismatch");
});

test("diagnostics are exclusive and never persist model error messages", async () => {
  const { traceRoot } = await makeTrace();
  const outputPath = join(traceRoot, "error.json");
  const failed = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "semantic", rounds: 1, outputPath,
    callModel: async () => { throw new Error("Authorization: Bearer example-token"); } });
  assert.equal(failed.status, "incomplete");
  assert.equal(failed.callLedger.length, failed.callsUsed);
  assert.doesNotMatch(await readFile(outputPath, "utf8"), /example-token|Authorization|Bearer/u);
  await assert.rejects(runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "cost", outputPath, callModel: cleanModel }), { code: "EEXIST" });
});

test("phase caps cannot be raised beyond the approved experiment", async () => {
  const { traceRoot } = await makeTrace();
  await assert.rejects(runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "cost", maxCalls: 21, callModel: cleanModel }), RangeError);
  await assert.rejects(runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "semantic", maxCalls: 61, callModel: cleanModel }), RangeError);
});

test("call ledger distinguishes a response-format failure from a successful repair", async () => {
  const { traceRoot } = await makeTrace();
  let inventoryCalls = 0;
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "cost", maxCalls: 20,
    outputPath: join(traceRoot, "format-ledger.json"),
    callModel: async (prompt, options) => {
      if (options.role === "final_report_claim_inventory") {
        inventoryCalls += 1;
        if (inventoryCalls === 1) return { unitId: JSON.parse(prompt).unit.unitId, spans: [] };
      }
      return cleanModel(prompt, options);
    } });
  assert.equal(result.status, "completed");
  assert.equal(result.callLedger[0].outcome, "format_failed");
  assert.equal(result.callLedger[0].validationField, "spans");
  assert.equal(result.callLedger[1].outcome, "completed");
  assert.equal(result.callsUsed, result.callLedger.length);
});
