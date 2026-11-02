#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FINAL_REPORT_BASELINE, compareFinalReportEvaluation } from "../weekly-report/final-report-evaluation-baseline.js";
import { buildFinalReportEvaluationInput } from "../weekly-report/final-report-evaluation-input.js";
import { evaluateFinalReport } from "../weekly-report/final-report-evaluator.js";

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));

const diagnosticPath = () => resolve(
  "outputs",
  `final-report-evaluation-offline-${new Date().toISOString().replace(/[:.]/gu, "-")}-${randomUUID().slice(0, 8)}.json`
);

const artifactError = (error) => ({
  status: "incomplete",
  reason: error?.code === "ENOENT" ? "missing_artifact" : "artifact_invalid",
  detail: error?.code === "ENOENT" ? "历史周报缺少评估所需的阶段产物。" : "历史周报阶段产物无法解析。",
  findings: [],
  durationMs: 0,
  calls: []
});

export const runOfflineFinalReportEvaluation = async ({
  traceRoot = resolve(".cache", "weekly-report-traces"),
  traceIds = FINAL_REPORT_BASELINE.map((entry) => entry.traceId),
  rounds = 2,
  callModel,
  outputPath = diagnosticPath()
} = {}) => {
  const reports = [];
  for (const traceId of traceIds) {
    const directory = join(traceRoot, traceId);
    let input;
    let loadFailure;
    try {
      const traceFiles = await readdir(directory);
      if (traceFiles.some((name) => /^repair-result(?:-\d+)?\.json$/iu.test(name)
        || /^paper-drafts-admin-.*\.json$/iu.test(name))) {
        loadFailure = {
          status: "incomplete",
          reason: "artifact_version_unverified",
          detail: "该周报有修正或管理员重试记录，无法确认初版逐篇稿件与最终 Markdown 对应。",
          findings: [],
          durationMs: 0,
          calls: []
        };
      }
      if (loadFailure) throw loadFailure;
      const [assembled, selection, drafts] = await Promise.all([
        readJson(join(directory, "assembled-report.json")),
        readJson(join(directory, "selection-artifacts.json")),
        readJson(join(directory, "paper-drafts.json"))
      ]);
      input = buildFinalReportEvaluationInput({
        markdown: assembled.markdown,
        selectedItems: selection.selected,
        paperDrafts: drafts.succeeded
      });
    } catch (error) {
      loadFailure = error?.reason === "artifact_version_unverified" ? error : artifactError(error);
    }

    const attempts = [];
    for (let roundNumber = 1; roundNumber <= rounds; roundNumber += 1) {
      const result = loadFailure || await evaluateFinalReport({ input, callModel });
      attempts.push({
        round: roundNumber,
        ...result,
        comparison: result.status === "completed"
          ? compareFinalReportEvaluation({ traceId, findings: result.findings })
          : null
      });
    }
    reports.push({ traceId, rounds: attempts });
  }

  const diagnostic = {
    createdAt: new Date().toISOString(),
    reports
  };
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(diagnostic, null, 2)}\n`, { flag: "wx" });
  return diagnostic;
};

const isMainModule = Boolean(process.argv[1])
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const { callWeeklyReportAgentModel } = await import("../server.js");
  const result = await runOfflineFinalReportEvaluation({
    callModel: (prompt, options) => callWeeklyReportAgentModel(prompt, options)
  });
  for (const report of result.reports) {
    const detail = report.rounds.map((round) => round.status === "completed"
      ? `检出 ${round.comparison.detected.length}、漏检 ${round.comparison.missed.length}、对照误报 ${round.comparison.falseConfirmed.length}`
      : `未完成：${round.reason}`);
    process.stdout.write(`${report.traceId}：${detail.join("；")}\n`);
  }
}
