import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import {
  assertWeeklyReportJob,
  createWeeklyReportJob,
  finalizeWeeklyReportJob
} from "./schema.js";
import {
  manualReviewItem,
  normalizeManualReviewRequest
} from "./manual-review.js";
import { redactTraceValue } from "./trace-store.js";
import { finalReportMarkdownSha256 } from "./final-report-advice-source.js";

const clone = (value) => JSON.parse(JSON.stringify(value));

const manualReviewWithActiveItem = (review) => {
  const activeItem = manualReviewItem(review, review.activeItemId);
  return {
    ...review,
    kind: activeItem?.kind || "",
    paperId: activeItem?.paperId || "",
    relatedPaperIds: activeItem?.relatedPaperIds || [],
    summary: activeItem?.summary || "",
    issues: activeItem?.issues || [],
    evidenceReviews: activeItem?.evidenceReviews || [],
    approvableIssueKeys: activeItem?.approvableIssueKeys || [],
    repairAttempts: activeItem?.repairAttempts || 0,
    allowedActions: activeItem?.allowedActions || []
  };
};

const manualDecisionError = (message, code = "READING_LIST_MANUAL_REVIEW_ACTION_INVALID") => {
  const error = new Error(message);
  error.code = code;
  error.statusCode = 409;
  return error;
};

const readJsonIfPresent = async (path, fallback = null) => {
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (error) {
    if (error?.code === "ENOENT") {
      return fallback;
    }
    throw error;
  }
};

const lockCodes = new Set(["EEXIST", "EPERM", "EBUSY", "EACCES"]);
async function retryLockedFile(operation) {
  for (let attempt = 0; ; attempt++) {
    try {
      return await operation();
    } catch (error) {
      if (!lockCodes.has(error.code) || attempt >= 6) throw error;
      await delay(25 * 2 ** attempt);
    }
  }
}

async function removeActive(path) {
  try {
    await retryLockedFile(() => rm(path, { force: true }));
  } catch (error) {
    if (!lockCodes.has(error.code)) throw error;
    console.warn("周报任务活动文件暂时无法清理，将在下次启动时核对任务记录。", error.code);
  }
}

const writeJsonAtomic = async (path, value) => {
  await mkdir(dirname(path), { recursive: true });
  const temporaryPath = `${path}.${randomUUID()}.tmp`;
  try {
    await writeFile(temporaryPath, `${JSON.stringify(value, null, 2)}\n`, "utf8");
    await retryLockedFile(() => rename(temporaryPath, path));
  } catch (error) {
    await rm(temporaryPath, { force: true }).catch(() => {});
    if (lockCodes.has(error.code)) error.detail = "本地任务进度文件持续被占用，多次重试仍无法保存。请检查文件占用后重新执行任务。";
    throw error;
  }
};

const publicJob = (job, reusedActiveJob = false) => ({
  ...clone(job),
  reusedActiveJob
});

const persistedResult = (value = {}) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }

  const { state: _state, markdown: _markdown, ...rest } = value;
  return redactTraceValue(rest);
};

const errorRecord = (error) => redactTraceValue({
  code: String(error?.code || "READING_LIST_PUBLISH_REJECTED"),
  message: String(error?.message || "Weekly report Job failed."),
  stage: String(error?.stage || ""),
  paperId: String(error?.paperId || ""),
  retryable: Boolean(error?.retryable),
  traceId: String(error?.traceId || ""),
  detail: typeof error?.detail === "string" ? error.detail : "",
  rejectJob: Boolean(error?.rejectJob)
});

const withObservableProgress = (job) => {
  if (!job || job.progress) return job;
  const fallbackTime = job.updatedAt || job.createdAt || new Date().toISOString();
  return {
    ...job,
    progress: {
      stageStartedAt: fallbackTime,
      lastEventAt: fallbackTime,
      lastEventType: "legacy_job_loaded",
      paperId: ""
    }
  };
};

