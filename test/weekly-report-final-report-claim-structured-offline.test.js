import assert from "node:assert/strict";
import { mkdtemp, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { runOfflineStructuredClaimComparison } from "../scripts/run-final-report-claim-structured-offline.mjs";

const traceId = "fixture-structured-trace";
const paperIds = ["2610.37699", "2610.34357"];
const quote = "两项研究的预测力需要重新校准。";
const selector = { caseId: "different_consensus_results_control", traceId,
  expected: "supported", quote, issueType: "mechanism_misgrouping",
  level: "insufficient_support", paperIds,
  evidenceIds: paperIds.map((paperId) => `${paperId}:methodFramework`) };
const markdown = `# 周报\n## 本周趋势判断\n- **趋势 1｜预测力**\n  - 变化：${quote}`;
const field = (text) => ({ text, evidenceRefs: ["method:0"] });

const makeTrace = async () => {
  const traceRoot = await mkdtemp(join(tmpdir(), "structured-claim-ab-"));
  const directory = join(traceRoot, traceId);
  await mkdir(directory);
  const selected = paperIds.map((id) => ({ paper: { id, title: `Paper ${id}` } }));
  const succeeded = paperIds.map((paperId) => ({ paperId, paperDraft: { paperId,
    researchProblem: field("研究群体预测。"), methodFramework: field("按偏移调整预测。"),
    experimentsAndResults: field("实验比较不同指标。"),
    limitationsAndConstraints: [field("仅在已测数据成立。")],
    readingValue: { whyWorthReading: field("说明预测边界。"), evidenceBoundary: field("不外推未测群体。") }
  } }));
  const evidence = paperIds.map((paperId) => ({ paper: { id: paperId }, evidenceCard: {
    paperId, method: { sources: [{ sourceId: `${paperId}:S1:U000`,
      section: "Method", excerpt: `source ${paperId}` }] }
  } }));
  await Promise.all([
    writeFile(join(directory, "assembled-report.json"), JSON.stringify({ markdown })),
    writeFile(join(directory, "selection-artifacts.json"), JSON.stringify({ selected })),
    writeFile(join(directory, "paper-drafts.json"), JSON.stringify({ succeeded })),
    writeFile(join(directory, "evidence-artifacts.json"), JSON.stringify({ succeeded: evidence }))
  ]);
  return { traceRoot, directory };
};

const answer = async (prompt, options) => {
  const request = JSON.parse(prompt);
  const sourceIds = request.sources.map((source) => source.sourceId);
  if (options.role === "final_report_claim_adjudication") return JSON.stringify({
    candidateId: request.candidateId, verdict: "dismiss", reason: "局部原文支持有限归纳。",
    sourceIds
  });
  return JSON.stringify({ candidateId: request.candidateId, verdict: "dismiss",
    assertedClaim: `稿件声称：${request.hypothesis.quote}`,
    paperChecks: request.hypothesis.paperIds.map((paperId) => ({ paperId,
      researchObject: "LLM 群体", interventionLocation: "不适用", metric: "预测力",
      resultDirection: "按偏移调整", applicabilityBoundary: "已测群体",
      sourceIds: request.sources.filter((source) => source.paperId === paperId)
        .map((source) => source.sourceId) })),
    comparison: "两项研究分别在不同指标上验证，不构成直接矛盾。",
    reason: "有限归纳有原文支持。", sourceIds });
};

test("structured comparison alternates arms on the same frozen candidate", async () => {
  const { traceRoot, directory } = await makeTrace();
  const before = await readdir(directory);
  const roles = [];
  const outputPath = join(traceRoot, "comparison.json");
  const result = await runOfflineStructuredClaimComparison({ traceRoot,
    selectors: [selector], rounds: 2, outputPath,
    callModel: async (prompt, options) => {
      roles.push(options.role);
      assert.equal(JSON.parse(prompt).hypothesis.quote, quote);
      return answer(prompt, options);
    } });
  assert.deepEqual(result.cases[0].rounds.map((round) => round.callOrder), [
    ["control", "experiment"], ["experiment", "control"]
  ]);
  assert.deepEqual(roles, [
    "final_report_claim_adjudication", "final_report_claim_structured_adjudication",
    "final_report_claim_structured_adjudication", "final_report_claim_adjudication"
  ]);
  assert.equal(result.callsUsed, 4);
  assert.ok(result.cases[0].rounds.every((round) => round.control.candidateId === round.experiment.candidateId));
  assert.ok(result.cases[0].rounds.every((round) => round.control.verdict === "dismiss"
    && round.experiment.verdict === "dismiss"));
  assert.equal(JSON.parse(await readFile(outputPath, "utf8")).scope, "structured_claim_adjudication_ab");
  assert.deepEqual(await readdir(directory), before);
});

test("stale versions and missing local sources make no model request", async () => {
  const stale = await makeTrace();
  await writeFile(join(stale.directory, "paper-drafts-admin-1.json"), "{}");
  let calls = 0;
  const refused = await runOfflineStructuredClaimComparison({ traceRoot: stale.traceRoot,
    selectors: [selector], rounds: 1, outputPath: join(stale.traceRoot, "stale.json"),
    callModel: async () => { calls += 1; throw new Error("should not call"); } });
  assert.equal(calls, 0);
  assert.equal(refused.cases[0].rounds[0].control.status, "unadjudicated");
  const missing = await makeTrace();
  const result = await runOfflineStructuredClaimComparison({ traceRoot: missing.traceRoot,
    selectors: [{ ...selector, evidenceIds: ["2610.37699:unknown"] }], rounds: 1,
    outputPath: join(missing.traceRoot, "missing.json"),
    callModel: async () => { calls += 1; throw new Error("should not call"); } });
  assert.equal(calls, 0);
  assert.equal(result.cases[0].rounds[0].experiment.status, "unadjudicated");
});

test("exclusive output, redacted errors, and call budget cannot yield false completion", async () => {
  const { traceRoot } = await makeTrace();
  const outputPath = join(traceRoot, "existing.json");
  await writeFile(outputPath, "keep");
  await assert.rejects(runOfflineStructuredClaimComparison({ traceRoot,
    selectors: [selector], rounds: 1, outputPath, callModel: answer }), { code: "EEXIST" });
  assert.equal(await readFile(outputPath, "utf8"), "keep");
  const errorPath = join(traceRoot, "error.json");
  const failed = await runOfflineStructuredClaimComparison({ traceRoot,
    selectors: [selector], rounds: 1, outputPath: errorPath,
    callModel: async () => { throw new Error("Authorization: Bearer example-token"); } });
  assert.equal(failed.cases[0].rounds[0].experiment.status, "unadjudicated");
  assert.equal((await readFile(errorPath, "utf8")).includes("example-token"), false);
  const exhausted = await runOfflineStructuredClaimComparison({ traceRoot,
    selectors: [selector], rounds: 2, maxCalls: 1,
    outputPath: join(traceRoot, "budget.json"), callModel: answer });
  assert.equal(exhausted.callsUsed, 1);
  assert.equal(exhausted.cases[0].rounds[0].experiment.reason, "call_budget_exceeded");
  assert.equal(exhausted.cases[0].rounds[1].control.status, "unadjudicated");
});

test("provider abort remains distinct from the runner's call cap", async () => {
  const { traceRoot } = await makeTrace();
  const result = await runOfflineStructuredClaimComparison({ traceRoot,
    selectors: [selector], rounds: 1, maxCalls: 40,
    outputPath: join(traceRoot, "provider-abort.json"),
    callModel: async () => { const error = new Error("request cancelled");
      error.name = "AbortError"; throw error; } });
  assert.equal(result.cases[0].rounds[0].control.reason, "model_aborted");
  assert.equal(result.cases[0].rounds[0].experiment.reason, "model_aborted");
  assert.equal(result.callsUsed, 2);
});

test("structured comparison cannot raise its stage call cap above 40", async () => {
  const { traceRoot } = await makeTrace();
  await assert.rejects(runOfflineStructuredClaimComparison({ traceRoot,
    selectors: [selector], rounds: 1, maxCalls: 41,
    outputPath: join(traceRoot, "over-cap.json"), callModel: answer
  }), { name: "RangeError" });
});
