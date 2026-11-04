import assert from "node:assert/strict";
import test from "node:test";
import { buildFinalReportClaimEvidence } from "../weekly-report/final-report-claim-evidence.js";

const paperId = "2610.34965";
const input = { status: "ready", paperIds: [paperId], papers: [{ paperId }] };
const draft = {
  paperId,
  paperDraft: {
    paperId,
    researchProblem: { text: "研究攻击循环。", evidenceRefs: [] },
    methodFramework: { text: "批评与提案分离。", evidenceRefs: ["method:0"] },
    experimentsAndResults: { text: "攻击成功率上升。", evidenceRefs: ["results:0"] },
    limitationsAndConstraints: [{ text: "仅验证攻击任务。", evidenceRefs: ["limitations:0"] }],
    readingValue: {
      whyWorthReading: { text: "理解红队评估。", evidenceRefs: ["method:0"] },
      evidenceBoundary: { text: "没有部署防护门。", evidenceRefs: ["limitations:0"] }
    }
  }
};
const evidenceEntry = {
  paper: { id: `https://arxiv.org/abs/${paperId}` },
  evidenceCard: {
    paperId,
    method: { sources: [{ sourceId: `${paperId}:S3:U000`, section: "Method", excerpt: "critic and proposer" }] },
    results: { sources: [{ sourceId: `${paperId}:S4:U000`, section: "Results", excerpt: "attack success" }] },
    limitations: { sources: [{ sourceId: `${paperId}:S5:U000`, section: "Limitations", excerpt: "only attack tasks" }] }
  }
};

test("claim evidence indexes exact draft fields and same-paper original sources", () => {
  const result = buildFinalReportClaimEvidence({ input, paperDrafts: [draft], evidenceEntries: [evidenceEntry] });
  assert.equal(result.status, "ready");
  const method = result.byId.get(`${paperId}:methodFramework`);
  assert.equal(method.text, "批评与提案分离。");
  assert.deepEqual(method.evidenceRefs, ["method:0"]);
  assert.deepEqual(method.sources, [{ sourceId: `${paperId}:S3:U000`, section: "Method", excerpt: "critic and proposer" }]);
  assert.deepEqual(method.sourceIssues, []);
  assert.equal(result.byId.get(`${paperId}:limitationsAndConstraints[0]`).text, "仅验证攻击任务。");
  assert.equal(result.items.length, 6);
});

test("unused draft fields with no source do not invalidate other evidence", () => {
  const result = buildFinalReportClaimEvidence({ input, paperDrafts: [draft], evidenceEntries: [evidenceEntry] });
  assert.equal(result.status, "ready");
  assert.deepEqual(result.byId.get(`${paperId}:researchProblem`).sources, []);
  assert.ok(result.byId.get(`${paperId}:researchProblem`).sourceIssues.length > 0);
  assert.equal(result.byId.get(`${paperId}:methodFramework`).sourceIssues.length, 0);
});

test("foreign and unknown original source references remain invalid for citation", () => {
  const foreign = structuredClone(evidenceEntry);
  foreign.evidenceCard.method.sources[0].sourceId = "2605.02697:S3:U000";
  const result = buildFinalReportClaimEvidence({ input, paperDrafts: [draft], evidenceEntries: [foreign] });
  assert.equal(result.status, "ready");
  assert.ok(result.byId.get(`${paperId}:methodFramework`).sourceIssues.includes("foreign_source_id"));

  const unknown = structuredClone(draft);
  unknown.paperDraft.methodFramework.evidenceRefs = ["method:9"];
  const missing = buildFinalReportClaimEvidence({ input, paperDrafts: [unknown], evidenceEntries: [evidenceEntry] });
  assert.ok(missing.byId.get(`${paperId}:methodFramework`).sourceIssues.includes("unknown_source_ref"));
});

test("claim evidence rejects selected and draft identity mismatch", () => {
  const result = buildFinalReportClaimEvidence({
    input,
    paperDrafts: [{ ...draft, paperId: "2610.00001" }],
    evidenceEntries: [evidenceEntry]
  });
  assert.equal(result.status, "incomplete");
  assert.equal(result.reason, "artifact_mismatch");
});
