import assert from "node:assert/strict";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { createWeeklyReportJob, finalizeWeeklyReportJob } from "../weekly-report/schema.js";
import { finalReportMarkdownSha256 } from "../weekly-report/final-report-advice-source.js";
import { WeeklyReportTraceStore } from "../weekly-report/trace-store.js";

const closeServer = (server) => new Promise((resolve, reject) => {
  server.close((error) => error ? reject(error) : resolve());
});

test("advice API reads only the published Markdown version without changing the result", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "paper-insight-advice-api-"));
  const jobsDir = join(rootDir, "jobs");
  const tracesDir = join(rootDir, "traces");
  const jobId = "weekly-report-job-advice-api";
  const traceId = "weekly-report-trace-advice-api";
  const markdown = "# 已发布周报\n\n正文。";
  const originalEnvironment = Object.fromEntries(["ARXIV_AUTO_SYNC",
    "WEEKLY_REPORT_JOBS_DIR", "WEEKLY_REPORT_TRACES_DIR"]
    .map((key) => [key, process.env[key]]));
  let appServer;
  try {
    process.env.ARXIV_AUTO_SYNC = "0";
    process.env.WEEKLY_REPORT_JOBS_DIR = jobsDir;
    process.env.WEEKLY_REPORT_TRACES_DIR = tracesDir;
    const traceStore = new WeeklyReportTraceStore({ rootDir: tracesDir });
    await traceStore.createTrace({ traceId, jobId });
    await traceStore.writeResult(traceId, markdown);
    await traceStore.writeJson(traceId, "post-publication-advice", {
      jobId, traceId, markdownSha256: finalReportMarkdownSha256(markdown),
      evaluatorVersion: "1", status: "completed", reason: "",
      startedAt: "2026-11-06T00:00:00.000Z", completedAt: "2026-11-06T00:00:01.000Z",
      callsUsed: 2, checkedUnits: 1, uncheckedUnits: 0, findings: [],
      llmApiKey: "private-api-key"
    });
    const job = finalizeWeeklyReportJob(createWeeklyReportJob({ jobId, traceId,
      reportKey: "2026-W45" }), { state: "publish", reason: "quality_gates_passed" });
    await mkdir(jobsDir, { recursive: true });
    await writeFile(join(jobsDir, `job-${jobId}.json`), JSON.stringify(job));
    ({ server: appServer } = await import(`../server.js?advice-api=${Date.now()}`));
    await new Promise((resolve, reject) => {
      appServer.once("error", reject);
      appServer.listen(0, "127.0.0.1", () => {
        appServer.off("error", reject);
        resolve();
      });
    });
    const baseUrl = `http://127.0.0.1:${appServer.address().port}`;
    const resultUrl = `${baseUrl}/api/reading-list/jobs/${jobId}/result`;
    const adviceUrl = `${baseUrl}/api/reading-list/jobs/${jobId}/advice`;
    const before = await (await fetch(resultUrl)).json();
    const adviceResponse = await fetch(adviceUrl);
    const advice = await adviceResponse.json();
    const after = await (await fetch(resultUrl)).json();
    assert.equal(adviceResponse.status, 200);
    assert.equal(advice.status, "completed");
    assert.equal(advice.markdownSha256, finalReportMarkdownSha256(markdown));
    assert.doesNotMatch(JSON.stringify(advice), /private-api-key/u);
    assert.equal(before.state, "publish");
    assert.equal(before.markdown, markdown);
    assert.deepEqual(after, before);
    assert.equal((await fetch(adviceUrl, { method: "POST" })).status, 405);
    assert.equal((await fetch(`${baseUrl}/api/reading-list/jobs/missing/advice`)).status, 404);

    await traceStore.writeJson(traceId, "post-publication-advice", {
      ...advice, markdownSha256: "stale", findings: [{ quote: "旧版本内容" }]
    });
    const stale = await (await fetch(adviceUrl)).json();
    assert.equal(stale.status, "incomplete");
    assert.equal(stale.reason, "version_mismatch");
    assert.deepEqual(stale.findings, []);
    assert.deepEqual(await (await fetch(resultUrl)).json(), before);
  } finally {
    if (appServer?.listening) await closeServer(appServer);
    Object.entries(originalEnvironment).forEach(([key, value]) => {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    });
    await rm(rootDir, { recursive: true, force: true });
  }
});

