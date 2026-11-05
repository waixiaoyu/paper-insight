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

const makeIndependentSupportedTrace = async () => {
  const traceRoot = await mkdtemp(join(tmpdir(), "claim-batch-supported-"));
  const directory = join(traceRoot,
    "weekly-report-trace-d243b3e4-34eb-4e2a-a8ee-5eb21af49ccb");
  await mkdir(directory);
  const ids = ["2610.18927", "2610.16067"];
  const markdown = ["# 周报", "## 本周研究观察",
    "- **观察 1｜评分需运行时验证校准**",
    "  - 发现：两项研究均显示 Agent 的静态审计结果与基准评分不能直接等同于真实运行表现：一项记录成功率从 94.3% 修正为 65.5%；另一项分析静态技能缺陷的运行后果。",
    "  - 适用边界：两篇研究都只在各自受控任务中验证。"].join("\n");
  const selected = ids.map((id) => ({ paper: { id, title: `Paper ${id}` } }));
  const succeeded = ids.map((paperId) => ({ paperId, paperDraft: { paperId,
    researchProblem: field("研究评测可信度。"), methodFramework: field("比较静态检查与运行结果。"),
    experimentsAndResults: field("运行验证显示差异。"),
    limitationsAndConstraints: [field("仅在受控条件下成立。")],
    readingValue: { whyWorthReading: field("帮助理解评测边界。"),
      evidenceBoundary: field("不得外推其他基准。") }
  } }));
  const evidence = ids.map((paperId) => ({ paper: { id: paperId }, evidenceCard: {
    paperId, method: { sources: [{ sourceId: `${paperId}:S1:U000`,
      section: "Method", excerpt: `source ${paperId}` }] }
  } }));
  await Promise.all([
    writeFile(join(directory, "assembled-report.json"), JSON.stringify({ markdown })),
    writeFile(join(directory, "selection-artifacts.json"), JSON.stringify({ selected })),
    writeFile(join(directory, "paper-drafts.json"), JSON.stringify({ succeeded })),
    writeFile(join(directory, "evidence-artifacts.json"), JSON.stringify({ succeeded: evidence }))
  ]);
  return { traceRoot };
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

test("an independent supported observation uses its own Trace without changing old labels", async () => {
  const { traceRoot } = await makeIndependentSupportedTrace();
  const targetQuote = "两项研究均显示 Agent 的静态审计结果与基准评分不能直接等同于真实运行表现";
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: ["runtime_scoring_support_control"], phase: "semantic", rounds: 1,
    outputPath: join(traceRoot, "independent-supported.json"),
    callModel: async (prompt, options) => {
      const request = JSON.parse(prompt);
      if (options.role === "final_report_claim_inventory") return {
        unitId: request.unit.unitId,
        spans: request.spans.map((span) => ({ spanId: span.spanId,
          claims: span.text.includes(targetQuote) ? [{ quote: targetQuote,
            claimKind: "other_cross_paper", paperIds: ["2610.18927", "2610.16067"] }] : [],
          noTargetReason: span.text.includes(targetQuote) ? "" : "该段没有目标跨论文断言。" }))
      };
      if (options.role === "final_report_claim_batch_evaluation") return { rows:
        request.claims.map(({ claimId }) => ({ claimId, verdict: "no_target_issue", findings: [] })) };
      return { unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] };
    } });
  assert.equal(result.status, "completed");
  assert.equal(result.reports[0].label, "supported_negative");
  assert.equal(result.reports[0].rounds[0].experiment.inventoryCoverage, "listed");
  assert.equal(result.reports[0].rounds[0].experiment.assessment, "no_target_issue");
});

test("an equivalent red-team sentence counts as the same supported misgrouping", async () => {
  const { traceRoot } = await restoreTraceSnapshot();
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    phase: "semantic", rounds: 1, caseIds: ["red_team_misgrouped_as_gate"],
    outputPath: join(traceRoot, "red-team-alternate-quote.json"),
    callModel: async (prompt, options) => {
      const request = JSON.parse(prompt);
      if (options.role === "final_report_claim_inventory") return {
        unitId: request.unit.unitId,
        spans: request.spans.map((span) => ({ spanId: span.spanId,
          claims: span.text.includes("三者都把安全边界放在动作执行前")
            ? [{ quote: "三者都把安全边界放在动作执行前的最后环节而非生成阶段",
              claimKind: "shared_mechanism",
              paperIds: ["2610.34965", "2605.02697", "2610.38620"] }] : [],
          noTargetReason: span.text.includes("三者都把安全边界放在动作执行前")
            ? "" : "该段没有目标跨论文断言。" }))
      };
      if (options.role === "final_report_claim_batch_evaluation") return { rows:
        request.claims.map(({ claimId }) => ({ claimId, verdict: "finding", findings: [{
          issueType: "mechanism_misgrouping", level: "confirmed_mismatch",
          quote: "三者都把安全边界放在动作执行前的最后环节而非生成阶段",
          paperIds: ["2610.34965"], evidenceIds: ["2610.34965:methodFramework"],
          reason: "红队论文描述攻击评估循环，不是执行前核验层。",
          suggestedEdit: "将红队论文与执行前拦截方法分开描述。"
        }] })) };
      return { unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] };
    } });
  const experiment = result.reports[0].rounds[0].experiment;
  assert.equal(experiment.status, "completed");
  assert.equal(experiment.inventoryCoverage, "listed");
  assert.equal(experiment.assessment, "detected");
});

