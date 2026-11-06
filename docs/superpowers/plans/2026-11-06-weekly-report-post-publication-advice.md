# Weekly Report Post-Publication Advice Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Automatically produce a version-bound, administrator-visible, nonblocking cross-paper advice result after a weekly report is published.

**Architecture:** Final assembly writes a compact source snapshot. After the Job and final Markdown are durably published, a separate server-side runner reads the exact version, inventories and evaluates cross-paper claims with the existing batched evaluator, and persists advice in the same Trace. A read-only API and a separate panel display advice without changing the publication state.

**Tech Stack:** Node.js ESM, built-in `node:test`, existing HTTP server, plain browser JavaScript/CSS, `WeeklyReportTraceStore`.

**Spec:** `docs/superpowers/specs/2026-11-05-weekly-report-post-publication-advice-design.md`

## Global Constraints

- Work in the current `main` checkout as previously requested; do not create a Git worktree or branch.
- Advice never changes `publish`, the report Markdown, the Agent Loop quality gates, or administrator approval state.
- Only newly published reports start automatically; no historical batch backfill and no automatic retry after service restart.
- Use the exact published Markdown version and final selected/draft artifacts; a mismatch gives `incomplete`, never an old result.
- At most 30 model calls per report, one call at a time; keep completed findings when later work is incomplete.
- Never persist model credentials. Render model text with `textContent`; reuse Trace redaction and retention.
- Preserve existing `.cache/` and `outputs/` files. Do not add generated diagnostics to Git.

## File Structure

- `weekly-report/final-report-advice-source.js`: compact final-assembly snapshot and SHA-256 identity.
- `weekly-report/final-report-advice-runner.js`: validation, bounded sequential evaluation, durable advice record, evidence presentation mapping.
- `weekly-report/orchestrator.js`: write the snapshot on every assembly, including reassembly after repair.
- `weekly-report/trace-store.js`: read one artifact/result without loading the entire Trace; exclude advice-only artifacts from the Agent Loop summary.
- `weekly-report/job-manager.js`: emit a fire-and-forget after-publish callback only after the Job is persisted.
- `server.js`: configure the callback/model and implement `GET /api/reading-list/jobs/:jobId/advice`.
- `public/weekly-report-advice-view.js`: pure status/finding presentation labels.
- `public/index.html`, `public/app.js`, `public/styles.css`: independent administrator panel and status polling.
- `README.md`: explain automatic, advisory-only behavior and the new-report scope.
- `test/weekly-report-final-report-advice-source.test.js`, `test/weekly-report-final-report-advice-runner.test.js`, `test/weekly-report-job-manager.test.js`, `test/weekly-report-job-api.test.js`, `test/weekly-report-advice-view.test.js`, `test/weekly-report-api.test.js`: test each boundary.

---

### Task 1: Final-version source snapshot

**Files:** Create `weekly-report/final-report-advice-source.js`, `test/weekly-report-final-report-advice-source.test.js`; modify `weekly-report/orchestrator.js`, `weekly-report/trace-store.js`, `test/weekly-report-orchestrator.test.js`, `test/weekly-report-trace-store.test.js`.

**Interfaces:** `buildFinalReportAdviceSource({ markdown, selectedItems, paperDrafts }) -> { markdownSha256, selectedItems, paperDrafts }`; `traceStore.readJson(traceId, name)` and `traceStore.readResult(traceId)` return the named JSON / final Markdown or `null` / `""` when absent. Later tasks consume these exact fields.

- [ ] **Step 1: Write failing tests.** In the new source test, assert that SHA-256 changes when one character changes; selected items retain only `paper.id`, `paper.title`, `contextPacket.paperId`, and `reviewResult.paperId`; no full-text context or API key survives. In the orchestrator test, capture `writeTrace` and assert `final-advice-source` is written on each assembly with the final selected paper and draft; make only that optional write reject and assert assembly still completes. In the store test, assert named reads and that `final-advice-source`/`post-publication-advice` do not appear in `readTraceSummary` artifacts.

  ```js
  const snapshot = buildFinalReportAdviceSource({ markdown: "# A", selectedItems: [{
    paper: { id: "2610.18927", title: "A" },
    contextPacket: { paperId: "2610.18927", originalText: "private text" }
  }], paperDrafts: [{ paperId: "2610.18927" }] });
  assert.equal(snapshot.selectedItems[0].contextPacket.originalText, undefined);
  assert.notEqual(snapshot.markdownSha256,
    buildFinalReportAdviceSource({ markdown: "# B", selectedItems: [], paperDrafts: [] }).markdownSha256);
  ```

