import test from "node:test";
import assert from "node:assert/strict";
import * as pool from "../public/analysis-pool.js";
import { readFile } from "node:fs/promises";
import vm from "node:vm";

test("resume submits only missing IDs even after the final result but before list persistence", async () => {
  const source = await readFile(new URL("../public/app.js", import.meta.url), "utf8");
  const calls = [], progress = [];
  let saved;
  const noop = () => {};
  const run = vm.runInNewContext("(" + source.slice(source.indexOf("async function analyzeConfirmedPapers"),
    source.indexOf("function createScoreRow")) + ")", {
    ...pool, performance, window: {setTimeout: noop, setInterval: noop},
    state: {reports: []}, elements: {taskDoneSummary: {}},
    ensureApiKey: () => true, providerLabel: () => "test", analysisPaperKey: p => p.id,
    analyzeOnePaper: async paper => { calls.push(paper.id); return {paper, mode:"test"}; },
    saveAnalysisProgress: session => { saved = structuredClone(session); },
    updateProgress: p => progress.push(p), upsertSessionAnalyzedPaper: (items, p) => items.push(p),
    orderSessionAnalyzedPapers: noop, splitReport: report => ({recommended: report.items, hidden: []}),
    recommendationAnalysisConcurrency: 3, recommendationTargetMax: 100,
    showProgressView: noop, resetProgressTimer: noop, setMetrics: noop, setTaskStatus: noop,
    reportTitle: noop, persistReports: noop, offerResume: noop, checkpoint: async () => {},
    openReport: noop, setTaskLocked: noop, setTaskStep: noop, showTaskPanel: noop
  });
  const papers = ["a","b","c"].map(id => ({id}));
  await run(papers, {papers, pending: papers, analyzed: papers.slice(0,2), threshold:70,
    reportKey:"saved", startedAtMs: Date.now() - 60000, nextIndex:0});
  assert.equal(progress[0].done, 2);
  assert.equal(progress[0].total, 3);
  assert.ok(performance.now() - progress[0].startedAt >= 59000);
  await run(papers, {...saved, nextIndex:0});
  assert.deepEqual(calls, ["c"]);
});

test("a model transport failure with an HTTP response is not a local outage", () => {
  const error = Object.assign(new Error("fetch failed"), { status: 500, code: "LLM_ANALYSIS_FAILED" });
  assert.equal(pool.isBackendUnavailableError(error), false);
  assert.equal(pool.isBackendUnavailableError(new TypeError("Failed to fetch")), true);
});

test("refresh and repeated retries never resubmit successes or explicit skips", async () => {
  const papers = ["a","b","c","d"].map(id => ({id}));
  const session = structuredClone({papers, pending: papers, analyzed: [papers[1]],
    skippedAnalysisPapers: [papers[2]], failedPapers: [papers[0],papers[1]], nextIndex: 4});
  const calls = [];
  for (let attempt = 0; attempt < 2; attempt++) {
    const work = pool.remainingAnalysis(session, p => p.id);
    await pool.runConcurrentTasks(work, async paper => {
      calls.push(paper.id);
      if (!attempt && paper.id === "a") throw new Error("failed");
      session.analyzed.push(paper);
    }, {concurrency: 2});
  }
  assert.deepEqual(calls, ["a","d","a"]);
  assert.deepEqual(pool.remainingAnalysis(session, p => p.id), []);
});

test("transient network errors retry once, permanent errors never retry", async () => {
  let calls = 0;
  const run = async () => {
    if (++calls === 1) throw new TypeError("Failed to fetch");
    return "ok";
  };
  assert.equal(await pool.withAnalysisRetry(run, 0), "ok");
  assert.equal(calls, 2);
  calls = 0;
  await assert.rejects(pool.withAnalysisRetry(async () => {
    calls++;
    throw Object.assign(new Error("fetch failed"), {status: 401});
  }, 0));
  assert.equal(calls, 1);
});
