const MAX_MARKDOWN_CHARS = 40_000;
const MAX_PAPER_ARTIFACT_CHARS = 30_000;

const textOf = (value) => String(
  value && typeof value === "object" ? value.text || "" : value || ""
).trim();

const paperId = (value) => String(value || "")
  .match(/(?:arxiv\.org\/(?:abs|html|pdf)\/)?(\d{4}\.\d{4,5})(?:v\d+)?/iu)?.[1] || "";

const selectedPaperId = (item) => paperId(
  item?.reviewResult?.paperId || item?.contextPacket?.paperId || item?.paper?.id
);

const compactPaper = (paperDraft, id, title) => ({
  paperId: id,
  title: String(title || paperDraft?.publicationMeta?.title || "").trim(),
  researchProblem: textOf(paperDraft?.researchProblem),
  methodFramework: textOf(paperDraft?.methodFramework),
  experimentsAndResults: textOf(paperDraft?.experimentsAndResults),
  limitationsAndConstraints: (Array.isArray(paperDraft?.limitationsAndConstraints)
    ? paperDraft.limitationsAndConstraints
    : []).map(textOf).filter(Boolean),
  whyWorthReading: textOf(paperDraft?.readingValue?.whyWorthReading),
  evidenceBoundary: textOf(paperDraft?.readingValue?.evidenceBoundary)
});

const incomplete = (reason, detail) => ({ status: "incomplete", reason, detail });

export const buildFinalReportEvaluationInput = ({
  markdown,
  selectedItems = [],
  paperDrafts = []
} = {}) => {
  const finalMarkdown = String(markdown || "");
  if (!finalMarkdown.trim()) {
    return incomplete("missing_markdown", "最终 Markdown 为空。");
  }
  if (finalMarkdown.length > MAX_MARKDOWN_CHARS) {
    return incomplete("input_budget_exceeded", "最终 Markdown 超过离线评估输入上限。");
  }

  const selected = Array.isArray(selectedItems) ? selectedItems : [];
  const drafts = Array.isArray(paperDrafts) ? paperDrafts : [];
  const ids = selected.map(selectedPaperId);
  const draftIds = drafts.map((entry) => paperId(entry?.paperId || entry?.paperDraft?.paperId));
  const innerDraftMismatch = drafts.some((entry, index) => entry?.paperDraft?.paperId
    && paperId(entry.paperDraft.paperId) !== ids[index]);
  if (!ids.length || ids.some((id) => !id) || new Set(ids).size !== ids.length
    || ids.length !== draftIds.length
    || ids.some((id, index) => id !== draftIds[index]) || innerDraftMismatch) {
    return incomplete("artifact_mismatch", "入选论文与逐篇稿件的身份或顺序不一致。");
  }

  const papers = drafts.map((entry, index) => compactPaper(
    entry.paperDraft || entry,
    ids[index],
    selected[index]?.paper?.title
  ));
  const missingPaper = papers.find((entry) => [
    "researchProblem", "methodFramework", "experimentsAndResults",
    "whyWorthReading", "evidenceBoundary"
  ].some((field) => !entry[field]) || !entry.limitationsAndConstraints.length);
  if (missingPaper) {
    return incomplete("missing_paper_artifact", `论文 ${missingPaper.paperId} 缺少成稿评估所需的逐篇内容。`);
  }
  if (JSON.stringify(papers).length > MAX_PAPER_ARTIFACT_CHARS) {
    return incomplete("input_budget_exceeded", "逐篇工件超过离线评估输入上限。");
  }
  return {
    status: "ready",
    markdown: finalMarkdown,
    paperIds: ids,
    papers,
    artifactIdentities: selected.map((item, index) => [
      item?.reviewResult?.paperId, item?.contextPacket?.paperId, item?.paper?.id,
      drafts[index]?.paperId, drafts[index]?.paperDraft?.paperId
    ].filter(Boolean).map(String))
  };
};
