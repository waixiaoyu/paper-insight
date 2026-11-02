import { findFinalReportPresentationDefects } from "./final-report-presentation.js";

const CATEGORIES = new Set(["cross_paper", "reader_value", "presentation"]);
const LEVELS = new Set([
  "confirmed_mismatch",
  "insufficient_support",
  "needs_review",
  "reader_improvement",
  "presentation_defect"
]);
const FACTUAL_LEVELS = new Set(["confirmed_mismatch", "insufficient_support"]);

const abortError = () => {
  const error = new Error("成稿后评估已取消。");
  error.name = "AbortError";
  return error;
};

const durationSince = (startedAt) => Math.max(0, Date.now() - startedAt);

const paperText = (paper) => [
  paper.researchProblem,
  paper.methodFramework,
  paper.experimentsAndResults,
  ...(paper.limitationsAndConstraints || []),
  paper.whyWorthReading,
  paper.evidenceBoundary
].join("\n");

const parseResponse = (raw) => {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  const value = String(raw || "").trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
  return JSON.parse(value);
};

const validateResponse = (raw, input) => {
  let parsed;
  try {
    parsed = parseResponse(raw);
  } catch {
    return { valid: false, reason: "响应不是完整的 JSON 对象。" };
  }
  if (!parsed || Array.isArray(parsed) || !Array.isArray(parsed.findings) || parsed.findings.length > 20) {
    return { valid: false, reason: "响应必须包含不超过 20 条的 findings 数组。" };
  }

  const selected = new Set(input.paperIds);
  const papers = new Map(input.papers.map((paper) => [paper.paperId, paper]));
  const markdownLines = input.markdown.split(/\r?\n/u);
  const findings = [];
  for (const item of parsed.findings) {
    if (!item || !CATEGORIES.has(item.category) || !LEVELS.has(item.level)) {
      return { valid: false, reason: "发现的类别或判断等级无效。" };
    }
    const quote = String(item.quote || "");
    if (!quote.trim() || !input.markdown.includes(quote)) {
      return { valid: false, reason: "引用的原句不在最终 Markdown 中。" };
    }
    const matchingLines = markdownLines.flatMap((line, index) => line.includes(quote) ? [index + 1] : []);
    const lineNumber = matchingLines.length === 1 ? matchingLines[0] : Number(item.lineNumber);
    if (!Number.isInteger(lineNumber) || lineNumber < 1
      || !matchingLines.includes(lineNumber)) {
      return { valid: false, reason: "引用的最终稿原句与行号不一致。" };
    }
    const paperIds = Array.isArray(item.paperIds) ? item.paperIds.map(String) : [];
    if (new Set(paperIds).size !== paperIds.length || paperIds.some((id) => !selected.has(id))) {
      return { valid: false, reason: "发现引用了未入选或重复的论文 ID。" };
    }
    const evidence = Array.isArray(item.evidence) ? item.evidence : [];
    if (evidence.some((entry) => !paperIds.includes(String(entry?.paperId || ""))
      || !String(entry?.excerpt || "").trim()
      || !paperText(papers.get(String(entry.paperId))).includes(String(entry.excerpt)))) {
      return { valid: false, reason: "发现引用的逐篇证据与论文工件不一致。" };
    }
    if (FACTUAL_LEVELS.has(item.level)
      && (!paperIds.length || paperIds.some((id) => !evidence.some((entry) => entry.paperId === id)))) {
      return { valid: false, reason: "事实判断缺少相关论文的逐篇证据。" };
    }
    const reason = String(item.reason || "").trim();
    const suggestedEdit = String(item.suggestedEdit || "").trim();
    if (!/[\u3400-\u9fff]/u.test(reason) || !suggestedEdit) {
      return { valid: false, reason: "发现缺少中文原因或局部修改建议。" };
    }
    findings.push({
      category: item.category,
      level: item.level,
      quote,
      lineNumber,
      paperIds,
      evidence: evidence.map((entry) => ({ paperId: entry.paperId, excerpt: entry.excerpt })),
      reason,
      suggestedEdit
    });
  }
  return { valid: true, findings };
};

