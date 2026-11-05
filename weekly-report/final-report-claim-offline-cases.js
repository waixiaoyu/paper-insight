export const FINAL_REPORT_CLAIM_BATCH_CASES = Object.freeze([
  Object.freeze({ caseId: "red_team_misgrouped_as_gate",
    traceId: "weekly-report-trace-c2e8a5bf-a52d-4d9d-87df-cf23744aa865",
    targetQuote: "三项研究均在智能体动作下发前设置独立核验层",
    alternativeTargetQuotes: ["三者都把安全边界放在动作执行前的最后环节而非生成阶段"],
    keyPaperId: "2610.34965",
    label: "clear_positive" }),
  Object.freeze({ caseId: "different_consensus_results_control",
    traceId: "weekly-report-trace-c2e8a5bf-a52d-4d9d-87df-cf23744aa865",
    targetQuote: "两文共同说明经典谱分析对LLM群体的预测力需要按智能体自身的偏移与消息依赖重新校准",
    label: "supported_negative" }),
  Object.freeze({ caseId: "maturity_claim_from_two_domains",
    traceId: "weekly-report-trace-aa043006-d961-480f-8390-2646b3e97faa",
    targetQuote: "无标签异常检测趋成熟",
    label: "borderline" })
]);
