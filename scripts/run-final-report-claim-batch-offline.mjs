#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { mkdir, writeFile } from "node:fs/promises";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { evaluateBatchedFinalReportClaimUnit } from "../weekly-report/final-report-claim-batch.js";
import { FINAL_REPORT_CLAIM_BATCH_CASES } from "../weekly-report/final-report-claim-offline-cases.js";
import { evaluateFinalReportClaimUnits } from "../weekly-report/final-report-claim-evaluator.js";
import { inventoryFinalReportClaimUnit } from "../weekly-report/final-report-claim-inventory.js";
import { evaluateInventoriedFinalReportClaimUnit } from "../weekly-report/final-report-claim-span-evaluator.js";
import { splitFinalReportClaimSpans } from "../weekly-report/final-report-claim-spans.js";
import { redactTraceValue } from "../weekly-report/trace-store.js";
import { loadCase } from "./run-final-report-claim-inventory-offline.mjs";

const defaultPath = (phase) => resolve("outputs",
  `final-report-claim-batch-${phase}-${new Date().toISOString().replace(/[:.]/gu, "-")}-${randomUUID().slice(0, 8)}.json`);
const incomplete = (reason) => ({ status: "incomplete", reason, candidateFindings: [],
  calls: [], durationMs: 0, assessment: "unassessed" });
const reasonOf = (error) => error?.code === "CALL_BUDGET_EXCEEDED"
  ? "call_budget_exceeded" : error?.name === "AbortError" ? "model_aborted" : "experiment_error";
const targetFinding = (finding, targetQuote) => finding.quote?.includes(targetQuote) === true;
const matchesCaseQuote = (finding, caseInfo) => [caseInfo.targetQuote,
  ...(caseInfo.alternativeTargetQuotes || [])].some((quote) => targetFinding(finding, quote));
const assess = (caseInfo, outcome, inventory) => {
  if (outcome.status !== "completed") return "unassessed";
  const listed = inventory ? inventory.claims.some((claim) =>
    matchesCaseQuote({ quote: claim.quote }, caseInfo)) : true;
  if (!listed) return "not_listed";
  const findings = outcome.candidateFindings.filter((finding) =>
    matchesCaseQuote(finding, caseInfo));
  if (caseInfo.label === "clear_positive") {
    const relevant = findings.filter((finding) => finding.issueType === "mechanism_misgrouping"
      && (!caseInfo.keyPaperId || finding.paperIds.includes(caseInfo.keyPaperId)));
    if (relevant.some((finding) => finding.level === "confirmed_mismatch")) return "detected";
    return relevant.length ? "needs_review" : "not_detected";
  }
  if (caseInfo.label === "supported_negative") return findings.some((finding) =>
    finding.level === "confirmed_mismatch") ? "false_confirmed" : findings.length
      ? "warning" : "no_target_issue";
  return findings.length ? findings.map((finding) => finding.level).join(",") : "no_target_issue";
};

