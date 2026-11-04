const paperIdOf = (value) => String(value || "")
  .match(/(?:arxiv\.org\/(?:abs|html|pdf)\/)?(\d{4}\.\d{4,5})(?:v\d+)?/iu)?.[1] || "";

const incomplete = (reason, detail) => ({ status: "incomplete", reason, detail });

const draftFields = (draft) => [
  ["researchProblem", draft?.researchProblem],
  ["methodFramework", draft?.methodFramework],
  ["experimentsAndResults", draft?.experimentsAndResults],
  ...(Array.isArray(draft?.limitationsAndConstraints) ? draft.limitationsAndConstraints : [])
    .map((value, index) => [`limitationsAndConstraints[${index}]`, value]),
  ["readingValue.whyWorthReading", draft?.readingValue?.whyWorthReading],
  ["readingValue.evidenceBoundary", draft?.readingValue?.evidenceBoundary]
];

const resolveSources = (paperId, refs, card) => {
  const sources = [];
  const sourceIssues = [];
  if (!refs.length) sourceIssues.push("missing_source_ref");
  for (const ref of refs) {
    const match = String(ref).match(/^([A-Za-z][A-Za-z0-9]*):(\d+)$/u);
    if (!match) {
      sourceIssues.push("invalid_source_ref");
      continue;
    }
    const source = card?.[match[1]]?.sources?.[Number(match[2])];
    if (!source) {
      sourceIssues.push("unknown_source_ref");
      continue;
    }
    if (!String(source.sourceId || "").startsWith(`${paperId}:`)) {
      sourceIssues.push("foreign_source_id");
      continue;
    }
    sources.push({
      sourceId: String(source.sourceId),
      section: String(source.section || ""),
      excerpt: String(source.excerpt || "")
    });
  }
  return { sources, sourceIssues };
};

export const buildFinalReportClaimEvidence = ({ input, paperDrafts = [], evidenceEntries = [] } = {}) => {
  if (input?.status !== "ready") {
    return incomplete(input?.reason || "invalid_input", "成稿评估输入尚未就绪。");
  }
  const ids = input.paperIds;
  const drafts = Array.isArray(paperDrafts) ? paperDrafts : [];
  if (drafts.length !== ids.length || drafts.some((entry, index) => {
    const outerId = paperIdOf(entry?.paperId || entry?.paperDraft?.paperId);
    const innerId = entry?.paperDraft?.paperId ? paperIdOf(entry.paperDraft.paperId) : outerId;
    return outerId !== ids[index] || innerId !== ids[index];
  })) {
    return incomplete("artifact_mismatch", "入选论文与逐篇稿件身份或顺序不一致。");
  }

  const cards = new Map();
  const artifactIdentitiesByPaperId = new Map();
  for (const entry of Array.isArray(evidenceEntries) ? evidenceEntries : []) {
    const id = paperIdOf(entry?.paper?.id || entry?.evidenceCard?.paperId);
    if (!id || paperIdOf(entry?.evidenceCard?.paperId) !== id || cards.has(id)) continue;
    cards.set(id, entry.evidenceCard);
    artifactIdentitiesByPaperId.set(id, [entry?.paper?.id, entry?.evidenceCard?.paperId]
      .filter(Boolean).map(String));
  }

  const items = [];
  for (let index = 0; index < ids.length; index += 1) {
    const id = ids[index];
    const draft = drafts[index].paperDraft || drafts[index];
    const card = cards.get(id);
    for (const [fieldPath, value] of draftFields(draft)) {
      const text = String(value?.text || "").trim();
      if (!text) continue;
      const evidenceRefs = Array.isArray(value?.evidenceRefs) ? value.evidenceRefs.map(String) : [];
      const { sources, sourceIssues } = resolveSources(id, evidenceRefs, card);
      items.push({ evidenceId: `${id}:${fieldPath}`, paperId: id, fieldPath, text, evidenceRefs, sources, sourceIssues });
    }
  }
  return {
    status: "ready", items, byId: new Map(items.map((item) => [item.evidenceId, item])),
    artifactIdentitiesByPaperId
  };
};
