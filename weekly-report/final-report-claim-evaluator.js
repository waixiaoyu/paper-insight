import { redactTraceValue } from "./trace-store.js";

const ISSUE_TYPES = new Set(["mechanism_misgrouping", "unsupported_trend"]);
const LEVELS = new Set(["confirmed_mismatch", "insufficient_support", "needs_review"]);
const VERDICTS = new Set(["not_cross_paper", "no_target_issue", "finding", "needs_review"]);

export const assertsNumericCorrection = (value) => {
  const text = String(value || "");
  const metric = String.raw`(?:R(?:\^?2|²)|AUROC|MAE|TPR|准确率|成功率|得分|分数|\d+(?:\.\d+)?\s*(?:%|dB|分))`;
  const correction = String.raw`(?:需核对|应为|改为|不符|有误|错误|不一致)`;
  return new RegExp(`${metric}[^。；\n]{0,60}${correction}|${correction}[^。；\n]{0,60}${metric}`, "iu").test(text);
};

const durationSince = (startedAt) => Math.max(0, Date.now() - startedAt);

const parseResponse = (raw) => {
  if (raw && typeof raw === "object" && !Array.isArray(raw)) return raw;
  const value = String(raw || "").trim().replace(/^```(?:json)?\s*/iu, "").replace(/\s*```$/u, "");
  return JSON.parse(value);
};

const validateResponse = (raw, unit, input, evidenceIndex) => {
  const invalid = (fieldPath, reason) => ({ valid: false, fieldPath, reason });
  let parsed;
  try {
    parsed = parseResponse(raw);
  } catch {
    return invalid("response", "响应不是完整的 JSON 对象。");
  }
  if (!parsed || parsed.unitId !== unit.unitId) {
    return invalid("unitId", "条目编号不符合当前目标段落。");
  }
  if (!VERDICTS.has(parsed.verdict)) {
    return invalid("verdict", "判断类型不符合要求。");
  }
  if (!Array.isArray(parsed.findings) || parsed.findings.length > 5) {
    return invalid("findings", "findings 必须是最多五项的数组。");
  }
  const hasFinding = parsed.verdict === "finding" || parsed.verdict === "needs_review";
  if (hasFinding !== (parsed.findings.length > 0)) {
    return invalid("verdict", "判断类型与发现数量不一致。");
  }

  const selected = new Set(input.paperIds);
  const markdownLines = input.markdown.split(/\r?\n/u);
  const findings = [];
  for (const [index, item] of parsed.findings.entries()) {
    if (!item || !ISSUE_TYPES.has(item.issueType)) {
      return invalid(`findings[${index}].issueType`, "发现的问题类型无效。");
    }
    if (!LEVELS.has(item.level)
      || (parsed.verdict === "needs_review") !== (item.level === "needs_review")) {
      return invalid(`findings[${index}].level`, "发现的判断等级无效或与 verdict 不一致。");
    }
    const quote = String(item.quote || "").trim();
    const matchingLines = [];
    for (let lineNumber = unit.lineStart; lineNumber <= unit.lineEnd; lineNumber += 1) {
      if (markdownLines[lineNumber - 1]?.includes(quote)) matchingLines.push(lineNumber);
    }
    if (!quote || matchingLines.length !== 1 || !unit.text.includes(quote)
      || (unit.targetQuote && !unit.targetQuote.includes(quote))) {
      return invalid(`findings[${index}].quote`, "引用原句必须出现在该目标段落的唯一一行中。");
    }
    const paperIds = Array.isArray(item.paperIds) ? item.paperIds.map(String) : [];
    if (!paperIds.length || new Set(paperIds).size !== paperIds.length
      || paperIds.some((paperId) => !selected.has(paperId))) {
      return invalid(`findings[${index}].paperIds`, "发现引用了未入选、重复或缺失的论文编号。");
    }
    if (item.issueType === "unsupported_trend" && paperIds.length < 2) {
      return invalid(`findings[${index}].paperIds`,
        "跨论文趋势问题必须涉及至少两篇论文；单篇数字或结果差异不属于本试点。");
    }
    const evidenceIds = Array.isArray(item.evidenceIds) ? item.evidenceIds.map(String) : [];
    if (!evidenceIds.length || new Set(evidenceIds).size !== evidenceIds.length) {
      return invalid(`findings[${index}].evidenceIds`, "发现缺少有效且不重复的证据编号。");
    }
    const evidence = evidenceIds.map((id) => evidenceIndex.byId.get(id));
    if (evidence.some((entry) => !entry || !paperIds.includes(entry.paperId)
      || entry.sourceIssues.length || !entry.sources.length
      || entry.sources.some((source) => !source.sourceId || !source.excerpt))
      || paperIds.some((paperId) => !evidence.some((entry) => entry.paperId === paperId))) {
      return invalid(`findings[${index}].evidenceIds`,
        "证据编号与相关论文不符，或缺少可追溯的原文来源。");
    }
    const reason = String(item.reason || "").trim();
    const suggestedEdit = String(item.suggestedEdit || "").trim();
    if (!/[\u3400-\u9fff]/u.test(reason) || !suggestedEdit) {
      return invalid(!/[\u3400-\u9fff]/u.test(reason)
        ? `findings[${index}].reason` : `findings[${index}].suggestedEdit`,
      "发现缺少中文原因或局部修改建议。");
    }
    if (assertsNumericCorrection(reason) || assertsNumericCorrection(suggestedEdit)) {
      return invalid(assertsNumericCorrection(reason)
        ? `findings[${index}].reason` : `findings[${index}].suggestedEdit`,
      "数字或指标核对不在跨论文结论试点范围；删除独立数字纠错，仅说明所引原句的跨论文关系。");
    }
    findings.push({
      unitId: unit.unitId,
      category: "cross_paper",
      issueType: item.issueType,
      level: item.level,
      quote,
      lineNumber: matchingLines[0],
      paperIds,
      evidence: evidence.map((entry) => ({
        evidenceId: entry.evidenceId,
        paperId: entry.paperId,
        fieldPath: entry.fieldPath,
        excerpt: entry.text,
        sources: entry.sources
      })),
      reason,
      suggestedEdit
    });
  }
  return { valid: true, value: {
    unitId: unit.unitId, status: "completed", section: unit.section,
    lineStart: unit.lineStart, lineEnd: unit.lineEnd, text: unit.text,
    verdict: parsed.verdict, findings
  } };
};