export class WeeklyReportJobManager {
  constructor({
    jobsDir,
    traceStore,
    execute = async () => ({ state: "reject", reason: "not_implemented" }),
    publish = async () => {},
    onPublished = null
  } = {}) {
    if (!String(jobsDir || "").trim()) {
      throw new TypeError("Weekly report jobsDir is required.");
    }

    if (!traceStore) {
      throw new TypeError("Weekly report traceStore is required.");
    }

    this.jobsDir = jobsDir;
    this.traceStore = traceStore;
    this.execute = execute;
    this.publish = publish;
    this.onPublished = onPublished;
    this.activeJob = null;
    this.jobs = new Map();
    this.abortControllers = new Map();
    this.completions = new Map();
    this.finalizations = new Map();
    this.manualReviews = new Map();
    this.traceUpdates = new Map();
    this.pendingWrite = Promise.resolve();
  }

  get activePath() {
    return join(this.jobsDir, "active.json");
  }

  jobPath(jobId) {
    return join(this.jobsDir, `job-${String(jobId)}.json`);
  }

  async initialize() {
    await mkdir(this.jobsDir, { recursive: true });
    const persistedActive = withObservableProgress(await readJsonIfPresent(this.activePath));

    if (!persistedActive) {
      this.activeJob = null;
      return null;
    }

    assertWeeklyReportJob(persistedActive);

    const saved = withObservableProgress(await readJsonIfPresent(this.jobPath(persistedActive.jobId)));
    const terminal = saved && saved.state !== "running" ? saved : persistedActive;
    if (terminal.state !== "running") {
      assertWeeklyReportJob(terminal);
      await removeActive(this.activePath);
      this.jobs.set(terminal.jobId, terminal);
      this.activeJob = null;
      return null;
    }

    const interrupted = finalizeWeeklyReportJob(persistedActive, {
      state: "reject",
      reason: "agent_interrupted",
      error: {
        code: "READING_LIST_JOB_INTERRUPTED",
        message: "The service restarted before the weekly report Job completed.",
        retryable: true
      }
    });
    await this.persistJob(interrupted, { active: false });
    this.jobs.set(interrupted.jobId, interrupted);
    this.activeJob = null;
    const existingTrace = await this.traceStore.readTrace(interrupted.traceId);

    if (!existingTrace) {
      await this.traceStore.createTrace({
        traceId: interrupted.traceId,
        jobId: interrupted.jobId,
        input: {
          recoveredAfterInterruption: true,
          originalCreatedAt: persistedActive.createdAt,
          reportKey: persistedActive.reportKey
        }
      });
    }

    await this.traceStore.appendTimeline(interrupted.traceId, {
      type: "job_interrupted",
      stage: persistedActive.agentStage,
      outcome: "reject",
      reason: "agent_interrupted"
    });
    await this.traceStore.updateMeta(interrupted.traceId, {
      state: "reject",
      result: interrupted.result,
      completedAt: interrupted.completedAt
    });
    return publicJob(interrupted);
  }

  async createOrReuse(input = {}) {
    if (this.activeJob?.state === "running") {
      return publicJob(this.activeJob, true);
    }

    const jobId = `weekly-report-job-${randomUUID()}`;
    const traceId = `weekly-report-trace-${randomUUID()}`;
    const job = createWeeklyReportJob({
      jobId,
      traceId,
      reportKey: input.reportKey,
      options: input.options || input
    });
    const controller = new AbortController();
    let resolveCompletion;
    const completion = new Promise((resolve) => {
      resolveCompletion = resolve;
    });

    this.activeJob = job;
    this.jobs.set(jobId, job);
    this.abortControllers.set(jobId, controller);
    this.completions.set(jobId, { promise: completion, resolve: resolveCompletion });

    try {
      await this.persistJob(job, { active: true });
      await this.traceStore.createTrace({
        traceId,
        jobId,
        input,
        createdAt: job.createdAt
      });
      await this.traceStore.appendTimeline(traceId, {
        type: "job_started",
        stage: "create_job",
        outcome: "continue"
      });
    } catch (error) {
      this.activeJob = null;
      this.jobs.delete(jobId);
      this.abortControllers.delete(jobId);
      this.completions.delete(jobId);
      await removeActive(this.activePath);
      throw error;
    }

    void this.run(jobId, input, controller.signal);
    return publicJob(job, false);
  }