const deferred = () => {
  let resolve;
  const promise = new Promise((resolvePromise) => {
    resolve = resolvePromise;
  });
  return { promise, resolve };
};

const waitForFinalJob = async (baseUrl, jobId, fetchImpl) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await fetchImpl(`${baseUrl}/api/reading-list/jobs/${jobId}`);
    const job = await response.json();
    if (job.state !== "running") {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Weekly report Job did not finish in time.");
};

const waitForManualReview = async (baseUrl, jobId, fetchImpl) => {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    const response = await fetchImpl(`${baseUrl}/api/reading-list/jobs/${jobId}`);
    const job = await response.json();
    if (job.state === "running" && job.manualReview) {
      return job;
    }
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  throw new Error("Weekly report Job did not reach manual review in time.");
};

test("异步周报 Job API 支持创建、复用、查询、Trace、结果和取消", async () => {
  const rootDir = await mkdtemp(join(tmpdir(), "paper-insight-job-api-"));
  const nativeFetch = globalThis.fetch;
  const arxivGate = deferred();
  const previousEnvironment = Object.fromEntries([
    "ARXIV_AUTO_SYNC",
    "ARXIV_MIN_INTERVAL_MS",
    "WEEKLY_REPORT_JOBS_DIR",
    "WEEKLY_REPORT_TRACES_DIR"
  ].map((key) => [key, process.env[key]]));
  let appServer;

  try {
    process.env.ARXIV_AUTO_SYNC = "0";
    process.env.ARXIV_MIN_INTERVAL_MS = "0";
    process.env.WEEKLY_REPORT_JOBS_DIR = join(rootDir, "jobs");
    process.env.WEEKLY_REPORT_TRACES_DIR = join(rootDir, "traces");
    globalThis.fetch = async (input, init) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      if (url.startsWith("https://arxiv.org/html/")) {
        return arxivGate.promise;
      }
      return nativeFetch(input, init);
    };

    ({ server: appServer } = await import(`../server.js?weekly-job-api=${Date.now()}`));
    await new Promise((resolve, reject) => {
      appServer.once("error", reject);
      appServer.listen(0, "127.0.0.1", () => {
        appServer.off("error", reject);
        resolve();
      });
    });
    const address = appServer.address();
    const baseUrl = `http://127.0.0.1:${address.port}`;

    const emptyResponse = await fetch(`${baseUrl}/api/reading-list/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ reportKey: "empty" })
    });
    assert.equal(emptyResponse.status, 400);

    const hiddenResponse = await fetch(`${baseUrl}/api/reading-list/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        reportKey: "2026-W32-hidden",
        date: "2026-08-05",
        weekStart: "2026-08-03T00:00:00.000Z",
        weekEnd: "2026-08-10T00:00:00.000Z",
        papers: [{
          id: "2608.41001",
          title: "Hidden candidate",
          published: "2026-08-05T00:00:00.000Z",
          hidden: true
        }]
      })
    });
    const hiddenCreated = await hiddenResponse.json();
    assert.equal(hiddenResponse.status, 202);
    assert.equal(hiddenCreated.state, "running");
    const hiddenWaiting = await waitForManualReview(baseUrl, hiddenCreated.jobId, fetch);
    assert.equal(hiddenWaiting.manualReview.kind, "processing_failure");
    assert.deepEqual(hiddenWaiting.manualReview.allowedActions, ["retry_job", "exit_task"]);

    const hiddenDecision = {
      decisionId: "7ec4c7f7-bbc8-4a30-b761-7f7933e0d642",
      itemId: hiddenWaiting.manualReview.activeItemId,
      action: "exit_task"
    };
    const hiddenDecisionResponse = await fetch(`${baseUrl}/api/reading-list/jobs/${hiddenCreated.jobId}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(hiddenDecision)
    });
    assert.equal(hiddenDecisionResponse.status, 200);
    const repeatedHiddenDecisionResponse = await fetch(`${baseUrl}/api/reading-list/jobs/${hiddenCreated.jobId}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(hiddenDecision)
    });
    assert.equal(repeatedHiddenDecisionResponse.status, 200);
    const conflictingHiddenDecisionResponse = await fetch(`${baseUrl}/api/reading-list/jobs/${hiddenCreated.jobId}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...hiddenDecision, action: "retry_job" })
    });
    assert.equal(conflictingHiddenDecisionResponse.status, 409);

    const hiddenFinal = await waitForFinalJob(baseUrl, hiddenCreated.jobId, fetch);
    assert.equal(hiddenFinal.state, "reject");
    assert.equal(hiddenFinal.result.reason, "admin_rejected");
    assert.equal(hiddenFinal.error.code, "READING_LIST_NO_ELIGIBLE_PAPERS");

    const traceResponse = await fetch(`${baseUrl}/api/reading-list/jobs/${hiddenCreated.jobId}/trace`);
    const trace = await traceResponse.json();
    assert.equal(traceResponse.status, 200);
    assert.equal(trace.meta.jobId, hiddenCreated.jobId);
    assert.equal(trace.timeline.some((event) => event.type === "job_completed"), true);

    const resultResponse = await fetch(`${baseUrl}/api/reading-list/jobs/${hiddenCreated.jobId}/result`);
    const rejectedResult = await resultResponse.json();
    assert.equal(rejectedResult.state, "reject");
    assert.equal(rejectedResult.reason, "admin_rejected");

    const runningPayload = {
      reportKey: "2026-W32-running",
      date: "2026-08-05",
      weekStart: "2026-08-03T00:00:00.000Z",
      weekEnd: "2026-08-10T00:00:00.000Z",
      papers: [{
        id: "2608.41002",
        absLink: "https://arxiv.org/abs/2608.41002",
        title: "Running candidate",
        published: "2026-08-05T00:00:00.000Z"
      }]
    };
    const firstRunningResponse = await fetch(`${baseUrl}/api/reading-list/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(runningPayload)
    });
    const firstRunning = await firstRunningResponse.json();
    const reusedResponse = await fetch(`${baseUrl}/api/reading-list/jobs`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ ...runningPayload, reportKey: "must-not-start" })
    });
    const reused = await reusedResponse.json();
    assert.equal(firstRunningResponse.status, 202);
    assert.equal(reused.jobId, firstRunning.jobId);
    assert.equal(reused.reusedActiveJob, true);

    const activeResponse = await fetch(`${baseUrl}/api/reading-list/jobs/active`);
    const active = await activeResponse.json();
    assert.equal(active.jobId, firstRunning.jobId);

    const staleDecisionResponse = await fetch(`${baseUrl}/api/reading-list/jobs/${firstRunning.jobId}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action: "continue_repair" })
    });
    const staleDecision = await staleDecisionResponse.json();

    const cancelResponse = await fetch(`${baseUrl}/api/reading-list/jobs/${firstRunning.jobId}/cancel`, {
      method: "POST"
    });
    const cancelled = await cancelResponse.json();
    assert.equal(cancelResponse.status, 200);
    assert.equal(cancelled.state, "reject");
    assert.equal(cancelled.result.reason, "admin_cancelled");
    assert.equal(staleDecisionResponse.status, 409);
    assert.equal(staleDecision.error, "READING_LIST_MANUAL_REVIEW_NOT_PENDING");

    const activeAfterCancelResponse = await fetch(`${baseUrl}/api/reading-list/jobs/active`);
    assert.equal(await activeAfterCancelResponse.json(), null);
    arxivGate.resolve(new Response("Service unavailable", { status: 503 }));
  } finally {
    globalThis.fetch = nativeFetch;
    if (appServer?.listening) {
      await closeServer(appServer);
    }
    Object.entries(previousEnvironment).forEach(([key, value]) => {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    });
    await rm(rootDir, {
      recursive: true,
      force: true,
      maxRetries: 5,
      retryDelay: 20
    });
  }
});
