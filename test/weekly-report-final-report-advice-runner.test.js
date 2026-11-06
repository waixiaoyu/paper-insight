import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, test } from "node:test";
import { buildFinalReportAdviceSource } from "../weekly-report/final-report-advice-source.js";
import { readFinalReportAdvice, runFinalReportAdvice } from "../weekly-report/final-report-advice-runner.js";
import { WeeklyReportTraceStore } from "../weekly-report/trace-store.js";

const directories = [];
const ids = ["2610.18927", "2610.16067"];
const targetQuote = "两篇研究共同使用执行前验证";
const defaultMarkdown = ["# 周报", "## 本周趋势判断",
  "- **趋势 1｜执行前验证**", `  - 判断：${targetQuote}。`].join("\n");
const field = (text) => ({ text, evidenceRefs: ["method:0"] });

const makePublishedTrace = async (markdown = defaultMarkdown) => {
  const rootDir = await mkdtemp(join(tmpdir(), "post-advice-"));
  directories.push(rootDir);
  const traceStore = new WeeklyReportTraceStore({ rootDir });
  const job = { jobId: "weekly-report-job-advice", traceId: "weekly-report-trace-advice",
    state: "publish", completedAt: "2026-11-06T00:00:00.000Z" };
  const selectedItems = ids.map((id) => ({ paper: { id, title: `Paper ${id}` } }));
  const paperDrafts = ids.map((paperId) => ({ paperId,
    researchProblem: field("研究智能体执行安全。"),
    methodFramework: field("比较验证机制。"),
    experimentsAndResults: field("在模拟任务上测试。"),
    limitationsAndConstraints: [field("只适用于受控任务。")],
    readingValue: { whyWorthReading: field("帮助理解机制边界。"),
      evidenceBoundary: field("不能直接外推。") }
  }));
  const evidence = ids.map((paperId) => ({ paper: { id: paperId }, evidenceCard: {
    paperId, method: { sources: [{ sourceId: `${paperId}:S1:U000`,
      section: "Method", excerpt: `论文 ${paperId} 的局部原文证据。` }] }
  } }));
  await traceStore.createTrace({ traceId: job.traceId, jobId: job.jobId });
  await traceStore.writeResult(job.traceId, markdown);
  await traceStore.writeJson(job.traceId, "final-advice-source",
    buildFinalReportAdviceSource({ markdown, selectedItems, paperDrafts }));
  await traceStore.writeJson(job.traceId, "evidence-artifacts", { succeeded: evidence });
  return { traceStore, job };
};

const fixedModel = (level = "") => async (prompt, options) => {
  const request = JSON.parse(prompt);
  if (options.role === "final_report_claim_inventory") return {
    unitId: request.unit.unitId,
    spans: request.spans.map(({ spanId, text }) => ({ spanId,
      claims: text.includes(targetQuote) ? [{ quote: targetQuote,
        claimKind: "shared_mechanism", paperIds: ids }] : [],
      noTargetReason: text.includes(targetQuote) ? "" : "该句没有跨论文主张。" }))
  };
  assert.equal(options.role, "final_report_claim_batch_evaluation");
  return { rows: request.claims.map(({ claimId }) => ({ claimId,
    verdict: level ? level === "needs_review" ? "needs_review" : "finding" : "no_target_issue",
    findings: level ? [{ issueType: "mechanism_misgrouping", level,
      quote: targetQuote, paperIds: ids,
      evidenceIds: ids.map((id) => `${id}:methodFramework`),
      reason: "两篇论文的验证位置不同，需要核对共同表述。",
      suggestedEdit: "分别描述两篇论文的验证位置。" }] : [] })) };
};

afterEach(async () => {
  await Promise.all(directories.splice(0).map((directory) =>
    rm(directory, { recursive: true, force: true })));
});

test("published report advice checks the exact saved version and persists no-target result", async () => {
  const { traceStore, job } = await makePublishedTrace();
  const result = await runFinalReportAdvice({ job, traceStore, callModel: fixedModel() });
  assert.equal(result.status, "completed");
  assert.equal(result.checkedUnits, 1);
  assert.equal(result.uncheckedUnits, 0);
  assert.equal(result.callsUsed, 2);
  assert.deepEqual(result.findings, []);
  assert.deepEqual(await readFinalReportAdvice({ job, traceStore, isActive: () => false }), result);
  assert.deepEqual(await traceStore.readJson(job.traceId, "post-publication-advice"), result);
});