  async run(jobId, input, signal) {
    try {
      const output = await this.execute(input, {
        jobId,
        traceId: this.jobs.get(jobId)?.traceId,
        signal,
        updateStage: (stage, patch) => this.updateStage(jobId, stage, patch),
        recordTrace: (event) => this.recordTrace(jobId, event),
        writeTrace: (name, value) => this.writeTrace(jobId, name, value),
        requestManualReview: (review) => this.requestManualReview(jobId, review, signal)
      });

      if (!this.isActiveRunning(jobId)) {
        return;
      }

      if (this.activeJob.cancelRequested || signal.aborted) {
        await this.finish(jobId, {
          state: "reject",
          reason: "admin_cancelled"
        });
        return;
      }

      if (output?.state === "publish") {
        await this.finish(jobId, {
          state: "publish",
          reason: output.reason || "completed",
          result: persistedResult(output),
          markdown: output.markdown,
          publishOutput: output,
          publishInput: input,
          publishSignal: signal
        });
        return;
      }

      if (output?.state === "reject") {
        if (output.reason === "admin_rejected" || output.reason === "admin_cancelled") {
          await this.finish(jobId, {
            state: "reject",
            reason: output.reason,
            result: persistedResult(output),
            markdown: output.markdown
          });
          return;
        }
        const error = new Error(output.reason || "The Agent Loop rejected publication.");
        error.code = String(output?.error?.code || "READING_LIST_PUBLISH_REJECTED");
        error.stage = String(output?.stage || output?.agentStage || this.activeJob.agentStage || "pipeline");
        error.paperId = String(output?.paperId || "");
        error.retryable = Boolean(output?.error?.retryable);
        error.rejectJob = true;
        error.markdown = output.markdown;
        error.result = persistedResult(output);
        throw error;
      }

      const error = new Error("Agent Loop returned a final state other than publish or reject.");
      error.code = "READING_LIST_PUBLISH_REJECTED";
      error.stage = String(this.activeJob.agentStage || "pipeline");
      error.retryable = false;
      error.rejectJob = true;
      error.markdown = output?.markdown;
      throw error;
    } catch (error) {
      if (!this.isActiveRunning(jobId)) {
        return;
      }

      if (error?.code === "READING_LIST_JOB_CANCELLED") {
        await this.finish(jobId, {
          state: "reject",
          reason: "admin_cancelled",
          error: errorRecord(error),
          markdown: error?.markdown
        });
        return;
      }

      if (error?.code === "READING_LIST_ADMIN_REJECTED") {
        await this.finish(jobId, {
          state: "reject",
          reason: "admin_rejected",
          result: error?.result,
          error: errorRecord(error),
          markdown: error?.markdown
        });
        return;
      }

      let decision;
      try {
          decision = await this.requestManualReview(jobId, {
            kind: "execution_failure",
            stage: String(error?.stage || this.activeJob.agentStage || "pipeline"),
            paperId: String(error?.paperId || ""),
            summary: String(error?.detail || error?.message || "自动处理无法继续，需要管理员决定是否重试任务。"),
            issues: [errorRecord(error)],
            repairAttempts: 0,
            allowedActions: ["retry_job", "exit_task"]
          }, signal);
      } catch (reviewError) {
        await this.finish(jobId, {
          state: "reject",
          reason: reviewError?.code === "READING_LIST_JOB_CANCELLED"
            ? "admin_cancelled"
            : "manual_review_failed",
          error: errorRecord(reviewError),
          markdown: error?.markdown
        });
        return;
      }

      if (decision?.action === "retry_job") {
        await this.updateStage(jobId, "create_job");
        await this.run(jobId, input, signal);
        return;
      }

      await this.finish(jobId, {
        state: "reject",
        reason: "admin_rejected",
        result: error?.result,
        error: errorRecord(error),
        markdown: error?.markdown
      });
      return;

    }
  }

  isActiveRunning(jobId) {
    return this.activeJob?.jobId === jobId && this.activeJob.state === "running";
  }

