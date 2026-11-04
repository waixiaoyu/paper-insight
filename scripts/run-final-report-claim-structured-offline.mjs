#!/usr/bin/env node

import { randomUUID } from "node:crypto";
import { mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { adjudicateFinalReportClaimFindings } from "../weekly-report/final-report-claim-adjudicator.js";
import { buildFinalReportClaimEvidence } from "../weekly-report/final-report-claim-evidence.js";
import { buildFrozenFinalReportClaimCandidate } from "../weekly-report/final-report-claim-structured-cases.js";
import { adjudicateStructuredFinalReportClaimCandidate } from "../weekly-report/final-report-claim-structured-adjudicator.js";
import { extractFinalReportClaimUnits } from "../weekly-report/final-report-claim-units.js";
import { buildFinalReportEvaluationInput } from "../weekly-report/final-report-evaluation-input.js";
import { redactTraceValue } from "../weekly-report/trace-store.js";

const readJson = async (path) => JSON.parse(await readFile(path, "utf8"));
const defaultSelectors = async () => JSON.parse(await readFile(new URL(
  "../test/fixtures/final-report-claim-structured-cases.json", import.meta.url), "utf8"));
const diagnosticPath = () => resolve("outputs",
  `final-report-claim-structured-${new Date().toISOString().replace(/[:.]/gu, "-")}-${randomUUID().slice(0, 8)}.json`);
const unadjudicated = (candidateId, reason) => ({ status: "unadjudicated",
  candidateId, reason, calls: [], durationMs: 0 });

const loadCandidate = async (traceRoot, selector) => {
  const directory = join(traceRoot, String(selector?.traceId || ""));
  try {
    const files = await readdir(directory);
    if (files.some((name) => /^repair-result(?:-\d+)?\.json$/iu.test(name)
      || /^paper-drafts-admin-.*\.json$/iu.test(name))) {
      return { status: "incomplete", reason: "artifact_version_unverified" };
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
      return { status: "incomplete", reason: input.reason || extracted.reason || evidenceIndex.reason };
    }
    const frozen = buildFrozenFinalReportClaimCandidate({ selector,
      units: extracted.units, input, evidenceIndex });
    return frozen.status === "ready"
      ? { ...frozen, input, evidenceIndex }
      : frozen;
  } catch (error) {
    return { status: "incomplete",
      reason: error?.code === "ENOENT" ? "missing_artifact" : "artifact_invalid" };
  }
};

export const runOfflineStructuredClaimComparison = async ({
  traceRoot = resolve(".cache", "weekly-report-traces"), selectors,
  rounds = 4, maxCalls = 40, callModel, outputPath = diagnosticPath()
} = {}) => {
  if (typeof callModel !== "function" || !Number.isInteger(rounds) || rounds < 1
    || !Number.isInteger(maxCalls) || maxCalls < 1) {
    throw new TypeError("Invalid structured claim comparison settings.");
  }
  if (maxCalls > 40) throw new RangeError("Structured comparison call cap cannot exceed 40.");
  const selectedCases = selectors || await defaultSelectors();
  if (!Array.isArray(selectedCases)) throw new TypeError("Structured cases must be an array.");
  let callsUsed = 0;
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
  const cases = [];
  for (const selector of selectedCases) {
    const loaded = await loadCandidate(traceRoot, selector);
    const attempts = [];
    for (let round = 1; round <= rounds; round += 1) {
      const callOrder = round % 2 ? ["control", "experiment"] : ["experiment", "control"];
      const arms = {};
      for (const arm of callOrder) {
        const candidateId = loaded.candidate?.candidateId;
        if (loaded.status !== "ready") {
          arms[arm] = unadjudicated(candidateId, loaded.reason);
          continue;
        }
        if (callsUsed >= maxCalls) {
          arms[arm] = unadjudicated(candidateId, "call_budget_exceeded");
          continue;
        }
        try {
          if (arm === "control") {
            const checked = await adjudicateFinalReportClaimFindings({
              input: loaded.input, units: [loaded.unit], evidenceIndex: loaded.evidenceIndex,
              candidateFindings: [loaded.finding], callModel: budgetedCall
            });
            const accepted = checked.adjudications[0];
            arms.control = accepted
              ? { status: "completed", ...accepted, calls: checked.calls,
                durationMs: checked.durationMs }
              : { ...unadjudicated(candidateId,
                checked.unadjudicatedFindings[0]?.reason || checked.reason || "unadjudicated"),
                calls: checked.calls, durationMs: checked.durationMs };
          } else {
            arms.experiment = await adjudicateStructuredFinalReportClaimCandidate({
              candidate: loaded.candidate, callModel: budgetedCall
            });
          }
        } catch (error) {
          arms[arm] = unadjudicated(candidateId, error?.code === "CALL_BUDGET_EXCEEDED"
            ? "call_budget_exceeded" : error?.name === "AbortError"
              ? "model_aborted" : "experiment_error");
        }
      }
      attempts.push({ round, callOrder, control: arms.control, experiment: arms.experiment });
    }
    cases.push({ caseId: selector.caseId, traceId: selector.traceId,
      expected: selector.expected, candidateId: loaded.candidate?.candidateId,
      rounds: attempts });
  }
  const diagnostic = { createdAt: new Date().toISOString(),
    scope: "structured_claim_adjudication_ab", callsUsed,
    status: cases.every((entry) => entry.rounds.every((round) =>
      round.control.status === "completed" && round.experiment.status === "completed"))
      ? "completed" : "incomplete", cases };
  const redacted = redactTraceValue(JSON.parse(JSON.stringify(diagnostic)));
  await mkdir(dirname(outputPath), { recursive: true });
  await writeFile(outputPath, `${JSON.stringify(redacted, null, 2)}\n`, { flag: "wx" });
  return redacted;
};

const isMainModule = Boolean(process.argv[1])
  && resolve(process.argv[1]) === resolve(fileURLToPath(import.meta.url));

if (isMainModule) {
  const { callWeeklyReportAgentModel } = await import("../server.js");
  const result = await runOfflineStructuredClaimComparison({
    callModel: (prompt, options) => callWeeklyReportAgentModel(prompt, options)
  });
  for (const entry of result.cases) {
    process.stdout.write(`${entry.caseId}：${entry.rounds.map((round) =>
      `${round.round} ${round.control.status}/${round.experiment.status}`).join("，")}\n`);
  }
}