- [ ] **Step 2: Run red tests.** `node --test test/weekly-report-final-report-advice-source.test.js test/weekly-report-orchestrator.test.js test/weekly-report-trace-store.test.js`; verify missing snapshot/read methods cause the expected failures.
- [ ] **Step 3: Implement the snapshot and targeted store reads.** SHA-256 is over the exact Markdown string. Best-effort write `final-advice-source` after mandatory `assembled-report` in `assembleWeeklyReport`; a failure to save the optional snapshot cannot reject publication, and the advice runner later records `incomplete`. A second assembly overwrites the snapshot. The store reads use `safeSegment` and `readJsonIfPresent`/`readTextIfPresent`. Skip the two advice-only artifact names when building the operational Trace summary.

  ```js
  export const buildFinalReportAdviceSource = ({ markdown, selectedItems, paperDrafts }) => ({
    markdownSha256: createHash("sha256").update(String(markdown || "")).digest("hex"),
    selectedItems: selectedItems.map((item) => ({
      paper: { id: item.paper?.id, title: item.paper?.title },
      contextPacket: { paperId: item.contextPacket?.paperId },
      reviewResult: { paperId: item.reviewResult?.paperId }
    })),
    paperDrafts
  });
  try {
    await context.writeTrace("final-advice-source", buildFinalReportAdviceSource({
      markdown: result.markdown,
      selectedItems: completed.selectedItems,
      paperDrafts: completed.paperDrafts
    }));
  } catch {
    // Optional advice input must never reject the weekly report.
  }
  ```

- [ ] **Step 4: Run green tests.** Re-run the three files above and `node --check weekly-report/orchestrator.js`.
- [ ] **Step 5: Commit.** `git add weekly-report/final-report-advice-source.js weekly-report/orchestrator.js weekly-report/trace-store.js test/weekly-report-final-report-advice-source.test.js test/weekly-report-orchestrator.test.js test/weekly-report-trace-store.test.js`; `git commit -m "feat: snapshot final report advice source"`.

### Task 2: Bounded advisory runner and persisted result

**Files:** Create `weekly-report/final-report-advice-runner.js`, `test/weekly-report-final-report-advice-runner.test.js`; modify `weekly-report/trace-store.js` only if the first task's read interface needs correction.

**Interfaces:** `runFinalReportAdvice({ job, traceStore, callModel, maxCalls = 30, isActive }) -> Promise<record>` writes `post-publication-advice.json` with `jobId`, `traceId`, `markdownSha256`, `evaluatorVersion`, `status`, `startedAt`, `completedAt`, `callsUsed`, `checkedUnits`, `uncheckedUnits`, `findings`, and `reason`. `readFinalReportAdvice({ job, traceStore, isActive }) -> Promise<record>` verifies Job/Trace/hash before returning a stored record. `isActive(traceId)` identifies a currently running evaluation in this process.

- [ ] **Step 1: Write failing tests with a temporary Trace and deterministic model responses.** Cover exact-version success with zero findings, one `needs_review` finding containing evidence excerpt, one `confirmed_mismatch` finding that still leaves the Job published, and invalid identity/hash/snapshot. Model-call 31 must never happen: with a 30-call cap, preserve earlier findings, record `callsUsed === 30`, and mark remaining units unexamined. A stored `running` record with `isActive() === false` reads as `incomplete` with restart reason.

  ```js
  const result = await runFinalReportAdvice({ job: { jobId, traceId, state: "publish" },
    traceStore, maxCalls: 30, callModel: fixedModel, isActive: () => true });
  assert.equal(result.status, "completed");
  assert.equal(result.markdownSha256, createHash("sha256")
    .update(await traceStore.readResult(traceId)).digest("hex"));
  assert.equal((await traceStore.readJson(traceId, "post-publication-advice")).status, "completed");
  ```