  async updateStage(jobId, stage, patch = {}) {
    if (!this.isActiveRunning(jobId)) {
      return this.getJob(jobId);
    }

    if (!String(stage || "").trim()) {
      throw new TypeError("Weekly report agentStage is required.");
    }

    const safePatch = redactTraceValue(patch);
    const updatedAt = new Date().toISOString();
    const stageChanged = this.activeJob.agentStage !== String(stage);
    const next = {
      ...this.activeJob,
      ...safePatch,
      jobId: this.activeJob.jobId,
      traceId: this.activeJob.traceId,
      reportKey: this.activeJob.reportKey,
      state: "running",
      agentStage: String(stage),
      updatedAt,
      progress: {
        ...this.activeJob.progress,
        stageStartedAt: stageChanged ? updatedAt : this.activeJob.progress.stageStartedAt,
        lastEventAt: updatedAt,
        lastEventType: "stage_updated",
        paperId: stageChanged ? "" : this.activeJob.progress.paperId
      },
      counts: safePatch.counts
        ? { ...this.activeJob.counts, ...safePatch.counts }
        : this.activeJob.counts,
      result: null,
      completedAt: ""
    };
    assertWeeklyReportJob(next);
    this.activeJob = next;
    this.jobs.set(jobId, next);
    await this.persistJob(next, { active: true });
    await this.traceStore.appendTimeline(next.traceId, {
      type: "stage_updated",
      stage: next.agentStage,
      outcome: "continue"
    });
    return publicJob(next);
  }

  recordTrace(jobId, event) {
    if (this.finalizations.has(jobId)) {
      return Promise.resolve(null);
    }
    const previous = this.traceUpdates.get(jobId) || Promise.resolve();
    const operation = previous
      .catch(() => undefined)
      .then(() => this.recordTraceOnce(jobId, event));
    this.traceUpdates.set(jobId, operation);
    return operation;
  }

  async recordTraceOnce(jobId, event) {
    const job = this.jobs.get(jobId) || await this.getJob(jobId);
    if (!job) {
      return null;
    }
    const entry = await this.traceStore.appendTimeline(job.traceId, event);
    if (this.isActiveRunning(jobId)) {
      const eventPaperId = String(event?.paperId || "").trim();
      const next = {
        ...this.activeJob,
        updatedAt: entry.timestamp,
        progress: {
          ...this.activeJob.progress,
          lastEventAt: entry.timestamp,
          lastEventType: String(event?.type || "trace_event"),
          paperId: eventPaperId || this.activeJob.progress.paperId
        }
      };
      assertWeeklyReportJob(next);
      this.activeJob = next;
      this.jobs.set(jobId, next);
      await this.persistJob(next, { active: true });
    }
    return entry;
  }

  async writeTrace(jobId, name, value) {
    const job = this.jobs.get(jobId) || await this.getJob(jobId);
    if (!job) {
      return null;
    }
    return this.traceStore.writeJson(job.traceId, name, value);
  }

