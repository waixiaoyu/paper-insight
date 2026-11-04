#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { FINAL_REPORT_CLAIM_PILOT_BASELINE, compareFinalReportClaimPilot } from "../weekly-report/final-report-claim-baseline.js";
import { buildFinalReportClaimEvidence } from "../weekly-report/final-report-claim-evidence.js";
import { evaluateFinalReportClaimUnits } from "../weekly-report/final-report-claim-evaluator.js";
import { inventoryFinalReportClaimUnit } from "../weekly-report/final-report-claim-inventory.js";
import { evaluateInventoriedFinalReportClaimUnit } from "../weekly-report/final-report-claim-span-evaluator.js";
import { splitFinalReportClaimSpans } from "../weekly-report/final-report-claim-spans.js";
import { extractFinalReportClaimUnits } from "../weekly-report/final-report-claim-units.js";
import { buildFinalReportEvaluationInput } from "../weekly-report/final-report-evaluation-input.js";
import { redactTraceValue } from "../weekly-report/trace-store.js";

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const diagnosticPath = () => resolve("outputs",
  `final-report-claim-inventory-${new Date().toISOString().replace(/[:.]/gu, "-")}-${randomUUID().slice(0, 8)}.json`);
const knownCases = FINAL_REPORT_CLAIM_PILOT_BASELINE.flatMap((report) =>
  report.cases.map((entry) => ({ ...entry, traceId: report.traceId })));
const incomplete = (reason) => ({ status: "incomplete", reason,
  candidateFindings: [], calls: [], durationMs: 0 });
const compareCase = (caseId, traceId, unitResults, findings) => {
  const comparison = compareFinalReportClaimPilot({ traceId, unitResults, findings });
  return Object.fromEntries(Object.entries(comparison).map(([kind, ids]) => [kind,
    ids.filter((id) => id === caseId)]));
};

const loadCase = async (traceRoot, caseId) => {
  const baseline = knownCases.find((entry) => entry.id === caseId);
  if (!baseline) return { status: "incomplete", reason: "unknown_case" };
  const traceId = baseline.traceId;
  const directory = join(traceRoot, traceId);
  try {
    const files = await readdir(directory);
    if (files.some((name) => /^repair-result(?:-\d+)?\.json$/iu.test(name)
      || /^paper-drafts-admin-.*\.json$/iu.test(name))) {
      return { status: "incomplete", traceId, reason: "artifact_version_unverified" };
    }
    const [assembled, selection, drafts, evidence] = await Promise.all([
      readJson(join(directory, "assembled-report.json")),
      readJson(join(directory, "selection-artifacts.json")),
      readJson(join(directory, "paper-drafts.json")),
      readJson(join(directory, "evidence-artifacts.json"))
    ]);
    const input = buildFinalReportEvaluationInput({ markdown: assembled.markdown,
      selectedItems: selection.selected, paperDrafts: drafts.succeeded });
    const extracted = extractFinalReportClaimUnits(assembled.markdown);
    const evidenceIndex = buildFinalReportClaimEvidence({ input,
      paperDrafts: drafts.succeeded, evidenceEntries: evidence.succeeded });
    if (input.status !== "ready" || extracted.status !== "ready" || evidenceIndex.status !== "ready") {
      return { status: "incomplete", traceId,
        reason: input.reason || extracted.reason || evidenceIndex.reason };
    }
    const matches = extracted.units.filter((unit) => baseline.quoteFragments.some((quote) =>
      unit.text.includes(quote)));
    if (matches.length !== 1) return { status: "incomplete", traceId,
      reason: "target_unit_ambiguous" };
    return { status: "ready", traceId, input, unit: matches[0], evidenceIndex };
  } catch (error) {
    return { status: "incomplete", traceId,
      reason: error?.code === "ENOENT" ? "missing_artifact" : "artifact_invalid" };
  }
};