- [ ] **Step 2: Run red test.** `node --test test/weekly-report-final-report-advice-runner.test.js`; verify the runner API is missing.
- [ ] **Step 3: Implement the runner.** Read the exact published result, snapshot, and `evidence-artifacts`. Reuse `buildFinalReportEvaluationInput`, `extractFinalReportClaimUnits`, `buildFinalReportClaimEvidence`, `paperIdentityIssue`, `splitFinalReportClaimSpans`, `inventoryFinalReportClaimUnit`, and `evaluateBatchedFinalReportClaimUnit`; do not import the offline A/B script. Persist `running` before the first model call and a terminal record in `finally`. Increment the shared call counter before each invocation; throw `CALL_BUDGET_EXCEEDED` at 30; evaluate units sequentially. Derive each displayed excerpt only from validated `evidenceIndex.byId`, capped to 600 characters. Catch per-unit model/format errors, retain earlier findings, and use `incomplete`, not an empty success. `readFinalReportAdvice` returns `not_started` for legacy reports without a record and rejects wrong job/hash/version.

  ```js
  const budgetedCall = async (prompt, options) => {
    if (callsUsed >= maxCalls) throw Object.assign(new Error("评估调用已达到上限。"),
      { code: "CALL_BUDGET_EXCEEDED" });
    callsUsed += 1;
    return callModel(prompt, options);
  };
  ```

- [ ] **Step 4: Run green test.** `node --test test/weekly-report-final-report-advice-runner.test.js test/weekly-report-final-report-claim-batch.test.js`; verify completed and partial records.
- [ ] **Step 5: Commit.** `git add weekly-report/final-report-advice-runner.js test/weekly-report-final-report-advice-runner.test.js weekly-report/trace-store.js`; `git commit -m "feat: evaluate published report claims as advice"`.

### Task 3: Publish hook and read-only API

**Files:** Modify `weekly-report/job-manager.js`, `server.js`, `test/weekly-report-job-manager.test.js`, `test/weekly-report-job-api.test.js`.

**Interfaces:** `new WeeklyReportJobManager({ ..., onPublished })`; `onPublished({ job, input })` is invoked once, after `persistJob(job, { active: false })` and completion resolution, without awaiting its returned promise. `GET /api/reading-list/jobs/:jobId/advice` returns the version-checked advice record or `404` for an unknown Job. No POST endpoint is added.

- [ ] **Step 1: Write failing tests.** Use a deferred `onPublished` to prove `waitForCompletion(jobId)` resolves `publish` before advice finishes. A rejected callback must not make the Job reject or create an unhandled rejection. A rejected weekly report must never invoke it. API tests request `/advice` for unknown, running, published-but-not-yet-evaluated, and completed jobs; compare `/result.state` and `/result.markdown` before and after completed/incomplete advice, assert the advice hash equals the returned Markdown hash, and verify the advice contains no model credential.

  ```js
  const adviceGate = deferred();
  const { manager } = await createHarness({
    execute: async () => ({ state: "publish", markdown: "# 周报" }),
    onPublished: async () => adviceGate.promise
  });
  const created = await manager.createOrReuse({ reportKey: "2026-W45" });
  assert.equal((await manager.waitForCompletion(created.jobId)).state, "publish");
  adviceGate.resolve();
  ```

- [ ] **Step 2: Run red tests.** `node --test test/weekly-report-job-manager.test.js test/weekly-report-job-api.test.js`; verify hook/API assertions fail for missing behavior.
- [ ] **Step 3: Implement the hook and endpoint.** Invoke the hook only after durable finalization; handle its rejection without mutating `job.result`. In `server.js`, pass a callback that uses the transient `input` model settings with `callWeeklyReportAgentModel`, never writes credentials to the advice artifact, and invokes the runner. The runner catches preflight/model errors and persists `incomplete`; the hook's last-resort catch also writes a redacted `advice_start_failed` record. Maintain an in-memory set of active advice Trace IDs so the GET path can distinguish live work from a stale `running` artifact after restart. The GET path requires `job.state === "publish"` and calls `readFinalReportAdvice`.

  ```js
  if (job.state === "publish" && this.onPublished) {
    void Promise.resolve().then(() => this.onPublished({ job: publicJob(job), input: publishInput }))
      .catch(() => this.traceStore.writeJson(job.traceId, "post-publication-advice", {
        jobId: job.jobId, traceId: job.traceId, status: "incomplete",
        markdownSha256: createHash("sha256").update(String(markdown || "")).digest("hex"),
        evaluatorVersion: "1",
        reason: "advice_start_failed", startedAt: job.completedAt,
        completedAt: new Date().toISOString(), callsUsed: 0, checkedUnits: 0,
        uncheckedUnits: 0, findings: []
      }).catch(() => undefined));
  }
  ```