  async requestManualReview(jobId, review = {}, signal) {
    if (!this.isActiveRunning(jobId)) {
      throw new Error("Only the active running weekly report Job can request manual review.");
    }
    if (this.manualReviews.has(jobId) || this.activeJob.manualReview) {
      throw new Error("The weekly report Job is already waiting for an administrator decision.");
    }

    const requestedAt = new Date().toISOString();
    const normalizedReview = normalizeManualReviewRequest({
      ...review,
      stage: review.stage || this.activeJob.agentStage || "manual_review",
      resumeStage: review.resumeStage || review.stage || this.activeJob.agentStage || "manual_review"
    }, { requestedAt });
    const manualReview = manualReviewWithActiveItem(redactTraceValue(normalizedReview));
    const activeItem = manualReviewItem(manualReview, manualReview.activeItemId);
    const waiting = {
      ...this.activeJob,
      agentStage: manualReview.stage,
      manualReview,
      updatedAt: requestedAt,
      progress: {
        ...this.activeJob.progress,
        stageStartedAt: this.activeJob.agentStage === manualReview.stage
          ? this.activeJob.progress.stageStartedAt
          : requestedAt,
        lastEventAt: requestedAt,
        lastEventType: "manual_review_requested",
        paperId: manualReview.paperId || this.activeJob.progress.paperId
      }
    };
    let resolveDecision;
    let rejectDecision;
    const promise = new Promise((resolve, reject) => {
      resolveDecision = resolve;
      rejectDecision = reject;
    });
    const abort = () => {
      const error = new Error("Weekly report manual review was cancelled.");
      error.name = "AbortError";
      error.code = "READING_LIST_JOB_CANCELLED";
      rejectDecision(error);
    };
    signal?.addEventListener("abort", abort, { once: true });
    this.manualReviews.set(jobId, {
      resolve: resolveDecision,
      reject: rejectDecision,
      promise,
      cleanup: () => signal?.removeEventListener("abort", abort)
    });
    assertWeeklyReportJob(waiting);
    this.activeJob = waiting;
    this.jobs.set(jobId, waiting);
    try {
      await this.persistJob(waiting, { active: true });
      await this.traceStore.appendTimeline(waiting.traceId, {
        type: "manual_review_requested",
        kind: manualReview.kind,
        stage: manualReview.stage,
        scope: activeItem.scope,
        paperId: manualReview.paperId,
        relatedPaperIds: manualReview.relatedPaperIds,
        summary: manualReview.summary,
        issues: manualReview.issues,
        repairAttempts: manualReview.repairAttempts,
        allowedActions: manualReview.allowedActions,
        items: manualReview.items
      });
    } catch (error) {
      this.manualReviews.get(jobId)?.cleanup?.();
      this.manualReviews.delete(jobId);
      throw error;
    }

    try {
      return await promise;
    } finally {
      this.manualReviews.get(jobId)?.cleanup?.();
      this.manualReviews.delete(jobId);
    }
  }

  async decide(jobId, decision = {}) {
    const suppliedDecisionId = String(decision.decisionId || "").trim();
    const suppliedItemId = String(decision.itemId || "").trim();
    const suppliedAction = String(decision.action || "").trim();
    const existing = this.jobs.get(jobId) || await this.getJob(jobId);
    const previousReceipt = suppliedDecisionId
      ? (Array.isArray(existing?.adminDecisionReceipts) ? existing.adminDecisionReceipts : [])
        .find((receipt) => receipt?.decisionId === suppliedDecisionId)
      : null;
    if (previousReceipt) {
      if (previousReceipt.itemId === suppliedItemId && previousReceipt.action === suppliedAction) {
        return publicJob(existing);
      }
      throw manualDecisionError("The administrator decision ID was already used for another action.", "READING_LIST_MANUAL_REVIEW_DECISION_CONFLICT");
    }
    if (!this.isActiveRunning(jobId) || !this.activeJob.manualReview) {
      throw manualDecisionError(
        "The weekly report Job is not waiting for an administrator decision.",
        "READING_LIST_MANUAL_REVIEW_NOT_PENDING"
      );
    }
    const pending = this.manualReviews.get(jobId);
    if (!pending) {
      throw manualDecisionError(
        "The in-memory administrator decision request is unavailable.",
        "READING_LIST_MANUAL_REVIEW_UNAVAILABLE"
      );
    }
    const review = this.activeJob.manualReview;
    const itemId = suppliedItemId || review.activeItemId;
    const selectedItem = manualReviewItem(review, itemId);
    if (!selectedItem) {
      throw manualDecisionError("The requested administrator review item is not pending.");
    }
    const action = suppliedAction;
    if (!selectedItem.allowedActions.includes(action)) {
      throw manualDecisionError("The requested administrator action is not allowed for this issue.");
    }
    const decisionId = suppliedDecisionId || randomUUID();
    const reason = String(decision.reason || "").trim();
    if (action === "include_below_threshold" && reason.length < 8) {
      throw manualDecisionError("Manual inclusion requires an administrator reason of at least eight characters.");
    }
    if (action === "include_below_threshold" && ["fullText", "identity", "evidence", "crossPaper"]
      .some((gate) => selectedItem.gateStatus?.[gate] !== "passed")) {
      throw manualDecisionError("Manual inclusion cannot bypass a failed credibility gate.");
    }
    const requestedPaperId = String(decision.paperId || "").trim();
    const relatedPaperIds = selectedItem.relatedPaperIds || [];
    const approvedIssueKeys = action === "confirm_evidence"
      ? (Array.isArray(selectedItem.approvableIssueKeys)
        ? selectedItem.approvableIssueKeys
        : [])
      : [];
    const evidenceReviews = action === "confirm_evidence"
      ? (Array.isArray(selectedItem.evidenceReviews)
        ? selectedItem.evidenceReviews.filter((entry) => approvedIssueKeys.includes(entry?.issueKey))
        : [])
      : [];
    if (action === "confirm_evidence" && (!approvedIssueKeys.length || !evidenceReviews.length)) {
      throw manualDecisionError("Evidence confirmation requires reviewable issues and source excerpts.");
    }
    let paperId = "";
    if (action === "skip_paper") {
      paperId = requestedPaperId || String(selectedItem.paperId || "").trim();
      const allowedPaperIds = new Set([
        ...relatedPaperIds,
        String(selectedItem.paperId || "").trim()
      ].filter(Boolean));
      if (!paperId || !allowedPaperIds.has(paperId)) {
        throw manualDecisionError("Skip-paper requires the administrator to select one related paper.");
      }
    }

    const decidedAt = new Date().toISOString();
    const receipt = { decisionId, itemId, action, decidedAt };
    const next = {
      ...this.activeJob,
      manualReview: null,
      adminDecisionReceipts: [...(this.activeJob.adminDecisionReceipts || []), receipt].slice(-50),
      updatedAt: decidedAt,
      progress: {
        ...this.activeJob.progress,
        lastEventAt: decidedAt,
        lastEventType: "manual_review_decided",
        paperId: paperId || this.activeJob.progress.paperId
      }
    };
    assertWeeklyReportJob(next);
    await this.traceStore.appendTimeline(next.traceId, {
      type: "manual_review_decided",
      stage: next.agentStage,
      scope: paperId ? "paper" : "job",
      action,
      decisionId,
      itemId,
      paperId,
      reason,
      ...(action === "confirm_evidence" ? { approvedIssueKeys, evidenceReviews } : {}),
      decidedAt
    });
    await this.persistJob(next, { active: true });
    this.activeJob = next;
    this.jobs.set(jobId, next);
    pending.resolve({
      action,
      decisionId,
      itemId,
      paperId,
      reason,
      ...(action === "confirm_evidence" ? { approvedIssueKeys, evidenceReviews } : {}),
      decidedAt
    });
    return publicJob(next);
  }

