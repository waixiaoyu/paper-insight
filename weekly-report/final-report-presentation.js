const AUTHOR_SENTENCE = /\b(?:is|are)\s+with\b/iu;
const WRAPPER_LABEL = /原文单位（/u;

export const findFinalReportPresentationDefects = ({ markdown = "", paperIds = [] } = {}) => {
  const findings = [];
  let currentPaperId = "";
  for (const [index, line] of String(markdown).split(/\r?\n/u).entries()) {
    const heading = line.match(/^###\s+(\d+)\./u);
    if (heading) currentPaperId = paperIds[Number(heading[1]) - 1] || "";
    if (!/^[-*]\s*发表单位：/u.test(line)) continue;

    let reason = "";
    if (AUTHOR_SENTENCE.test(line)) {
      reason = "发表单位字段混入作者署名句，应只展示可确认的机构名称。";
    } else if (WRAPPER_LABEL.test(line)) {
      reason = "发表单位字段保留了“原文单位”占位包装，影响阅读。";
    }
    if (!reason) continue;
    findings.push({
      category: "presentation",
      level: "presentation_defect",
      quote: line,
      lineNumber: index + 1,
      paperIds: currentPaperId ? [currentPaperId] : [],
      evidence: [],
      reason,
      suggestedEdit: "仅整理这一处单位展示，不改变论文身份或原有单位信息。"
    });
  }
  return findings;
};