test("review and confirmed advice retain local source excerpts without changing publication", async () => {
  for (const level of ["needs_review", "confirmed_mismatch"]) {
    const { traceStore, job } = await makePublishedTrace();
    const result = await runFinalReportAdvice({ job, traceStore, callModel: fixedModel(level) });
    assert.equal(job.state, "publish");
    assert.equal(result.status, "completed");
    assert.equal(result.findings[0].level, level);
    assert.equal(result.findings[0].quote, targetQuote);
    assert.deepEqual(result.findings[0].paperIds, ids);
    assert.equal(result.findings[0].sources.length, 2);
    assert.match(result.findings[0].sources[0].excerpt, /局部原文证据/u);
    assert.equal(await traceStore.readResult(job.traceId), defaultMarkdown);
  }
});

test("source hash mismatch stops model calls and does not reuse old advice", async () => {
  const { traceStore, job } = await makePublishedTrace();
  const source = await traceStore.readJson(job.traceId, "final-advice-source");
  await traceStore.writeJson(job.traceId, "final-advice-source",
    { ...source, markdownSha256: "wrong-version" });
  let calls = 0;
  const result = await runFinalReportAdvice({ job, traceStore, callModel: async () => { calls += 1; } });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "version_mismatch");
  assert.equal(calls, 0);
  assert.deepEqual(result.findings, []);
});

test("missing local evidence for a selected paper is incomplete before any model call", async () => {
  const { traceStore, job } = await makePublishedTrace();
  await traceStore.writeJson(job.traceId, "evidence-artifacts", { succeeded: [] });
  let calls = 0;
  const result = await runFinalReportAdvice({ job, traceStore,
    callModel: async (...args) => { calls += 1; return fixedModel()(...args); } });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "missing_source");
  assert.equal(calls, 0);
});

test("call budget leaves unchecked content explicit and never starts an extra call", async () => {
  const { traceStore, job } = await makePublishedTrace();
  let calls = 0;
  const model = fixedModel();
  const result = await runFinalReportAdvice({ job, traceStore, maxCalls: 1,
    callModel: async (...args) => { calls += 1; return model(...args); } });
  assert.equal(calls, 1);
  assert.equal(result.callsUsed, 1);
  assert.equal(result.status, "incomplete");
  assert.equal(result.uncheckedUnits, 1);
});

test("model call failure remains advisory and exposes a stable reason instead of an exception", async () => {
  const { traceStore, job } = await makePublishedTrace();
  const result = await runFinalReportAdvice({ job, traceStore,
    callModel: async () => { throw new Error("provider key=private-value"); } });
  assert.equal(job.state, "publish");
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "model_call_failed");
  assert.doesNotMatch(JSON.stringify(result), /private-value/u);
});

test("stale running advice after service restart is not presented as completed", async () => {
  const { traceStore, job } = await makePublishedTrace();
  const source = await traceStore.readJson(job.traceId, "final-advice-source");
  await traceStore.writeJson(job.traceId, "post-publication-advice", {
    jobId: job.jobId, traceId: job.traceId, markdownSha256: source.markdownSha256,
    evaluatorVersion: "1", status: "running", findings: [], callsUsed: 1,
    checkedUnits: 0, uncheckedUnits: 1
  });
  const result = await readFinalReportAdvice({ job, traceStore, isActive: () => false });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "service_restarted");
  assert.deepEqual(result.findings, []);
});

test("running advice exposes completed-unit progress while the next unit waits", async () => {
  const markdown = [defaultMarkdown, "- **趋势 2｜后续观察**",
    "  - 判断：另一项观察需要单独描述。"].join("\n");
  const { traceStore, job } = await makePublishedTrace(markdown);
  let releaseSecond;
  const secondGate = new Promise((resolve) => { releaseSecond = resolve; });
  let secondStarted;
  const secondEntered = new Promise((resolve) => { secondStarted = resolve; });
  const model = fixedModel();
  const running = runFinalReportAdvice({ job, traceStore,
    callModel: async (prompt, options) => {
      if (options.role === "final_report_claim_inventory"
        && JSON.parse(prompt).unit.text.includes("趋势 2")) {
        secondStarted();
        await secondGate;
      }
      return model(prompt, options);
    } });
  await secondEntered;
  const progress = await traceStore.readJson(job.traceId, "post-publication-advice");
  assert.equal(progress.status, "running");
  assert.equal(progress.checkedUnits, 1);
  assert.equal(progress.uncheckedUnits, 1);
  assert.equal(progress.callsUsed >= 2, true);
  releaseSecond();
  assert.equal((await running).status, "completed");
});

test("source version matches the redacted Markdown actually saved for publication", async () => {
  const markdown = defaultMarkdown.replace("# 周报", "# 周报 token: example-value");
  const { traceStore, job } = await makePublishedTrace(markdown);
  const result = await runFinalReportAdvice({ job, traceStore, callModel: fixedModel() });

  assert.equal(result.status, "completed", JSON.stringify(result));
  assert.notEqual(result.reason, "version_mismatch");
});