  async cancel(jobId) {
    const existingFinalization = this.finalizations.get(jobId);

    if (existingFinalization) {
      return existingFinalization;
    }

    if (!this.isActiveRunning(jobId)) {
      return this.getJob(jobId);
    }

    const cancelledAt = new Date().toISOString();
    const cancelling = {
      ...this.activeJob,
      cancelRequested: true,
      updatedAt: cancelledAt,
      progress: {
        ...this.activeJob.progress,
        lastEventAt: cancelledAt,
        lastEventType: "job_cancel_requested"
      }
    };
    this.activeJob = cancelling;
    this.jobs.set(jobId, cancelling);
    await this.persistJob(cancelling, { active: true });
    this.abortControllers.get(jobId)?.abort();
    await this.traceStore.appendTimeline(cancelling.traceId, {
      type: "job_cancel_requested",
      stage: cancelling.agentStage,
      outcome: "reject",
      reason: "admin_cancelled"
    });
    return this.finish(jobId, {
      state: "reject",
      reason: "admin_cancelled",
      error: {
        code: "READING_LIST_JOB_CANCELLED",
        message: "The weekly report Job was cancelled by the administrator.",
        retryable: true
      }
    });
  }

  async finish(jobId, options = {}) {
    const existingFinalization = this.finalizations.get(jobId);

    if (existingFinalization) {
      return existingFinalization;
    }

    const operation = Promise.resolve().then(() => this.finishOnce(jobId, options));
    this.finalizations.set(jobId, operation);
    try {
      return await operation;
    } catch (error) {
      this.finalizations.delete(jobId);
      throw error;
    }
  }