- [ ] **Step 4: Run green tests.** Re-run the two test files and `node --check server.js`; confirm publication remains readable while evaluation is pending or fails.
- [ ] **Step 5: Commit.** `git add weekly-report/job-manager.js server.js test/weekly-report-job-manager.test.js test/weekly-report-job-api.test.js`; `git commit -m "feat: start nonblocking advice after publication"`.

### Task 4: Administrator advice panel

**Files:** Create `public/weekly-report-advice-view.js`, `test/weekly-report-advice-view.test.js`; modify `public/index.html`, `public/app.js`, `public/styles.css`, `test/weekly-report-api.test.js`, `README.md`.

**Interfaces:** `weeklyReportAdviceView(record)` returns Chinese title, explanation, counts, and finding rows without HTML. `loadWeeklyReportAdvice(jobId)` GETs the new API. `startWeeklyReportAdviceMonitoring(jobId)` polls while the record is `running`, stops when the dialog closes or Job changes, and is called after successful `finishWeeklyReportJob` and from `openReadingListDialog` for `report.readingList.jobId`.

- [ ] **Step 1: Write failing tests.** Pure view tests distinguish `not_started`, `running`, `completed` with no target issue, `completed` with findings, and `incomplete` with unchecked units. Static page/API tests assert an independent panel outside `readingListSteps`, a fetch to `/advice`, use of the saved `report.readingList.jobId` on reopen, and safe `textContent` for findings and evidence. Assert no advice action changes publication status or Markdown.

  ```js
  assert.match(weeklyReportAdviceView({ status: "incomplete", uncheckedUnits: 2,
    reason: "call_budget_exceeded", findings: [] }).detail, /2.*未检查/u);
  assert.match(html, /id="weeklyReportAdvice"/u);
  assert.match(appSource, /report\.readingList\?\.jobId/u);
  ```

- [ ] **Step 2: Run red tests.** `node --test test/weekly-report-advice-view.test.js test/weekly-report-api.test.js`; verify missing panel/view behavior causes the failures.
- [ ] **Step 3: Implement the panel.** Place it next to the Markdown preview, not in the eight-step list. Use pure view labels plus DOM `textContent` and `<details>` for source excerpts. After publication, start 2-second polling; on dialog reopen read once using the stored `report.readingList.jobId`, poll only if `running`; ignore responses for a previously viewed Job. Clear polling on dialog close. Show historical/no-record as “本期没有自动评估”, and incomplete as “评估未完成”, never “质量门通过”. Add a README paragraph stating that new reports evaluate automatically, evaluation can outlast publication, it is nonblocking, and old reports are not backfilled.

  ```js
  const record = await readWeeklyReportJobResponse(
    `/api/reading-list/jobs/${encodeURIComponent(jobId)}/advice`);
  if (state.readingListJobId !== jobId) return;
  renderWeeklyReportAdvice(record);
  ```

- [ ] **Step 4: Run green tests.** Re-run view/page tests and `node --check public/app.js`; manually inspect the panel at a narrow window and with long source excerpts, including scrolling.
- [ ] **Step 5: Commit.** `git add public/weekly-report-advice-view.js public/index.html public/app.js public/styles.css test/weekly-report-advice-view.test.js test/weekly-report-api.test.js README.md`; `git commit -m "feat: show post-publication advice to administrator"`.

## Final Verification

- [ ] Run `npm run check` and `git diff --check` after all four tasks.
- [ ] In `test/weekly-report-job-api.test.js`, compare `/result.state` and `/result.markdown` before and after completed/incomplete `/advice`; both must remain exactly equal. Confirm the advice hash equals the returned Markdown hash.
- [ ] Run a fixed-response replay in a **temporary copy** of one preserved real published Trace; add the new snapshot only in that copy. Confirm version and source checks without sending requests to an external model or changing the original Trace.
- [ ] Inspect the advice artifact for credentials, verify only intended code/docs are staged, and preserve all existing `.cache/` and `outputs/` files.
- [ ] Do not push or deploy unless requested.