export const runOfflineFinalReportClaimBatchComparison = async ({
  traceRoot = resolve(".cache", "weekly-report-traces"),
  caseIds = FINAL_REPORT_CLAIM_BATCH_CASES.filter((entry) => !entry.followupOnly)
    .map(({ caseId }) => caseId),
  phase = "cost", rounds = 4, maxCalls,
  callModel, outputPath = defaultPath(phase)
} = {}) => {
  const phaseCap = phase === "cost" ? 20 : phase === "semantic" ? 60 : 0;
  const callLimit = maxCalls ?? phaseCap;
  if (!phaseCap || !Number.isInteger(callLimit) || callLimit < 1 || callLimit > phaseCap
    || !Number.isInteger(rounds) || rounds < 1 || (phase === "semantic" && rounds > 4)
    || typeof callModel !== "function" || !Array.isArray(caseIds)
    || caseIds.some((id) => !FINAL_REPORT_CLAIM_BATCH_CASES.some((entry) => entry.caseId === id))) {
    throw new RangeError("Invalid or over-budget final claim batch comparison settings.");
  }
  const callLedger = [];
  const claimsPerReportRound = new Map();
  const annotateCalls = (caseId, round, arm, stage, calls = []) => {
    const entries = callLedger.filter((entry) => entry.caseId === caseId
      && entry.round === round && entry.arm === arm && entry.stage === stage);
    for (const [index, call] of calls.entries()) {
      const entry = entries[index];
      if (!entry) continue;
      entry.outcome = call.outcome || (call.validationField ? "format_failed"
        : call.errorName ? "call_failed" : "completed");
      if (call.validationField) entry.validationField = call.validationField;
      if (call.validationFields?.length) entry.validationFields = call.validationFields;
      if (Number.isInteger(call.extraRowCount)) entry.extraRowCount = call.extraRowCount;
    }
  };
  const budgetedCall = (caseId, round, arm) => async (prompt, options = {}) => {
    if (callLedger.length >= callLimit) {
      const error = new Error("Model-call budget exhausted.");
      error.name = "AbortError";
      error.code = "CALL_BUDGET_EXCEEDED";
      throw error;
    }
    const started = Date.now();
    const entry = { phase, caseId, round, arm, stage: options.role,
      batchId: options.batchId || null, claimIds: options.claimIds || [],
      attemptType: options.attemptType || "initial",
      startedAt: new Date(started).toISOString() };
    callLedger.push(entry);
    try {
      const response = await callModel(prompt, options);
      entry.outcome = "returned";
      return response;
    } catch (error) {
      entry.outcome = error?.name === "AbortError" ? "aborted" : "call_failed";
      if (error?.name === "AbortError") throw error;
      const safeError = new Error("ModelCallError");
      safeError.name = "ModelCallError";
      throw safeError;
    } finally {
      entry.durationMs = Math.max(0, Date.now() - started);
    }
  };
  const inventoryFor = async (loaded, caseId, round, arm) => {
    const split = splitFinalReportClaimSpans({ unit: loaded.unit,
      markdown: loaded.input.markdown });
    if (split.status !== "ready") return incomplete(split.reason);
    let inventory;
    try {
      inventory = await inventoryFinalReportClaimUnit({ unit: loaded.unit,
        spans: split.spans, input: loaded.input,
        callModel: budgetedCall(caseId, round, arm) });
    } catch (error) {
      annotateCalls(caseId, round, arm, "final_report_claim_inventory", error?.completedCalls);
      throw error;
    }
    annotateCalls(caseId, round, arm, "final_report_claim_inventory", inventory.calls);
    if (inventory.status !== "completed") return inventory;
    const countKey = `${loaded.traceId}:${round}`;
    const previous = claimsPerReportRound.get(countKey) || 0;
    if (previous + inventory.claims.length > 20) return {
      ...inventory, status: "incomplete", reason: "claim_limit_exceeded"
    };
    claimsPerReportRound.set(countKey, previous + inventory.claims.length);
    return inventory;
  };
  const reports = [];
  for (const caseId of caseIds) {
    const caseInfo = FINAL_REPORT_CLAIM_BATCH_CASES.find((entry) => entry.caseId === caseId);
    const loaded = await loadCase(traceRoot, caseInfo.sourceCaseId || caseId);
    const base = { caseId, traceId: caseInfo.traceId, label: caseInfo.label };
    if (loaded.status !== "ready") {
      reports.push({ ...base, status: "incomplete", reason: loaded.reason,
        ...(phase === "semantic" ? { rounds: Array.from({ length: rounds }, (_, index) => ({
          round: index + 1, callOrder: (index + 1) % 2
            ? ["control", "experiment"] : ["experiment", "control"],
          control: incomplete(loaded.reason), experiment: incomplete(loaded.reason)
        })) } : {}) });
      continue;
    }
    if (phase === "cost") {
      let inventory;
      try {
        inventory = await inventoryFor(loaded, caseId, 1, "shared_inventory");
      } catch (error) {
        inventory = incomplete(reasonOf(error));
      }
      let perClaim = incomplete(inventory.reason || "inventory_incomplete");
      let batched = incomplete(inventory.reason || "inventory_incomplete");
      if (inventory.status === "completed") {
        try {
          perClaim = await evaluateInventoriedFinalReportClaimUnit({
            unit: loaded.unit, inventory, input: loaded.input,
            evidenceIndex: loaded.evidenceIndex,
            callModel: budgetedCall(caseId, 1, "per_claim")
          });
          annotateCalls(caseId, 1, "per_claim", "final_report_claim_evaluation", perClaim.calls);
        } catch (error) {
          annotateCalls(caseId, 1, "per_claim", "final_report_claim_evaluation", error?.completedCalls);
          perClaim = incomplete(reasonOf(error));
        }
        try {
          batched = await evaluateBatchedFinalReportClaimUnit({
            unit: loaded.unit, inventory, input: loaded.input,
            evidenceIndex: loaded.evidenceIndex,
            callModel: budgetedCall(caseId, 1, "batched")
          });
          annotateCalls(caseId, 1, "batched", "final_report_claim_batch_evaluation", batched.calls);
        } catch (error) { batched = incomplete(reasonOf(error)); }
      }
      reports.push({ ...base, inventory, perClaim, batched,
        status: inventory.status === "completed" && perClaim.status === "completed"
          && batched.status === "completed" ? "completed" : "incomplete" });
      continue;
    }
    const roundResults = [];
    for (let round = 1; round <= rounds; round += 1) {
      const callOrder = round % 2 ? ["control", "experiment"] : ["experiment", "control"];
      const arms = {};
      for (const arm of callOrder) {
        if (callLedger.length >= callLimit) {
          arms[arm] = incomplete("call_budget_exceeded");
          continue;
        }
        if (arm === "control") {
          try {
            const evaluated = await evaluateFinalReportClaimUnits({
              input: loaded.input, units: [loaded.unit], evidenceIndex: loaded.evidenceIndex,
              callModel: budgetedCall(caseId, round, arm)
            });
            annotateCalls(caseId, round, arm, "final_report_claim_evaluation", evaluated.calls);
            arms.control = { status: evaluated.status,
              unitResult: evaluated.units[0], candidateFindings: evaluated.findings,
              calls: evaluated.calls, durationMs: evaluated.durationMs,
              assessment: assess(caseInfo, { status: evaluated.status,
                candidateFindings: evaluated.findings }) };
          } catch (error) {
            annotateCalls(caseId, round, arm, "final_report_claim_evaluation", error?.completedCalls);
            arms.control = incomplete(reasonOf(error));
          }
        } else {
          try {
            const inventory = await inventoryFor(loaded, caseId, round, arm);
            if (inventory.status !== "completed") {
              arms.experiment = { ...incomplete(inventory.reason), inventory };
              continue;
            }
            const evaluated = await evaluateBatchedFinalReportClaimUnit({
              unit: loaded.unit, inventory, input: loaded.input,
              evidenceIndex: loaded.evidenceIndex,
              callModel: budgetedCall(caseId, round, arm)
            });
            annotateCalls(caseId, round, arm, "final_report_claim_batch_evaluation", evaluated.calls);
            arms.experiment = { ...evaluated, inventory,
              assessment: assess(caseInfo, evaluated, inventory),
              inventoryCoverage: inventory.claims.some((claim) =>
                matchesCaseQuote({ quote: claim.quote }, caseInfo))
                ? "listed" : "not_listed" };
          } catch (error) { arms.experiment = incomplete(reasonOf(error)); }
        }
      }
      roundResults.push({ round, callOrder,
        control: arms.control, experiment: arms.experiment });
    }
    reports.push({ ...base, rounds: roundResults,
      status: roundResults.every((round) => round.control.status === "completed"
        && round.experiment.status === "completed") ? "completed" : "incomplete" });
  }
  const diagnostic = { scope: "claim_batch_offline", phase,
    createdAt: new Date().toISOString(), callsUsed: callLedger.length,
    callLedger, reports, status: reports.every((report) => report.status === "completed")
      ? "completed" : "incomplete" };
  const safe = redactTraceValue(JSON.parse(JSON.stringify(diagnostic)));
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(safe, null, 2)}\n`, { flag: "wx" });
  return safe;
};

const isMainModule = Boolean(process.argv[1])
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));
if (isMainModule) {
  const { callWeeklyReportAgentModel } = await import("../server.js");
  const result = await runOfflineFinalReportClaimBatchComparison({
    phase: process.argv[2] || "cost",
    callModel: (prompt, options) => callWeeklyReportAgentModel(prompt, options)
  });
  process.stdout.write(`${result.phase}: ${result.status}, calls ${result.callsUsed}\n`);
}