  async finishOnce(jobId, {
    state,
    reason,
    result,
    error,
    markdown,
    publishOutput,
    publishInput,
    publishSignal
  } = {}) {
    const pendingTraceUpdate = this.traceUpdates.get(jobId);
    if (pendingTraceUpdate) {
      await pendingTraceUpdate.catch(() => undefined);
    }
    if (!this.isActiveRunning(jobId)) {
      return this.getJob(jobId);
    }

    let finalState = state;
    let finalReason = reason;
    let finalResult = result;
    let finalError = error;

    if (state === "publish") {
      try {
        await this.publish(publishOutput, {
          job: publicJob(this.activeJob),
          input: publishInput,
          signal: publishSignal
        });
      } catch (publishError) {
        const error = publishError instanceof Error
          ? publishError
          : new Error(String(publishError || "Weekly report publication failed."));
        error.code = String(error.code || "READING_LIST_PUBLISH_FAILED");
        error.stage = "publish";
        error.retryable = Boolean(error.retryable);
        error.rejectJob = true;
        throw error;
      }
    }

    const completedAt = new Date().toISOString();
    const completingJob = {
      ...this.activeJob,
      updatedAt: completedAt,
      progress: {
        ...this.activeJob.progress,
        lastEventAt: completedAt,
        lastEventType: "job_completed"
      }
    };
    const job = finalizeWeeklyReportJob(completingJob, {
      state: finalState,
      reason: finalReason,
      result: finalResult,
      error: finalError ? redactTraceValue(finalError) : null,
      now: completedAt
    });

    if (markdown) {
      await this.traceStore.writeResult(job.traceId, markdown);
    }

    await this.traceStore.appendTimeline(job.traceId, {
      type: "job_completed",
      stage: finalState,
      outcome: finalState,
      reason: job.result.reason
    });
    await this.traceStore.updateMeta(job.traceId, {
      state: finalState,
      result: job.result,
      error: job.error,
      completedAt: job.completedAt
    });
    await this.persistJob(job, { active: false });
    this.jobs.set(jobId, job);
    this.activeJob = null;
    this.abortControllers.delete(jobId);
    this.manualReviews.delete(jobId);
    this.traceUpdates.delete(jobId);
    const completion = this.completions.get(jobId);
    completion?.resolve(publicJob(job));
    this.completions.delete(jobId);
    if (job.state === "publish" && typeof this.onPublished === "function") {
      void Promise.resolve().then(() => this.onPublished({
        job: publicJob(job), input: publishInput
      })).catch(() => this.traceStore.writeJson(job.traceId, "post-publication-advice", {
        jobId: job.jobId,
        traceId: job.traceId,
        markdownSha256: finalReportMarkdownSha256(markdown),
        evaluatorVersion: "1",
        status: "incomplete",
        reason: "advice_start_failed",
        startedAt: job.completedAt,
        completedAt: new Date().toISOString(),
        callsUsed: 0,
        checkedUnits: 0,
        uncheckedUnits: 0,
        findings: []
      }).catch(() => undefined));
    }
    return publicJob(job);
  }

  async persistJob(job, { active }) {
    assertWeeklyReportJob(job);
    const persisted = redactTraceValue(job);
    // Both files describe the same snapshot. Stage and trace writers share this queue.
    const write = this.pendingWrite.then(async () => {
      await writeJsonAtomic(this.jobPath(job.jobId), persisted);
      if (active) await writeJsonAtomic(this.activePath, persisted);
      else await removeActive(this.activePath);
    });
    this.pendingWrite = write.catch(() => {});
    return write;
  }

  async getActive() {
    return this.activeJob?.state === "running" ? publicJob(this.activeJob) : null;
  }

  async getJob(jobId) {
    const memoryJob = this.jobs.get(jobId);
    if (memoryJob) {
      return publicJob(memoryJob);
    }

    const persisted = withObservableProgress(await readJsonIfPresent(this.jobPath(jobId)));
    if (!persisted) {
      return null;
    }

    assertWeeklyReportJob(persisted);
    this.jobs.set(jobId, persisted);
    return publicJob(persisted);
  }

  async waitForCompletion(jobId) {
    const completion = this.completions.get(jobId);
    if (completion) {
      return completion.promise;
    }

    return this.getJob(jobId);
  }
}