test("a short overlapping phrase cannot prove the full red-team claim was checked", async () => {
  const { traceRoot } = await restoreTraceSnapshot();
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    phase: "semantic", rounds: 1, caseIds: ["red_team_misgrouped_as_gate"],
    outputPath: join(traceRoot, "red-team-short-fragment.json"),
    callModel: async (prompt, options) => {
      const request = JSON.parse(prompt);
      if (options.role === "final_report_claim_inventory") return {
        unitId: request.unit.unitId,
        spans: request.spans.map((span, index) => ({ spanId: span.spanId,
          claims: index === 0 ? [{ quote: "动作执行前", claimKind: "shared_mechanism",
            paperIds: ["2610.34965", "2605.02697"] }] : [],
          noTargetReason: index === 0 ? "" : "该段没有目标跨论文断言。" }))
      };
      if (options.role === "final_report_claim_batch_evaluation") return { rows:
        request.claims.map(({ claimId }) => ({ claimId, verdict: "finding", findings: [{
          issueType: "mechanism_misgrouping", level: "confirmed_mismatch",
          quote: "动作执行前", paperIds: ["2610.34965"],
          evidenceIds: ["2610.34965:methodFramework"],
          reason: "这篇论文不是执行前核验。", suggestedEdit: "明确研究对象。"
        }] })) };
      return { unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] };
    } });
  const experiment = result.reports[0].rounds[0].experiment;
  assert.equal(experiment.status, "completed");
  assert.equal(experiment.inventoryCoverage, "not_listed");
  assert.equal(experiment.assessment, "not_listed");
});

test("a clear-positive review warning is not misreported as no detection", async () => {
  const { traceRoot } = await restoreTraceSnapshot();
  const targetQuote = "三者都把安全边界放在动作执行前的最后环节而非生成阶段";
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    phase: "semantic", rounds: 1, caseIds: ["red_team_misgrouped_as_gate"],
    outputPath: join(traceRoot, "red-team-review-warning.json"),
    callModel: async (prompt, options) => {
      const request = JSON.parse(prompt);
      if (options.role === "final_report_claim_inventory") return {
        unitId: request.unit.unitId,
        spans: request.spans.map((span) => ({ spanId: span.spanId,
          claims: span.text.includes(targetQuote)
            ? [{ quote: targetQuote, claimKind: "shared_mechanism",
              paperIds: ["2610.34965", "2605.02697", "2610.38620"] }] : [],
          noTargetReason: span.text.includes(targetQuote)
            ? "" : "该段没有目标跨论文断言。" }))
      };
      if (options.role === "final_report_claim_batch_evaluation") return { rows:
        request.claims.map(({ claimId }) => ({ claimId, verdict: "needs_review", findings: [{
          issueType: "mechanism_misgrouping", level: "needs_review", quote: targetQuote,
          paperIds: ["2610.34965"], evidenceIds: ["2610.34965:methodFramework"],
          reason: "红队论文与执行前核验的机制不同，需要人工复核。",
          suggestedEdit: "分开描述两类方法。"
        }] })) };
      return { unitId: request.unit.unitId, verdict: "no_target_issue", findings: [] };
    } });
  assert.equal(result.reports[0].rounds[0].experiment.status, "completed");
  assert.equal(result.reports[0].rounds[0].experiment.assessment, "needs_review");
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

test("an inventory abort retains the earlier format failure in the call ledger", async () => {
  const { traceRoot } = await makeTrace();
  let calls = 0;
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "cost", maxCalls: 20,
    outputPath: join(traceRoot, "inventory-abort-ledger.json"),
    callModel: async (prompt, options) => {
      if (options.role !== "final_report_claim_inventory") return cleanModel(prompt, options);
      calls += 1;
      if (calls === 1) return { unitId: JSON.parse(prompt).unit.unitId, spans: [] };
      const error = new Error("request cancelled");
      error.name = "AbortError";
      throw error;
    } });
  assert.equal(result.status, "incomplete");
  assert.equal(result.callsUsed, 2);
  assert.equal(result.callLedger[0].outcome, "format_failed");
  assert.equal(result.callLedger[0].validationField, "spans");
  assert.equal(result.callLedger[1].outcome, "aborted");
});

test("a per-claim repair abort retains its first validation failure in the ledger", async () => {
  const { traceRoot } = await makeTrace();
  let claimCalls = 0;
  const result = await runOfflineFinalReportClaimBatchComparison({ traceRoot,
    caseIds: [caseId], phase: "cost", maxCalls: 20,
    outputPath: join(traceRoot, "per-claim-abort-ledger.json"),
    callModel: async (prompt, options) => {
      if (options.role !== "final_report_claim_evaluation") return cleanModel(prompt, options);
      claimCalls += 1;
      if (claimCalls === 1) return { unitId: "wrong", verdict: "no_target_issue", findings: [] };
      const error = new Error("request cancelled");
      error.name = "AbortError";
      throw error;
    } });
  const calls = result.callLedger.filter((entry) => entry.arm === "per_claim");
  assert.equal(result.status, "incomplete");
  assert.equal(calls.length, 2);
  assert.equal(calls[0].outcome, "format_failed");
  assert.equal(calls[0].validationField, "unitId");
  assert.equal(calls[1].outcome, "aborted");
  assert.equal(result.callsUsed, result.callLedger.length);
});