export const validateFinalReportClaimResponse = validateResponse;

export const buildFinalReportClaimPrompt = ({ unit, input, evidenceIndex, repairReason = "" }) => JSON.stringify({
  task: repairReason ? "final_report_claim_response_repair" : "final_report_claim_evaluation",
  unit: { unitId: unit.unitId, section: unit.section, text: unit.text },
  ...(unit.contextText ? { parentUnitText: unit.contextText } : {}),
  ...(unit.targetQuote ? { targetQuote: unit.targetQuote } : {}),
  ...(unit.targetQuote ? { papers: input.papers } : {}),
  selectedPaperIds: input.paperIds,
  selectedPapers: input.papers.map(({ paperId, title }) => ({ paperId, title: String(title || "") })),
  evidence: evidenceIndex.items.map(({ evidenceId, paperId, fieldPath, text }) => ({ evidenceId, paperId, fieldPath, text })),
  issueTypes: ["mechanism_misgrouping", "unsupported_trend"],
  rules: [
    "只检查本条导读或研究观察／趋势是否把不同机制的论文错归为同一种方法，或把少量、不同对象的研究概括成过宽趋势。其他文风或格式问题不在本次试点范围。",
    "观察或趋势的小标题本身也是读者看到的结论，必须与发现／变化及适用边界一起核对。领域已成熟、整体转向等状态判断不能只由本期少量、不同对象的论文推出。",
    "研究对象、干预位置、结果指标、结果方向和适用边界只在与当前问题有关时比较，不是逐项门禁。",
    "主题归组不是机制错归。不同研究对象本身不等于错误；只有稿件明确声称同一实现机制或相同干预时机，而逐篇证据与之相反时才报告机制错归。",
    "不要仅因支撑论文只有两篇、研究对象不同，或句子使用弱化措辞，就报告趋势证据不足。先结合本条边界说明，指出哪一个具体结论超出了证据。标题中的领域级成熟度或整体转向断言，不因括注或弱化修饰就自动视为已受支持；仍须检查现有研究能否支撑该层级的状态判断。",
    "逐篇稿件是精简工件，逐篇稿件未写某个数字不代表原文不存在。不要报告孤立数字或单篇实验结果的差异；unsupported_trend 必须涉及至少两篇论文的共同趋势断言。",
    "数字错误核对不在本试点范围。reason 和 suggestedEdit 不得添加独立的数字或指标纠错，也不要因为精简工件没有某个数字就声称原文与稿件不符。",
    "若无这两类问题，返回 no_target_issue；若不含跨论文断言，返回 not_cross_paper。二者仅表示本试点未发现目标问题，不表示整稿通过。",
    "只有报告问题时才返回发现；quote 从本条的一行原样复制，paperIds 仅使用入选论文，evidenceIds 仅使用给出的证据编号，不要抄写来源摘录。",
    ...(unit.targetQuote ? ["定向核对只判断 targetQuote；findings.quote 必须从 targetQuote 精确复制连续片段，不得引用 parentUnitText 的其他文字。若 targetQuote 本身无目标问题，返回 no_target_issue。"] : []),
    "来源足以证明最终稿与逐篇稿件明确相反时使用 confirmed_mismatch；只是不足以支撑宽泛趋势时使用 insufficient_support；无法确定语义时使用 needs_review。",
    "用简明中文说明实际差异及最小修改建议。只返回一个 JSON 对象，不要 Markdown 代码围栏。"
  ],
  outputSchema: {
    unitId: unit.unitId,
    verdict: "not_cross_paper | no_target_issue | finding | needs_review",
    findings: [{
      issueType: "mechanism_misgrouping | unsupported_trend",
      level: "confirmed_mismatch | insufficient_support | needs_review",
      quote: "本条最终稿原句片段",
      paperIds: ["入选论文编号"],
      evidenceIds: ["逐篇工件证据编号"],
      reason: "中文原因",
      suggestedEdit: "局部修改建议"
    }]
  },
  ...(repairReason ? { responseFormatProblem: repairReason } : {})
});

