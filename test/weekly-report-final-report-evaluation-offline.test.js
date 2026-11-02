import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runOfflineFinalReportEvaluation } from "../scripts/run-final-report-evaluation-offline.mjs";

const traceId = "weekly-report-trace-c2e8a5bf-a52d-4d9d-87df-cf23744aa865";

test("offline replay evaluates two rounds without changing retained trace files", async () => {
  const root = await mkdtemp(join(tmpdir(), "paper-insight-final-eval-"));
  const traceDirectory = join(root, traceId);
  await mkdir(traceDirectory);
  const assembled = JSON.stringify({ markdown: "# 周报\n### 1. A Study\n- 发表单位：斯坦福大学" });
  await writeFile(join(traceDirectory, "assembled-report.json"), assembled);
  await writeFile(join(traceDirectory, "selection-artifacts.json"), JSON.stringify({
    selected: [{ paper: { id: "https://arxiv.org/abs/2610.34965" } }]
  }));
  await writeFile(join(traceDirectory, "paper-drafts.json"), JSON.stringify({
    succeeded: [{ paperId: "2610.34965", paperDraft: {
      researchProblem: { text: "研究问题" }, methodFramework: { text: "方法" },
      experimentsAndResults: { text: "结果" }, limitationsAndConstraints: [{ text: "验证范围有限" }],
      readingValue: { whyWorthReading: { text: "阅读价值" }, evidenceBoundary: { text: "边界" } }
    } }]
  }));
  const outputPath = join(root, "diagnostic.json");
  const result = await runOfflineFinalReportEvaluation({
    traceRoot: root,
    traceIds: [traceId],
    rounds: 2,
    callModel: async () => JSON.stringify({ findings: [] }),
    outputPath
  });
  assert.equal(result.reports[0].rounds.length, 2);
  assert.deepEqual(result.reports[0].rounds.map((round) => round.status), ["completed", "completed"]);
  assert.equal(await readFile(join(traceDirectory, "assembled-report.json"), "utf8"), assembled);
  assert.deepEqual(JSON.parse(await readFile(outputPath, "utf8")), result);
});

test("offline replay marks missing historical artifacts incomplete without invoking model", async () => {
  const root = await mkdtemp(join(tmpdir(), "paper-insight-final-eval-missing-"));
  const result = await runOfflineFinalReportEvaluation({
    traceRoot: root,
    traceIds: [traceId],
    rounds: 2,
    callModel: async () => { throw new Error("model must not be called"); },
    outputPath: join(root, "diagnostic.json")
  });
  assert.deepEqual(result.reports[0].rounds.map((round) => round.status), ["incomplete", "incomplete"]);
  assert.equal(result.reports[0].rounds[0].reason, "missing_artifact");
});

test("offline replay refuses an unverified draft version after a repair", async () => {
  const root = await mkdtemp(join(tmpdir(), "paper-insight-final-eval-repaired-"));
  const traceDirectory = join(root, traceId);
  await mkdir(traceDirectory);
  await writeFile(join(traceDirectory, "assembled-report.json"), JSON.stringify({ markdown: "# 修正后的周报" }));
  await writeFile(join(traceDirectory, "selection-artifacts.json"), JSON.stringify({
    selected: [{ paper: { id: "2610.34965" } }]
  }));
  await writeFile(join(traceDirectory, "paper-drafts.json"), JSON.stringify({
    succeeded: [{ paperId: "2610.34965", paperDraft: { methodFramework: { text: "旧稿方法" } } }]
  }));
  await writeFile(join(traceDirectory, "repair-result-1.json"), JSON.stringify({
    repairedPaperIds: ["2610.34965"]
  }));
  const result = await runOfflineFinalReportEvaluation({
    traceRoot: root,
    traceIds: [traceId],
    rounds: 2,
    callModel: async () => { throw new Error("must not evaluate old draft"); },
    outputPath: join(root, "diagnostic.json")
  });
  assert.equal(result.reports[0].rounds[0].reason, "artifact_version_unverified");
});