export const runOfflineFinalReportClaimInventoryComparison = async ({
  traceRoot = resolve(".cache", "weekly-report-traces"),
  caseIds = ["red_team_misgrouped_as_gate", "maturity_claim_from_two_domains"],
  rounds = 4, maxCalls = 60, callModel, outputPath = diagnosticPath()
} = {}) => {
  if (typeof callModel !== "function" || !Array.isArray(caseIds)
    || !Number.isInteger(rounds) || rounds < 1 || !Number.isInteger(maxCalls) || maxCalls < 1) {
    throw new TypeError("Invalid offline claim inventory comparison settings.");
  }
  let callsUsed = 0;
  const claimsPerReportRound = new Map();
  const budgetedCall = async (prompt, options) => {
    if (callsUsed >= maxCalls) {
      const error = new Error("Model-call budget exhausted.");
      error.name = "AbortError";
      error.code = "CALL_BUDGET_EXCEEDED";
      throw error;
    }
    callsUsed += 1;
    return callModel(prompt, options);
  };
  const reports = [];
  for (const caseId of caseIds) {
    const loaded = await loadCase(traceRoot, caseId);
    const traceId = loaded.traceId || knownCases.find((entry) => entry.id === caseId)?.traceId || "unknown";
    const attempts = [];
    for (let round = 1; round <= rounds; round += 1) {
      const callOrder = round % 2 ? ["control", "experiment"] : ["experiment", "control"];
      const arms = {};
      for (const arm of callOrder) {
        if (loaded.status !== "ready") {
          arms[arm] = incomplete(loaded.reason);
          continue;
        }
        if (callsUsed >= maxCalls) {
          arms[arm] = incomplete("call_budget_exceeded");
          continue;
        }
        try {
          if (arm === "control") {
            const evaluated = await evaluateFinalReportClaimUnits({ input: loaded.input,
              units: [loaded.unit], evidenceIndex: loaded.evidenceIndex,
              callModel: budgetedCall });
            arms.control = { status: evaluated.status,
              ...(evaluated.reason ? { reason: evaluated.reason } : {}),
              unitResult: evaluated.units[0], candidateFindings: evaluated.findings,
              calls: evaluated.calls, durationMs: evaluated.durationMs,
              comparison: compareCase(caseId, traceId,
                evaluated.units, evaluated.findings) };
          } else {
            const split = splitFinalReportClaimSpans({ unit: loaded.unit,
              markdown: loaded.input.markdown });
            if (split.status !== "ready") {
              arms.experiment = incomplete(split.reason);
              continue;
            }
            const inventory = await inventoryFinalReportClaimUnit({ unit: loaded.unit,
              spans: split.spans, input: loaded.input, callModel: budgetedCall });
            if (inventory.status !== "completed") {
              arms.experiment = { ...incomplete(inventory.reason), inventory,
                calls: inventory.calls, durationMs: inventory.durationMs };
              continue;
            }
            const countKey = `${traceId}:${round}`;
            const previous = claimsPerReportRound.get(countKey) || 0;
            if (previous + inventory.claims.length > 20) {
              arms.experiment = { ...incomplete("claim_limit_exceeded"), inventory,
                calls: inventory.calls, durationMs: inventory.durationMs };
              continue;
            }
            claimsPerReportRound.set(countKey, previous + inventory.claims.length);
            const evaluated = await evaluateInventoriedFinalReportClaimUnit({
              unit: loaded.unit, inventory, input: loaded.input,
              evidenceIndex: loaded.evidenceIndex, callModel: budgetedCall
            });
            arms.experiment = { ...evaluated, inventory,
              calls: [...inventory.calls.map((call) => ({ stage: "inventory", ...call })),
                ...evaluated.calls.map((call) => ({ stage: "claim", ...call }))],
              durationMs: inventory.durationMs + evaluated.durationMs,
              comparison: compareCase(caseId, traceId,
                [evaluated.unitResult], evaluated.candidateFindings) };
          }
        } catch (error) {
          arms[arm] = incomplete(error?.code === "CALL_BUDGET_EXCEEDED"
            ? "call_budget_exceeded" : error?.name === "AbortError"
              ? "model_aborted" : "experiment_error");
        }
      }
      attempts.push({ round, callOrder, control: arms.control, experiment: arms.experiment });
    }
    reports.push({ caseId, traceId, rounds: attempts });
  }
  const diagnostic = {
    createdAt: new Date().toISOString(), scope: "claim_inventory_ab", reports, callsUsed
  };
  const redacted = redactTraceValue(JSON.parse(JSON.stringify(diagnostic)));
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(redacted, null, 2)}\n`, { flag: "wx" });
  return redacted;
};

const isMainModule = Boolean(process.argv[1])
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const { callWeeklyReportAgentModel } = await import("../server.js");
  const result = await runOfflineFinalReportClaimInventoryComparison({
    callModel: (prompt, options) => callWeeklyReportAgentModel(prompt, options)
  });
  for (const report of result.reports) {
    process.stdout.write(`${report.caseId}：${report.rounds.map((round) =>
      `${round.round} ${round.control.status}/${round.experiment.status}`).join("，")}\n`);
  }
}