export const evaluateFinalReportClaimUnits = async ({ input, units, evidenceIndex, callModel, signal } = {}) => {
  const startedAt = Date.now();
  const unitResults = [];
  const findings = [];
  const failedUnits = [];
  const calls = [];
  const base = () => ({ scope: "claim_pilot", units: unitResults, findings, failedUnits, calls, durationMs: durationSince(startedAt) });
  if (input?.status !== "ready" || evidenceIndex?.status !== "ready" || !Array.isArray(units) || !units.length
    || typeof callModel !== "function") {
    return { ...base(), status: "incomplete", reason: input?.reason || evidenceIndex?.reason || "invalid_input" };
  }

  for (const unit of units) {
    let result;
    for (const attemptType of ["initial", "response_repair"]) {
      if (signal?.aborted) {
        const error = new Error("成稿逐条评估已取消。");
        error.name = "AbortError";
        throw error;
      }
      const callStartedAt = Date.now();
      const prompt = buildFinalReportClaimPrompt({
        unit, input, evidenceIndex,
        repairReason: attemptType === "response_repair"
          ? `${result.fieldPath ? `${result.fieldPath}：` : ""}${result.reason}` : ""
      });
      if (unit.targetQuote && (prompt.length > 30_000 || redactTraceValue(prompt) !== prompt)) {
        result = { valid: false, reason: prompt.length > 30_000
          ? "input_budget_exceeded" : "sensitive_input" };
        break;
      }
      let raw;
      try {
        raw = await callModel(prompt, { role: "final_report_claim_evaluation", attemptType, signal });
      } catch (error) {
        if (error?.name === "AbortError") {
          error.completedCalls = [...calls];
          throw error;
        }
        result = { valid: false, reason: "模型调用失败，当前条目未完成。" };
        calls.push({ unitId: unit.unitId, attemptType, durationMs: durationSince(callStartedAt), errorName: "ModelCallError" });
        break;
      }
      result = validateResponse(raw, unit, input, evidenceIndex);
      calls.push({
        unitId: unit.unitId,
        attemptType,
        durationMs: durationSince(callStartedAt),
        ...(result.valid ? {} : { validationField: result.fieldPath,
          validationReason: result.reason })
      });
      if (result.valid) break;
    }
    if (result.valid) {
      unitResults.push(result.value);
      findings.push(...result.value.findings);
    } else {
      const failed = {
        unitId: unit.unitId, status: "incomplete", section: unit.section,
        lineStart: unit.lineStart, lineEnd: unit.lineEnd, text: unit.text,
        reason: result.reason
      };
      unitResults.push(failed);
      failedUnits.push(failed);
    }
  }
  return { ...base(), status: failedUnits.length ? "incomplete" : "completed" };
};