export const buildFinalReportEvaluationPrompt = (input, repairReason = "") => JSON.stringify({
  task: repairReason ? "final_report_evaluation_response_repair" : "final_report_evaluation",
  agentRole: "final_report_evaluation",
  finalMarkdown: input.markdown,
  selectedPapers: input.papers,
  rules: [
    "只检查读者最终看到的 Markdown，不使用编辑计划、外部知识或未入选论文。",
    "对每条跨论文观察、趋势或共同断言，先把句中的每一项对应到具体论文，再逐篇比较研究对象、干预位置、结果指标、结果方向和适用边界；相同主题不等于相同机制。只要有一篇不能支撑共同断言，就指出原句与该论文的具体差异。单周论文不证明领域已成熟或转向。",
    "判断等级按证据区分：若逐篇工件在研究对象、处理阶段或结果方向上与最终稿明确相反，使用 confirmed_mismatch；若只看到共同断言缺少支撑、但无法判断其真伪，使用 insufficient_support；工件不足以核对时使用 needs_review。不要因为有一篇不适用就推断其余论文也有错误。",
    "检查读者能否快速理解研究问题、关键结果和边界，并检查最终 Markdown 的展示缺陷。",
    "仅报告有具体原句的问题；quote 必须从 finalMarkdown 的同一行原样复制，lineNumber 为该行从 1 开始的行号，paperIds 必须属于 selectedPapers。",
    "事实判断必须为每个相关 paperId 提供其逐篇工件中的原样 evidence excerpt；证据不够时使用 needs_review，不能写 confirmed_mismatch。",
    "使用简明中文解释问题和最小修改范围。不要自动改稿、移除论文或给总分。",
    "只返回一个 JSON 对象，不要 Markdown 代码围栏。"
  ],
  outputSchema: {
    findings: [{
      category: "cross_paper | reader_value | presentation",
      level: "confirmed_mismatch | insufficient_support | needs_review | reader_improvement | presentation_defect",
      quote: "最终稿原句",
      lineNumber: 1,
      paperIds: ["入选论文 ID"],
      evidence: [{ paperId: "入选论文 ID", excerpt: "该论文逐篇工件原句" }],
      reason: "中文原因",
      suggestedEdit: "局部修改建议"
    }]
  },
  ...(repairReason ? { responseFormatProblem: repairReason } : {})
});

export const evaluateFinalReport = async ({ input, callModel, signal } = {}) => {
  const startedAt = Date.now();
  const calls = [];
  if (input?.status !== "ready") {
    return {
      status: "incomplete",
      reason: input?.reason || "invalid_input",
      detail: input?.detail || "成稿评估输入不可用。",
      findings: [],
      durationMs: durationSince(startedAt),
      calls
    };
  }
  if (typeof callModel !== "function") {
    return {
      status: "incomplete", reason: "model_unavailable", detail: "未配置成稿评估模型。",
      findings: [], durationMs: durationSince(startedAt), calls
    };
  }

  const presentationFindings = findFinalReportPresentationDefects(input);

  for (const attemptType of ["initial", "response_repair"]) {
    if (signal?.aborted) throw abortError();
    const prompt = buildFinalReportEvaluationPrompt(input, attemptType === "response_repair"
      ? calls.at(-1)?.validationReason || "上一响应格式无效，请重新返回完整 JSON。"
      : "");
    const callStartedAt = Date.now();
    let raw;
    try {
      raw = await callModel(prompt, {
        role: "final_report_evaluation", attemptType, paperId: "", signal
      });
    } catch (error) {
      if (error?.name === "AbortError" || signal?.aborted) throw error;
      calls.push({ attemptType, durationMs: durationSince(callStartedAt), error: "model_error" });
      return {
        status: "incomplete", reason: "model_error", detail: "成稿评估模型调用失败。",
        findings: [], durationMs: durationSince(startedAt), calls
      };
    }
    const validation = validateResponse(raw, input);
    calls.push({
      attemptType,
      durationMs: durationSince(callStartedAt),
      valid: validation.valid,
      ...(!validation.valid ? { validationReason: validation.reason } : {})
    });
    if (validation.valid) {
      return {
        status: "completed", findings: [...presentationFindings, ...validation.findings],
        durationMs: durationSince(startedAt), calls
      };
    }
  }
  return {
    status: "incomplete", reason: "invalid_response",
    detail: calls.at(-1)?.validationReason || "成稿评估响应格式无效。",
    findings: [], durationMs: durationSince(startedAt), calls
  };
};
