#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FINAL_REPORT_CLAIM_PILOT_BASELINE, compareFinalReportClaimPilot } from "../weekly-report/final-report-claim-baseline.js";
import { adjudicateFinalReportClaimFindings } from "../weekly-report/final-report-claim-adjudicator.js";
import { buildFinalReportClaimEvidence } from "../weekly-report/final-report-claim-evidence.js";
import { evaluateFinalReportClaimUnits } from "../weekly-report/final-report-claim-evaluator.js";
import { extractFinalReportClaimUnits } from "../weekly-report/final-report-claim-units.js";
import { buildFinalReportEvaluationInput } from "../weekly-report/final-report-evaluation-input.js";
import { findFinalReportPresentationDefects } from "../weekly-report/final-report-presentation.js";
import { redactTraceValue } from "../weekly-report/trace-store.js";

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

const diagnosticPath = () => resolve(
  "outputs",
  `final-report-claim-pilot-${new Date().toISOString().replace(/[:.]/gu, "-")}-${randomUUID().slice(0, 8)}.json`
);

const loadFailure = (error) => ({
  scope: "claim_pilot",
  status: "incomplete",
  reason: error?.reason || (error?.code === "ENOENT" ? "missing_artifact" : "artifact_invalid"),
  detail: error?.detail || (error?.code === "ENOENT"
    ? "历史周报缺少逐条评估所需的阶段产物。"
    : "历史周报的阶段产物无法解析。"),
  units: [],
  findings: [],
  failedUnits: [],
  calls: [],
  durationMs: 0
});

export const runOfflineFinalReportClaimPilot = async ({
  traceRoot = resolve(".cache", "weekly-report-traces"),
  traceIds = FINAL_REPORT_CLAIM_PILOT_BASELINE.map((entry) => entry.traceId),
  rounds = 2,
  callModel,
  outputPath = diagnosticPath()
} = {}) => {
  const reports = [];
  for (const traceId of traceIds) {
    const directory = join(traceRoot, traceId);
    let input;
    let units;
    let evidenceIndex;
    let failure;
    try {
      const traceFiles = await readdir(directory);
      if (traceFiles.some((name) => /^repair-result(?:-\d+)?\.json$/iu.test(name)
        || /^paper-drafts-admin-.*\.json$/iu.test(name))) {
        throw {
          reason: "artifact_version_unverified",
          detail: "该周报存在修正或管理员重试记录，无法确认初版逐篇工件与最终稿对应。"
        };
      }
      const [assembled, selection, drafts, evidence] = await Promise.all([
        readJson(join(directory, "assembled-report.json")),
        readJson(join(directory, "selection-artifacts.json")),
        readJson(join(directory, "paper-drafts.json")),
        readJson(join(directory, "evidence-artifacts.json"))
      ]);
      input = buildFinalReportEvaluationInput({
        markdown: assembled.markdown,
        selectedItems: selection.selected,
        paperDrafts: drafts.succeeded
      });
      units = extractFinalReportClaimUnits(assembled.markdown);
      evidenceIndex = buildFinalReportClaimEvidence({
        input, paperDrafts: drafts.succeeded, evidenceEntries: evidence.succeeded
      });
    } catch (error) {
      failure = loadFailure(error);
    }

    const presentationFindings = input?.status === "ready" ? findFinalReportPresentationDefects(input) : [];
    const attempts = [];
    for (let round = 1; round <= rounds; round += 1) {
      const first = failure || await evaluateFinalReportClaimUnits({
        input, units: units?.status === "ready" ? units.units : [], evidenceIndex, callModel
      });
      const second = failure ? {
        status: "incomplete", findings: [], reviewFindings: [], dismissedFindings: [],
        unadjudicatedFindings: [], adjudications: [], calls: [], durationMs: 0
      } : await adjudicateFinalReportClaimFindings({
        input, units: first.units, evidenceIndex, candidateFindings: first.findings, callModel
      });
      const status = first.status === "completed" && second.status === "completed" ? "completed" : "incomplete";
      const reportUnits = first.units.map((unit) => {
        if (!Object.hasOwn(unit, "findings")) return unit;
        const { findings, ...rest } = unit;
        return { ...rest, candidateFindings: findings };
      });
      const calls = [
        ...first.calls.map((call) => ({ stage: "candidate", ...call })),
        ...second.calls.map((call) => ({ stage: "adjudication", ...call }))
      ];
      attempts.push({
        round,
        scope: "claim_pilot", status,
        ...(!failure && units?.status !== "ready"
          ? { reason: units.reason, detail: units.detail }
          : first.reason ? { reason: first.reason, detail: first.detail } : {}),
        units: reportUnits,
        failedUnits: first.failedUnits,
        candidateFindings: first.findings,
        findings: second.findings,
        reviewFindings: second.reviewFindings,
        dismissedFindings: second.dismissedFindings,
        unadjudicatedFindings: second.unadjudicatedFindings,
        adjudications: second.adjudications,
        calls,
        stageDurationsMs: { firstPass: first.durationMs, adjudication: second.durationMs },
        durationMs: first.durationMs + second.durationMs,
        firstPassComparison: compareFinalReportClaimPilot({
          traceId, unitResults: first.units, findings: first.findings
        }),
        comparison: compareFinalReportClaimPilot({
          traceId, unitResults: first.units, findings: second.findings,
          unadjudicatedFindings: second.unadjudicatedFindings
        })
      });
    }
    reports.push({ traceId, presentationFindings, rounds: attempts });
  }

  // The same finding appears in both per-unit and aggregate views. Copy the JSON tree
  // before redaction so repeated references are not mistaken for object cycles.
  const diagnostic = redactTraceValue(JSON.parse(JSON.stringify({
    createdAt: new Date().toISOString(), scope: "claim_pilot", reports
  })));
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(diagnostic, null, 2)}\n`, { flag: "wx" });
  return diagnostic;
};

const isMainModule = Boolean(process.argv[1])
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

export const formatFinalReportClaimPilotSummary = (report) => {
  const details = report.rounds.map((round) =>
    `第 ${round.round} 轮：${round.status}；首轮检出 ${round.firstPassComparison.detected.length}，复核后检出 ${round.comparison.detected.length}，`+
    `漏检 ${round.comparison.missed.length}，误报 ${round.comparison.falseWarnings.length}，明确错配误报 ${round.comparison.falseConfirmed.length}，`+
    `未完成条目 ${round.failedUnits.length}，未完成候选 ${round.unadjudicatedFindings.length}，`+
    `模型调用 ${round.calls.length}，耗时 ${round.durationMs} 毫秒`
  );
  return `${report.traceId}：${details.join("；")}`;
};

if (isMainModule) {
  const { callWeeklyReportAgentModel } = await import("../server.js");
  const result = await runOfflineFinalReportClaimPilot({
    callModel: (prompt, options) => callWeeklyReportAgentModel(prompt, options)
  });
  for (const report of result.reports) {
    process.stdout.write(`${formatFinalReportClaimPilotSummary(report)}\n`);
  }
}
