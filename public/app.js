import { describeWeeklyReportManualReview } from "./manual-review-details.js";

import { manualReviewDecisionStatusText, submitWeeklyReportManualReviewDecision } from "./manual-review-actions.js";
import {
  weeklyReportManualReviewInFlightView,
  weeklyReportManualReviewPresentationKey,
  weeklyReportManualReviewRenderKey,
  weeklyReportManualReviewView
} from "./manual-review-view.js";
import {
  candidateExpansionNotice,
  expandCandidateBatches
} from "./candidate-expansion.js";
import { formatDurationMs, formatElapsedSeconds } from "./duration-format.js";
import { recommendationRetryAction } from "./recommendation-retry-policy.js";
import { weeklyReportAdviceView } from "./weekly-report-advice-view.js";
import {
  readingListActionLabel,
  weeklyReportArtifactSummary,
  weeklyReportDisconnectedJob,
  weeklyReportHealthState,
  weeklyReportPhaseStatus,
  weeklyReportProgressRevealState,
  weeklyReportRequestRetryable,
  weeklyReportSelectionRows,
  weeklyReportWarningSummary
} from "./weekly-report-operations.js";

import {
  buildQueryFromSelection,
  defaultQuery,
  defaultQuerySelection,
  queryDefaultsVersion,
  queryKeywordGroups,
  queryTermDefaultSelected,
  queryTermValue,
  shouldResetStoredQueryDefaults
} from "./query-defaults.js";
import {
  analysisProgressCounts,
  remainingAnalysis,
  withAnalysisRetry,
  isBackendUnavailableError,
  runConcurrentTasks,
  skipFailedAnalysisPaper
} from "./analysis-pool.js";
import { checkpoint } from "./analysis-checkpoint.js?v=2";
import {
  inferResearchFocus,
  researchFocusAdjustment
} from "./research-focus.js";
const dimensionLabels = {
  scenarioProblemValue: "研究问题价值",
  methodNovelty: "方法新意",
  practicalValue: "系统价值",
  evidence: "证据强度"
};

const dimensionWeights = {
  scenarioProblemValue: 0.2,
  methodNovelty: 0.3,
  practicalValue: 0.2,
  evidence: 0.3
};

const strictIctPattern = /\b(ICT|telecom|telecommunications?|5G|6G|O-RAN|RAN|radio access network|cellular network|mobile network|wireless network|wireless communications?|core network|edge network|network slicing|SDN|NFV|QoS|routing|spectrum|handover|service assurance|fault diagnosis|alarm correlation|optical network|satellite network)\b|通信网络|电信|无线通信|蜂窝|移动网络|无线接入|网络切片/i;
const targetInterestPattern = /\b(autonomous network(?:ing)?|self-driving network|zero-touch network|network digital twin|digital twin network|intent[-\s]?based network(?:ing)?|intent[-\s]?driven network|closed-loop autonomy|network automation|network orchestration|network management|network operations?|service assurance|O-RAN|RAN|radio access network|telecom(?:munications?)?|ICT|5G|6G|wireless communications?|cellular network|mobile network|core network|edge network|optical network|satellite network|network slicing|routing|QoS|spectrum|handover|fault diagnosis|alarm correlation|traffic prediction|anomaly detection)\b|网络自治|自智网络|零接触网络|网络数字孪生|意图驱动|闭环自治|网络自动化|网络编排|网络运维|电信|通信网络|无线通信|蜂窝|移动网络|无线接入|网络切片|路由|频谱|切换|故障诊断|告警关联|业务保障/i;
const generalAiInterestPattern = /\b(large language model|LLM|foundation model|AI[-\s]?agents?|LLM[-\s]?agents?|agentic AI|autonomous agents?|multi[-\s]?agents?|RAG|retrieval[-\s]?augmented|tool[-\s]?calling|agent[-\s]?framework|agentic[-\s]?framework|workflow|benchmark|evaluation|guardrail|safety|alignment|planning|reasoning|orchestration|system architecture)\b|大模型|智能体|多智能体|工具调用|检索增强|评测|基准|安全|规划|推理|系统架构|工程化/i;
const outOfScopeDomainPattern = /\b(medical|medicine|clinical|healthcare|diagnosis|patient|disease|cancer|genom(?:e|ic)|gene|protein|drug|brain|neuroscience|biology|biomedical|bioinformatics|geospatial|geography|earth observation|remote sensing|game|gaming|recommender systems?|social network|social media|education|finance|financial|legal|law|economics|chemistry|molecular)\b|医学|医疗|临床|诊断|患者|疾病|癌症|基因|蛋白|药物|脑科学|神经科学|生命科学|生物|地理|遥感|游戏|推荐系统|社交网络|教育|金融|法律|经济|化学|分子/i;
const falseNetworkDomainPattern = /\b(social network|regulatory network|protein network|gene network|brain network)\b|社交网络|调控网络|蛋白网络|基因网络|脑网络/i;
const interestFitRules = {
  target_network_autonomy: {
    label: "网络自治/电信方向",
    adjustment: 0,
    reason: "方向分类：论文主问题属于网络自治、电信网络、ADN 或网络基础设施。"
  },
  general_ai_system: {
    label: "通用 AI/Agent 方法",
    adjustment: 0,
    reason: "方向分类：论文属于通用 AI、Agent 或系统方法，需要另行判断能否迁移到网络自治场景。"
  },
  out_of_scope_domain: {
    label: "专用非目标领域",
    adjustment: 0,
    reason: "方向分类：论文主问题属于医学、生命科学、地理、游戏、社科、推荐等专用非目标领域。"
  },
  unclear: {
    label: "方向相关性不明",
    adjustment: 0,
    reason: "方向分类：暂时没有看到明确的网络自治、电信网络或通用可迁移方法信号。"
  }
};
const interestFitAliases = {
  target: "target_network_autonomy",
  network: "target_network_autonomy",
  telecom: "target_network_autonomy",
  ict: "target_network_autonomy",
  adn: "target_network_autonomy",
  "target-network-autonomy": "target_network_autonomy",
  target_network: "target_network_autonomy",
  general: "general_ai_system",
  generic: "general_ai_system",
  "general-ai-system": "general_ai_system",
  out: "out_of_scope_domain",
  domain: "out_of_scope_domain",
  irrelevant: "out_of_scope_domain",
  "out-of-scope-domain": "out_of_scope_domain",
  uncertain: "unclear",
  unknown: "unclear"
};
const candidateBatchMax = 100;
const recommendationTargetMax = 100;
const extraBatchMax = 10;
const recommendationAnalysisConcurrency = 3;
const readingListTitlePrefix = "【精选论文】";
const scoringRulesVersion = "research-quality-rubric-soft-interest-no-cap-v2026-07-21b";
const readingListStepOrder = ["collect", "evidence", "review", "calibrate", "select", "write", "qa", "save"];

const dimensionFallbacks = {
  scenarioProblemValue: ["scenarioProblemValue", "taskFit"],
  methodNovelty: ["methodNovelty", "novelty"],
  practicalValue: ["practicalValue"],
  evidence: ["evidence"]
};

const storageKeys = {
  reports: "paper-insight:weekly",
  scoringRulesVersion: "paper-insight:scoring-rules-version",
  query: "paper-insight:query",
  queryMode: "paper-insight:query-mode",
  querySelection: "paper-insight:query-selection",
  queryDefaultsVersion: "paper-insight:query-defaults-version",
  apiKey: "paper-insight:llm-key",
  legacyApiKey: "paper-insight:deepseek-key",
  provider: "paper-insight:llm-provider",
  model: "paper-insight:llm-model",
  legacyModel: "paper-insight:deepseek-model",
  modelDefaultsVersion: "paper-insight:llm-model-defaults-version",
  weeklyReportJob: "paper-insight:weekly-report-job"
};

const llmProviders = {
  "glm-coding-openai": {
    label: "GLM-5.3 (BigModel Coding OpenAI · low)",
    defaultModel: "glm-5.3",
    keyPlaceholder: "请输入 BigModel API Key",
    models: [
      "glm-5.3",
      "glm-5.3-flash"
    ]
  }
};

const normalizeProviderKey = (provider) => {
  const key = String(provider || "").trim();

  if (key === "glm" || key === "glm-coding" || key === "glm-coding-anthropic") {
    return "glm-coding-openai";
  }

  return llmProviders[key] ? key : "glm-coding-openai";
};
const providerLabel = (provider = state.runtimeProvider) => llmProviders[normalizeProviderKey(provider)].label;
const providerDefaultModel = (provider) => llmProviders[normalizeProviderKey(provider)].defaultModel;
const providerModelStorageKey = (provider) => `${storageKeys.model}:${normalizeProviderKey(provider)}`;
const llmModelDefaultsVersion = "glm-5.3-coding-openai-low-v3";
const migrateStoredModelDefaults = () => {
  if (sessionStorage.getItem(storageKeys.modelDefaultsVersion) === llmModelDefaultsVersion) {
    return;
  }

  const provider = normalizeProviderKey(sessionStorage.getItem(storageKeys.provider) || "glm-coding-openai");
  const modelKey = providerModelStorageKey(provider);
  if (provider === "glm-coding-openai" && sessionStorage.getItem(modelKey) === "glm-5.3-flash") {
    sessionStorage.setItem(modelKey, "glm-5.3");
  }

  sessionStorage.setItem(storageKeys.modelDefaultsVersion, llmModelDefaultsVersion);
};

const $ = (selector) => document.querySelector(selector);
const $$ = (selector) => [...document.querySelectorAll(selector)];

const elements = {
  apiDialog: $("#apiDialog"),
  apiForm: $("#apiForm"),
  apiKeyInput: $("#apiKeyInput"),
  apiProvider: $("#apiProvider"),
  apiModel: $("#apiModel"),
  apiStatus: $("#apiStatus"),
  apiClose: $("#apiClose"),
  openApiDialog: $("#openApiDialog"),
  clearApiKey: $("#clearApiKey"),
  filters: $("#filters"),
  generateReport: $("#generateReport"),
  openRecommendations: $("#openRecommendations"),
  openExplore: $("#openExplore"),
  queryDialog: $("#queryDialog"),
  openQueryDialog: $("#openQueryDialog"),
  queryClose: $("#queryClose"),
  queryApply: $("#queryApply"),
  querySummary: $("#querySummary"),
  querySummaryDetails: $("#querySummaryDetails"),
  queryText: $("#queryText"),
  queryBuilder: $("#queryBuilder"),
  limitInput: $("#limit"),
  minRecommendedInput: $("#minRecommended"),
  thresholdInput: $("#threshold"),
  thresholdValue: $("#thresholdValue"),
  dateWindow: $("#dateWindow"),
  syncStatus: $("#syncStatus"),
  syncDetails: $("#syncDetails"),
  syncArxiv: $("#syncArxiv"),
  openSyncHistory: $("#openSyncHistory"),
  syncProgressDialog: $("#syncProgressDialog"),
  syncProgressMessage: $("#syncProgressMessage"),
  syncProgressCategories: $("#syncProgressCategories"),
  syncProgressClose: $("#syncProgressClose"),
  syncHistoryDialog: $("#syncHistoryDialog"),
  syncHistoryClose: $("#syncHistoryClose"),
  syncHistoryStatus: $("#syncHistoryStatus"),
  syncHistoryList: $("#syncHistoryList"),
  refreshSyncHistory: $("#refreshSyncHistory"),
  restoreQuery: $("#restoreQuery"),
  taskDialog: $("#taskDialog"),
  taskTitle: $("#taskTitle"),
  taskDescription: $("#taskDescription"),
  taskClose: $("#taskClose"),
  taskSteps: $("#taskSteps"),
  taskStatus: $("#taskStatus"),
  taskRefreshCandidates: $("#taskRefreshCandidates"),
  taskForceArxiv: $("#taskForceArxiv"),
  taskRetry: $("#taskRetry"),
  taskSkipAnalysisPaper: $("#taskSkipAnalysisPaper"),
  candidateForceArxiv: $("#candidateForceArxiv"),
  taskCandidatePanel: $("#taskCandidatePanel"),
  taskProgressPanel: $("#taskProgressPanel"),
  taskDonePanel: $("#taskDonePanel"),
  taskDoneSummary: $("#taskDoneSummary"),
  readingListDialog: $("#readingListDialog"),
  readingListTitle: $("#readingListTitle"),
  readingListStatus: $("#readingListStatus"),
  readingListUseOriginalText: $("#readingListUseOriginalText"),
  readingListInlineUseOriginalText: $("#readingListInlineUseOriginalText"),
  readingListCandidateFloor: $("#readingListCandidateFloor"),
  readingListCandidateFloorValue: $("#readingListCandidateFloorValue"),
  readingListReviewThreshold: $("#readingListReviewThreshold"),
  readingListReviewThresholdValue: $("#readingListReviewThresholdValue"),
  readingListMinSelected: $("#readingListMinSelected"),
  readingListMaxSelected: $("#readingListMaxSelected"),
  readingListReviewPreview: $("#readingListReviewPreview"),
  readingListProgress: $("#readingListProgress"),
  readingListProgressTitle: $("#readingListProgressTitle"),
  readingListProgressDetail: $("#readingListProgressDetail"),
  readingListProgressMeta: $("#readingListProgressMeta"),
  readingListSteps: $("#readingListSteps"),
  readingListSourcePanel: $("#readingListSourcePanel"),
  readingListSourceSummary: $("#readingListSourceSummary"),
  readingListSourceToggle: $("#readingListSourceToggle"),
  readingListSourceList: $("#readingListSourceList"),
  readingListOutput: $("#readingListOutput"),
  weeklyReportAdvice: $("#weeklyReportAdvice"),
  weeklyReportAdviceTitle: $("#weeklyReportAdviceTitle"),
  weeklyReportAdviceMeta: $("#weeklyReportAdviceMeta"),
  weeklyReportAdviceDetail: $("#weeklyReportAdviceDetail"),
  weeklyReportAdviceFindings: $("#weeklyReportAdviceFindings"),
  readingListClose: $("#readingListClose"),
  readingListRegenerate: $("#readingListRegenerate"),
  readingListDownload: $("#readingListDownload"),
  readingListCopy: $("#readingListCopy"),
  weeklyReportTraceDialog: $("#weeklyReportTraceDialog"),
  weeklyReportTraceSummary: $("#weeklyReportTraceSummary"),
  weeklyReportTraceList: $("#weeklyReportTraceList"),
  weeklyReportTraceRawList: $("#weeklyReportTraceRawList"),
  weeklyReportJobHealth: $("#weeklyReportJobHealth"),
  weeklyReportJobHealthTitle: $("#weeklyReportJobHealthTitle"),
  weeklyReportJobHealthDetail: $("#weeklyReportJobHealthDetail"),
  weeklyReportJobHealthMeta: $("#weeklyReportJobHealthMeta"),
  weeklyReportTraceReconnect: $("#weeklyReportTraceReconnect"),
  weeklyReportTraceClose: $("#weeklyReportTraceClose"),
  weeklyReportTraceCancel: $("#weeklyReportTraceCancel"),
  weeklyReportManualReview: $("#weeklyReportManualReview"),
  weeklyReportManualReviewEyebrow: $("#weeklyReportManualReviewEyebrow"),
  weeklyReportManualReviewTitle: $("#weeklyReportManualReviewTitle"),
  weeklyReportManualReviewSummary: $("#weeklyReportManualReviewSummary"),
  weeklyReportManualReviewMeta: $("#weeklyReportManualReviewMeta"),
  weeklyReportManualReviewDetails: $("#weeklyReportManualReviewDetails"),
  weeklyReportManualEvidenceReview: $("#weeklyReportManualEvidenceReview"),
  weeklyReportManualReviewIssues: $("#weeklyReportManualReviewIssues"),
  weeklyReportManualReviewQueue: $("#weeklyReportManualReviewQueue"),
  weeklyReportManualReviewGateList: $("#weeklyReportManualReviewGateList"),
  weeklyReportManualReviewReasonField: $("#weeklyReportManualReviewReasonField"),
  weeklyReportManualReviewReason: $("#weeklyReportManualReviewReason"),
  generateReadingList: $("#generateReadingList"),
  breadcrumb: $("#breadcrumb"),
  pageEyebrow: $("#pageEyebrow"),
  pageTitle: $("#pageTitle"),
  pageDescription: $("#pageDescription"),
  backToReports: $("#backToReports"),
  statusPanel: $("#statusPanel"),
  retryButton: $("#retryButton"),
  skipAnalysisPaperButton: $("#skipAnalysisPaperButton"),
  homeView: $("#homeView"),
  exploreView: $("#exploreView"),
  reportView: $("#reportView"),
  paperView: $("#paperView"),
  reportHomeList: $("#reportHomeList"),
  exploreSearch: $("#exploreSearch"),
  explorePaperList: $("#explorePaperList"),
  candidateList: $("#candidateList"),
  selectAllCandidates: $("#selectAllCandidates"),
  confirmCandidates: $("#confirmCandidates"),
  progressTitle: $("#progressTitle"),
  progressPercent: $("#progressPercent"),
  progressFill: $("#progressFill"),
  progressCurrent: $("#progressCurrent"),
  progressElapsed: $("#progressElapsed"),
  candidateCount: $("#candidateCount"),
  recommendedCount: $("#recommendedCount"),
  hiddenCount: $("#hiddenCount"),
  analysisMode: $("#analysisMode"),
  paperList: $("#paperList"),
  analysisDetail: $("#analysisDetail"),
  paperTemplate: $("#paperTemplate")
};

const paperViewButtons = $$("[data-paper-view]");
const sortButtons = $$("[data-sort]");
const queryModeButtons = $$("[data-query-mode]");
const exploreSortButtons = $$("[data-explore-sort]");

const dateFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "short",
  day: "numeric"
});

const dateTimeFormatter = new Intl.DateTimeFormat("zh-CN", {
  year: "numeric",
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit"
});

function migrateStoredQueryDefaults() {
  const storedVersion = localStorage.getItem(storageKeys.queryDefaultsVersion);

  if (storedVersion === queryDefaultsVersion) {
    return;
  }

  const savedQuery = localStorage.getItem(storageKeys.query);

  if (shouldResetStoredQueryDefaults({ storedVersion, savedQuery })) {
    localStorage.removeItem(storageKeys.query);
    localStorage.removeItem(storageKeys.queryMode);
    localStorage.removeItem(storageKeys.querySelection);
  }

  localStorage.setItem(storageKeys.queryDefaultsVersion, queryDefaultsVersion);
}

function migrateStoredReportsForScoringRules() {
  if (localStorage.getItem(storageKeys.scoringRulesVersion) === scoringRulesVersion) {
    return;
  }

  localStorage.removeItem(storageKeys.reports);
  localStorage.setItem(storageKeys.scoringRulesVersion, scoringRulesVersion);
}

migrateStoredQueryDefaults();
migrateStoredReportsForScoringRules();
migrateStoredModelDefaults();

const savedQuery = localStorage.getItem(storageKeys.query);
const savedQueryMode = localStorage.getItem(storageKeys.queryMode);
const savedProvider = normalizeProviderKey(sessionStorage.getItem(storageKeys.provider) || "glm-coding-openai");

const state = {
  reports: await loadReports(),
  runtimeProvider: savedProvider,
  runtimeApiKey: sessionStorage.getItem(storageKeys.apiKey) || sessionStorage.getItem(storageKeys.legacyApiKey) || "",
  runtimeModel: sessionStorage.getItem(providerModelStorageKey(savedProvider))
    || (savedProvider === "deepseek" ? sessionStorage.getItem(storageKeys.model) : "")
    || (savedProvider === "deepseek" ? sessionStorage.getItem(storageKeys.legacyModel) : "")
    || providerDefaultModel(savedProvider),
  view: "home",
  currentReport: null,
  currentPaper: null,
  currentReadingListReport: null,
  currentPaperView: "recommended",
  currentSort: "score",
  exploreSort: "score",
  exploreSearch: "",
  paperReturnView: "report",
  paperReturnReport: null,
  queryMode: savedQueryMode || (savedQuery ? "manual" : "builder"),
  currentThreshold: 70,
  currentMinRecommended: 3,
  candidatePapers: [],
  selectedCandidateIds: new Set(),
  candidateSearch: null,
  lastAnalyzePapers: [],
  analysisSession: null,
  progressTimer: 0,
  sourceStatusTimer: 0,
  syncStatusTimer: 0,
  readingListTimer: 0,
  readingListStatusTimer: 0,
  readingListStartedAt: 0,
  readingListJobId: "",
  readingListJobMonitor: null,
  readingListAdviceMonitor: null,
  readingListLatestJob: null,
  readingListTrace: null,
  manualReviewSelectedItemId: "",
  manualReviewPresentedKey: "",
  manualReviewRenderedKey: "",
  manualReviewInFlight: null,
  manualReviewRetryDecision: null,
  readingListProgressRevealKey: "",
  readingListLiveStatus: null,
  readingListSourceExpanded: false,
  progressState: null,
  recommendationRetryOperation: null,
  taskLocked: false,
  taskCloseTimer: 0
};

renderKeywordBuilder();
elements.queryText.value = savedQuery || buildQueryFromSelectedKeywords() || defaultQuery;
setQueryMode(state.queryMode === "manual" ? "manual" : "builder", { sync: !savedQuery });
renderApiModelOptions(state.runtimeProvider, state.runtimeModel);
state.currentThreshold = Number(elements.thresholdInput.value || 70);
state.currentMinRecommended = minRecommendedValue();

async function loadReports() {
  const key = "reports:" + scoringRulesVersion;
  let reports = [];
  try {
    const stored = await checkpoint("get", null, key);
    if (Array.isArray(stored)) reports = stored;
  } catch {
    loadReports.readFailed = true;
  }
  const raw = localStorage.getItem(storageKeys.reports);
  if (!raw) return reports;
  try {
    const legacy = JSON.parse(raw);
    if (!Array.isArray(legacy)) return reports;
    const keys = new Set(reports.map(r => r?.key));
    reports.push(...legacy.filter(r => r && (!r.key || !keys.has(r.key))));
    if (!loadReports.readFailed) {
      await checkpoint("save", reports, key);
      if (localStorage.getItem(storageKeys.reports) === raw) localStorage.removeItem(storageKeys.reports);
    }
  } catch {
    // Keep the original intact if parsing or committing the migration failed.
  }
  return reports;
}

async function persistReports(reports = state.reports) {
  if (loadReports.readFailed) throw new Error("浏览器未能读取历史列表。为避免覆盖历史，已暂停保存，请检查网站存储权限。");
  try {
    await checkpoint("save", reports, "reports:" + scoringRulesVersion);
  } catch (error) {
    throw new Error(error.name === "QuotaExceededError"
      ? "浏览器存储空间不足，列表尚未保存。请勿清除本站数据，释放磁盘空间后重试。"
      : "浏览器无法保存列表。请检查网站存储权限后重试。", {cause:error});
  }
}

async function replaceStoredReport(report) {
  if (!report) {
    return null;
  }

  const reports = state.reports.map((item) => item.key === report.key ? report : item);
  await persistReports(reports);
  state.reports = reports;

  if (state.currentReport?.key === report.key) {
    state.currentReport = report;
  }

  if (state.currentReadingListReport?.key === report.key) {
    state.currentReadingListReport = report;
  }

  return report;
}

function queryGroupValues(group) {
  return group.terms.map(queryTermValue).filter(Boolean);
}

function loadQuerySelection() {
  try {
    const parsed = JSON.parse(localStorage.getItem(storageKeys.querySelection) || "{}");
    const fallback = defaultQuerySelection();

    queryKeywordGroups.forEach((group) => {
      const validTerms = queryGroupValues(group);
      const selected = Array.isArray(parsed[group.id])
        ? parsed[group.id].filter((term) => validTerms.includes(term))
        : fallback[group.id];

      parsed[group.id] = selected;
    });

    return parsed;
  } catch {
    return defaultQuerySelection();
  }
}

function selectedKeywordTerms() {
  const selection = {};

  queryKeywordGroups.forEach((group) => {
    selection[group.id] = [...elements.queryBuilder.querySelectorAll(`input[data-query-group="${group.id}"]:checked`)]
      .map((input) => input.value);
  });

  return selection;
}

function persistQuerySelection(selection = selectedKeywordTerms()) {
  localStorage.setItem(storageKeys.querySelection, JSON.stringify(selection));
}

function querySelectionCounts(selection = selectedKeywordTerms()) {
  return queryKeywordGroups.map((group) => ({
    id: group.id,
    title: group.title,
    selected: Array.isArray(selection[group.id]) ? selection[group.id].length : 0,
    total: queryGroupValues(group).length
  }));
}

function updateQueryGroupControls() {
  const counts = querySelectionCounts();

  counts.forEach((item) => {
    const count = elements.queryBuilder.querySelector(`[data-query-group-count="${item.id}"]`);
    const selectAll = elements.queryBuilder.querySelector(`[data-query-group-select="${item.id}"]`);

    if (count) {
      count.textContent = `${item.selected}/${item.total}`;
    }

    if (selectAll) {
      selectAll.disabled = item.selected === item.total;
      selectAll.textContent = item.selected === item.total ? "已全选" : "全选";
    }
  });
}

function updateQuerySummary() {
  if (!elements.querySummary) {
    return;
  }

  elements.querySummaryDetails.textContent = "";

  if (state.queryMode === "manual") {
    const query = elements.queryText.value.trim() || defaultQuery;
    elements.querySummary.textContent = "手工输入";

    const preview = document.createElement("p");
    preview.className = "query-manual-preview";
    preview.textContent = query.length > 220 ? `${query.slice(0, 220)}...` : query;
    elements.querySummaryDetails.append(preview);
    return;
  }

  const selection = selectedKeywordTerms();
  const counts = querySelectionCounts(selection);
  elements.querySummary.textContent = counts
    .map((item) => `${item.title} ${item.selected}/${item.total}`)
    .join(" · ");

  counts.forEach((item) => {
    const row = document.createElement("div");
    row.className = "query-summary-row";

    const label = document.createElement("span");
    label.textContent = item.title;

    const terms = document.createElement("p");
    const selected = Array.isArray(selection[item.id]) ? selection[item.id] : [];
    terms.textContent = selected.length ? selected.join("、") : "未选择";

    row.append(label, terms);
    elements.querySummaryDetails.append(row);
  });
}

function buildQueryFromSelectedKeywords() {
  const query = buildQueryFromSelection(selectedKeywordTerms());
  return query || defaultQuery;
}

function syncQueryFromBuilder() {
  const query = buildQueryFromSelectedKeywords();
  elements.queryText.value = query;
  localStorage.setItem(storageKeys.query, query);
  persistQuerySelection();
  updateQueryGroupControls();
  updateQuerySummary();
  return query;
}

function setQueryMode(mode, options = {}) {
  const nextMode = mode === "manual" ? "manual" : "builder";
  state.queryMode = nextMode;
  localStorage.setItem(storageKeys.queryMode, nextMode);
  elements.queryBuilder.hidden = nextMode === "manual";
  elements.queryText.rows = nextMode === "manual" ? 9 : 5;
  queryModeButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.queryMode === nextMode);
  });

  if (nextMode === "builder" && options.sync !== false) {
    syncQueryFromBuilder();
  }

  updateQuerySummary();
}

function setKeywordSelection(selection) {
  elements.queryBuilder.querySelectorAll('input[type="checkbox"]').forEach((input) => {
    const groupSelection = Array.isArray(selection[input.dataset.queryGroup])
      ? selection[input.dataset.queryGroup]
      : [];
    input.checked = groupSelection.includes(input.value);
  });
  persistQuerySelection();
  updateQueryGroupControls();
}

function setGroupKeywordSelection(groupId, checked) {
  elements.queryBuilder.querySelectorAll(`input[data-query-group="${groupId}"]`).forEach((input) => {
    input.checked = checked;
  });
  persistQuerySelection();
  updateQueryGroupControls();
}

function renderKeywordBuilder() {
  elements.queryBuilder.textContent = "";
  const selection = loadQuerySelection();

  queryKeywordGroups.forEach((group) => {
    const section = document.createElement("section");
    section.className = "query-group";

    const heading = document.createElement("div");
    heading.className = "query-group-heading";

    const title = document.createElement("h3");
    title.textContent = group.title;

    const tools = document.createElement("div");
    tools.className = "query-group-tools";

    const count = document.createElement("span");
    count.dataset.queryGroupCount = group.id;

    const selectAll = document.createElement("button");
    selectAll.type = "button";
    selectAll.className = "query-group-select";
    selectAll.dataset.queryGroupSelect = group.id;
    selectAll.textContent = "全选";
    selectAll.addEventListener("click", () => {
      setGroupKeywordSelection(group.id, true);
      setQueryMode("builder", { sync: true });
    });

    tools.append(count, selectAll);
    heading.append(title, tools);

    const choices = document.createElement("div");
    choices.className = "query-chip-list";

    group.terms.forEach((term) => {
      const value = queryTermValue(term);
      const label = document.createElement("label");
      label.className = "query-chip";

      const checkbox = document.createElement("input");
      checkbox.type = "checkbox";
      checkbox.value = value;
      checkbox.dataset.queryGroup = group.id;
      checkbox.checked = selection[group.id]?.includes(value) ?? queryTermDefaultSelected(term);
      checkbox.addEventListener("change", () => {
        setQueryMode("builder", { sync: true });
      });

      const text = document.createElement("span");
      text.textContent = value;

      label.append(checkbox, text);
      choices.append(label);
    });

    section.append(heading, choices);
    elements.queryBuilder.append(section);
  });

  updateQueryGroupControls();
  updateQuerySummary();
}

function currentSearchQuery() {
  if (state.queryMode === "builder") {
    return syncQueryFromBuilder();
  }

  const query = elements.queryText.value.trim() || defaultQuery;
  localStorage.setItem(storageKeys.query, query);
  return query;
}

function modelForProvider(provider) {
  const key = normalizeProviderKey(provider);
  const savedModel = sessionStorage.getItem(providerModelStorageKey(key));
  return savedModel || providerDefaultModel(key);
}

function renderApiModelOptions(provider, selectedModel = "") {
  const key = normalizeProviderKey(provider);
  const config = llmProviders[key];
  const selected = selectedModel || modelForProvider(key);

  elements.apiProvider.value = key;
  elements.apiKeyInput.placeholder = config.keyPlaceholder;
  elements.apiModel.textContent = "";

  config.models.forEach((model) => {
    const option = document.createElement("option");
    option.value = model;
    option.textContent = model;
    elements.apiModel.append(option);
  });

  if (!config.models.includes(selected)) {
    const custom = document.createElement("option");
    custom.value = selected;
    custom.textContent = selected;
    elements.apiModel.append(custom);
  }

  elements.apiModel.value = selected;
}

function clamp(value, min = 0, max = 100) {
  return Math.max(min, Math.min(max, Number(value) || 0));
}

function normalizeInterestFit(value, fallback = "unclear") {
  const raw = String(value || "").trim().toLowerCase().replace(/\s+/g, "_");
  const normalized = interestFitAliases[raw] || raw;
  return interestFitRules[normalized] ? normalized : fallback;
}

function interestTextForPaper(paper = {}) {
  const analysis = paper.analysis || {};
  return [
    paper.title,
    paper.summary,
    paper.primaryCategory,
    ...(Array.isArray(paper.categories) ? paper.categories : []),
    analysis.tldr,
    analysis.problem,
    analysis.method,
    analysis.technicalDetails,
    ...(Array.isArray(analysis.matchedKeywords) ? analysis.matchedKeywords : [])
  ].filter(Boolean).join(" ");
}

function inferInterestFit(paper = {}) {
  const text = interestTextForPaper(paper);
  const hasTarget = targetInterestPattern.test(text) || strictIctPattern.test(text);
  const hasGeneralAi = generalAiInterestPattern.test(text);
  const hasSpecificNonTarget = outOfScopeDomainPattern.test(text) || (falseNetworkDomainPattern.test(text) && !hasTarget);

  if (hasTarget) {
    return "target_network_autonomy";
  }

  if (hasGeneralAi) {
    return "general_ai_system";
  }

  if (hasSpecificNonTarget) {
    return "out_of_scope_domain";
  }

  return "unclear";
}

function interestCalibrationForPaper(paper = {}) {
  const analysis = paper.analysis || {};
  const inferred = inferInterestFit(paper);
  const modelFit = normalizeInterestFit(
    analysis.interestFit || analysis.domainFit || analysis.topicFit || analysis.relevanceFit,
    inferred
  );
  const modelClaimsTargetWithoutEvidence = modelFit === "target_network_autonomy"
    && inferred !== "target_network_autonomy";
  const fit = modelClaimsTargetWithoutEvidence ? inferred : modelFit;
  return {
    fit,
    ...(interestFitRules[fit] || interestFitRules.unclear)
  };
}

function candidateLimitValue() {
  return Math.max(5, Math.min(candidateBatchMax, Number(elements.limitInput.value) || 20));
}

function minRecommendedValue() {
  return Math.max(0, Math.min(recommendationTargetMax, Number(elements.minRecommendedInput?.value) || 0));
}

function secondsSince(start) {
  return Math.max(0, Math.round((performance.now() - start) / 1000));
}

function reportPapers(report = state.currentReport) {
  if (!report) {
    return [];
  }

  if (Array.isArray(report.items)) {
    return report.items;
  }

  return [
    ...(Array.isArray(report.recommendations) ? report.recommendations : []),
    ...(Array.isArray(report.hiddenPapers) ? report.hiddenPapers : [])
  ];
}

function reportDisplayTitle(report) {
  if (report?.createdAt) {
    return `${formatDateTime(report.createdAt)} 推荐列表`;
  }

  return report?.title || "未命名推荐列表";
}

function normalizePaperKey(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/^https?:\/\/(dx\.)?doi\.org\//, "doi:")
    .replace(/^https?:\/\/arxiv\.org\/(abs|pdf)\//, "arxiv:")
    .replace(/\.pdf$/, "")
    .replace(/[?#].*$/, "")
    .trim();
}

function normalizedTitleKey(title) {
  return normalizePaperKey(title)
    .replace(/[^a-z0-9]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function paperDuplicateKeys(paper) {
  return [
    normalizePaperKey(paper?.id),
    normalizePaperKey(paper?.absLink),
    normalizePaperKey(paper?.link),
    normalizedTitleKey(paper?.title)
  ].filter(Boolean);
}

function rememberPaperKeys(seen, paper) {
  paperDuplicateKeys(paper).forEach((key) => seen.add(key));
}

function uniqueCandidatePapers(papers, seen) {
  const unique = [];

  papers.forEach((paper) => {
    const keys = paperDuplicateKeys(paper);
    const duplicate = keys.some((key) => seen.has(key));

    if (duplicate) {
      return;
    }

    unique.push(paper);
    keys.forEach((key) => seen.add(key));
  });

  return unique;
}

function findHistoricalAnalysis(paper) {
  const keys = new Set(paperDuplicateKeys(paper));

  if (!keys.size) {
    return null;
  }

  for (const report of state.reports) {
    for (const item of reportPapers(report)) {
      if (
        !item?.analysis
        || typeof item.analysis.recommendationEligible !== "boolean"
        || !item.analysis.researchFocus
      ) {
        continue;
      }

      const matched = paperDuplicateKeys(item).some((key) => keys.has(key));

      if (matched) {
        return { report, paper: item };
      }
    }
  }

  return null;
}

function mergeHistoricalAnalysis(candidate, historical) {
  return {
    ...historical.paper,
    ...candidate,
    analysis: historical.paper.analysis,
    reusedAnalysis: {
      reportTitle: reportDisplayTitle(historical.report),
      createdAt: historical.report?.createdAt || ""
    }
  };
}

function annotateHistoricalAnalysis(paper) {
  const historical = findHistoricalAnalysis(paper);

  if (!historical) {
    return paper;
  }

  return mergeHistoricalAnalysis(paper, historical);
}

function thresholdFor(report = state.currentReport) {
  return Number(report?.threshold ?? state.currentThreshold ?? 70);
}

function recommendationTargetFor(report = state.currentReport) {
  return Math.max(0, Math.min(recommendationTargetMax, Number(report?.recommendedTarget ?? report?.minRecommended ?? 0) || 0));
}

function rawDimensionScore(paper, key) {
  const scores = paper?.analysis?.scores || {};
  const candidates = dimensionFallbacks[key] || [key];
  const value = candidates.map((candidate) => scores[candidate]).find((score) => Number.isFinite(Number(score)));
  return Number.isFinite(Number(value)) ? clamp(value) : null;
}

function dimensionScore(paper, key) {
  return rawDimensionScore(paper, key) ?? 0;
}

function researchQualityScore(paper) {
  let weighted = 0;
  let totalWeight = 0;

  Object.entries(dimensionWeights).forEach(([key, weight]) => {
    const value = rawDimensionScore(paper, key);
    if (value === null) {
      return;
    }

    weighted += value * weight;
    totalWeight += weight;
  });

  if (!totalWeight) {
    return null;
  }

  return clamp(weighted / totalWeight);
}

function weightedPaperScore(paper) {
  const quality = researchQualityScore(paper);

  if (quality === null) {
    return null;
  }

  const researchFocus = inferResearchFocus({ paper, analysis: paper?.analysis });
  return Math.round(clamp(quality + researchFocusAdjustment(researchFocus.focus)));
}

function paperScore(paper) {
  const weighted = weightedPaperScore(paper);
  return weighted ?? clamp(paper?.analysis?.score ?? 0);
}

function interestLabelForPaper(paper) {
  const analysis = paper?.analysis || {};
  return analysis.interestLabel || interestCalibrationForPaper(paper).label;
}

function interestReasonForPaper(paper) {
  const analysis = paper?.analysis || {};
  return String(analysis.interestReason || interestCalibrationForPaper(paper).reason || "").trim();
}

function researchFocusForPaper(paper) {
  return inferResearchFocus({ paper, analysis: paper?.analysis });
}

function researchFocusLabelForPaper(paper) {
  return paper?.analysis?.researchFocusLabel || researchFocusForPaper(paper).label;
}

function researchFocusReasonForPaper(paper) {
  return paper?.analysis?.researchFocusReason || researchFocusForPaper(paper).reason;
}

function researchFocusAdjustmentText(paper) {
  const adjustment = Number(
    paper?.analysis?.researchFocusAdjustment ?? researchFocusForPaper(paper).adjustment
  ) || 0;
  return adjustment > 0 ? `+${adjustment}` : String(adjustment);
}

const scoreTierClasses = [
  "score-tier-priority",
  "score-tier-focus",
  "score-tier-scan",
  "score-tier-borderline",
  "score-tier-low"
];

function scoreTier(score) {
  const value = clamp(score);

  if (value >= 90) {
    return {
      label: "优先阅读",
      className: "score-tier-priority",
      description: "研究贡献、方法和证据都较强，适合直接读正文。"
    };
  }

  if (value >= 80) {
    return {
      label: "重点关注",
      className: "score-tier-focus",
      description: "有明确研究价值，适合加入本周阅读。"
    };
  }

  if (value >= 70) {
    return {
      label: "快速扫读",
      className: "score-tier-scan",
      description: "有价值信号，先看摘要、结论和实验。"
    };
  }

  if (value >= 60) {
    return {
      label: "边缘相关",
      className: "score-tier-borderline",
      description: "有少量相关信号，按需复核。"
    };
  }

  return {
    label: "暂不纳入",
    className: "score-tier-low",
    description: "匹配度不足，暂时隐藏。"
  };
}

function setScorePill(pill, paper) {
  const score = paperScore(paper);
  const tier = scoreTier(score);
  pill.textContent = `${score} 分 · ${tier.label}`;
  const focusText = `${researchFocusLabelForPaper(paper)} ${researchFocusAdjustmentText(paper)} 分`;
  pill.title = `${tier.description} 研究重点校准：${focusText}`;
  pill.setAttribute("aria-label", `${score} 分，${tier.label}。${tier.description} 研究重点校准：${focusText}`);
  pill.classList.remove(...scoreTierClasses);
  pill.classList.add(tier.className);
}

function isRecommendedPaper(paper, report = state.currentReport) {
  return paper?.analysis?.recommendationEligible !== false
    && paperScore(paper) >= thresholdFor(report);
}

function splitReport(report = state.currentReport) {
  const all = reportPapers(report);
  const recommended = all.filter((paper) => isRecommendedPaper(paper, report));
  const hidden = all.filter((paper) => !isRecommendedPaper(paper, report));
  return { all, recommended, hidden };
}

function recommendedPapersForReadingList(report = state.currentReport) {
  return [...splitReport(report).recommended].sort((a, b) => (
    paperScore(b) - paperScore(a)
    || new Date(b.published || b.updated) - new Date(a.published || a.updated)
  ));
}

function readingListDirection(paper) {
  const keywords = Array.isArray(paper?.analysis?.matchedKeywords) ? paper.analysis.matchedKeywords : [];
  const candidates = [
    ...keywords,
    paperCategoryLabel(paper)
  ].filter(Boolean);

  return candidates.slice(0, 4).join(" / ") || "相关研究";
}

function industryTagsForPaper(paper) {
  const explicit = Array.isArray(paper?.analysis?.industryTags) ? paper.analysis.industryTags : [];
  const tags = explicit.map((item) => String(item || "").trim()).filter(Boolean);
  const text = [
    paper?.title,
    paper?.summary,
    ...(Array.isArray(paper?.analysis?.matchedKeywords) ? paper.analysis.matchedKeywords : [])
  ].filter(Boolean).join(" ");
  const hasStrictIctSignal = strictIctPattern.test(text);
  const normalized = tags
    .map((tag) => (/^ICT$/i.test(tag) ? "ICT" : tag))
    .filter((tag) => !/\bICT\b/i.test(tag) || hasStrictIctSignal);

  return [...new Set(normalized)].slice(0, 4);
}

function appendIndustryTagPills(meta, paper) {
  const focus = document.createElement("span");
  focus.className = "industry-pill";
  focus.textContent = researchFocusLabelForPaper(paper);
  focus.title = `${researchFocusReasonForPaper(paper)} 排序校准 ${researchFocusAdjustmentText(paper)} 分。`;
  meta.append(focus);

  const interest = document.createElement("span");
  interest.className = "industry-pill";
  interest.textContent = interestLabelForPaper(paper);
  interest.title = `${interestReasonForPaper(paper)} 该字段仅说明方向，不再直接调整推荐分。`;
  meta.append(interest);

  industryTagsForPaper(paper).forEach((tag) => {
    const pill = document.createElement("span");
    pill.className = "industry-pill";
    pill.textContent = tag;
    pill.title = "产业/方向标签；不直接参与研究质量分。";
    meta.append(pill);
  });
}

function readingListPaperPayload(paper) {
  const analysis = paper.analysis || {};
  const dimensionDetails = Object.entries(dimensionLabels).map(([key, label]) => ({
    key,
    label,
    score: dimensionScore(paper, key)
  }));
  const matchedDimensions = dimensionDetails
    .filter((item) => item.score >= 70)
    .sort((a, b) => b.score - a.score)
    .map((item) => `${item.label} ${item.score}`);

  return {
    id: paper.id,
    title: paper.title,
    authors: paper.authors,
    published: paper.published,
    updated: paper.updated,
    primaryCategory: paper.primaryCategory,
    categories: paper.categories,
    absLink: paper.absLink,
    link: paper.link,
    summary: paper.summary,
    direction: readingListDirection(paper),
    analysis: {
      score: paperScore(paper),
      scores: Object.fromEntries(dimensionDetails.map((item) => [item.key, item.score])),
      interestFit: analysis.interestFit || interestCalibrationForPaper(paper).fit,
      interestLabel: interestLabelForPaper(paper),
      interestAdjustment: Number(analysis.interestAdjustment ?? interestCalibrationForPaper(paper).adjustment) || 0,
      interestReason: interestReasonForPaper(paper),
      researchFocus: researchFocusForPaper(paper).focus,
      researchFocusLabel: researchFocusLabelForPaper(paper),
      researchFocusAdjustment: Number(
        analysis.researchFocusAdjustment ?? researchFocusForPaper(paper).adjustment
      ) || 0,
      researchFocusReason: researchFocusReasonForPaper(paper),
      dimensionDetails,
      matchedDimensions,
      tldr: analysis.tldr || "",
      valueHighlight: highValueSignalForPaper(paper),
      problem: analysis.problem || "",
      background: analysis.background || "",
      method: analysis.method || "",
      technicalDetails: analysis.technicalDetails || "",
      contribution: analysis.contribution || "",
      experiment: analysis.experiment || "",
      networkUseCase: analysis.networkUseCase || "",
      limitations: analysis.limitations || "",
      recommendedReadingPath: analysis.recommendedReadingPath || "",
      whyRecommend: analysis.whyRecommend || "",
      notRecommendReason: notRecommendReasonForPaper(paper),
      readingGuide: Array.isArray(analysis.readingGuide) ? analysis.readingGuide : [],
      industryTags: industryTagsForPaper(paper),
      matchedKeywords: Array.isArray(analysis.matchedKeywords) ? analysis.matchedKeywords : []
    }
  };
}

function explorePapers() {
  const keyMap = new Map();
  const papers = [];

  state.reports.forEach((report) => {
    reportPapers(report).forEach((paper) => {
      if (!paper?.title) {
        return;
      }

      const keys = paperDuplicateKeys(paper);
      const existing = keys.map((key) => keyMap.get(key)).find(Boolean);
      const reportInfo = {
        title: reportDisplayTitle(report),
        createdAt: report.createdAt || "",
        report,
        recommended: isRecommendedPaper(paper, report)
      };

      if (existing) {
        existing._exploreReports.push(reportInfo);
        keys.forEach((key) => keyMap.set(key, existing));
        return;
      }

      const record = {
        ...paper,
        _exploreReports: [reportInfo],
        _exploreLatestReport: report
      };
      papers.push(record);
      keys.forEach((key) => keyMap.set(key, record));
    });
  });

  return papers;
}

function explorePaperOrigin(paper) {
  const reports = Array.isArray(paper?._exploreReports) ? paper._exploreReports : [];
  const latest = reports[0];
  const recommendedCount = reports.filter((report) => report.recommended).length;
  const countText = reports.length > 1 ? `${reports.length} 个列表出现` : "1 个列表出现";
  const recommendText = recommendedCount ? ` · ${recommendedCount} 次推荐` : "";
  const latestText = latest ? ` · 最近：${latest.title}` : "";

  return `${countText}${recommendText}${latestText}`;
}

function filteredExplorePapers() {
  const query = state.exploreSearch.trim().toLowerCase();
  const papers = explorePapers();
  const filtered = query
    ? papers.filter((paper) => [
        paper.title,
        paper.authors?.join(" "),
        paper.summary,
        paper.analysis?.tldr,
        paper.analysis?.matchedKeywords?.join(" "),
        paperCategoryLabel(paper)
      ].filter(Boolean).join(" ").toLowerCase().includes(query))
    : papers;

  return filtered.sort((a, b) => {
    if (state.exploreSort === "latest") {
      return new Date(b.published || b.updated) - new Date(a.published || a.updated);
    }

    return paperScore(b) - paperScore(a) || new Date(b.published || b.updated) - new Date(a.published || a.updated);
  });
}

function modeLabel(mode) {
  if (mode === "glm-coding-anthropic") {
    return "GLM-5.3 (BigModel Anthropic)";
  }

  return "GLM-5.3 (BigModel Coding OpenAI · low)";
}

function weekStart(date = new Date()) {
  const start = new Date(date);
  const day = (start.getDay() + 6) % 7;
  start.setDate(start.getDate() - day);
  start.setHours(0, 0, 0, 0);
  return start;
}

function reportWeekRange(report = state.currentReport) {
  const anchor = new Date(report?.createdAt || new Date());
  const safeAnchor = Number.isNaN(anchor.getTime()) ? new Date() : anchor;
  const start = weekStart(safeAnchor);
  const end = new Date(start);
  end.setDate(end.getDate() + 7);
  return { start, end };
}

function paperPublicationTime(paper) {
  const timestamp = new Date(paper?.published || paper?.updated || "").getTime();
  return Number.isFinite(timestamp) ? timestamp : null;
}

function weeklyReportPapers(report = state.currentReport) {
  return reportPapers(report);
}

function isoDate(value = new Date()) {
  const date = new Date(value);
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const year = safeDate.getFullYear();
  const month = String(safeDate.getMonth() + 1).padStart(2, "0");
  const day = String(safeDate.getDate()).padStart(2, "0");
  return `${year}-${month}-${day}`;
}

function weekOfMonth(value = new Date()) {
  const date = new Date(value);
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  return Math.floor((safeDate.getDate() - 1) / 7) + 1;
}

function halfOfMonth(value = new Date()) {
  const date = new Date(value);
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  return safeDate.getDate() <= 15 ? 1 : 2;
}

function reportTitle() {
  return `${dateTimeFormatter.format(new Date())} 推荐列表`;
}

function readingListTitle(report = state.currentReport) {
  const date = new Date(report?.createdAt || new Date());
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const shortYear = String(safeDate.getFullYear()).slice(-2);
  return `${readingListTitlePrefix}${shortYear}年${safeDate.getMonth() + 1}月${halfOfMonth(safeDate) === 1 ? "上半月" : "下半月"}阅读清单：待生成观点`;
}

function setActiveView(name) {
  state.view = name;
  Object.entries({
    home: elements.homeView,
    explore: elements.exploreView,
    report: elements.reportView,
    paper: elements.paperView
  }).forEach(([key, view]) => {
    view.classList.toggle("active", key === name);
  });

  const activeMode = name === "explore" || (name === "paper" && state.paperReturnView === "explore") ? "explore" : "recommend";
  elements.openRecommendations.classList.toggle("active", activeMode === "recommend");
  elements.openExplore.classList.toggle("active", activeMode === "explore");
}

function setHeader({ eyebrow, title, description, showBack = false, backLabel = "返回列表", compact = false }) {
  elements.pageEyebrow.textContent = eyebrow;
  elements.pageTitle.textContent = title;
  elements.pageDescription.textContent = description;
  elements.backToReports.hidden = !showBack;
  elements.backToReports.textContent = backLabel;
  elements.breadcrumb.classList.toggle("compact-page", compact);
  elements.pageTitle.closest(".page-header").classList.toggle("compact-page", compact);
}

function renderBreadcrumb(items) {
  elements.breadcrumb.textContent = "";
  elements.breadcrumb.hidden = !items.length;

  items.forEach((item, index) => {
    if (index > 0) {
      const separator = document.createElement("span");
      separator.className = "breadcrumb-separator";
      separator.textContent = ">";
      elements.breadcrumb.append(separator);
    }

    if (item.onClick) {
      const button = document.createElement("button");
      button.type = "button";
      button.textContent = item.label;
      button.addEventListener("click", item.onClick);
      elements.breadcrumb.append(button);
      return;
    }

    const current = document.createElement("span");
    current.textContent = item.label;
    elements.breadcrumb.append(current);
  });
}

function currentFailedAnalysisPaper() {
  return state.analysisSession?.failedPapers?.[0] || state.analysisSession?.failedPaper || null;
}

function failedAnalysisPaperCanBeSkipped() {
  return Boolean(currentFailedAnalysisPaper())
    && !isBackendUnavailableError(state.analysisSession?.failedAnalysisError);
}

function showPausedRecommendationAnalysis() {
  const paper = currentFailedAnalysisPaper();
  if (!paper) {
    return false;
  }

  if (!failedAnalysisPaperCanBeSkipped()) {
    const action = state.recommendationRetryOperation ? "retry" : "";
    showStatus("推荐列表分析因本地后端服务不可用而暂停。请确认 Paper Insight 服务已启动后重试。", "error", action);
    return true;
  }

  const title = String(paper.title || paper.id || "当前论文");
  const action = state.recommendationRetryOperation ? "retry" : "";
  showStatus(`推荐列表分析已暂停在“${title}”。可以重试当前操作，或跳过这篇论文并继续。`, "error", action);
  return true;
}

function showStatus(message, type = "loading", action = "") {
  elements.statusPanel.className = `status-panel visible${type === "error" ? " error" : ""}${type === "warning" ? " warning" : ""}`;
  elements.statusPanel.querySelector("p").textContent = message;
  elements.retryButton.hidden = action !== "retry";
  elements.skipAnalysisPaperButton.hidden = state.taskLocked || !failedAnalysisPaperCanBeSkipped();
}

function hideStatus() {
  elements.statusPanel.className = "status-panel";
  elements.retryButton.hidden = true;
  elements.skipAnalysisPaperButton.hidden = true;
}

function updateApiStatus() {
  elements.apiStatus.textContent = state.runtimeApiKey
    ? `已设置：${providerLabel()} / ${state.runtimeModel}`
    : `未设置 ${providerLabel()} API Key`;
  elements.clearApiKey.disabled = !state.runtimeApiKey;
}

function showTaskDialog() {
  if (state.taskCloseTimer) {
    window.clearTimeout(state.taskCloseTimer);
    state.taskCloseTimer = 0;
  }

  if (typeof elements.taskDialog.showModal === "function" && !elements.taskDialog.open) {
    elements.taskDialog.showModal();
  }
}

function closeTaskDialog() {
  if (state.taskLocked) {
    return;
  }

  if (elements.taskDialog.open) {
    elements.taskDialog.close();
  }
}

function setTaskLocked(locked) {
  state.taskLocked = locked;
  $("#resumeAnalysis").disabled = locked;
  elements.taskClose.disabled = locked;
  elements.generateReport.disabled = locked;
  elements.openRecommendations.disabled = locked;
  elements.openExplore.disabled = locked;
  elements.taskRefreshCandidates.disabled = locked;
  elements.taskForceArxiv.disabled = locked;
  elements.candidateForceArxiv.disabled = locked;
  elements.syncArxiv.disabled = locked;
  elements.generateReadingList.disabled = locked || !reportPapers(state.currentReport).length;
}

function setTaskStep(step) {
  const labels = {
    fetch: ["获取候选论文", "正在连接论文数据源。"],
    confirm: ["确认候选论文", "保留值得分析的候选。"],
    analyze: ["AI 分析进行中", "逐篇生成摘要、分数和判断理由。"],
    done: ["推荐列表已生成", "最新列表已保存。"]
  };
  const order = ["fetch", "confirm", "analyze", "done"];
  const currentIndex = order.indexOf(step);

  elements.taskTitle.textContent = labels[step]?.[0] || "生成推荐列表";
  elements.taskDescription.textContent = labels[step]?.[1] || "";
  elements.taskSteps.querySelectorAll("[data-step]").forEach((item) => {
    const index = order.indexOf(item.dataset.step);
    item.classList.toggle("active", index === currentIndex);
    item.classList.toggle("complete", currentIndex > index);
  });
}

function setTaskStatus(message, type = "loading", action = "") {
  const candidatePanelActive = elements.taskCandidatePanel.classList.contains("active");
  const showRefreshCandidates = action === "refresh";
  const showForceArxiv = (action === "refresh" || action === "force-arxiv") && !candidatePanelActive;

  elements.taskStatus.className = `task-status visible${type === "error" ? " error" : ""}${type === "warning" ? " warning" : ""}${type === "success" ? " success" : ""}`;
  elements.taskStatus.querySelector("p").textContent = message;
  elements.taskRefreshCandidates.hidden = !showRefreshCandidates;
  elements.taskForceArxiv.hidden = !showForceArxiv;
  elements.taskRetry.hidden = action !== "retry";
  elements.taskSkipAnalysisPaper.hidden = state.taskLocked || !failedAnalysisPaperCanBeSkipped();
}

function rememberRecommendationRetry(stage, error, options = {}) {
  const action = recommendationRetryAction({ stage, error });
  state.recommendationRetryOperation = action ? { action, options } : null;
  return action ? "retry" : "";
}

function showTaskPanel(panelName) {
  elements.taskCandidatePanel.classList.toggle("active", panelName === "candidate");
  elements.taskProgressPanel.classList.toggle("active", panelName === "progress");
  elements.taskDonePanel.classList.toggle("active", panelName === "done");
  elements.candidateForceArxiv.hidden = panelName !== "candidate";
}

function llmPayload() {
  return state.runtimeApiKey
    ? {
        llmApiKey: state.runtimeApiKey,
        llmProvider: state.runtimeProvider,
        llmModel: state.runtimeModel
      }
    : {};
}

function ensureApiKey(message = `请先输入 ${providerLabel()} API Key。没有大模型 API 不会生成推荐。`) {
  if (state.runtimeApiKey) {
    return true;
  }

  showStatus(message, "error");

  if (typeof elements.apiDialog.showModal === "function" && !elements.apiDialog.open) {
    elements.apiDialog.showModal();
  }

  return false;
}

function resetProgressTimer() {
  if (state.progressTimer) {
    window.clearInterval(state.progressTimer);
    state.progressTimer = 0;
  }
}

function resetSourceStatusTimer() {
  if (state.sourceStatusTimer) {
    window.clearInterval(state.sourceStatusTimer);
    state.sourceStatusTimer = 0;
  }
}

function resetSyncStatusTimer() {
  if (state.syncStatusTimer) {
    window.clearInterval(state.syncStatusTimer);
    state.syncStatusTimer = 0;
  }
}

function resetReadingListTimer() {
  if (state.readingListTimer) {
    window.clearInterval(state.readingListTimer);
    state.readingListTimer = 0;
  }
}

function resetReadingListStatusTimer() {
  if (state.readingListStatusTimer) {
    window.clearInterval(state.readingListStatusTimer);
    state.readingListStatusTimer = 0;
  }
}

function setReadingListStep(activeStep = "") {
  const activeIndex = readingListStepOrder.indexOf(activeStep);
  elements.readingListSteps?.querySelectorAll("li").forEach((item) => {
    const itemIndex = readingListStepOrder.indexOf(item.dataset.readingStep);
    item.classList.toggle("active", item.dataset.readingStep === activeStep);
    item.classList.toggle("done", activeIndex >= 0 && itemIndex >= 0 && itemIndex < activeIndex);
  });
}

function revealReadingListProgress() {
  const readingListShell = elements.readingListDialog?.querySelector(".reading-list-shell");
  if (!readingListShell || !elements.readingListProgress) {
    return;
  }

  window.requestAnimationFrame(() => {
    const shellBounds = readingListShell.getBoundingClientRect();
    const progressBounds = elements.readingListProgress.getBoundingClientRect();
    const targetTop = Math.max(0, readingListShell.scrollTop + progressBounds.top - shellBounds.top);
    readingListShell.scrollTo({ top: targetTop, behavior: "auto" });
  });
}

function setReadingListProgress(type, title, detail, { step = "", meta = "", reveal = false } = {}) {
  elements.readingListDialog.classList.toggle("ready", type === "ready");
  elements.readingListDialog.classList.toggle("failed", type === "failed");
  elements.readingListDialog.classList.toggle("idle", type === "idle");
  elements.readingListDialog.classList.toggle("waiting", type === "waiting");
  elements.readingListProgressTitle.textContent = title;
  elements.readingListProgressDetail.textContent = detail;
  elements.readingListProgressMeta.textContent = meta;
  setReadingListStep(step);
  if (reveal || type === "ready" || type === "failed") {
    revealReadingListProgress();
  }
}

function clearReadingListSourceStatus() {
  state.readingListLiveStatus = null;
  state.readingListTrace = null;
  state.readingListSourceExpanded = false;

  if (elements.readingListSourcePanel) {
    elements.readingListSourcePanel.hidden = true;
    elements.readingListSourcePanel.classList.add("collapsed");
  }

  if (elements.readingListSourceSummary) {
    elements.readingListSourceSummary.textContent = "等待开始";
  }

  if (elements.readingListSourceToggle) {
    elements.readingListSourceToggle.textContent = "展开";
    elements.readingListSourceToggle.setAttribute("aria-expanded", "false");
  }

  if (elements.readingListSourceList) {
    elements.readingListSourceList.textContent = "";
    elements.readingListSourceList.hidden = true;
  }
}

function setReadingListSourceExpanded(expanded) {
  state.readingListSourceExpanded = Boolean(expanded);

  if (elements.readingListSourcePanel) {
    elements.readingListSourcePanel.classList.toggle("collapsed", !state.readingListSourceExpanded);
  }

  if (elements.readingListSourceToggle) {
    elements.readingListSourceToggle.textContent = state.readingListSourceExpanded ? "收起" : "展开";
    elements.readingListSourceToggle.setAttribute("aria-expanded", String(state.readingListSourceExpanded));
  }

  if (elements.readingListSourceList) {
    elements.readingListSourceList.hidden = !state.readingListSourceExpanded;
  }
}

function readingListSourceBadge(stateName) {
  const labels = {
    pending: "等待",
    running: "抓取中",
    available: "已获取",
    unavailable: "已跳过"
  };

  return labels[stateName] || "未知";
}

function renderReadingListSourceStatus(data) {
  const items = Array.isArray(data?.originalTextItems) ? data.originalTextItems : [];

  if (!items.length || !elements.readingListSourcePanel || !elements.readingListSourceList) {
    if (elements.readingListSourcePanel) {
      elements.readingListSourcePanel.hidden = true;
    }
    return;
  }

  const summary = data.originalTextSummary || {};
  const total = Number(summary.total || items.length);
  const available = Number(summary.available || 0);
  const unavailable = Number(summary.unavailable || 0);
  const running = Number(summary.running || 0);
  const pending = Number(summary.pending || 0);
  elements.readingListSourcePanel.hidden = false;
  elements.readingListSourceSummary.textContent = `成功 ${available} · 跳过 ${unavailable} · 进行中 ${running} · 等待 ${pending} / ${total}`;
  setReadingListSourceExpanded(state.readingListSourceExpanded);

  if (!state.readingListSourceExpanded) {
    return;
  }

  elements.readingListSourceList.textContent = "";

  items.forEach((item) => {
    const row = document.createElement("li");
    row.className = item.state || "pending";

    const badge = document.createElement("span");
    badge.className = "source-badge";
    badge.textContent = readingListSourceBadge(item.state);

    const body = document.createElement("div");

    const title = document.createElement("span");
    title.className = "source-title";
    title.textContent = item.title || `论文 ${Number(item.index || 0) + 1}`;

    const detail = document.createElement("span");
    detail.className = "source-detail";
    const sourceText = item.source ? `${item.source}${item.cached ? " · 缓存" : ""}` : "";
    const charText = item.chars ? `约 ${item.chars} 字符` : "";
    detail.textContent = [item.message, sourceText, charText].filter(Boolean).join(" · ") || "等待服务端更新";

    body.append(title, detail);
    row.append(badge, body);
    elements.readingListSourceList.append(row);
  });
}

function readingListStatusUpdatedAgo(data) {
  const updatedAt = Number(data?.updatedAt || 0);

  if (!updatedAt) {
    return 0;
  }

  return Math.max(0, Math.round((Date.now() - updatedAt) / 1000));
}

function readingListReviewProgressDetail(data) {
  const summary = data?.reviewSummary || {};
  const total = Number(summary.total || summary.candidateCount || 0);

  if (!total) {
    return data.message || "正在基于论文上下文重新给出周报四维分数。";
  }

  const reviewed = Number(summary.reviewed || 0);
  const running = Number(summary.running || 0);
  const pending = Number(summary.pending ?? Math.max(0, total - reviewed - running));
  const skipped = Number(summary.skipped || 0);
  const batchIndex = Number(summary.batchIndex || 0);
  const totalBatches = Number(summary.totalBatches || 0);
  const itemOrdinal = running ? Math.min(total, reviewed + 1) : reviewed;
  const parts = [
    `已复评 ${reviewed}/${total} 篇`,
    running ? `正在处理 ${running} 篇` : "",
    pending ? `待处理 ${pending} 篇` : "",
    skipped ? `已跳过 ${skipped} 篇` : "",
    totalBatches && totalBatches !== total ? `批次 ${batchIndex}/${totalBatches}` : "",
    totalBatches === total && itemOrdinal ? `第 ${itemOrdinal}/${total} 篇` : ""
  ].filter(Boolean);

  return `${data.message || "周报复评进行中。"} ${parts.join("，")}。`;
}

function readingListGenerateProgressDetail(data) {
  const summary = data?.reviewSummary || {};
  const selected = Number(summary.selectedCount || 0);
  const thresholdSelected = Number(summary.thresholdSelectedCount || 0);
  const fallbackSelected = Number(summary.fallbackSelectedCount || 0);
  const updatedAgo = readingListStatusUpdatedAgo(data);
  const selectedText = selected
    ? `当前已入选 ${selected} 篇，其中 ${thresholdSelected} 篇达到入选线${fallbackSelected ? `；另有 ${fallbackSelected} 篇来自旧版低分补入规则` : ""}。`
    : "";
  const waitText = updatedAgo >= 12
    ? `服务端最近一次有效更新在 ${formatElapsedSeconds(updatedAgo)}前；当前是报告正文的长模型调用，完成前无法获得逐段写作进度。`
    : "正在生成导读、趋势判断、逐篇点评和完整清单。";

  return [data.message || "正在生成发布版周报正文。", selectedText, waitText].filter(Boolean).join(" ");
}

function renderReadingListLiveStatus(data, { paperCount, provider } = {}) {
  if (!data || data.source !== "reading-list" || data.state === "idle") {
    return false;
  }

  renderReadingListSourceStatus(data);

  const elapsed = secondsSince(state.readingListStartedAt);
  const updatedAgo = readingListStatusUpdatedAgo(data);
  const updateMeta = updatedAgo ? ` · 服务端更新 ${formatElapsedSeconds(updatedAgo)}前` : "";
  const stage = data.stage || "";
  const activePaperCount = stage === "review"
    ? data.reviewSummary?.total || data.originalTextSummary?.available || paperCount || 0
    : stage === "generate"
      ? data.reviewSummary?.selectedCount || data.reviewSummary?.candidateCount || paperCount || 0
      : paperCount || data.originalTextSummary?.total || 0;
  const meta = `已等待 ${formatElapsedSeconds(elapsed)} · ${activePaperCount} 篇 · ${provider || providerLabel()}${updateMeta}`;

  if (stage === "original-text") {
    setReadingListProgress("loading", "抓取论文原文", data.message || "正在抓取论文原文。", {
      step: "source",
      meta
    });
    elements.readingListStatus.textContent = data.currentTitle
      ? `正在抓取：${data.currentTitle}`
      : `${data.message || "正在抓取论文原文。"} 已等待 ${formatElapsedSeconds(elapsed)}。`;
    return true;
  }

  if (stage === "generate") {
    const detail = readingListGenerateProgressDetail(data);
    setReadingListProgress("loading", "生成周报正文", detail, {
      step: "generate",
      meta
    });
    elements.readingListStatus.textContent = `${detail} 已等待 ${formatElapsedSeconds(elapsed)}。`;
    return true;
  }

  if (stage === "review") {
    const detail = readingListReviewProgressDetail(data);
    setReadingListProgress("loading", "周报复评中", detail, {
      step: "review",
      meta
    });
    elements.readingListStatus.textContent = data.currentTitle
      ? `正在复评：${data.currentTitle}。已等待 ${formatElapsedSeconds(elapsed)}。`
      : `${detail} 已等待 ${formatElapsedSeconds(elapsed)}。`;
    return true;
  }

  if (stage === "quality-gate") {
    setReadingListProgress("loading", "发布质量检查", data.message || "正在核对周报结构、论文范围和发布字段。", {
      step: "receive",
      meta
    });
    elements.readingListStatus.textContent = data.message || "正在执行发布质量检查。";
    return true;
  }

  if (stage === "semantic-review") {
    setReadingListProgress("loading", "LLM 语义评审", data.message || "正在核对事实依据、跨论文污染、趋势支撑和评分语气。", {
      step: "receive",
      meta
    });
    elements.readingListStatus.textContent = data.message || "正在执行 LLM 语义评审。";
    return true;
  }

  if (data.state === "error") {
    setReadingListProgress("failed", "生成失败", data.message || "周报生成失败。", {
      meta
    });
    elements.readingListStatus.textContent = data.message || "周报生成失败。";
    return true;
  }

  return false;
}

function setReadingListSourceStepLabel(useOriginalText = true) {
  const sourceLabel = elements.readingListSteps?.querySelector('[data-reading-step="source"] em');

  if (sourceLabel) {
    sourceLabel.textContent = useOriginalText ? "抓取原文" : "整理摘要";
  }
}

function waitForReadingListStep(ms = 240) {
  return new Promise((resolve) => {
    window.setTimeout(resolve, ms);
  });
}

function readingListGenerationFocus(elapsed, paperCount, provider, useOriginalText = true) {
  if (!useOriginalText) {
    const summaryFocusItems = [
      {
        after: 0,
        step: "review",
        status: "服务端正在做周报复评...",
        detail: `请求已提交给 ${provider}。本次未启用原文抓取，将基于摘要和已有分析重新给四维分数。`
      },
      {
        after: 10,
        step: "review",
        status: "等待模型完成候选评分...",
        detail: "模型需要先给候选论文重新评分和排序，达到周报入选线后才会进入正文生成。"
      },
      {
        after: 24,
        step: "generate",
        status: "等待模型生成周报正文...",
        detail: "复评完成后，模型会围绕入选论文生成趋势判断、逐篇洞察和 ADN 启发。"
      },
      {
        after: 45,
        step: "generate",
        status: "等待模型整理发布格式...",
        detail: "模型可能正在整理报告导读、标题层级和可复制到洞察网站的 Markdown；返回前不会标记完成。"
      },
      {
        after: 70,
        step: "generate",
        status: "模型仍在生成长文...",
        detail: "长报告会受论文数量、趋势判断和逐篇 ADN 启发影响。页面没有卡死，正在等待服务端返回结果。"
      }
    ];

    return summaryFocusItems.reduce((current, item) => elapsed >= item.after ? item : current, summaryFocusItems[0]);
  }

  const focusItems = [
    {
      after: 0,
      step: "source",
      status: "服务端正在抓取论文原文...",
      detail: `请求已提交给 ${provider}。服务端会先尝试抓取 ${paperCount} 篇论文的 arXiv HTML 原文，再做周报复评。`
    },
    {
      after: 10,
      step: "source",
      status: "仍在整理原文上下文...",
      detail: "部分论文可能没有 arXiv HTML 版本；全文复评模式下这些论文会被跳过，其余论文继续进入周报复评。"
    },
    {
      after: 18,
      step: "review",
      status: "等待模型完成全文复评...",
      detail: "原文上下文准备后，模型会先重新给候选论文打四维分数，再按周报阈值筛选入选论文。"
    },
    {
      after: 30,
      step: "generate",
      status: "等待模型生成逐篇洞察...",
      detail: "复评完成后，模型正在处理入选论文的内容、方法、结果和 ADN 启发；真实进度仍以接口返回为准。"
    },
    {
      after: 48,
      step: "generate",
      status: "等待模型整理发布格式...",
      detail: "模型可能正在整理报告导读、标题层级和可复制到洞察网站的 Markdown；返回前不会标记完成。"
    },
    {
      after: 75,
      step: "generate",
      status: "模型仍在生成长文...",
      detail: "长报告会受论文数量、趋势判断和逐篇 ADN 启发影响。页面没有卡死，正在等待服务端返回结果。"
    }
  ];

  return focusItems.reduce((current, item) => elapsed >= item.after ? item : current, focusItems[0]);
}

function refreshReadingListGenerationProgress(paperCount, provider, useOriginalText = true) {
  if (renderReadingListLiveStatus(state.readingListLiveStatus, { paperCount, provider })) {
    return;
  }

  const elapsed = secondsSince(state.readingListStartedAt);
  const focus = readingListGenerationFocus(elapsed, paperCount, provider, useOriginalText);
  const title = focus.step === "source"
    ? "抓取论文原文"
    : focus.step === "review"
      ? "周报复评中"
      : "模型生成中";
  setReadingListProgress("loading", title, focus.detail, {
    step: focus.step || "generate",
    meta: `已等待 ${formatElapsedSeconds(elapsed)} · ${paperCount} 篇 · ${provider}`
  });
  elements.readingListStatus.textContent = `${focus.status} 已等待 ${formatElapsedSeconds(elapsed)}。`;
}

function resetTaskModal() {
  resetProgressTimer();
  resetSourceStatusTimer();
  resetSyncStatusTimer();
  setTaskLocked(false);
  setTaskStep("fetch");
  showTaskPanel("");
  elements.taskRefreshCandidates.hidden = true;
  elements.taskForceArxiv.hidden = true;
  elements.taskRetry.hidden = true;
  elements.candidateForceArxiv.hidden = true;
  elements.candidateList.textContent = "";
  elements.progressFill.style.width = "0%";
  elements.progressPercent.textContent = "0%";
  elements.progressTitle.textContent = "等待开始";
  elements.progressCurrent.textContent = "尚未开始分析。";
  elements.progressElapsed.textContent = "总耗时 0 秒，本篇耗时 0 秒。";
  elements.taskDoneSummary.textContent = "最新列表已打开。";
}

function sourceLabel(source) {
  const labels = {
    arxiv: "arXiv",
    "arxiv-rss": "arXiv RSS",
    "arxiv-library": "本地 arXiv 库",
    cache: "本地缓存",
    none: "无可用数据源"
  };

  return labels[source] || source || "候选数据源";
}

function candidateSourceInfo({ source = "", method = "", cacheStatus = "", forceArxiv = false } = {}) {
  if (forceArxiv || method === "api" || source === "arxiv") {
    const cached = cacheStatus === "hit" || cacheStatus === "stale";
    return {
      code: cached ? "arxiv-api-cache" : "arxiv-api",
      label: cached ? "arXiv API 缓存" : "arXiv API",
      detail: "通过 export.arxiv.org/api/query 直接查询"
    };
  }

  if (source === "arxiv-library" || method === "library") {
    return {
      code: "arxiv-library",
      label: "本地 arXiv 库",
      detail: "来自后端 RSS 同步后的本地论文库"
    };
  }

  if (source === "arxiv-rss") {
    return {
      code: "arxiv-rss",
      label: "arXiv RSS",
      detail: "来自 arXiv RSS 同步"
    };
  }

  return {
    code: "unknown",
    label: sourceLabel(source),
    detail: "来源未明确标记"
  };
}

function annotateCandidateSource(papers, info) {
  const fetchedAt = new Date().toISOString();
  return papers.map((paper) => ({
    ...paper,
    candidateSource: info.code,
    candidateSourceLabel: info.label,
    candidateSourceDetail: info.detail,
    candidateFetchedAt: fetchedAt
  }));
}

function selectedDateWindowLabel() {
  return elements.dateWindow.selectedOptions?.[0]?.textContent?.trim() || "当前时间范围";
}

function renderArxivSyncStatus(data = {}) {
  const count = Number(data.count || 0);
  const lastSync = data.lastSyncedAt ? formatDateTime(data.lastSyncedAt) : "尚未同步";
  elements.syncStatus.textContent = count
    ? `${count} 篇论文，最近同步 ${lastSync}`
    : "本地库暂无论文";
  elements.syncDetails.textContent = Array.isArray(data.categories) && data.categories.length
    ? `分类：${data.categories.join(", ")}`
    : "";
}

function syncHistoryStatusLabel(status) {
  const labels = {
    success: "成功",
    skipped: "跳过",
    failed: "失败"
  };

  return labels[status] || "未知";
}

function syncHistoryTriggerLabel(trigger) {
  const labels = {
    manual: "手动同步",
    auto: "自动同步",
    "auto-startup": "启动检查",
    "auto-next-due": "定时同步",
    "auto-retry": "失败重试",
    "candidate-fetch": "获取候选",
    "candidate-refresh": "刷新候选"
  };

  return labels[trigger] || trigger || "未知来源";
}

function renderSyncHistory(records = []) {
  elements.syncHistoryList.textContent = "";
  elements.syncHistoryStatus.textContent = records.length
    ? `最近 ${records.length} 次同步记录`
    : "暂无同步历史；下一次同步后会自动记录。";

  if (!records.length) {
    const empty = document.createElement("p");
    empty.className = "sync-history-empty";
    empty.textContent = "还没有可展示的同步记录。";
    elements.syncHistoryList.append(empty);
    return;
  }

  records.forEach((record) => {
    const item = document.createElement("article");
    item.className = `sync-history-item sync-history-${record.status || "unknown"}`;

    const heading = document.createElement("div");
    heading.className = "sync-history-item-heading";

    const badge = document.createElement("span");
    badge.className = "sync-history-badge";
    badge.textContent = syncHistoryStatusLabel(record.status);

    const title = document.createElement("strong");
    title.textContent = record.finishedAt ? formatDateTime(record.finishedAt) : "时间未知";

    const trigger = document.createElement("span");
    trigger.textContent = `${syncHistoryTriggerLabel(record.trigger)}${record.force ? " · 强制" : ""}`;

    heading.append(badge, title, trigger);

    const stats = document.createElement("div");
    stats.className = "sync-history-stats";
    [
      ["获取", record.fetched],
      ["新增", record.added],
      ["更新", record.updated],
      ["总量", record.total],
      ["耗时", formatDurationMs(record.durationMs)]
    ].forEach(([label, value]) => {
      const stat = document.createElement("span");
      stat.textContent = `${label} ${value}`;
      stats.append(stat);
    });

    const detail = document.createElement("p");
    detail.textContent = record.error?.detail || record.error?.message || record.message || "同步完成。";

    item.append(heading, stats, detail);
    elements.syncHistoryList.append(item);
  });
}

async function loadSyncHistory() {
  elements.syncHistoryStatus.textContent = "正在读取同步历史...";
  elements.syncHistoryList.textContent = "";

  try {
    const response = await fetch("/api/arxiv-sync/history?limit=50");
    const text = await response.text();
    let data = {};

    if (text.trim()) {
      try {
        data = JSON.parse(text);
      } catch {
        const preview = text.replace(/\s+/g, " ").trim().slice(0, 120);
        const message = response.status === 404
          ? "当前服务还没有同步历史接口，请部署最新代码后再试。"
          : `同步历史返回格式异常：${preview || "空响应"}`;
        throw new Error(message);
      }
    }

    if (!response.ok) {
      const message = response.status === 404
        ? "当前服务还没有同步历史接口，请部署最新代码后再试。"
        : data.message || data.detail || `读取同步历史失败（HTTP ${response.status}）。`;
      throw new Error(message);
    }

    renderSyncHistory(Array.isArray(data.records) ? data.records : []);
  } catch (error) {
    elements.syncHistoryStatus.textContent = `读取失败：${error.message}`;
    elements.syncHistoryList.textContent = "";
    const empty = document.createElement("p");
    empty.className = "sync-history-empty";
    empty.textContent = "暂时无法读取同步历史。";
    elements.syncHistoryList.append(empty);
  }
}

async function refreshArxivSyncStatus({ autoSync = false } = {}) {
  try {
    const response = await fetch("/api/arxiv-sync");
    const data = await response.json();
    renderArxivSyncStatus(data);

    if (autoSync && data.stale) {
      await syncArxivLibrary({ force: false, silent: true });
    }
  } catch {
    elements.syncStatus.textContent = "同步状态暂时不可用";
    elements.syncDetails.textContent = "";
  }
}

function showSyncProgressDialog(message = "正在同步...", categories = []) {
  elements.syncProgressMessage.textContent = message;
  elements.syncProgressCategories.textContent = categories.length ? `分类：${categories.join(", ")}` : "";
  elements.syncProgressClose.disabled = true;

  if (typeof elements.syncProgressDialog.showModal === "function") {
    elements.syncProgressDialog.showModal();
  }
}

function hideSyncProgressDialog() {
  elements.syncProgressClose.disabled = false;

  if (elements.syncProgressDialog.open) {
    elements.syncProgressDialog.close();
  }
}

async function syncArxivLibrary({ force = true, silent = false, trigger = "" } = {}) {
  elements.syncArxiv.disabled = true;

  if (!silent) {
    showSyncProgressDialog("正在连接 arXiv RSS...", ["cs.NI", "cs.AI", "cs.LG", "cs.MA", "cs.DC", "cs.IT", "eess.SP", "eess.SY"]);
    elements.syncStatus.textContent = "正在同步 arXiv RSS";
    elements.syncDetails.textContent = "";
  }

  const requestId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;

  if (!silent) {
    startSyncStatusPolling(requestId);
  }

  try {
    const params = new URLSearchParams();

    if (force) {
      params.set("force", "1");
    }

    params.set("trigger", trigger || (silent ? "auto" : "manual"));

    elements.syncProgressMessage.textContent = "正在获取论文列表...";
    const response = await fetch(`/api/arxiv-sync?${params.toString()}`, { method: "POST" });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.detail || data.message || "同步失败。");
    }

    elements.syncProgressMessage.textContent = "正在处理数据...";
    await new Promise((resolve) => setTimeout(resolve, 300));
    renderArxivSyncStatus(data);

    if (!silent) {
      showStatus(`arXiv 同步完成：获取 ${data.fetched || 0} 篇，新增 ${data.added || 0} 篇。`, "warning");
    }

    if (elements.syncHistoryDialog.open) {
      await loadSyncHistory();
    }

    return data;
  } catch (error) {
    elements.syncStatus.textContent = "同步失败";
    elements.syncDetails.textContent = error.message;
    if (!silent) {
      showStatus(`arXiv 同步失败：${error.message}`, "error");
    }
    if (elements.syncHistoryDialog.open) {
      await loadSyncHistory();
    }
    return null;
  } finally {
    resetSyncStatusTimer();
    if (!silent) {
      hideSyncProgressDialog();
    }
    elements.syncArxiv.disabled = state.taskLocked;
  }
}

function paperCategoryLabel(paper) {
  const sourceNames = new Set(["arXiv RSS", "arXiv Library"]);
  const categories = Array.isArray(paper?.categories) ? paper.categories : [];
  const candidate = [paper?.primaryCategory, ...categories]
    .find((value) => value && !sourceNames.has(value));

  return candidate || "Paper";
}

function sourceReturnSummary(value) {
  if (!value) {
    return "";
  }

  const status = [value.status, value.statusText].filter(Boolean).join(" ");
  const parts = [
    `${sourceLabel(value.source)} ${status || "未知状态"}`,
    value.retryAfter ? `Retry-After=${value.retryAfter}` : "",
    value.contentType ? `Content-Type=${value.contentType}` : "",
    value.body ? `Body=${value.body}` : ""
  ].filter(Boolean);

  return parts.join("，");
}

function sourceReturnsSummary(values) {
  return (Array.isArray(values) ? values : [])
    .map(sourceReturnSummary)
    .filter(Boolean)
    .join("；");
}

function decodeHeaderValue(value) {
  if (!value) {
    return "";
  }

  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function startSourceStatusPolling(requestId) {
  resetSourceStatusTimer();
  state.sourceStatusTimer = window.setInterval(async () => {
    try {
      const response = await fetch(`/api/papers/status?requestId=${encodeURIComponent(requestId)}`);

      if (!response.ok) {
        return;
      }

      const data = await response.json();

      if (!data.message || data.state === "idle") {
        return;
      }

      const returnText = sourceReturnsSummary(data.sourceReturns);
      const detail = returnText && !data.message.includes("Body=") ? ` 返回值：${returnText}` : "";
      const type = data.state === "error"
        ? "error"
        : data.state === "done"
          ? "warning"
          : "loading";
      setTaskStatus(`${sourceLabel(data.source)}：${data.message}${detail}`, type);

      if (data.state === "done" || data.state === "error") {
        resetSourceStatusTimer();
      }
    } catch {
      // Status polling is only for display; the main request still owns errors.
    }
  }, 700);
}

function startSyncStatusPolling(requestId) {
  resetSyncStatusTimer();
  state.syncStatusTimer = window.setInterval(async () => {
    try {
      const response = await fetch(`/api/papers/status?requestId=${encodeURIComponent(requestId)}`);

      if (!response.ok) {
        return;
      }

      const data = await response.json();

      if (!data.message || data.state === "idle") {
        return;
      }

      if (data.source === "arxiv-rss") {
        elements.syncProgressMessage.textContent = data.message;
      }

      if (data.state === "done" || data.state === "error") {
        resetSyncStatusTimer();
      }
    } catch {
      // Sync status polling is only for display; the main request still owns errors.
    }
  }, 500);
}

function startReadingListStatusPolling(requestId, { paperCount, provider } = {}) {
  resetReadingListStatusTimer();
  state.readingListLiveStatus = null;
  state.readingListStatusTimer = window.setInterval(async () => {
    try {
      const response = await fetch(`/api/papers/status?requestId=${encodeURIComponent(requestId)}`);

      if (!response.ok) {
        return;
      }

      const data = await response.json();

      if (!data.message || data.state === "idle" || data.source !== "reading-list") {
        return;
      }

      state.readingListLiveStatus = data;
      renderReadingListLiveStatus(data, { paperCount, provider });

      if (data.state === "done" || data.state === "error") {
        resetReadingListStatusTimer();
      }
    } catch {
      // Reading list status polling is only for display; the main request still owns errors.
    }
  }, 850);
}

function setMetrics({ candidates = 0, recommended = 0, hidden = 0, mode = "-" } = {}) {
  elements.candidateCount.textContent = String(candidates);
  elements.recommendedCount.textContent = String(recommended);
  elements.hiddenCount.textContent = String(hidden);
  elements.analysisMode.textContent = modeLabel(mode);
}

function setMetricsForReport(report = state.currentReport) {
  const counts = splitReport(report);
  setMetrics({
    candidates: Number(report?.candidateCount ?? counts.all.length),
    recommended: counts.recommended.length,
    hidden: counts.hidden.length,
    mode: report?.mode || "-"
  });
}

function showHome(message = "") {
  resetProgressTimer();
  state.currentReport = null;
  state.currentPaper = null;
  state.paperReturnView = "report";
  state.paperReturnReport = null;
  setActiveView("home");
  setHeader({
    eyebrow: "Paper Insight",
    title: "推荐列表",
    description: "生成后的列表会保存在这里。",
    showBack: false
  });
  renderBreadcrumb([]);
  renderReportHome();

  if (message) {
    showStatus(message, "warning");
  } else if (!state.runtimeApiKey) {
    showStatus(`请输入 ${providerLabel()} API Key，然后点击左侧“生成推荐列表”。`, "warning");
  } else {
    hideStatus();
  }
}

function showExplore() {
  resetProgressTimer();
  state.currentReport = null;
  state.currentPaper = null;
  setActiveView("explore");
  elements.exploreSearch.value = state.exploreSearch;
  renderBreadcrumb([]);
  renderExplorePapers();
}

function clearWorkingState() {
  resetProgressTimer();
  state.currentReport = null;
  state.currentPaper = null;
  state.currentReadingListReport = null;
  state.candidatePapers = [];
  state.selectedCandidateIds = new Set();
  state.candidateSearch = null;
  state.lastAnalyzePapers = [];
  state.analysisSession = null;
  state.currentPaperView = "recommended";
  state.currentSort = "score";
  elements.candidateList.textContent = "";
  elements.paperList.textContent = "";
  elements.explorePaperList.textContent = "";
  elements.analysisDetail.textContent = "";
  setMetrics();
  updatePaperViewTabs(null);
}

function renderExplorePapers() {
  const all = explorePapers();
  const papers = filteredExplorePapers();
  const reportCount = state.reports.length;

  setHeader({
    eyebrow: "",
    title: "",
    description: reportCount
      ? `汇总 ${reportCount} 个推荐列表，${all.length} 篇去重论文${state.exploreSearch ? `，当前筛选 ${papers.length} 篇` : ""}。`
      : "所有生成过的论文会集中显示在这里。",
    showBack: false,
    compact: true
  });

  exploreSortButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.exploreSort === state.exploreSort);
  });

  elements.explorePaperList.textContent = "";

  if (!state.reports.length) {
    showStatus("还没有推荐列表。先生成一次推荐列表后，这里会汇总展示所有论文。", "warning");
    return;
  }

  if (!papers.length) {
    showStatus("没有匹配的论文。可以换个关键词，或清空搜索框。", "warning");
    return;
  }

  hideStatus();
  papers.forEach((paper) => {
    appendExplorePaperRow(paper, elements.explorePaperList);
  });
}

function renderReportHome() {
  elements.reportHomeList.textContent = "";

  if (!state.reports.length) {
    const empty = document.createElement("div");
    empty.className = "report-empty-panel";
    const title = document.createElement("h3");
    title.textContent = "还没有推荐列表";
    const description = document.createElement("p");
    description.textContent = "设置搜索条件后，点击左侧“生成推荐列表”。";
    empty.append(title, description);
    elements.reportHomeList.append(empty);
    return;
  }

  state.reports.forEach((report) => {
    const counts = splitReport(report);
    const item = document.createElement("button");
    item.className = "report-card";
    item.type = "button";

    const title = document.createElement("strong");
    title.textContent = reportDisplayTitle(report);

    const meta = document.createElement("span");
    const created = report.createdAt ? `${formatDateTime(report.createdAt)} 生成 · ` : "";
    const target = recommendationTargetFor(report);
    const targetText = target ? ` · 最低达标 ${target}` : "";
    meta.textContent = `${created}${counts.recommended.length} 篇推荐 · ${counts.hidden.length} 篇隐藏 · 阈值 ${thresholdFor(report)}${targetText} · ${modeLabel(report.mode)}`;

    item.append(title, meta);
    item.addEventListener("click", () => openReport(report));
    elements.reportHomeList.append(item);
  });
}

function readingListMetadata(report = state.currentReport) {
  const date = new Date(report?.createdAt || new Date());
  const safeDate = Number.isNaN(date.getTime()) ? new Date() : date;
  const year = safeDate.getFullYear();
  const month = safeDate.getMonth() + 1;

  return {
    title: readingListTitle(report),
    date: isoDate(safeDate),
    month: `${year}-${String(month).padStart(2, "0")}`,
    halfOfMonth: halfOfMonth(safeDate)
  };
}

function showWeeklyReportTracePanel(jobId, summary = "等待 Trace") {
  if (!jobId || !elements.readingListSourcePanel) {
    return;
  }
  state.readingListJobId = jobId;
  elements.readingListSourcePanel.hidden = false;
  elements.readingListSourceSummary.textContent = summary;
  elements.readingListSourcePanel.classList.add("collapsed");
  elements.readingListSourceList.hidden = true;
  elements.readingListSourceToggle.textContent = "查看";
  elements.readingListSourceToggle.setAttribute("aria-expanded", "false");
}

function appendWeeklyReportTraceItem(label, detail, kind = "事件", target = elements.weeklyReportTraceList) {
  const row = document.createElement("li");
  row.className = "weekly-report-trace-item";
  const heading = document.createElement("div");
  heading.className = "weekly-report-trace-heading";
  const badge = document.createElement("span");
  badge.className = "source-badge";
  badge.textContent = kind;
  const title = document.createElement("strong");
  title.className = "source-title";
  title.textContent = label;
  heading.append(badge, title);
  const body = document.createElement("pre");
  body.className = "weekly-report-trace-json";
  body.textContent = typeof detail === "string" ? detail : JSON.stringify(detail, null, 2);
  row.append(heading, body);
  target?.append(row);
}

function appendWeeklyReportTraceDetail(label, detail, target) {
  const details = document.createElement("details");
  details.className = "weekly-report-trace-detail";
  const summary = document.createElement("summary");
  summary.textContent = label;
  const body = document.createElement("pre");
  body.className = "weekly-report-trace-json";
  body.textContent = typeof detail === "string" ? detail : JSON.stringify(detail, null, 2);
  details.append(summary, body);
  target?.append(details);
  return details;
}

const weeklyReportTracePhases = Object.freeze([
  { key: "collect", title: "候选与全文门", description: "确认候选范围，抓取原文，并排除无法支撑写作的论文。" },
  { key: "evidence", title: "证据提取", description: "逐篇提取可追溯的事实、摘录和阅读价值信号。" },
  { key: "review", title: "独立复评", description: "核对证据是否足以支持评分和推荐理由。" },
  { key: "calibrate", title: "横向校准", description: "在同批论文之间复核相对评价是否一致。" },
  { key: "select", title: "确定性选稿", description: "只收录达到入选阈值的论文，并按最终分数排序。" },
  { key: "write", title: "策划与写作", description: "生成编辑计划、逐篇正文以及周报首尾内容。" },
  { key: "qa", title: "发布前 QA", description: "检查事实、数字和表达；最多自动修正三次，仍不通过时等待管理员处理。" },
  { key: "save", title: "发布结果", description: "写入发布稿，或保留拒绝原因和完整 Trace。" }
]);

function weeklyReportTracePhaseForArtifact(name) {
  const normalized = String(name || "").toLowerCase();
  if (/(candidate|context)/.test(normalized)) return "collect";
  if (normalized.includes("evidence")) return "evidence";
  if (normalized.includes("review")) return "review";
  if (normalized.includes("calibration")) return "calibrate";
  if (normalized.includes("selection")) return "select";
  if (/(editorial|paper-section|head-tail|report-draft)/.test(normalized)) return "write";
  if (/(publish|final)/.test(normalized)) return "save";
  return "qa";
}

function weeklyReportTraceTime(value) {
  if (!value) return "--:--:--";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "--:--:--" : date.toLocaleTimeString("zh-CN", { hour12: false });
}

function weeklyReportTraceDuration(value) {
  const milliseconds = Number(value);
  if (!Number.isFinite(milliseconds) || milliseconds <= 0) return "";
  return formatDurationMs(milliseconds);
}

function weeklyReportTraceStageLabel(stage) {
  return weeklyReportJobStageView[stage]?.[1] || String(stage || "当前阶段");
}

function weeklyReportTraceEventText(event = {}) {
  const stage = weeklyReportTraceStageLabel(event.stage);
  const duration = weeklyReportTraceDuration(event.durationMs);
  const suffix = [event.decision, event.reason, event.message, event.error?.message]
    .find((value) => typeof value === "string" && value.trim());
  const issueCount = Array.isArray(event.issues) ? event.issues.length : 0;
  let text;

  switch (event.type) {
    case "job_started": text = "后台任务已创建"; break;
    case "job_cancel_requested": text = "已请求取消任务，等待当前操作结束"; break;
    case "stage_updated": text = `进度更新：${stage}`; break;
    case "stage_started": text = `开始：${stage}`; break;
    case "stage_completed": text = `完成：${stage}${duration ? `（耗时 ${duration}）` : ""}`; break;
    case "stage_failed": text = `失败：${stage}`; break;
    case "stage_cancelled": text = `已取消：${stage}`; break;
    case "model_call_completed": text = `${stage}的模型调用完成${event.attemptType ? `（${event.attemptType}）` : ""}${duration ? `，耗时 ${duration}` : ""}`; break;
    case "model_call_failed": text = `${stage}的模型调用失败`; break;
    case "evidence_processing_started": text = `开始提取论文 ${event.paperId || "-"} 的证据，正在等待模型响应`; break;
    case "review_processing_started": text = `开始复评论文 ${event.paperId || "-"}，正在等待模型响应`; break;
    case "paper_section_processing_started": text = `开始撰写论文 ${event.paperId || "-"} 的正文，正在等待模型响应`; break;
    case "paper_section_json_normalized": text = `论文 ${event.paperId || "-"}：已补全响应末尾 ${event.count || 1} 个 JSON 闭合符，${event.validationPassed ? "稿件校验通过" : "继续处理稿件校验问题"}`; break;
    case "model_call_started": text = `${event.paperId ? `论文 ${event.paperId}：` : ""}已发起模型调用，正在等待响应（${event.attemptType || "当前尝试"}）`; break;
    case "repair_requested": text = `发现 ${issueCount || "若干"} 项问题，发起一次定向修正`; break;
    case "manual_review_requested": text = event.kind === "execution_failure"
      ? "自动处理未完成，等待管理员决定是否重新执行任务"
      : `自动修正 ${event.repairAttempts || 0} 次后仍有问题，等待管理员决策`; break;
    case "manual_review_decided": text = `管理员已选择：${weeklyReportManualReviewActionLabel(event.action)}`; break;
    case "job_completed": text = `任务结束：${event.outcome === "publish" ? "已发布" : "未发布"}`; break;
    case "job_interrupted": text = "任务已中断"; break;
    default: text = `${stage}：${event.type || "已记录"}`;
  }

  return suffix ? `${text}；${suffix}` : text;
}

function weeklyReportTracePhaseStatus(events, artifacts = []) {
  const labels = {
    pending: "等待执行",
    waiting_admin: "等待决策",
    attention: "需关注",
    running: "进行中",
    completed: "已完成"
  };
  return labels[weeklyReportPhaseStatus(events, artifacts)] || "等待执行";
}

function appendWeeklyReportTraceSectionTitle(label, target) {
  const title = document.createElement("h4");
  title.className = "weekly-report-trace-section-title";
  title.textContent = label;
  target.append(title);
}

function appendWeeklyReportTraceArtifact(name, artifact, target) {
  const item = document.createElement("li");
  item.className = "weekly-report-trace-artifact";
  const heading = document.createElement("div");
  heading.className = "weekly-report-trace-artifact-heading";
  const title = document.createElement("strong");
  title.textContent = name;
  const size = document.createElement("span");
  const sizeBytes = Number(artifact?.sizeBytes || 0);
  size.textContent = sizeBytes ? `${Math.max(1, Math.round(sizeBytes / 1024))} KB` : "已保存";
  heading.append(title, size);
  item.append(heading);

  const summary = weeklyReportArtifactSummary(name, artifact);
  if (summary) {
    const summaryTitle = document.createElement("p");
    summaryTitle.className = "weekly-report-trace-artifact-summary-title";
    summaryTitle.textContent = summary.title;
    const metrics = document.createElement("ul");
    metrics.className = "weekly-report-trace-artifact-metrics";
    summary.metrics.forEach((metric) => {
      const row = document.createElement("li");
      row.dataset.outcome = metric.key;
      row.textContent = `${metric.label} ${metric.count} 篇`;
      metrics.append(row);
    });
    item.append(summaryTitle, metrics);
  }

  if (name === "selection-artifacts") {
    const rows = weeklyReportSelectionRows(artifact);
    if (rows.length) {
      const selectionList = document.createElement("ul");
      selectionList.className = "weekly-report-trace-selection-list";
      rows.forEach((entry) => {
        const row = document.createElement("li");
        row.className = entry.selected ? "selected" : "not-selected";
        const paper = document.createElement("strong");
        paper.textContent = entry.title || entry.paperId;
        const reason = document.createElement("span");
        reason.textContent = `${entry.score} 分 · ${entry.admissionLabel}`;
        row.append(paper, reason);
        selectionList.append(row);
      });
      item.append(selectionList);
    }
  }

  appendWeeklyReportTraceDetail("查看产物结构化详情", artifact?.preview || artifact, item);
  target.append(item);
}

function appendWeeklyReportTracePhase(phase, events, artifacts, index) {
  const row = document.createElement("li");
  const details = document.createElement("details");
  details.className = "weekly-report-trace-phase";
  details.open = events.length > 0 && weeklyReportTracePhaseStatus(events, artifacts) === "进行中";
  const summary = document.createElement("summary");
  const number = document.createElement("span");
  number.className = "weekly-report-trace-phase-number";
  number.textContent = String(index + 1);
  const status = document.createElement("span");
  status.className = "source-badge";
  status.textContent = weeklyReportTracePhaseStatus(events, artifacts);
  const title = document.createElement("strong");
  title.textContent = phase.title;
  const meta = document.createElement("span");
  meta.className = "weekly-report-trace-phase-meta";
  meta.textContent = `${events.length} 条记录 · ${artifacts.length} 份产物`;
  summary.append(number, status, title, meta);

  const body = document.createElement("div");
  body.className = "weekly-report-trace-phase-body";
  const description = document.createElement("p");
  description.className = "weekly-report-trace-phase-description";
  description.textContent = `本步骤做什么：${phase.description}`;
  body.append(description);
  if (!events.length && !artifacts.length) {
    const empty = document.createElement("p");
    empty.className = "weekly-report-trace-empty";
    empty.textContent = "当前任务尚未执行到这一步。";
    body.append(empty);
  } else {
    if (events.length) {
      appendWeeklyReportTraceSectionTitle("执行过程", body);
      const eventList = document.createElement("ol");
      eventList.className = "weekly-report-trace-event-list";
      events.forEach((event) => {
        const item = document.createElement("li");
        item.className = "weekly-report-trace-event";
        const time = document.createElement("time");
        time.textContent = weeklyReportTraceTime(event.timestamp);
        const text = document.createElement("div");
        text.className = "weekly-report-trace-event-main";
        text.textContent = weeklyReportTraceEventText(event);
        appendWeeklyReportTraceDetail("查看本条记录详情", event, text);
        item.append(time, text);
        eventList.append(item);
      });
      body.append(eventList);
    }
    if (artifacts.length) {
      appendWeeklyReportTraceSectionTitle("阶段产物", body);
      const artifactList = document.createElement("ul");
      artifactList.className = "weekly-report-trace-artifact-list";
      artifacts.forEach(([name, artifact]) => {
        appendWeeklyReportTraceArtifact(name, artifact, artifactList);
      });
      body.append(artifactList);
    }
  }
  details.append(summary, body);
  row.append(details);
  elements.weeklyReportTraceList?.append(row);
}

const weeklyReportManualReviewActionLabels = Object.freeze({
  retry_job: "重新执行任务",
  continue_repair: "继续修正一次",
  exit_task: "退出任务",
  skip_paper: "从本期周报移除这篇论文",
  ignore_warning: "忽略告警并继续",
  confirm_evidence: "确认证据充分，继续任务"
});

function weeklyReportManualReviewActionLabel(action) {
  return weeklyReportManualReviewActionLabels[action] || String(action || "未知操作");
}

function weeklyReportManualReviewIssueText(issue) {
  if (typeof issue === "string") return issue;
  if (!issue || typeof issue !== "object") return "未提供问题详情";
  const code = String(issue.code || issue.type || "问题");
  const detail = [issue.reason, issue.message, issue.detail, issue.claim]
    .find((value) => typeof value === "string" && value.trim());
  return detail ? `${code}：${detail}` : code;
}

function renderWeeklyReportManualEvidenceReviews(evidenceReviews = []) {
  const container = elements.weeklyReportManualEvidenceReview;
  if (!container) return;
  container.textContent = "";
  const reviews = Array.isArray(evidenceReviews) ? evidenceReviews : [];
  reviews.forEach((review, reviewIndex) => {
    const article = document.createElement("article");
    article.className = "weekly-report-manual-evidence-item";
    const heading = document.createElement("h4");
    heading.textContent = `${review.fieldLabel || "逐篇稿件"} · 证据问题 ${reviewIndex + 1}`;
    const comparison = document.createElement("div");
    comparison.className = "weekly-report-manual-evidence-comparison";

    const draft = document.createElement("section");
    const draftLabel = document.createElement("strong");
    const isEvidenceExtraction = review.reviewContext === "evidence_extraction";
    draftLabel.textContent = isEvidenceExtraction ? "系统提取的证据内容" : "周报待核对内容";
    const draftText = document.createElement("p");
    draftText.textContent = review.draftExcerpt || "未保存待核对的稿件片段。";
    draft.append(draftLabel, draftText);

    const evidence = document.createElement("section");
    const evidenceLabel = document.createElement("strong");
    evidenceLabel.textContent = isEvidenceExtraction ? "对应原文局部证据" : "原文局部证据";
    const sources = Array.isArray(review.evidenceSources) ? review.evidenceSources : [];
    const sourceList = document.createElement("div");
    sourceList.className = "weekly-report-manual-evidence-sources";
    (sources.length ? sources : [{ excerpt: "没有找到可展示的原文局部证据。" }]).forEach((source, sourceIndex) => {
      const details = document.createElement("details");
      details.open = sourceIndex === 0;
      const summary = document.createElement("summary");
      summary.textContent = [source.section || "原文章节未标注", source.anchor, source.ref]
        .filter(Boolean).join(" · ");
      const excerpt = document.createElement("p");
      excerpt.textContent = source.excerpt || "没有保存该证据摘录。";
      details.append(summary, excerpt);
      sourceList.append(details);
    });
    evidence.append(evidenceLabel, sourceList);
    comparison.append(draft, evidence);
    article.append(heading, comparison);
    container.append(article);
  });
  container.hidden = reviews.length === 0;
}

function renderWeeklyReportManualReview(job) {
  const panel = elements.weeklyReportManualReview;
  if (!panel) return false;
  const waitingReview = job?.state === "running" && job?.manualReview && typeof job.manualReview === "object"
    ? job.manualReview
    : null;
  if (waitingReview) state.manualReviewInFlight = null;
  const pendingRepair = state.manualReviewInFlight;
  const pendingMatchesJob = Boolean(
    !waitingReview
    && job?.state === "running"
    && pendingRepair?.jobId === job?.jobId
  );
  if (pendingRepair && !waitingReview && !pendingMatchesJob) state.manualReviewInFlight = null;
  const inFlight = pendingMatchesJob
    ? weeklyReportManualReviewInFlightView(pendingRepair)
    : null;
  const review = waitingReview || inFlight?.review || null;
  if (!review) {
    panel.hidden = true;
    state.manualReviewPresentedKey = "";
    state.manualReviewRenderedKey = "";
    return false;
  }

  const presentationKey = inFlight?.presentationKey || weeklyReportManualReviewPresentationKey(job);
  const shouldPresent = state.manualReviewPresentedKey !== presentationKey;
  state.manualReviewPresentedKey = presentationKey;
  panel.hidden = false;
  const knownItemIds = new Set((Array.isArray(review.items) ? review.items : [review])
    .map((item) => String(item?.itemId || "").trim()).filter(Boolean));
  if (!knownItemIds.has(state.manualReviewSelectedItemId)) {
    state.manualReviewSelectedItemId = String(review.activeItemId || "").trim();
  }
  const view = weeklyReportManualReviewView(review, state.manualReviewSelectedItemId);
  state.manualReviewSelectedItemId = String(view.activeItem?.itemId || "");
  const reason = view.requiresReason
    ? String(elements.weeklyReportManualReviewReason?.value || "").trim()
    : "";
  const renderKey = weeklyReportManualReviewRenderKey({
    presentationKey,
    selectedItemId: state.manualReviewSelectedItemId,
    reason
  });
  if (state.manualReviewRenderedKey === renderKey) return shouldPresent;
  state.manualReviewRenderedKey = renderKey;
  if (elements.weeklyReportManualReviewEyebrow) {
    elements.weeklyReportManualReviewEyebrow.textContent = inFlight?.eyebrow || "等待管理员决策";
  }
  elements.weeklyReportManualReviewTitle.textContent = inFlight?.title || view.title;
  elements.weeklyReportManualReviewSummary.textContent = inFlight?.summary || view.summary;
  elements.weeklyReportManualReviewMeta.textContent = [
    view.activeItem?.paperId ? `论文：${view.activeItem.paperId}` : "范围：整份周报",
    inFlight ? "正在处理刚才提交的决定" : `待处理 ${view.items.length} 项`,
    inFlight
      ? `开始于 ${new Date(pendingRepair.startedAt).toLocaleTimeString("zh-CN", { hour12: false })}`
      : Number(view.activeItem?.repairAttempts) > 0 ? `已自动修正 ${Number(view.activeItem.repairAttempts)} 次` : "等待管理员处理"
  ].join(" · ");
  if (elements.weeklyReportManualReviewQueue) {
    elements.weeklyReportManualReviewQueue.textContent = "";
    view.items.forEach((queueItem) => {
      const button = document.createElement("button");
      button.type = "button";
      button.className = "weekly-report-manual-review-queue-item";
      button.dataset.manualReviewItem = queueItem.itemId;
      button.setAttribute("aria-pressed", String(queueItem.itemId === view.activeItem.itemId));
      const title = document.createElement("strong");
      title.textContent = queueItem.paperId ? `论文 ${queueItem.paperId}` : "本次任务";
      const type = document.createElement("span");
      type.textContent = queueItem.typeLabel;
      const summary = document.createElement("small");
      summary.textContent = queueItem.summary;
      button.append(title, type, summary);
      elements.weeklyReportManualReviewQueue.append(button);
    });
  }
  elements.weeklyReportManualReviewDetails.textContent = "";
  view.details.forEach(({ label, value }) => {
    const item = document.createElement("li");
    const name = document.createElement("strong");
    name.textContent = `${label}：`;
    item.append(name, document.createTextNode(value));
    elements.weeklyReportManualReviewDetails.append(item);
  });
  elements.weeklyReportManualReviewDetails.hidden = view.details.length === 0;
  renderWeeklyReportManualEvidenceReviews(view.evidenceReviews);
  elements.weeklyReportManualReviewIssues.textContent = "";
  const issues = Array.isArray(view.activeItem?.issues) ? view.activeItem.issues : [];
  const issuesAreExplained = view.details.length > 0;
  if (view.activeItem?.sourceStage !== "editorial_plan" && !issuesAreExplained) {
    (issues.length ? issues : ["没有提供结构化问题详情，请在下方 Trace 中查看阶段记录。"]).forEach((issue) => {
      const item = document.createElement("li");
      item.textContent = weeklyReportManualReviewIssueText(issue);
      elements.weeklyReportManualReviewIssues.append(item);
    });
  }
  elements.weeklyReportManualReviewIssues.hidden = view.activeItem?.sourceStage === "editorial_plan" || issuesAreExplained;
  if (elements.weeklyReportManualReviewGateList) {
    elements.weeklyReportManualReviewGateList.textContent = "";
    [...view.scoreRows, ...view.gateRows.map((row) => ({ label: row.label, value: row.status }))].forEach(({ label, value }) => {
      const item = document.createElement("li");
      const name = document.createElement("strong");
      name.textContent = `${label}：`;
      item.append(name, document.createTextNode(value));
      elements.weeklyReportManualReviewGateList.append(item);
    });
  }
  if (elements.weeklyReportManualReviewReasonField) {
    elements.weeklyReportManualReviewReasonField.hidden = !view.requiresReason;
    if (!view.requiresReason && elements.weeklyReportManualReviewReason) {
      elements.weeklyReportManualReviewReason.value = "";
    }
  }
  const actions = new Map(view.actions.map((action) => [action.action, action]));
  panel.querySelectorAll("[data-manual-review-action]").forEach((button) => {
    const action = button.dataset.manualReviewAction;
    const actionView = actions.get(action);
    button.hidden = !actionView;
    button.disabled = !actionView || (action === "include_below_threshold" && reason.length < 8);
    button.textContent = actionView?.label || "";
    button.title = actionView?.effect || "";
  });
  return shouldPresent;
}

async function loadWeeklyReportTrace(jobId = state.readingListJobId) {
  if (!jobId || !elements.weeklyReportTraceList) {
    return;
  }

  elements.readingListSourceSummary.textContent = "正在读取 Trace…";
  elements.weeklyReportTraceSummary.textContent = "正在读取 Trace 摘要…";

  try {
    const trace = await readWeeklyReportJobResponse(`/api/reading-list/jobs/${encodeURIComponent(jobId)}/trace?view=summary`);
    state.readingListTrace = trace;
    elements.weeklyReportTraceList.textContent = "";
    if (elements.weeklyReportTraceRawList) elements.weeklyReportTraceRawList.textContent = "";
    const timeline = Array.isArray(trace?.timeline) ? trace.timeline : [];
    const artifacts = trace?.artifacts && typeof trace.artifacts === "object" ? trace.artifacts : {};

    weeklyReportTracePhases.forEach((phase, index) => {
      const phaseEvents = timeline.filter((event) => {
        if (event.type === "job_completed" || event.type === "job_interrupted") return phase.key === "save";
        return (weeklyReportJobStageView[event.stage]?.[0] || "") === phase.key;
      });
      const phaseArtifacts = Object.entries(artifacts).filter(([name]) => weeklyReportTracePhaseForArtifact(name) === phase.key);
      appendWeeklyReportTracePhase(phase, phaseEvents, phaseArtifacts, index);
    });

    timeline.forEach((event) => {
      const time = event.timestamp ? new Date(event.timestamp).toLocaleTimeString("zh-CN", { hour12: false }) : "";
      const title = [time, event.stage, event.type].filter(Boolean).join(" · ");
      const { timestamp: _timestamp, ...detail } = event;
      appendWeeklyReportTraceItem(title, detail, event.outcome || "事件", elements.weeklyReportTraceRawList);
    });
    Object.entries(artifacts).forEach(([name, artifact]) => {
      appendWeeklyReportTraceItem(`阶段产物 · ${name}`, artifact, "产物", elements.weeklyReportTraceRawList);
    });
    elements.readingListSourceSummary.textContent = `${timeline.length} 个事件 · ${Object.keys(artifacts).length} 份阶段产物`;
    elements.weeklyReportTraceSummary.textContent = `Trace ID：${trace?.meta?.traceId || "-"} · ${timeline.length} 个事件 · ${Object.keys(artifacts).length} 份阶段产物`;

    if (!timeline.length && !Object.keys(artifacts).length) {
      elements.weeklyReportTraceSummary.textContent = `Trace ID：${trace?.meta?.traceId || "-"} · 任务刚刚开始，尚无阶段记录`;
    }
  } catch (error) {
    elements.readingListSourceSummary.textContent = "Trace 读取失败";
    elements.weeklyReportTraceSummary.textContent = "Trace 读取失败";
    elements.weeklyReportTraceList.textContent = "";
    if (elements.weeklyReportTraceRawList) elements.weeklyReportTraceRawList.textContent = "";
    const detail = error.message === "Failed to fetch"
      ? "连接在读取阶段记录时中断。任务状态不受影响，可点击“查看 Trace”重试。"
      : error.message;
    appendWeeklyReportTraceItem("无法读取 Trace", detail, "错误", elements.weeklyReportTraceRawList);
    const message = document.createElement("li");
    message.className = "weekly-report-trace-empty";
    message.textContent = `无法读取 Trace：${detail}`;
    elements.weeklyReportTraceList.append(message);
  }
}

function roundedScoreStep(value, fallback = 70) {
  const numeric = Number.isFinite(Number(value)) ? Number(value) : fallback;
  return Math.max(0, Math.min(95, Math.round(numeric / 5) * 5));
}

function defaultReadingListCandidateFloor(report = state.currentReport) {
  const saved = report?.readingList?.candidateFloor;

  if (Number.isFinite(Number(saved))) {
    return roundedScoreStep(saved, 60);
  }

  return roundedScoreStep(Math.max(0, thresholdFor(report) - 10), 60);
}

function defaultReadingListReviewThreshold(report = state.currentReport) {
  const saved = report?.readingList?.reviewScoreThreshold;

  if (Number.isFinite(Number(saved))) {
    return roundedScoreStep(saved, thresholdFor(report));
  }

  return roundedScoreStep(thresholdFor(report), 70);
}

function defaultReadingListMinSelected(report = state.currentReport) {
  const saved = report?.readingList?.minSelectedCount;

  if (Number.isFinite(Number(saved))) {
    return Math.max(1, Math.min(20, Math.round(Number(saved))));
  }

  return 6;
}

function defaultReadingListMaxSelected() {
  return 10;
}

function readingListCandidateFloor() {
  return roundedScoreStep(elements.readingListCandidateFloor?.value, 60);
}

function readingListReviewThreshold() {
  return Math.max(40, roundedScoreStep(elements.readingListReviewThreshold?.value, 70));
}

function readingListMinSelectedCount() {
  return Math.max(1, Math.min(20, Math.round(Number(elements.readingListMinSelected?.value) || 6)));
}

function readingListMaxSelectedCount() {
  return Math.max(3, Math.min(20, Math.round(Number(elements.readingListMaxSelected?.value) || 10)));
}

function readingListCandidatePapers(report = state.currentReport) {
  const floor = readingListCandidateFloor();

  return weeklyReportPapers(report)
    .filter((paper) => isRecommendedPaper(paper, report))
    .filter((paper) => paperScore(paper) >= floor)
    .sort((a, b) => (
      paperScore(b) - paperScore(a)
      || new Date(b.published || b.updated) - new Date(a.published || a.updated)
    ));
}

function setReadingListReviewControls(report = state.currentReport) {
  const floor = defaultReadingListCandidateFloor(report);
  const threshold = defaultReadingListReviewThreshold(report);
  const minSelected = defaultReadingListMinSelected(report);
  const maxSelected = defaultReadingListMaxSelected(report);

  if (elements.readingListCandidateFloor) {
    elements.readingListCandidateFloor.value = String(floor);
  }

  if (elements.readingListReviewThreshold) {
    elements.readingListReviewThreshold.value = String(threshold);
  }

  if (elements.readingListMinSelected) {
    elements.readingListMinSelected.value = String(minSelected);
  }

  if (elements.readingListMaxSelected) {
    elements.readingListMaxSelected.value = String(maxSelected);
  }

  updateReadingListReviewPreview(report);
}

function updateReadingListReviewPreview(report = state.currentReadingListReport || state.currentReport) {
  const floor = readingListCandidateFloor();
  const threshold = readingListReviewThreshold();
  const maxSelected = readingListMaxSelectedCount();
  const minSelected = Math.min(readingListMinSelectedCount(), maxSelected);
  const total = reportPapers(report).length;
  const candidateCount = readingListCandidatePapers(report).length;
  const visibleRecommendedCount = weeklyReportPapers(report).filter((paper) => isRecommendedPaper(paper, report)).length;

  if (elements.readingListCandidateFloorValue) {
    elements.readingListCandidateFloorValue.textContent = String(floor);
  }

  if (elements.readingListReviewThresholdValue) {
    elements.readingListReviewThresholdValue.textContent = String(threshold);
  }

  if (elements.readingListMinSelected) {
    elements.readingListMinSelected.value = String(Math.min(minSelected, 20));
  }

  if (elements.readingListReviewPreview) {
    const effectiveMin = visibleRecommendedCount ? Math.min(minSelected, visibleRecommendedCount) : 0;
    const scopeText = `当前推荐列表共 ${total} 篇，双周报会使用其中所有未隐藏的推荐论文，不按发表时间排除`;
    elements.readingListReviewPreview.textContent = `${scopeText}；按候选下限 ${floor} 分取 ${candidateCount} 篇进入主池，其余可见推荐作为增补池。若达到 ${threshold} 分的论文不足 ${minSelected} 篇，将继续评审增补候选；候选耗尽后按实际达标数量发布，最终不超过 ${maxSelected} 篇。`;
  }
}

function readingListUseOriginalText() {
  if (elements.readingListDialog?.open && elements.readingListUseOriginalText) {
    return elements.readingListUseOriginalText.checked;
  }

  if (elements.readingListInlineUseOriginalText) {
    return elements.readingListInlineUseOriginalText.checked;
  }

  return elements.readingListUseOriginalText ? elements.readingListUseOriginalText.checked : true;
}

function setReadingListUseOriginalText(useOriginalText = true) {
  if (elements.readingListUseOriginalText) {
    elements.readingListUseOriginalText.checked = useOriginalText !== false;
  }

  if (elements.readingListInlineUseOriginalText) {
    elements.readingListInlineUseOriginalText.checked = useOriginalText !== false;
  }

  setReadingListSourceStepLabel(useOriginalText !== false);
}

function readingListGeneratedStatus(readingList, paperCount) {
  const count = readingList?.paperCount || paperCount;

  if (!readingList) {
    return `准备从当前列表选择论文子集，全文复评后生成 Markdown。`;
  }

  const reviewedText = readingList.reviewedPaperCount
    ? `，复评 ${readingList.reviewedPaperCount} 篇、入选 ${count} 篇${readingList.fallbackSelectedCount ? `；旧版本曾低分补入 ${readingList.fallbackSelectedCount} 篇` : ""}`
    : `，入选 ${count} 篇`;
  const semanticText = readingList.semanticReview?.status === "completed"
    ? readingList.semanticReview.requiresManualReview
      ? "，LLM 语义评审建议人工复核"
      : "，LLM 语义评审通过"
    : readingList.semanticReview?.status === "unavailable"
      ? "，LLM 语义评审不可用，需人工复核"
      : "";

  if (!readingList?.useOriginalText) {
    return `已生成发布版 Markdown${reviewedText}${semanticText}，未启用论文原文抓取。`;
  }

  const originalTextCount = readingList?.originalTextCount || 0;
  const skippedOriginalTextCount = readingList?.originalTextUnavailableCount || 0;
  if (originalTextCount) {
    return `已生成发布版 Markdown${reviewedText}${semanticText}，其中 ${originalTextCount} 篇使用了 arXiv HTML 原文${skippedOriginalTextCount ? `，${skippedOriginalTextCount} 篇因原文不可用被跳过` : ""}。`;
  }

  return `已生成发布版 Markdown${reviewedText}${semanticText}，本次未获取到可用 arXiv HTML 原文。`;
}

function setReadingListBusy(busy) {
  const hasMarkdown = Boolean(elements.readingListOutput.value.trim());
  elements.generateReadingList.disabled = busy;
  elements.readingListRegenerate.disabled = busy;
  elements.readingListDownload.disabled = busy || !hasMarkdown;
  elements.readingListCopy.disabled = busy || !hasMarkdown;
  if (elements.readingListUseOriginalText) {
    elements.readingListUseOriginalText.disabled = true;
  }
  if (elements.readingListInlineUseOriginalText) {
    elements.readingListInlineUseOriginalText.disabled = true;
  }
  if (elements.readingListCandidateFloor) {
    elements.readingListCandidateFloor.disabled = busy;
  }
  if (elements.readingListReviewThreshold) {
    elements.readingListReviewThreshold.disabled = busy;
  }
  if (elements.readingListMinSelected) {
    elements.readingListMinSelected.disabled = busy;
  }
  if (elements.readingListMaxSelected) {
    elements.readingListMaxSelected.disabled = busy;
  }
  elements.readingListClose.disabled = false;
}

function adjustReadingListOutputHeight() {
  if (!elements.readingListOutput) {
    return;
  }

  elements.readingListOutput.style.height = "";

  if (!elements.readingListDialog.classList.contains("ready") || !elements.readingListOutput.value.trim()) {
    return;
  }

  const contentHeight = elements.readingListOutput.scrollHeight + 4;
  const nextHeight = Math.max(160, contentHeight);
  elements.readingListOutput.style.height = `${Math.round(nextHeight)}px`;
}

function openReadingListDialog(report = state.currentReport) {
  if (!report) {
    return;
  }

  const meta = readingListMetadata(report);
  const useOriginalText = report.readingList?.useOriginalText ?? true;
  state.currentReadingListReport = report;
  clearReadingListSourceStatus();
  state.readingListJobId = report.readingList?.jobId || "";
  if (state.readingListJobId) {
    showWeeklyReportTracePanel(state.readingListJobId, "点击展开查看完整流程");
  }
  setReadingListUseOriginalText(useOriginalText);
  setReadingListReviewControls(report);
  elements.readingListTitle.textContent = report.readingList?.title || meta.title;
  elements.readingListOutput.value = report.readingList?.markdown || "";
  const candidateCount = readingListCandidatePapers(report).length;
  const paperCount = report.readingList?.paperCount || candidateCount;
  const generatedStatus = readingListGeneratedStatus(report.readingList, paperCount);
  elements.readingListStatus.textContent = report.readingList?.generatedAt
    ? generatedStatus
    : "先确认双周报候选范围和入选阈值，再开始全文复评与生成。";
  elements.readingListRegenerate.textContent = report.readingList?.markdown
    ? "重新生成"
    : "开始生成双周报";
  setReadingListProgress(
    report.readingList?.markdown ? "ready" : "idle",
    report.readingList?.markdown ? "已生成" : "等待生成",
    report.readingList?.markdown
      ? "可以复制 Markdown，或点击“重新生成”刷新内容。"
      : "确认候选和阈值后，点击“开始生成双周报”。",
    {
      step: report.readingList?.markdown ? "save" : "",
      meta: report.readingList?.markdown
        ? `${report.readingList.paperCount || paperCount} 篇 · 已保存`
        : "未开始",
      reveal: true
    }
  );
  setReadingListBusy(false);

  if (typeof elements.readingListDialog.showModal === "function" && !elements.readingListDialog.open) {
    elements.readingListDialog.showModal();
  }

  startWeeklyReportAdviceMonitoring(report.readingList?.jobId || "");

  window.requestAnimationFrame(adjustReadingListOutputHeight);
}

const weeklyReportJobStageView = Object.freeze({
  create_job: ["collect", "创建后台任务"],
  prepare_candidate_pool: ["collect", "整理主候选池与增补池"],
  prepare_context: ["collect", "抓取原文并执行全文质量门"],
  extract_evidence: ["evidence", "Evidence Agent：逐篇提取可追溯证据"],
  review: ["review", "Review Agent：逐篇独立复评"],
  calibrate: ["calibrate", "Calibration Agent：横向校准"],
  select: ["select", "服务端规则：确定性选稿"],
  editorial_plan: ["write", "Editorial Agent：制定编辑计划"],
  write_paper_sections: ["write", "Paper Section Writer：逐篇撰写"],
  write_head_tail: ["write", "Editorial Agent：生成周报首尾"],
  assemble: ["qa", "服务端规则：拼装发布稿"],
  deterministic_qa: ["qa", "服务端规则：确定性质量检查"],
  paper_semantic_qa: ["qa", "Paper QA Agent：逐篇语义检查"],
  report_semantic_qa: ["qa", "Report QA Agent：整稿语义检查"],
  repair_once: ["qa", "一次定向修正并重新检查"]
});

function jobFailureView(error) {
  if (["EBUSY", "EPERM", "EACCES", "EEXIST"].includes(error?.code)) {
    return {title: "本地文件操作失败", label: "中断",
      message: "本地任务文件被占用或无法写入，任务已中断。请检查文件占用和写入权限后重新生成。这不是论文质量问题。"};
  }
  return {title: "质量门拒绝发布", label: "拒绝", message: error?.detail || error?.message};
}

function weeklyReportJobElapsed(job) {
  const startedAt = new Date(job?.createdAt || "").getTime();
  return Number.isFinite(startedAt) ? Math.max(0, Math.round((Date.now() - startedAt) / 1000)) : 0;
}

function renderWeeklyReportJobHealth(job, { connectionInterrupted = false } = {}) {
  if (!elements.weeklyReportJobHealth) return null;
  const health = weeklyReportHealthState(job, { connectionInterrupted });
  const [, stageLabel] = weeklyReportJobStageView[job?.agentStage] || ["collect", job?.agentStage || "处理中"];
  const lastPaper = String(job?.progress?.paperId || "").trim();
  const eventType = String(job?.progress?.lastEventType || "").trim();
  elements.weeklyReportJobHealth.dataset.state = health.key;
  elements.weeklyReportJobHealthTitle.textContent = health.label;
  elements.weeklyReportJobHealthDetail.textContent = health.detail;
  elements.weeklyReportJobHealthMeta.textContent = [
    `当前阶段：${stageLabel}`,
    lastPaper ? `最近处理论文：${lastPaper}` : "",
    eventType ? `最近记录：${eventType}` : "",
    job?.progress?.lastEventAt ? `最近事件时间：${new Date(job.progress.lastEventAt).toLocaleString("zh-CN", { hour12: false })}` : "",
    `阶段耗时：${weeklyReportTraceDuration(health.stageElapsedMs)}`,
    `距最近进展：${weeklyReportTraceDuration(health.lastEventAgeMs)}`,
    `总耗时：${weeklyReportTraceDuration(health.totalElapsedMs)}`
  ].filter(Boolean).join(" · ");
  if (elements.weeklyReportTraceReconnect) {
    elements.weeklyReportTraceReconnect.hidden = ["publish", "reject"].includes(health.key);
    elements.weeklyReportTraceReconnect.textContent = connectionInterrupted ? "重新连接" : "刷新状态";
  }
  return health;
}

function renderWeeklyReportJobProgress(job, { connectionInterrupted = false } = {}) {
  state.readingListLatestJob = job;
  const counts = job?.counts || {};
  const [step, label] = weeklyReportJobStageView[job?.agentStage] || ["collect", job?.agentStage || "处理中"];
  const processed = counts.reviewed || counts.fullTextEligible || 0;
  const total = (counts.primary || 0) + (counts.reserve || 0);
  const selectedText = counts.selected ? `，已选 ${counts.selected} 篇` : "";
  const excludedText = counts.excluded ? `，排除 ${counts.excluded} 篇` : "";
  const rawWarning = Array.isArray(job?.warnings) && job.warnings.length ? job.warnings[0] : "";
  const warningText = weeklyReportWarningSummary(rawWarning);
  const warning = warningText ? `；提醒：${warningText}` : "";
  showWeeklyReportTracePanel(job?.jobId, warningText ? `管理员提醒：${warningText}` : `${label} · 点击查看 Trace`);
  if (elements.weeklyReportTraceCancel) {
    elements.weeklyReportTraceCancel.hidden = job?.state !== "running";
  }
  const shouldOpenManualReview = renderWeeklyReportManualReview(job);
  if (shouldOpenManualReview && typeof elements.weeklyReportTraceDialog?.showModal === "function") {
    if (!elements.weeklyReportTraceDialog.open) elements.weeklyReportTraceDialog.showModal();
    void loadWeeklyReportTrace(job.jobId);
  }
  const waitingForAdmin = Boolean(job?.manualReview);
  const progressRevealKey = waitingForAdmin
    ? `waiting:${weeklyReportManualReviewPresentationKey(job)}`
    : connectionInterrupted
      ? `connection:${String(job?.jobId || "")}`
      : "";
  const progressReveal = weeklyReportProgressRevealState(
    state.readingListProgressRevealKey,
    progressRevealKey
  );
  state.readingListProgressRevealKey = progressReveal.key;
  const health = renderWeeklyReportJobHealth(job, { connectionInterrupted });
  const healthOverridesStage = ["connection_interrupted", "possibly_stalled", "waiting_model"].includes(health?.key);
  const runningTitle = healthOverridesStage
    ? health.label
    : waitingForAdmin ? "等待管理员处理" : label;
  const runningDetail = healthOverridesStage
    ? health.detail
    : waitingForAdmin
      ? `自动修正后仍有问题，任务保持运行，等待管理员选择后续处理方式。${warning}`
      : `Agent Loop 正在后台执行。已处理 ${processed}/${total || "?"} 篇${selectedText}${excludedText}${warning}`;

  setReadingListProgress(
    job?.state === "reject" ? "failed" : job?.state === "publish" ? "ready" : waitingForAdmin ? "waiting" : "loading",
    job?.state === "publish" ? "质量门通过，允许发布" : job?.state === "reject" ? jobFailureView(job.error).title : runningTitle,
    job?.state === "running"
      ? runningDetail
      : job?.state === "publish"
        ? "最终稿已通过全部确定性与语义质量门。"
        : jobFailureView(job?.error).message || job?.result?.reason || "未通过质量门",
    {
      step: job?.state === "publish" ? "save" : step,
      meta: `${formatElapsedSeconds(weeklyReportJobElapsed(job))} · ${label} · ${waitingForAdmin ? "等待决策" : job?.state === "running" ? "运行中" : job?.state === "publish" ? "发布" : jobFailureView(job?.error).label}`,
      reveal: progressReveal.reveal
    }
  );
}

async function readWeeklyReportJobResponse(path, options) {
  const response = await fetch(path, options);
  const body = await response.text();
  let data;
  try {
    data = body ? JSON.parse(body) : {};
  } catch {
    data = {};
  }

  if (!response.ok) {
    const error = new Error(data.detail || data.message || `周报后台任务请求失败（HTTP ${response.status}）。`);
    error.status = response.status;
    error.code = data.code || "";
    throw error;
  }

  return data;
}

function renderWeeklyReportAdvice(record) {
  if (!elements.weeklyReportAdvice) return;
  const view = weeklyReportAdviceView(record);
  elements.weeklyReportAdvice.hidden = false;
  elements.weeklyReportAdvice.dataset.status = view.status;
  elements.weeklyReportAdviceTitle.textContent = view.title;
  elements.weeklyReportAdviceMeta.textContent = view.meta;
  elements.weeklyReportAdviceDetail.textContent = view.detail;
  elements.weeklyReportAdviceFindings.textContent = "";
  view.findings.forEach((item, index) => {
    const article = document.createElement("article");
    article.className = "weekly-report-advice-finding";
    const title = document.createElement("strong");
    title.textContent = `${index + 1}. ${item.levelLabel} · ${(item.paperIds || []).join("、")}`;
    const quote = document.createElement("q");
    quote.textContent = item.quote;
    const quoteLine = document.createElement("p");
    quoteLine.append(quote);
    const reason = document.createElement("p");
    reason.textContent = `原因：${item.reason || "未提供原因。"}`;
    const suggestion = document.createElement("p");
    suggestion.textContent = `建议：${item.suggestedEdit || "请核对原文。"}`;
    article.append(title, quoteLine, reason, suggestion);
    if (item.sources.length) {
      const details = document.createElement("details");
      const summary = document.createElement("summary");
      summary.textContent = `查看局部原文证据（${item.sources.length} 处）`;
      details.append(summary);
      item.sources.forEach((source) => {
        const section = document.createElement("div");
        section.className = "weekly-report-advice-source";
        const heading = document.createElement("strong");
        heading.textContent = `论文 ${source.paperId || "-"} · ${source.section || "原文"}`;
        const excerpt = document.createElement("p");
        excerpt.textContent = source.excerpt || "没有保存证据摘录。";
        section.append(heading, excerpt);
        details.append(section);
      });
      article.append(details);
    }
    elements.weeklyReportAdviceFindings.append(article);
  });
}

function stopWeeklyReportAdviceMonitoring() {
  if (state.readingListAdviceMonitor) state.readingListAdviceMonitor.cancelled = true;
  state.readingListAdviceMonitor = null;
}

function startWeeklyReportAdviceMonitoring(jobId, { expectNew = false } = {}) {
  stopWeeklyReportAdviceMonitoring();
  if (!jobId || !elements.readingListDialog.open) {
    if (elements.weeklyReportAdvice) elements.weeklyReportAdvice.hidden = true;
    return;
  }
  const monitor = { jobId, cancelled: false };
  state.readingListAdviceMonitor = monitor;
  void (async () => {
    let startupChecks = 0;
    while (!monitor.cancelled && state.readingListJobId === jobId && elements.readingListDialog.open) {
      let record;
      try {
        record = await readWeeklyReportJobResponse(
          `/api/reading-list/jobs/${encodeURIComponent(jobId)}/advice`);
      } catch (error) {
        if (!monitor.cancelled && state.readingListJobId === jobId) {
          renderWeeklyReportAdvice({ status: "incomplete",
            reason: error?.status === 404 ? "record_unavailable" : "connection_failed" });
        }
        break;
      }
      if (monitor.cancelled || state.readingListJobId !== jobId) break;
      renderWeeklyReportAdvice(record);
      if (record.status !== "running"
        && !(expectNew && record.status === "not_started" && startupChecks++ < 5)) break;
      await waitForReadingListStep(2000);
    }
    if (state.readingListAdviceMonitor === monitor) state.readingListAdviceMonitor = null;
  })();
}

function rememberWeeklyReportJob(job) {
  if (!job?.jobId) {
    return;
  }
  localStorage.setItem(storageKeys.weeklyReportJob, JSON.stringify({
    jobId: job.jobId,
    reportKey: job.reportKey || ""
  }));
}

function rememberedWeeklyReportJob() {
  try {
    const value = JSON.parse(localStorage.getItem(storageKeys.weeklyReportJob) || "null");
    return value?.jobId ? value : null;
  } catch {
    return null;
  }
}

function forgetWeeklyReportJob(jobId = "") {
  const remembered = rememberedWeeklyReportJob();
  if (!remembered || !jobId || remembered.jobId === jobId) {
    localStorage.removeItem(storageKeys.weeklyReportJob);
  }
}

async function waitForWeeklyReportJob(job) {
  if (state.readingListJobMonitor?.jobId === job.jobId) {
    return state.readingListJobMonitor.promise;
  }

  const promise = (async () => {
    let current = job;
    renderWeeklyReportJobProgress(current, { connectionInterrupted: Boolean(current.connectionInterrupted) });

    while (current.state === "running") {
      await waitForReadingListStep(900);
      try {
        current = await readWeeklyReportJobResponse(`/api/reading-list/jobs/${encodeURIComponent(current.jobId)}`);
        renderWeeklyReportJobProgress(current);
      } catch (error) {
        const retryableConnectionError = !Number.isFinite(Number(error?.status)) || Number(error.status) >= 500;
        if (!retryableConnectionError) throw error;
        renderWeeklyReportJobProgress(current, { connectionInterrupted: true });
      }
    }

    return current;
  })();
  state.readingListJobMonitor = { jobId: job.jobId, promise };

  try {
    return await promise;
  } finally {
    if (state.readingListJobMonitor?.promise === promise) {
      state.readingListJobMonitor = null;
    }
  }
}

function savePublishedWeeklyReport(report, job, payload, settings = {}) {
  const result = payload.result || {};
  const counts = result.counts || job.counts || {};
  const meta = readingListMetadata(report);
  const paperCount = result.paperCount || counts.selected || 0;

  return replaceStoredReport({
    ...report,
    readingList: {
      title: result.title || meta.title,
      markdown: payload.markdown || "",
      generatedAt: job.completedAt || new Date().toISOString(),
      mode: "Agent Loop",
      paperCount,
      candidateFloor: settings.candidateFloor ?? defaultReadingListCandidateFloor(report),
      candidateCount: (counts.primary || 0) + (counts.reserve || 0),
      submittedCandidateCount: (counts.primary || 0) + (counts.reserve || 0),
      sourceCandidateCount: reportPapers(report).length,
      excludedCrossWeekCount: settings.excludedCrossWeekCount || 0,
      weekStart: meta.weekStart,
      weekEnd: meta.weekEnd,
      reviewedPaperCount: counts.reviewed || 0,
      reviewSkippedCount: 0,
      reviewScoreThreshold: settings.reviewScoreThreshold ?? defaultReadingListReviewThreshold(report),
      minSelectedCount: job.options?.minSelectedCount || settings.minSelectedCount || 6,
      maxSelectedCount: job.options?.maxSelectedCount || settings.maxSelectedCount || 10,
      thresholdSelectedCount: paperCount,
      fallbackSelectedCount: 0,
      reviewBeforeGenerate: true,
      useOriginalText: true,
      originalTextCount: counts.fullTextEligible || 0,
      originalTextUnavailableCount: counts.excluded || 0,
      skippedOriginalTextPapers: [],
      publishValidation: result.qaReport || null,
      semanticReview: null,
      requiresManualReview: false,
      jobId: job.jobId,
      traceId: job.traceId,
      warnings: result.warnings || job.warnings || [],
      reason: payload.reason || result.reason || "quality_gates_passed"
    }
  });
}

async function finishWeeklyReportJob(job, report, settings = {}) {
  const finalJob = await waitForWeeklyReportJob(job);
  let payload;
  while (!payload) {
    try {
      payload = await readWeeklyReportJobResponse(`/api/reading-list/jobs/${encodeURIComponent(finalJob.jobId)}/result`);
    } catch (error) {
      if (!weeklyReportRequestRetryable(error)) throw error;
      renderWeeklyReportJobProgress(finalJob, { connectionInterrupted: true });
      await waitForReadingListStep(900);
    }
  }

  if (payload.state !== "publish") {
    const error = new Error(payload.error?.detail || payload.error?.message || payload.reason || "最终质量门拒绝发布。");
    error.code = payload.error?.code || "READING_LIST_PUBLISH_REJECTED";
    error.weeklyReportTerminal = true;
    throw error;
  }

  const updatedReport = await savePublishedWeeklyReport(report, finalJob, payload, settings);
  elements.readingListTitle.textContent = updatedReport.readingList.title;
  elements.readingListOutput.value = updatedReport.readingList.markdown;
  elements.readingListStatus.textContent = `Agent Loop 已通过全部质量门，发布稿包含 ${updatedReport.readingList.paperCount} 篇论文，约 ${updatedReport.readingList.markdown.length} 字符。`;
  setReadingListProgress("ready", "质量门通过，允许发布", "最终稿已保存。管理员可查看本任务的 Agent Loop 过程，或复制 Markdown 发布。", {
    step: "save",
    meta: `${formatElapsedSeconds(weeklyReportJobElapsed(finalJob))} · ${updatedReport.readingList.paperCount} 篇 · 发布`
  });
  adjustReadingListOutputHeight();
  elements.generateReadingList.textContent = readingListActionLabel(updatedReport.readingList);
  startWeeklyReportAdviceMonitoring(finalJob.jobId, { expectNew: true });
  return updatedReport;
}

async function generateReadingListForReportLegacy(report = state.currentReport, { force = false } = {}) {
  if (!report) {
    return;
  }

  if (!ensureApiKey(`请先输入 ${providerLabel()} API Key，然后再生成发布版阅读清单。`)) {
    return;
  }

  const weeklyPapers = weeklyReportPapers(report);
  const papers = readingListCandidatePapers(report);
  const sourceCandidateCount = reportPapers(report).length;
  const excludedCrossWeekCount = 0;

  if (!papers.length) {
    const message = weeklyPapers.length
      ? "当前推荐论文均低于复评候选下限，请调低候选下限后再生成。"
      : "当前推荐列表没有论文，无法生成周报。";
    showStatus(message, "warning");
    return;
  }

  if (report.readingList?.markdown && !force) {
    openReadingListDialog(report);
    return;
  }

  const meta = readingListMetadata(report);
  const provider = providerLabel();
  const useOriginalText = readingListUseOriginalText();
  const candidateFloor = readingListCandidateFloor();
  const reviewScoreThreshold = readingListReviewThreshold();
  const maxSelectedCount = readingListMaxSelectedCount();
  const minSelectedCount = Math.min(readingListMinSelectedCount(), maxSelectedCount);
  const previousReadingList = report.readingList?.markdown ? { ...report.readingList } : null;
  const requestId = `reading-list-${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const contextModeText = useOriginalText
    ? "准备抓取 arXiv HTML 原文，并重新给出周报四维分数。"
    : "将基于摘要和已有分析重新给出周报四维分数。";
  setReadingListSourceStepLabel(useOriginalText);
  openReadingListDialog(report);
  setReadingListUseOriginalText(useOriginalText);
  if (elements.readingListCandidateFloor) {
    elements.readingListCandidateFloor.value = String(candidateFloor);
  }
  if (elements.readingListReviewThreshold) {
    elements.readingListReviewThreshold.value = String(reviewScoreThreshold);
  }
  if (elements.readingListMinSelected) {
    elements.readingListMinSelected.value = String(minSelectedCount);
  }
  updateReadingListReviewPreview(report);
  clearReadingListSourceStatus();
  elements.readingListTitle.textContent = meta.title;
  elements.readingListOutput.value = "";
  elements.readingListOutput.style.height = "";
  elements.readingListStatus.textContent = `准备复评 ${papers.length} 篇主候选，周报入选线 ${reviewScoreThreshold} 分，达标篇数目标 ${minSelectedCount} 篇。`;
  setReadingListProgress("loading", "整理周报候选", `已从原列表按候选下限 ${candidateFloor} 分取出 ${papers.length} 篇主候选；达标不足时将评审增补候选，不会让低于入选线的论文进入周报。${contextModeText}`, {
    step: "collect",
    meta: `0 秒 · ${papers.length} 篇 · ${provider}`
  });
  setReadingListBusy(true);
  state.readingListStartedAt = performance.now();
  resetReadingListTimer();
  state.readingListTimer = window.setInterval(() => {
    refreshReadingListGenerationProgress(papers.length, provider, useOriginalText);
  }, 1000);
  startReadingListStatusPolling(requestId, { paperCount: papers.length, provider });

  try {
    const submitDetail = useOriginalText
      ? `正在提交 ${papers.length} 篇周报候选；服务端会先抓取 arXiv HTML 原文，再做周报复评和发布版生成。`
      : `正在提交 ${papers.length} 篇周报候选；本次跳过原文抓取，直接做摘要复评和发布版生成。`;
    setReadingListProgress("loading", "发送生成请求", submitDetail, {
      step: "submit",
      meta: `0 秒 · ${papers.length} 篇 · ${provider}`
    });
    const responsePromise = fetch("/api/reading-list", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        requestId,
        ...meta,
        sourceReport: reportDisplayTitle(report),
        sourceCandidateCount,
        excludedCrossWeekCount,
        useOriginalText,
        reviewBeforeGenerate: true,
        reviewScoreThreshold,
        minSelectedCount,
        papers: papers.map(readingListPaperPayload),
        ...llmPayload()
      })
    });
    await waitForReadingListStep(260);
    refreshReadingListGenerationProgress(papers.length, provider, useOriginalText);
    const response = await responsePromise;
    resetReadingListTimer();
    setReadingListProgress("loading", "接收模型结果", "模型已经返回响应，正在解析生成的 Markdown 内容。", {
      step: "receive",
      meta: `${formatElapsedSeconds(secondsSince(state.readingListStartedAt))} · ${papers.length} 篇 · ${provider}`
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.detail || data.message || "阅读清单生成失败。");
    }

    setReadingListProgress("loading", "保存生成结果", "正在保存到当前推荐列表，并准备 Markdown 预览。", {
      step: "save",
      meta: `${formatElapsedSeconds(secondsSince(state.readingListStartedAt))} · ${data.paperCount || papers.length} 篇 · 保存中`
    });
    await waitForReadingListStep(180);

    const updatedReport = await replaceStoredReport({
      ...report,
      readingList: {
        title: data.title || meta.title,
        markdown: data.markdown || "",
        generatedAt: new Date().toISOString(),
        mode: modeLabel(data.mode),
        paperCount: data.paperCount || papers.length,
        candidateFloor,
        candidateCount: data.candidateCount ?? papers.length,
        submittedCandidateCount: data.submittedCandidateCount ?? papers.length,
        sourceCandidateCount: data.sourceCandidateCount ?? sourceCandidateCount,
        excludedCrossWeekCount: data.excludedCrossWeekCount || 0,
        weekStart: data.weekStart || meta.weekStart,
        weekEnd: data.weekEnd || meta.weekEnd,
        reviewedPaperCount: data.reviewedPaperCount ?? papers.length,
        reviewSkippedCount: data.reviewSkippedCount || 0,
        reviewScoreThreshold: data.reviewScoreThreshold ?? reviewScoreThreshold,
        minSelectedCount: data.minSelectedCount ?? minSelectedCount,
        thresholdSelectedCount: data.thresholdSelectedCount ?? data.paperCount ?? papers.length,
        fallbackSelectedCount: data.fallbackSelectedCount || 0,
        reviewBeforeGenerate: data.reviewBeforeGenerate ?? true,
        useOriginalText: data.useOriginalText ?? useOriginalText,
        originalTextCount: data.originalTextCount || 0,
        originalTextUnavailableCount: data.originalTextUnavailableCount || 0,
        skippedOriginalTextPapers: Array.isArray(data.skippedOriginalTextPapers) ? data.skippedOriginalTextPapers : [],
        publishValidation: data.publishValidation || null,
        semanticReview: data.semanticReview || null,
        requiresManualReview: Boolean(data.requiresManualReview)
      }
    });

    elements.readingListTitle.textContent = updatedReport.readingList.title;
    elements.readingListOutput.value = updatedReport.readingList.markdown;
    const charCount = updatedReport.readingList.markdown.length;
    const originalTextCount = updatedReport.readingList.originalTextCount || 0;
    const fallbackText = updatedReport.readingList.fallbackSelectedCount
      ? `；旧版本曾低分补入 ${updatedReport.readingList.fallbackSelectedCount} 篇`
      : "";
    const reviewSkippedText = updatedReport.readingList.reviewSkippedCount
      ? `，${updatedReport.readingList.reviewSkippedCount} 篇复评未返回结果已跳过`
      : "";
    const reviewMeta = `全文/摘要复评 ${updatedReport.readingList.reviewedPaperCount || papers.length} 篇、入选 ${updatedReport.readingList.paperCount} 篇${fallbackText}${reviewSkippedText}`;
    const originalTextSkippedCount = updatedReport.readingList.originalTextUnavailableCount || 0;
    const originalTextMeta = !updatedReport.readingList.useOriginalText
      ? "，未启用论文原文抓取"
      : originalTextCount
      ? `，其中 ${originalTextCount} 篇使用了 arXiv HTML 原文${originalTextSkippedCount ? `，${originalTextSkippedCount} 篇因原文不可用被跳过` : ""}`
      : "，本次未获取到可用 arXiv HTML 原文";
    const semanticReview = updatedReport.readingList.semanticReview;
    const semanticIssue = Array.isArray(semanticReview?.issues)
      ? semanticReview.issues.find((issue) => issue?.severity === "high" || issue?.severity === "medium")
      : null;
    const semanticMeta = updatedReport.readingList.requiresManualReview
      ? `，LLM 语义评审结论为“${semanticReview?.verdict || "review"}”，需人工复核${semanticIssue?.reason ? `：${semanticIssue.reason}` : ""}`
      : semanticReview?.status === "completed"
        ? `，LLM 语义评审通过（${semanticReview.score} 分）`
        : "";
    elements.readingListStatus.textContent = `已生成 ${updatedReport.readingList.paperCount} 篇论文的发布版 Markdown${reviewMeta}${originalTextMeta}${semanticMeta}，约 ${charCount} 字符。`;
    setReadingListProgress("ready", updatedReport.readingList.requiresManualReview ? "生成完成 · 需人工复核" : "生成完成", `已保存到当前列表的周报结果${reviewMeta}${originalTextMeta}${semanticMeta}。可以复制 Markdown 到洞察网站，或点击“重新生成”。`, {
      step: "save",
      meta: `${formatElapsedSeconds(secondsSince(state.readingListStartedAt))} · ${updatedReport.readingList.paperCount} 篇 · ${updatedReport.readingList.requiresManualReview ? "待复核" : "完成"}`
    });
    adjustReadingListOutputHeight();
    elements.generateReadingList.textContent = readingListActionLabel(updatedReport.readingList);
    showStatus(
      updatedReport.readingList.requiresManualReview
        ? "发布版阅读清单已生成，但 LLM 语义评审建议人工复核后再发布。"
        : "发布版阅读清单已生成，可以复制到洞察网站。",
      "warning"
    );
  } catch (error) {
    if (previousReadingList) {
      elements.readingListTitle.textContent = previousReadingList.title || meta.title;
      elements.readingListOutput.value = previousReadingList.markdown || "";
      adjustReadingListOutputHeight();
    }
    const preservedText = previousReadingList ? "上一份有效周报已保留。" : "";
    elements.readingListStatus.textContent = `生成失败：${error.message}${preservedText}`;
    setReadingListProgress("failed", "生成失败", error.message, {
      meta: `${formatElapsedSeconds(secondsSince(state.readingListStartedAt))} · ${papers.length} 篇 · 失败${previousReadingList ? " · 已保留旧版本" : ""}`
    });
    showStatus(`阅读清单生成失败：${error.message}${preservedText}`, "error");
  } finally {
    resetReadingListTimer();
    resetReadingListStatusTimer();
    setReadingListBusy(false);
  }
}

async function generateReadingListForReport(report = state.currentReport, { force = false } = {}) {
  if (!report) {
    return;
  }

  if (!ensureApiKey(`请先输入 ${providerLabel()} API Key，然后再生成发布版周报。`)) {
    return;
  }

  if (report.readingList?.markdown && !force) {
    openReadingListDialog(report);
    return;
  }

  const reportCandidates = weeklyReportPapers(report);
  const visibleRecommendedPapers = reportCandidates.filter((paper) => isRecommendedPaper(paper, report));
  const primaryPapers = readingListCandidatePapers(report);
  const primaryIds = new Set(primaryPapers.map((paper) => paper.id));
  const reservePapers = visibleRecommendedPapers.filter((paper) => !primaryIds.has(paper.id));
  const sourceCandidateCount = reportPapers(report).length;
  const excludedCrossWeekCount = 0;

  if (!visibleRecommendedPapers.length) {
    const message = reportCandidates.length
      ? "当前列表没有可见推荐论文；隐藏论文不会进入周报 Agent Loop。"
      : "当前推荐列表没有论文，无法生成周报。";
    showStatus(message, "warning");
    return;
  }

  const meta = readingListMetadata(report);
  const provider = providerLabel();
  const candidateFloor = readingListCandidateFloor();
  const reviewScoreThreshold = readingListReviewThreshold();
  const maxSelectedCount = readingListMaxSelectedCount();
  const minSelectedCount = Math.min(readingListMinSelectedCount(), maxSelectedCount);
  let targetReport = report;
  let previousReadingList = report.readingList?.markdown ? { ...report.readingList } : null;

  openReadingListDialog(report);
  setReadingListUseOriginalText(true);
  clearReadingListSourceStatus();
  elements.readingListTitle.textContent = meta.title;
  elements.readingListOutput.value = "";
  elements.readingListOutput.style.height = "";
  elements.readingListStatus.textContent = `准备启动后台 Agent Loop：主池 ${primaryPapers.length} 篇，增补池 ${reservePapers.length} 篇。`;
  setReadingListProgress("loading", "整理周报候选", `主池 ${primaryPapers.length} 篇；若全文门或复评后数量不足，将从 ${reservePapers.length} 篇可见推荐论文中增补。隐藏论文不会进入任务。`, {
    step: "collect",
    meta: `0 秒 · ${visibleRecommendedPapers.length} 篇 · ${provider}`
  });
  setReadingListBusy(true);
  state.readingListStartedAt = performance.now();

  try {
    const job = await readWeeklyReportJobResponse("/api/reading-list/jobs", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        ...meta,
        reportKey: report.key,
        sourceReport: reportDisplayTitle(report),
        sourceCandidateCount,
        excludedCrossWeekCount,
        reviewScoreThreshold,
        minSelectedCount,
        maxSelectedCount,
        primaryPapers: primaryPapers.map(readingListPaperPayload),
        reservePapers: reservePapers.map(readingListPaperPayload),
        ...llmPayload()
      })
    });
    state.readingListJobId = job.jobId;
    stopWeeklyReportAdviceMonitoring();
    if (elements.weeklyReportAdvice) elements.weeklyReportAdvice.hidden = true;
    rememberWeeklyReportJob(job);
    targetReport = state.reports.find((item) => item.key === job.reportKey) || report;
    previousReadingList = targetReport.readingList?.markdown ? { ...targetReport.readingList } : null;

    if (targetReport.key !== report.key) {
      openReadingListDialog(targetReport);
      state.readingListJobId = job.jobId;
      stopWeeklyReportAdviceMonitoring();
      if (elements.weeklyReportAdvice) elements.weeklyReportAdvice.hidden = true;
      setReadingListBusy(true);
      showStatus("全局已有另一个周报任务运行，已切换到该任务。", "warning");
    }

    await finishWeeklyReportJob(job, targetReport, {
      candidateFloor,
      reviewScoreThreshold,
      minSelectedCount,
      maxSelectedCount,
      excludedCrossWeekCount
    });
    forgetWeeklyReportJob(job.jobId);
    showStatus("周报 Agent Loop 已通过质量门，可以发布。", "warning");
  } catch (error) {
    if (previousReadingList) {
      elements.readingListTitle.textContent = previousReadingList.title || readingListMetadata(targetReport).title;
      elements.readingListOutput.value = previousReadingList.markdown || "";
      adjustReadingListOutputHeight();
    }
    const preservedText = previousReadingList ? "上一份已发布周报已保留。" : "";
    const failure = jobFailureView(error);
    elements.readingListStatus.textContent = `${failure.title}：${failure.message}${preservedText}`;
    setReadingListProgress("failed", failure.title, failure.message, {
      meta: `${formatElapsedSeconds(secondsSince(state.readingListStartedAt))} · ${failure.label}${previousReadingList ? " · 已保留旧版本" : ""}`
    });
    showStatus(`周报未发布：${failure.message}${preservedText}`, "error");
    if (error.weeklyReportTerminal && state.readingListJobId) {
      forgetWeeklyReportJob(state.readingListJobId);
    }
  } finally {
    setReadingListBusy(false);
  }
}

async function restoreActiveWeeklyReportJob() {
  try {
    const remembered = rememberedWeeklyReportJob();
    let job = null;
    let connectionInterrupted = false;

    try {
      job = await readWeeklyReportJobResponse("/api/reading-list/jobs/active");
    } catch (error) {
      if (!remembered?.jobId) throw error;
      job = weeklyReportDisconnectedJob(remembered);
      connectionInterrupted = true;
    }

    if (!job?.jobId && remembered?.jobId) {
      try {
        job = await readWeeklyReportJobResponse(`/api/reading-list/jobs/${encodeURIComponent(remembered.jobId)}`);
      } catch (error) {
        if (error?.status === 404) {
          forgetWeeklyReportJob(remembered.jobId);
          job = null;
        } else {
          job = weeklyReportDisconnectedJob(remembered);
          connectionInterrupted = true;
        }
      }
    }

    if (!job?.jobId) {
      return;
    }

    rememberWeeklyReportJob(job);
    const reportKey = job.reportKey || remembered?.reportKey || "";
    const report = state.reports.find((item) => item.key === reportKey);
    if (!report) {
      state.readingListJobId = job.jobId;
      renderWeeklyReportJobProgress(job, { connectionInterrupted });
      if (typeof elements.weeklyReportTraceDialog?.showModal === "function" && !elements.weeklyReportTraceDialog.open) {
        elements.weeklyReportTraceDialog.showModal();
      }
      void loadWeeklyReportTrace(job.jobId);
      if (job.state === "running") {
        void waitForWeeklyReportJob(job).then((current) => {
          renderWeeklyReportJobProgress(current);
          void loadWeeklyReportTrace(current.jobId);
        }).catch((error) => {
          renderWeeklyReportJobProgress(job, { connectionInterrupted: true });
          console.warn("Could not monitor the restored weekly report Job.", error);
        });
      }
      showStatus(`检测到周报任务 ${job.jobId}，但本地对应推荐列表已被删除；未回挂到其他列表。`, "warning");
      return;
    }

    state.readingListJobId = job.jobId;
    state.currentReadingListReport = report;
    openReadingListDialog(report);
    setReadingListBusy(true);
    elements.readingListOutput.value = report.readingList?.markdown || "";
    renderWeeklyReportJobProgress(job, { connectionInterrupted });

    let terminalHandled = false;
    try {
      await finishWeeklyReportJob(job, report);
      terminalHandled = true;
      showStatus("后台周报任务已恢复并完成发布。", "warning");
    } catch (error) {
      terminalHandled = Boolean(error.weeklyReportTerminal);
      const failure = jobFailureView(error);
      elements.readingListStatus.textContent = `${failure.title}：${failure.message}`;
      setReadingListProgress("failed", failure.title, failure.message, {
        meta: `${formatElapsedSeconds(weeklyReportJobElapsed(job))} · ${failure.label}`
      });
      showStatus(`后台周报任务未发布：${failure.message}`, "error");
    } finally {
      if (terminalHandled) {
        forgetWeeklyReportJob(job.jobId);
      }
      setReadingListBusy(false);
    }
  } catch (error) {
    console.warn("Could not restore active weekly report Job.", error);
  }
}

async function copyReadingListMarkdown() {
  const markdown = elements.readingListOutput.value.trim();

  if (!markdown) {
    elements.readingListStatus.textContent = "还没有可复制的 Markdown。";
    return;
  }

  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(markdown);
    } else {
      elements.readingListOutput.focus();
      elements.readingListOutput.select();
      document.execCommand("copy");
    }

    elements.readingListStatus.textContent = "Markdown 已复制。";
  } catch (error) {
    elements.readingListOutput.focus();
    elements.readingListOutput.select();
    elements.readingListStatus.textContent = "复制失败，请手动全选复制。";
  }
}

function markdownDownloadName() {
  const title = (elements.readingListTitle.textContent || `${readingListTitlePrefix}精选论文阅读清单`)
    .replace(/[\\/:*?"<>|]+/g, "")
    .replace(/\s+/g, "-")
    .trim();
  return `${title || "weekly-reading-list"}.md`;
}

function downloadReadingListMarkdown() {
  const markdown = elements.readingListOutput.value.trim();

  if (!markdown) {
    elements.readingListStatus.textContent = "还没有可下载的 Markdown。";
    return;
  }

  const blob = new Blob([`${markdown}\n`], { type: "text/markdown;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = markdownDownloadName();
  document.body.append(link);
  link.click();
  link.remove();
  URL.revokeObjectURL(url);
  elements.readingListStatus.textContent = `Markdown 已下载：${link.download}`;
}

function text(node, selector) {
  return node.querySelector(selector)?.textContent?.trim() || "";
}

function parsePapers(xmlText) {
  const doc = new DOMParser().parseFromString(xmlText, "application/xml");
  const parseError = doc.querySelector("parsererror");

  if (parseError) {
    throw new Error("arXiv 返回内容无法解析。");
  }

  return [...doc.querySelectorAll("entry")]
    .map((entry) => {
      const id = text(entry, "id");
      const links = [...entry.querySelectorAll("link")];
      const pdf = links.find((link) => link.getAttribute("title") === "pdf");
      const abs = links.find((link) => link.getAttribute("rel") === "alternate");
      const categories = [...entry.querySelectorAll("category")].map((category) => category.getAttribute("term")).filter(Boolean);
      const primaryCategory = entry
        .getElementsByTagNameNS("http://arxiv.org/schemas/atom", "primary_category")[0]
        ?.getAttribute("term");
      const authors = [...entry.querySelectorAll("author name")].map((author) => author.textContent.trim());

      return {
        id,
        title: text(entry, "title").replace(/\s+/g, " "),
        authors,
        summary: text(entry, "summary").replace(/\s+/g, " "),
        published: text(entry, "published"),
        updated: text(entry, "updated"),
        link: pdf?.getAttribute("href") || id,
        absLink: abs?.getAttribute("href") || id,
        primaryCategory: primaryCategory || categories[0] || "arXiv",
        categories
      };
    })
    .filter((paper) => paper.id && paper.title);
}

function updateCandidateActionState() {
  const selectedCount = state.selectedCandidateIds.size;
  const allSelected = selectedCount > 0 && selectedCount === state.candidatePapers.length;
  elements.selectAllCandidates.textContent = allSelected ? "取消全选" : "全选";
  elements.confirmCandidates.disabled = selectedCount === 0;
  elements.confirmCandidates.textContent = selectedCount ? `确认并分析 ${selectedCount} 篇` : "至少选择 1 篇";
}

function showCandidateConfirmation(papers) {
  resetProgressTimer();
  const annotatedPapers = papers.map(annotateHistoricalAnalysis);
  const reusedCount = annotatedPapers.filter((paper) => paper.reusedAnalysis).length;
  state.candidatePapers = annotatedPapers;
  state.selectedCandidateIds = new Set(annotatedPapers.map((paper) => paper.id));
  state.currentReport = null;
  state.currentPaper = null;
  state.currentThreshold = Number(elements.thresholdInput.value || 70);
  elements.candidateList.textContent = "";
  setTaskLocked(false);
  setTaskStep("confirm");
  showTaskPanel("candidate");
  elements.candidateForceArxiv.hidden = false;
  const target = minRecommendedValue();
  const targetText = target ? `；最低达标 ${target} 篇推荐论文` : "";
  setTaskStatus(`已获取 ${annotatedPapers.length} 篇候选论文${targetText}${reusedCount ? `，其中 ${reusedCount} 篇已有历史分析` : ""}。请确认要进入列表的论文。`, "warning", "force-arxiv");

  annotatedPapers.forEach((paper, index) => {
    const label = document.createElement("label");
    label.className = "candidate-item";

    if (paper.reusedAnalysis) {
      label.classList.add("candidate-reused");
    }

    const checkbox = document.createElement("input");
    checkbox.type = "checkbox";
    checkbox.checked = true;
    checkbox.value = paper.id;
    checkbox.addEventListener("change", () => {
      if (checkbox.checked) {
        state.selectedCandidateIds.add(paper.id);
      } else {
        state.selectedCandidateIds.delete(paper.id);
      }
      updateCandidateActionState();
    });

    const body = document.createElement("div");
    const title = document.createElement("div");
    title.className = "candidate-title";
    title.textContent = `${index + 1}. ${paper.title}`;

    const meta = document.createElement("div");
    meta.className = "candidate-meta";
    const sourceBadge = document.createElement("span");
    sourceBadge.className = `candidate-source-badge source-${paper.candidateSource || "unknown"}`;
    sourceBadge.title = paper.candidateSourceDetail || "";
    sourceBadge.textContent = paper.candidateSourceLabel || "来源未知";

    const metaText = `${formatDate(paper.published)} · ${paperCategoryLabel(paper)} · ${paper.authors.slice(0, 4).join(", ") || "Unknown authors"} · `;
    const reused = paper.reusedAnalysis
      ? ` · 已有分析：${paper.reusedAnalysis.reportTitle}${paper.reusedAnalysis.createdAt ? `（${formatDateTime(paper.reusedAnalysis.createdAt)}）` : ""}`
      : "";
    meta.append(document.createTextNode(metaText), sourceBadge, document.createTextNode(reused));

    const summary = document.createElement("div");
    summary.className = "candidate-summary";
    summary.textContent = paper.summary.length > 280 ? `${paper.summary.slice(0, 280)}...` : paper.summary;

    body.append(title, meta, summary);
    label.append(checkbox, body);
    elements.candidateList.append(label);
  });

  updateCandidateActionState();
}

async function loadCandidateBatch(search, { start = 0, requestId = "" } = {}) {
  const params = new URLSearchParams({
    query: search.query,
    limit: String(search.limit),
    days: search.days,
    requestId,
    start: String(start)
  });

  if ((search.forceRefresh || search.forceArxiv) && start === 0) {
    params.set("refresh", "1");
  }

  if (search.forceArxiv) {
    params.set("forceArxiv", "1");
    params.set("ignoreCooldown", "1");
  }

  const controller = new AbortController();
  const timeout = window.setTimeout(() => controller.abort(), search.forceArxiv ? 90000 : 60000);

  try {
    const response = await fetch(`/api/papers?${params.toString()}`, { signal: controller.signal });
    const contentType = response.headers.get("content-type") || "";

    if (!response.ok) {
      const payload = contentType.includes("application/json") ? await response.json() : {};
      const retryHint = payload.retryAfterSeconds
        ? ` 建议等待约 ${Math.ceil(payload.retryAfterSeconds / 60)} 分钟后再试。`
        : "";
      const returnText = sourceReturnsSummary(payload.sourceReturns);
      const baseMessage = payload.detail || payload.message || "论文数据源请求失败。";
      const returnHint = returnText && !baseMessage.includes("Body=") ? ` 返回值：${returnText}` : "";
      const error = new Error(`${baseMessage}${returnHint}${retryHint}`);
      error.code = payload.error || "CANDIDATE_SOURCE_FAILED";
      error.status = response.status;
      throw error;
    }

    const cacheStatus = response.headers.get("x-paper-insight-arxiv-cache") || "";
    const source = response.headers.get("x-paper-insight-source") || "arxiv";
    const method = response.headers.get("x-paper-insight-arxiv-method") || "";
    const cacheAge = Number(response.headers.get("x-paper-insight-cache-age-seconds") || 0);
    const warning = response.headers.get("x-paper-insight-arxiv-warning");
    const sourceReturn = decodeHeaderValue(response.headers.get("x-paper-insight-source-return"));
    const returnHint = sourceReturn ? ` 返回值：${sourceReturn}` : "";
    const sourceInfo = candidateSourceInfo({ source, method, cacheStatus, forceArxiv: search.forceArxiv });
    const papers = annotateCandidateSource(parsePapers(await response.text()).slice(0, search.limit), sourceInfo);

    return {
      papers,
      cacheStatus,
      source,
      method,
      cacheAge,
      warning,
      returnHint
    };
  } finally {
    window.clearTimeout(timeout);
  }
}

async function fetchCandidates({ forceRefresh = false, forceArxiv = false } = {}) {
  if (state.taskLocked) {
    return;
  }

  if (!ensureApiKey()) {
    return;
  }

  state.candidatePapers = [];
  state.selectedCandidateIds = new Set();
  state.candidateSearch = null;
  state.lastAnalyzePapers = [];
  state.analysisSession = null;
  state.recommendationRetryOperation = null;
  state.currentThreshold = Number(elements.thresholdInput.value || 70);
  state.currentMinRecommended = minRecommendedValue();
  resetTaskModal();
  showTaskDialog();
  setTaskLocked(true);
  const requestId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
  const dateWindowLabel = selectedDateWindowLabel();
  elements.taskForceArxiv.textContent = `强制使用 arXiv API 查询${dateWindowLabel}`;
  elements.candidateForceArxiv.textContent = `强制 arXiv API 重新获取${dateWindowLabel}`;
  setTaskStatus(forceArxiv ? `arXiv API：正在查询${dateWindowLabel}。` : "本地 arXiv 库：正在同步最新 RSS 并筛选候选论文。");
  const query = currentSearchQuery();
  const candidateLimit = candidateLimitValue();
  const search = {
    query,
    limit: candidateLimit,
    days: elements.dateWindow.value,
    forceRefresh,
    forceArxiv,
    nextStart: 0
  };

  startSourceStatusPolling(requestId);

  try {
    const result = await loadCandidateBatch(search, { start: 0, requestId });
    resetSourceStatusTimer();
    let latestResult = result;
    const seenCandidateKeys = new Set();
    const candidatePapers = [];
    const appendUnique = (papers) => {
      const added = uniqueCandidatePapers(papers, seenCandidateKeys);
      candidatePapers.push(...added);
      return added;
    };
    const expansion = await expandCandidateBatches({
      target: candidateLimit,
      initialDays: search.days,
      initialPapers: result.papers,
      appendUnique,
      loadBatch: async (days) => {
        setTaskStatus(`当前只获得 ${candidatePapers.length}/${candidateLimit} 篇，正在按相同关键词扩展到最近 ${days} 天。`);
        const expandedSearch = {
          ...search,
          days: String(days),
          forceRefresh: search.forceArxiv ? search.forceRefresh : false
        };
        latestResult = await loadCandidateBatch(expandedSearch, { start: 0, requestId });
        return latestResult;
      }
    });
    search.days = String(expansion.finalDays);
    search.nextStart = candidatePapers.length;
    state.candidateSearch = search;
    const { cacheStatus, source, cacheAge, warning, returnHint } = latestResult;
    const papers = candidatePapers;
    const expansionNotice = candidateExpansionNotice({
      target: candidateLimit,
      initialDays: expansion.initialDays,
      initialCount: expansion.initialCount,
      finalDays: expansion.finalDays,
      finalCount: expansion.finalCount
    });

    if (!papers.length) {
      setTaskLocked(false);
      const text = warning ? decodeURIComponent(warning) : "arXiv 没有返回匹配论文。可以放宽查询条件或扩大时间范围。";
      setTaskStatus(text, "warning", "force-arxiv");
      return;
    }

    showCandidateConfirmation(papers);
    if (cacheStatus === "stale") {
      const minutes = Math.max(1, Math.round(cacheAge / 60));
      const text = warning ? decodeURIComponent(warning) : "arXiv 暂时不可用，已使用本地缓存。";
      setTaskStatus(`${sourceLabel(source)}：${expansionNotice} ${text}${returnHint} 缓存约 ${minutes} 分钟前更新，请确认候选论文。`, "warning", "refresh");
    } else if (cacheStatus === "hit") {
      const text = warning ? decodeURIComponent(warning) : "已从本地缓存读取候选论文。需要新候选时可以重新获取。";
      setTaskStatus(`${sourceLabel(source)}：${expansionNotice} ${text}`, "warning", "refresh");
    } else {
      const text = warning ? decodeURIComponent(warning) : "请确认要进入 AI 分析的论文。";
      const action = "force-arxiv";
      setTaskStatus(`${sourceLabel(source)}：${expansionNotice} ${text}`, "warning", action);
    }
  } catch (error) {
    resetSourceStatusTimer();
    setTaskLocked(false);
    const message = error.name === "AbortError"
      ? "请求超过等待时间。可能是 arXiv API 或远端网络暂时无响应，请稍后再试。"
      : error.message;
    setTaskStatus(
      `暂时无法获取候选论文：${message}`,
      "error",
      rememberRecommendationRetry("candidate-fetch", error, { forceRefresh, forceArxiv })
    );
  }
}

function updateProgress(progress) {
  const {
    done,
    total,
    activePapers = [],
    failed = 0,
    startedAt
  } = progress;
  const counts = analysisProgressCounts({ settled: done, failed, total });
  const percent = counts.percent;
  const activeTitles = activePapers.slice(0, recommendationAnalysisConcurrency).map((paper) => paper.title).join("；");
  elements.progressTitle.textContent = done >= total
    ? (failed ? `本轮结束，${failed} 篇待处理` : "本批分析完成")
    : `${providerLabel()} 并发分析（${activePapers.length}/${recommendationAnalysisConcurrency}）`;
  elements.progressFill.style.width = `${percent}%`;
  elements.progressPercent.textContent = `${percent}%`;
  const skipped = progress.skipped || 0;
  elements.progressCurrent.textContent = `累计成功 ${counts.successful - skipped}/${counts.total}，已跳过 ${skipped}，本轮失败 ${counts.failed}`
    + (activeTitles ? `，正在分析：${activeTitles}` : "。")
    + (state.analysisSession?.saveFailed ? " 进度保存失败，请勿刷新页面。" : "");
  elements.progressElapsed.textContent = `总耗时 ${formatElapsedSeconds(secondsSince(startedAt))}，并发上限 ${recommendationAnalysisConcurrency} 篇。`;
}

function showProgressView(total, reusedCount = 0, analyzeCount = total) {
  const target = Math.min(state.analysisSession?.minRecommended || state.currentMinRecommended || 0, recommendationTargetMax);
  const targetText = target ? `，最低达标 ${target} 篇` : "";
  showTaskDialog();
  setTaskLocked(true);
  hideStatus();
  setTaskStep("analyze");
  showTaskPanel("progress");
  const completed = state.analysisSession.analyzed.length;
  const percent = Math.round(100 * (completed + state.analysisSession.skippedAnalysisPapers.length) / Math.max(1, total));
  elements.progressFill.style.width = percent + "%";
  elements.progressPercent.textContent = percent + "%";
  elements.progressTitle.textContent = "准备分析";
  elements.progressCurrent.textContent = reusedCount
    ? `已复用 ${reusedCount} 篇历史分析，准备并发分析 ${analyzeCount} 篇新论文${targetText}。`
    : `已确认 ${total} 篇候选论文${targetText}，准备以 ${recommendationAnalysisConcurrency} 路并发调用 ${providerLabel()}。`;
  const elapsed = Math.max(0, (Date.now() - state.analysisSession.startedAtMs) / 1000);
  elements.progressElapsed.textContent = `总耗时 ${formatElapsedSeconds(Math.floor(elapsed))}，并发上限 ${recommendationAnalysisConcurrency} 篇。`;
  setTaskStatus(completed > reusedCount
    ? `已保留 ${completed} 篇成功结果，仅继续处理剩余 ${analyzeCount} 篇。`
    : reusedCount
    ? `已确认 ${total} 篇候选论文${targetText}，${reusedCount} 篇复用历史分析，${analyzeCount} 篇将按最多 ${recommendationAnalysisConcurrency} 路并发分析。`
    : `已确认 ${total} 篇候选论文${targetText}，正在按最多 ${recommendationAnalysisConcurrency} 路并发分析...`);
}

function analysisErrorFromPayload(data, status = 0) {
  if (status >= 500 && /^fetch failed$/i.test(data.detail || "")) {
    return Object.assign(new Error("本地服务已响应，但连接大模型失败。请检查网络后继续，成功结果已保留。"),
      { code: "LLM_NETWORK_ERROR", status, retryable: true });
  }
  const missing = Array.isArray(data.missingPapers) && data.missingPapers.length
    ? ` 缺失分析：${data.missingPapers.slice(0, 3).map((paper) => paper.title).join("；")}${data.missingPapers.length > 3 ? "；..." : ""}`
    : "";
  const invalid = Array.isArray(data.invalidAnalyses) && data.invalidAnalyses.length
    ? ` 字段不完整：${data.invalidAnalyses.slice(0, 3).map((paper) => `${paper.title}(${paper.missing.join(", ")})`).join("；")}${data.invalidAnalyses.length > 3 ? "；..." : ""}`
    : "";
  const error = new Error(`${data.detail || data.message || "论文分析失败。"}${missing}${invalid}`);
  error.code = data.error || "LLM_ANALYSIS_FAILED";
  error.status = Number(status || 0);
  error.retryable = Boolean(data.retryable);
  return error;
}

async function analyzeOnePaper(paper) {
  try {
    const response = await fetch("/api/analyze", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        query: state.analysisSession?.search?.query || currentSearchQuery(),
        threshold: state.currentThreshold,
        maxRecommendations: 1,
        maxAnalyze: 1,
        totalCandidates: 1,
        papers: [paper],
        ...llmPayload()
      })
    });
    const data = await response.json();

    if (!response.ok) {
      throw analysisErrorFromPayload(data, response.status);
    }

    const analyzedPaper = data.analyzedPapers?.[0] || data.recommendations?.[0] || data.hiddenPapers?.[0];

    if (!analyzedPaper) {
      const error = new Error("LLM 没有返回本篇论文的分析结果。");
      error.retryable = true;
      throw error;
    }

    return {
      mode: modeLabel(data.mode),
      paper: analyzedPaper
    };
  } catch (error) {
    if (!isBackendUnavailableError(error)) {
      throw error;
    }

    const unavailable = new Error("本地后端服务不可用。请确认 Paper Insight 服务已启动后重试。");
    unavailable.code = "BACKEND_UNAVAILABLE";
    unavailable.retryable = true;
    throw unavailable;
  }
}

function createAnalysisSession(papers) {
  const reused = [];
  const pending = [];
  const seedPapers = state.candidatePapers.length ? state.candidatePapers : papers;
  const seenKeys = new Set();

  papers.forEach((paper) => {
    const withHistory = paper.analysis ? paper : annotateHistoricalAnalysis(paper);

    if (withHistory.analysis && withHistory.reusedAnalysis) {
      reused.push(withHistory);
    } else {
      pending.push(paper);
    }
  });

  seedPapers.forEach((paper) => rememberPaperKeys(seenKeys, paper));

  return {
    papers: [...papers],
    reused,
    pending,
    analyzed: [...reused],
    seenKeys,
    search: state.candidateSearch ? { ...state.candidateSearch } : null,
    minRecommended: state.currentMinRecommended,
    mode: pending.length ? providerLabel() : "历史复用",
    nextIndex: 0,
    extraBatchCount: 0,
    stoppedAfterTarget: false,
    skippedAfterTarget: 0,
    failedPapers: [],
    failedPaper: null,
    failedAnalysisError: null,
    skippedAnalysisPapers: []
  };
}

function analysisPaperKey(paper) {
  return paperDuplicateKeys(paper)[0] || normalizedTitleKey(paper?.title);
}

function upsertSessionAnalyzedPaper(analyzed, paper) {
  const key = analysisPaperKey(paper);
  const existingIndex = analyzed.findIndex((item) => analysisPaperKey(item) === key);

  if (existingIndex >= 0) {
    analyzed[existingIndex] = paper;
  } else {
    analyzed.push(paper);
  }
}

function orderSessionAnalyzedPapers(session) {
  const order = new Map(session.papers.map((paper, index) => [analysisPaperKey(paper), index]));
  session.analyzed.sort((a, b) => (order.get(analysisPaperKey(a)) ?? Number.MAX_SAFE_INTEGER)
    - (order.get(analysisPaperKey(b)) ?? Number.MAX_SAFE_INTEGER));
}

function concurrentAnalysisError(errors) {
  const first = errors[0]?.error instanceof Error ? errors[0].error : new Error("论文分析失败。");
  const titles = errors.slice(0, 3).map(({ item }) => item.title).filter(Boolean).join("；");
  const suffix = errors.length > 3 ? "；..." : "";
  const error = new Error(`${errors.length} 篇论文分析失败，其他论文已继续完成。失败论文：${titles}${suffix}。首个错误：${first.message}`);
  error.code = first.code || "LLM_ANALYSIS_FAILED";
  error.status = Number(first.status || 0);
  error.retryable = first.retryable !== false;
  error.failedPapers = errors.map(({ item }) => item);
  return error;
}

let unfinishedAnalysis;
function offerResume(session) {
  unfinishedAnalysis = session;
  const button = $("#resumeAnalysis");
  button.hidden = !session;
  if (session) button.textContent = `继续上次分析（已成功 ${session.analyzed.length}/${session.papers.length}）`;
}

async function saveAnalysisProgress(session) {
  offerResume(session);
  try {
    await checkpoint("save", session);
    session.saveFailed = false;
  } catch {
    session.saveFailed = true;
  }
}

async function analyzeConfirmedPapers(papers, existingSession = null) {
  if (!ensureApiKey(`请先输入 ${providerLabel()} API Key，然后再开始 AI 分析。`)) {
    return;
  }

  const session = existingSession || createAnalysisSession(papers);
  const reused = Array.isArray(session.reused) ? session.reused : [];
  const pending = Array.isArray(session.pending) ? session.pending : [];
  const analyzed = Array.isArray(session.analyzed) ? session.analyzed : [...reused];
  session.reused = reused;
  session.pending = pending;
  session.analyzed = analyzed;
  session.failedPapers = Array.isArray(session.failedPapers) ? session.failedPapers : [];
  session.failedAnalysisError = session.failedAnalysisError || null;
  session.skippedAnalysisPapers = Array.isArray(session.skippedAnalysisPapers)
    ? session.skippedAnalysisPapers
    : [];
  if (!existingSession && unfinishedAnalysis && !window.confirm("开始新分析将替换上次未完成的进度。确定继续吗？")) return;
  session.threshold ??= Number(elements.thresholdInput.value || 70);
  session.startedAtMs ??= Date.now();
  session.reportKey ??= `${weekStart().toISOString().slice(0, 10)}-${Date.now()}`;
  // On resume the ID difference is authoritative, including an empty work list.
  const startIndex = existingSession ? pending.length : 0;
  if (existingSession) session.failedPapers = remainingAnalysis(session, analysisPaperKey);
  const initialWork = session.failedPapers.length ? [...session.failedPapers] : pending.slice(startIndex);

  state.analysisSession = session;
  state.lastAnalyzePapers = [...initialWork];
  state.currentThreshold = session.threshold;
  state.currentPaperView = "recommended";
  state.currentSort = "score";
  let mode = session.mode || (pending.length ? providerLabel() : "历史复用");
  const startedAt = performance.now() - Math.max(0, Date.now() - session.startedAtMs);

  showProgressView(session.papers.length, reused.length, initialWork.length);
  resetProgressTimer();
  state.progressState = null;
  await saveAnalysisProgress(session);
  state.progressTimer = window.setInterval(() => {
    if (state.progressState) {
      updateProgress(state.progressState);
    }
  }, 500);

  try {
    session.nextIndex = startIndex;

    while (true) {
      const retryingFailures = session.failedPapers.length > 0;
      const workItems = retryingFailures ? [...session.failedPapers] : pending.slice(session.nextIndex);
      session.failedPapers = [];
      session.failedPaper = null;
      session.failedAnalysisError = null;

      if (workItems.length) {
        const activePapers = new Map();
        let failedCount = 0;
        const updatePoolProgress = () => {
          state.progressState = {
            done: analyzed.length + session.skippedAnalysisPapers.length + failedCount,
            skipped: session.skippedAnalysisPapers.length,
            total: session.papers.length,
            activePapers: [...activePapers.values()],
            failed: failedCount,
            startedAt
          };
          updateProgress(state.progressState);
        };

        updatePoolProgress();
        const outcome = await runConcurrentTasks(workItems, async (paper, index) => {
          activePapers.set(index, paper);
          updatePoolProgress();
          return withAnalysisRetry(() => analyzeOnePaper(paper));
        }, {
          concurrency: recommendationAnalysisConcurrency,
          onSettled: async (entry) => {
            activePapers.delete(entry.index);

            if (entry.status === "fulfilled") {
              const result = entry.value;
              mode = reused.length ? `${result.mode} + 历史复用` : result.mode;
              session.mode = mode;
              upsertSessionAnalyzedPaper(analyzed, result.paper);
            } else {
              failedCount += 1;
            }

            await saveAnalysisProgress(session);
            const tempReport = {
              threshold: state.currentThreshold,
              candidateCount: session.papers.length,
              mode,
              items: analyzed
            };
            const counts = splitReport(tempReport);
            setMetrics({
              candidates: session.papers.length,
              recommended: counts.recommended.length,
              hidden: counts.hidden.length,
              mode
            });
            updatePoolProgress();

            if (entry.status === "rejected" && isBackendUnavailableError(entry.error)) return false;
            const target = Math.min(session.minRecommended || 0, recommendationTargetMax);
            if (!retryingFailures && session.extraBatchCount > 0 && target && counts.recommended.length >= target) {
              session.stoppedAfterTarget = true;
              return false;
            }

            return true;
          }
        });

        session.nextIndex = pending.length;
        orderSessionAnalyzedPapers(session);

        const backendUnavailable = outcome.errors.find(({ error }) => isBackendUnavailableError(error));

        if (backendUnavailable) {
          const unresolved = new Set([
            ...outcome.errors.map(({ item }) => analysisPaperKey(item)),
            ...outcome.skipped.map(({ item }) => analysisPaperKey(item))
          ]);
          session.failedPapers = workItems.filter((paper) => unresolved.has(analysisPaperKey(paper)));
          session.failedPaper = session.failedPapers[0] || null;
          session.failedAnalysisError = backendUnavailable.error;
          state.analysisSession = session;
          state.lastAnalyzePapers = [...session.failedPapers];
          throw backendUnavailable.error;
        }

        if (outcome.skipped.length) {
          session.stoppedAfterTarget = true;
          session.skippedAfterTarget += outcome.skipped.length;
          setTaskStatus(`阈值以上论文已达到最低数量，停止分析剩余 ${outcome.skipped.length} 篇追加候选。`, "success");
        }

        if (outcome.errors.length) {
          session.failedPapers = outcome.errors.map(({ item }) => item);
          session.failedPaper = session.failedPapers[0] || null;
          state.analysisSession = session;
          state.lastAnalyzePapers = [...session.failedPapers];
          throw concurrentAnalysisError(outcome.errors);
        }

        state.lastAnalyzePapers = [];
      }

      const currentCounts = splitReport({
        threshold: state.currentThreshold,
        candidateCount: session.papers.length,
        mode,
        items: analyzed
      });
      const target = Math.min(session.minRecommended || 0, recommendationTargetMax);

      if (!target || currentCounts.recommended.length >= target || !session.search || session.extraBatchCount >= extraBatchMax) {
        break;
      }

      const nextStart = Math.max(Number(session.search.nextStart || 0), session.papers.length);
      const requestId = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      setTaskStatus(`阈值以上论文 ${currentCounts.recommended.length}/${target} 篇，正在查询第 ${session.extraBatchCount + 2} 批候选论文...`);
      startSourceStatusPolling(requestId);

      let extraResult;
      try {
        extraResult = await loadCandidateBatch(session.search, { start: nextStart, requestId });
      } finally {
        resetSourceStatusTimer();
      }

      session.extraBatchCount += 1;
      session.search.nextStart = nextStart + extraResult.papers.length;
      const extraPapers = uniqueCandidatePapers(extraResult.papers, session.seenKeys);

      if (!extraPapers.length) {
        setTaskStatus(`阈值以上论文只有 ${currentCounts.recommended.length}/${target} 篇，后续候选已经耗尽或重复。`, "warning");
        break;
      }

      const nextPendingIndex = pending.length;
      session.papers.push(...extraPapers);
      pending.push(...extraPapers);
      session.nextIndex = nextPendingIndex;
      state.lastAnalyzePapers = [...extraPapers];
      showProgressView(session.papers.length, reused.length, extraPapers.length);
      await saveAnalysisProgress(session);
    }
  } finally {
    resetProgressTimer();
  }

  if (!pending.length) {
    const counts = splitReport({
      threshold: state.currentThreshold,
      candidateCount: session.papers.length,
      mode,
      items: analyzed
    });
    setMetrics({
      candidates: session.papers.length,
      recommended: counts.recommended.length,
      hidden: counts.hidden.length,
      mode
    });
  }

  const report = {
    key: session.reportKey,
    title: reportTitle(),
    createdAt: new Date().toISOString(),
    mode,
    threshold: state.currentThreshold,
    minRecommended: session.minRecommended,
    extraBatchCount: session.extraBatchCount,
    stoppedAfterTarget: session.stoppedAfterTarget,
    skippedAfterTarget: session.skippedAfterTarget,
    skippedAnalysisCount: session.skippedAnalysisPapers.length,
    candidateCount: analyzed.length,
    items: analyzed
  };
  const reports = [report, ...state.reports.filter(item => item.key !== report.key)].slice(0, 20);
  await persistReports(reports);
  state.reports = reports;
  offerResume(null);
  await checkpoint("clear").catch(() => {});
  openReport(report);
  state.analysisSession = null;
  state.lastAnalyzePapers = [];
  setTaskLocked(false);
  setTaskStep("done");
  showTaskPanel("done");
  const counts = splitReport(report);
  const target = Math.min(session.minRecommended || 0, recommendationTargetMax);
  const targetReached = !target || counts.recommended.length >= target;
  const targetText = target
    ? targetReached
      ? `最低达标数 ${target} 篇已达到。`
      : `最低达标数 ${target} 篇未达到，只找到 ${counts.recommended.length} 篇达标论文，低于阈值的论文未纳入推荐。`
    : "";
  const expansionText = session.extraBatchCount ? `已额外查询 ${session.extraBatchCount} 轮候选。` : "";
  const stoppedText = session.stoppedAfterTarget
    ? `达到最低达标数后已停止 ${session.skippedAfterTarget} 篇追加候选分析。`
    : "";
  const skippedAnalysisText = session.skippedAnalysisPapers.length
    ? `已按管理员选择跳过 ${session.skippedAnalysisPapers.length} 篇分析失败论文。`
    : "";
  const reusedText = reused.length ? `复用 ${reused.length} 篇历史分析。` : "";
  elements.taskDoneSummary.textContent = [
    `推荐 ${counts.recommended.length} 篇，隐藏 ${counts.hidden.length} 篇。`,
    targetText,
    expansionText,
    stoppedText,
    skippedAnalysisText,
    reusedText
  ].filter(Boolean).join("");

  if (targetReached) {
    setTaskStatus(reused.length ? `最新列表已生成，${reused.length} 篇论文未重复调用 ${providerLabel()}。` : "最新列表已生成。", "success");
  } else {
    setTaskStatus(`最新列表已生成，但只找到 ${counts.recommended.length}/${target} 篇阈值以上论文；低分论文不会补进推荐。`, "warning");
  }
  state.taskCloseTimer = window.setTimeout(() => {
    closeTaskDialog();
  }, 1200);
}

function createScoreRow(label, value) {
  const row = document.createElement("div");
  row.className = "score-row";

  const heading = document.createElement("div");
  heading.className = "score-row-heading";

  const name = document.createElement("span");
  name.textContent = label;

  const score = document.createElement("strong");
  score.textContent = String(Math.round(clamp(value)));

  const bar = document.createElement("div");
  bar.className = "score-bar";

  const fill = document.createElement("span");
  fill.style.width = `${clamp(value)}%`;

  heading.append(name, score);
  bar.append(fill);
  row.append(heading, bar);
  return row;
}

function updatePaperViewTabs(report = state.currentReport) {
  const counts = report ? splitReport(report) : { recommended: [], hidden: [], all: [] };

  paperViewButtons.forEach((button) => {
    button.classList.toggle("active", button.dataset.paperView === state.currentPaperView);

    if (button.dataset.paperView === "recommended") {
      button.textContent = `推荐论文 ${counts.recommended.length}`;
    } else if (button.dataset.paperView === "hidden") {
      button.textContent = `隐藏论文 ${counts.hidden.length}`;
    } else {
      button.textContent = `全部分析 ${counts.all.length}`;
    }
  });
}

function currentVisiblePapers() {
  const groups = splitReport(state.currentReport);
  const items = state.currentPaperView === "hidden"
    ? groups.hidden
    : state.currentPaperView === "all"
      ? groups.all
      : groups.recommended;

  return [...items].sort((a, b) => {
    if (state.currentSort === "latest") {
      return new Date(b.published) - new Date(a.published);
    }

    return paperScore(b) - paperScore(a) || new Date(b.published) - new Date(a.published);
  });
}

function formatDate(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知日期" : dateFormatter.format(date);
}

function formatDateTime(value) {
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "未知时间" : dateTimeFormatter.format(date);
}

function paperDateRange(papers) {
  const dates = (Array.isArray(papers) ? papers : [])
    .map((paper) => new Date(paper?.published || paper?.updated))
    .filter((date) => !Number.isNaN(date.getTime()))
    .sort((a, b) => a - b);

  if (!dates.length) {
    return "未知";
  }

  const start = formatDate(dates[0]);
  const end = formatDate(dates[dates.length - 1]);
  return start === end ? start : `${start} 至 ${end}`;
}

function analysisText(paper, field, fallback = "大模型未返回该部分内容。") {
  const value = paper?.analysis?.[field];

  if (value) {
    return value;
  }

  if (field === "notRecommendReason") {
    return notRecommendReasonForPaper(paper);
  }

  if (field === "background" || field === "technicalDetails") {
    return paper?.summary || fallback;
  }

  if (field === "experiment") {
    return "摘要中没有足够实验细节。建议打开论文页面后重点查看 experiments/evaluation 部分，确认数据集、指标、基线和消融实验。";
  }

  if (field === "recommendedReadingPath") {
    return "建议先读摘要和引言确认问题，再读方法图或系统架构，随后看实验设置、主要结果和局限讨论。";
  }

  return fallback;
}

function notRecommendReasonForPaper(paper) {
  const score = paperScore(paper);

  if (score >= 60) {
    return "";
  }

  const interest = interestCalibrationForPaper(paper);
  const lowInterestReason = interest.fit === "out_of_scope_domain" || interest.fit === "unclear"
    ? interestReasonForPaper(paper)
    : "";
  const explicit = String(paper?.analysis?.notRecommendReason || "").trim();
  if (explicit && !isGenericNotRecommendReason(explicit)) {
    return lowInterestReason && !explicit.includes("方向适配")
      ? `${lowInterestReason} ${explicit}`
      : explicit;
  }

  const weakDimensionKeys = Object.entries(dimensionLabels)
    .map(([key, label]) => ({ label, score: Math.round(dimensionScore(paper, key)) }))
    .sort((a, b) => a.score - b.score)
    .slice(0, 2)
    .map((item) => item.key);
  const reasons = weakDimensionKeys.map((key) => weakDimensionShortfall(paper, key)).filter(Boolean);

  const qualityReason = reasons.length
    ? reasons.join(" ")
    : "这篇论文目前看不出足够明确的研究增量：问题定义、方法机制、系统可复用性和证据支撑都缺少可核验细节，因此不适合作为本轮重点阅读对象。";
  return lowInterestReason ? `${lowInterestReason} ${qualityReason}` : qualityReason;
}

function isGenericNotRecommendReason(value) {
  return /总分\s*\d+|低于\s*60|主要短板是.*\d+\s*分|建议只在.*再扫读|关键评分维度不足/.test(String(value || ""));
}

function concreteAnalysisSentence(paper, fields, max = 130) {
  const text = fields
    .map((field) => String(paper?.analysis?.[field] || "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ");

  if (!text) {
    return "";
  }

  const sentence = text
    .split(/(?<=[。！？.!?])\s*/)
    .find((item) => item.length >= 18 && !isGenericNotRecommendReason(item))
    || text;

  return sentence.length > max ? `${sentence.slice(0, max)}...` : sentence;
}

function weakDimensionShortfall(paper, key) {
  if (key === "methodNovelty") {
    const detail = concreteAnalysisSentence(paper, ["method", "technicalDetails", "contribution"]);
    return detail
      ? `方法贡献不够清楚，当前描述主要停留在“怎么组织流程/框架”，还看不出可复用的新机制、建模方式或验证算法：${detail}`
      : "方法贡献不够清楚，当前信息更像既有 LLM/RAG/Agent 流程拼装或概念框架，缺少可复用的新机制、建模方式或验证算法。";
  }

  if (key === "evidence") {
    const detail = concreteAnalysisSentence(paper, ["experiment", "limitations"]);
    return detail
      ? `证据支撑偏弱，实验或案例还不足以证明结论能泛化到真实场景：${detail}`
      : "证据支撑偏弱，没有看到足够的数据集、基线、消融、鲁棒性、真实场景案例或可复现线索来支撑结论。";
  }

  if (key === "practicalValue") {
    const detail = concreteAnalysisSentence(paper, ["technicalDetails", "method", "networkUseCase"]);
    return detail
      ? `系统价值不够落地，模块接口、数据流、闭环执行或失败处理还不够具体：${detail}`
      : "系统价值不够落地，模块接口、数据流、闭环执行、部署约束和失败处理没有讲清楚，难以判断能否复用到其他场景。";
  }

  const detail = concreteAnalysisSentence(paper, ["problem", "background"]);
  return detail
    ? `研究问题还不够聚焦，问题边界、可验证目标或关键假设没有充分展开：${detail}`
    : "研究问题还不够聚焦，更像场景方向或业务愿景，缺少清楚的问题边界、可验证目标和关键研究假设。";
}

function compactSentence(value, max = 110) {
  const text = String(value || "").replace(/\s+/g, " ").trim();
  if (!text) {
    return "";
  }

  const match = text.match(/^(.{18,}?[。！？.!?])/);
  const sentence = match ? match[1] : text;
  return sentence.length > max ? `${sentence.slice(0, max)}...` : sentence;
}

function highValueSignalForPaper(paper) {
  const score = paperScore(paper);

  if (score < 70) {
    return "";
  }

  const interest = interestCalibrationForPaper(paper);
  const interestReason = interest.fit === "target_network_autonomy" ? interestReasonForPaper(paper) : "";
  const explicit = String(paper?.analysis?.valueHighlight || "").trim();
  if (explicit) {
    return interestReason && !explicit.includes("方向适配")
      ? `${explicit} ${interestReason}`
      : explicit;
  }

  const topDimensions = Object.entries(dimensionLabels)
    .map(([key, label]) => ({ label, score: Math.round(dimensionScore(paper, key)) }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 2)
    .map((item) => `${item.label} ${item.score} 分`)
    .join("、");
  const reason = compactSentence(paper?.analysis?.whyRecommend, 96);

  const suffix = interestReason ? ` ${interestReason}` : "";
  return reason
    ? `高分信号：${topDimensions || "关键维度较强"}；${reason}${suffix}`
    : `高分信号：${topDimensions || "关键维度较强"}，建议优先核验其方法贡献、系统机制和证据支撑。${suffix}`;
}

async function translatePaper(paper, button, target) {
  if (!ensureApiKey(`请先输入 ${providerLabel()} API Key，摘要翻译必须使用大模型 API。`)) {
    return;
  }

  button.disabled = true;
  button.textContent = "翻译中...";

  try {
    const response = await fetch("/api/translate", {
      method: "POST",
      headers: {
        "content-type": "application/json"
      },
      body: JSON.stringify({
        title: paper.title,
        summary: paper.summary,
        ...llmPayload()
      })
    });
    const data = await response.json();

    if (!response.ok) {
      throw new Error(data.detail || data.message || "翻译失败。");
    }

    target.hidden = false;
    target.textContent = data.translation;
    button.textContent = "重新翻译";
  } catch (error) {
    target.hidden = false;
    target.textContent = `暂时无法翻译：${error.message}`;
    button.textContent = "翻译摘要";
  } finally {
    button.disabled = false;
  }
}

function appendPaperCard(paper, container, options = {}) {
  const report = options.report || state.currentReport;
  const fragment = elements.paperTemplate.content.cloneNode(true);
  const card = fragment.querySelector(".paper-card");
  const analysis = paper.analysis || {};
  const recommended = isRecommendedPaper(paper, report);

  card.classList.toggle("hidden-paper", !recommended);
  setScorePill(fragment.querySelector(".score-pill"), paper);
  fragment.querySelector(".date-pill").textContent = formatDate(paper.published);
  fragment.querySelector(".category-pill").textContent = paperCategoryLabel(paper);
  appendIndustryTagPills(fragment.querySelector(".paper-meta"), paper);
  fragment.querySelector("h3").textContent = paper.title || "未命名论文";

  const authors = fragment.querySelector(".authors");
  authors.textContent = paper.authors?.slice(0, 8).join(", ") || "Unknown authors";

  const sourceOrigin = paper.candidateSourceLabel ? `候选来源：${paper.candidateSourceLabel}` : "";
  const originText = [options.origin, sourceOrigin].filter(Boolean).join(" · ");

  if (originText) {
    const origin = document.createElement("p");
    origin.className = "paper-origin";
    origin.textContent = originText;
    authors.insertAdjacentElement("afterend", origin);
  }

  const tldr = fragment.querySelector(".tldr");
  tldr.textContent = analysis.tldr || "大模型未返回一句话概要。";
  const highValueSignal = highValueSignalForPaper(paper);

  if (highValueSignal) {
    const signal = document.createElement("p");
    signal.className = "high-value-signal";
    signal.textContent = highValueSignal;
    tldr.insertAdjacentElement("afterend", signal);
  }

  const notRecommendReason = notRecommendReasonForPaper(paper);

  if (notRecommendReason) {
    const reason = document.createElement("p");
    reason.className = "not-recommend-reason";
    reason.textContent = `不推荐原因：${notRecommendReason}`;
    tldr.insertAdjacentElement("afterend", reason);
  }
  fragment.querySelector(".abstract").textContent = paper.summary || "";
  fragment.querySelector(".abs-link").href = paper.absLink || paper.id || "#";

  const scoreGrid = fragment.querySelector(".score-grid");
  Object.entries(dimensionLabels).forEach(([key, label]) => {
    scoreGrid.append(createScoreRow(label, dimensionScore(paper, key)));
  });

  const matched = Array.isArray(analysis.matchedKeywords) ? analysis.matchedKeywords : [];
  fragment.querySelector(".keyword-line").textContent = matched.length
    ? `命中关键词：${matched.join("、")}`
    : "未提取到明显关键词，建议人工复核摘要。";

  const guideItems = Array.isArray(analysis.readingGuide) ? analysis.readingGuide : [];
  const readingSection = fragment.querySelector(".reading-section");
  const guide = fragment.querySelector(".reading-guide");
  guideItems.forEach((item) => {
    const li = document.createElement("li");
    li.textContent = item;
    guide.append(li);
  });

  if (!guideItems.length) {
    readingSection.hidden = true;
  }

  const abstractSection = fragment.querySelector(".abstract-section");
  const translateButton = fragment.querySelector(".translate-button");
  const translation = fragment.querySelector(".translation");

  if (!paper.summary) {
    abstractSection.hidden = true;
  } else {
    translateButton.addEventListener("click", () => translatePaper(paper, translateButton, translation));
  }

  fragment.querySelector(".detail-button").addEventListener("click", () => openPaper(paper, {
    from: options.from || "report",
    report
  }));
  container.append(fragment);
}

function appendExplorePaperRow(paper, container) {
  const row = document.createElement("article");
  row.className = "explore-paper-row";
  row.classList.toggle("hidden-paper", !isRecommendedPaper(paper, paper._exploreLatestReport));

  const score = paperScore(paper);
  const tier = scoreTier(score);

  const scoreBox = document.createElement("div");
  scoreBox.className = "explore-score";

  const scoreValue = document.createElement("strong");
  scoreValue.textContent = String(score);

  const tierLabel = document.createElement("span");
  tierLabel.textContent = tier.label;

  scoreBox.append(scoreValue, tierLabel);

  const body = document.createElement("div");
  body.className = "explore-paper-body";

  const meta = document.createElement("div");
  meta.className = "explore-paper-meta";
  const industryTags = industryTagsForPaper(paper);
  const industryText = industryTags.length ? ` · ${industryTags.join(" / ")}` : "";
  meta.textContent = `${formatDate(paper.published)} · ${paperCategoryLabel(paper)}${industryText} · ${paper.candidateSourceLabel || "来源未知"} · ${explorePaperOrigin(paper)}`;

  const title = document.createElement("h3");
  title.textContent = paper.title || "未命名论文";

  const authors = document.createElement("p");
  authors.className = "explore-authors";
  authors.textContent = paper.authors?.slice(0, 5).join(", ") || "Unknown authors";

  const tldr = document.createElement("p");
  tldr.className = "explore-tldr";
  const notRecommendReason = notRecommendReasonForPaper(paper);
  const highValueSignal = highValueSignalForPaper(paper);
  tldr.textContent = notRecommendReason
    ? `不推荐原因：${notRecommendReason}`
    : highValueSignal || paper.analysis?.tldr || paper.summary || "暂无概要。";

  const dimensions = document.createElement("div");
  dimensions.className = "explore-dimensions";
  Object.entries(dimensionLabels).forEach(([key, label]) => {
    const item = document.createElement("span");
    item.textContent = `${label} ${Math.round(dimensionScore(paper, key))}`;
    dimensions.append(item);
  });

  body.append(meta, title, authors, tldr, dimensions);

  const actions = document.createElement("div");
  actions.className = "explore-actions";

  const detail = document.createElement("button");
  detail.className = "detail-button";
  detail.type = "button";
  detail.textContent = "查看分析";
  detail.addEventListener("click", () => openPaper(paper, {
    from: "explore",
    report: paper._exploreLatestReport
  }));

  const link = document.createElement("a");
  link.className = "paper-link";
  link.target = "_blank";
  link.rel = "noreferrer";
  link.href = paper.absLink || paper.id || "#";
  link.textContent = "论文页面";

  actions.append(detail, link);
  row.append(scoreBox, body, actions);
  container.append(row);
}

function renderPaperCards() {
  elements.paperList.textContent = "";
  updatePaperViewTabs();
  const papers = currentVisiblePapers();

  if (!papers.length) {
    const viewName = state.currentPaperView === "hidden" ? "隐藏论文" : state.currentPaperView === "all" ? "全部分析" : "推荐论文";
    showStatus(`${viewName}里暂无论文。可以切换上方视图，或从左侧重新生成推荐列表。`, "warning");
    return;
  }

  hideStatus();

  papers.forEach((paper) => {
    appendPaperCard(paper, elements.paperList, {
      report: state.currentReport,
      from: "report"
    });
  });
}

function openReport(report, options = {}) {
  state.currentReport = report;
  state.currentPaper = null;

  if (!options.keepPaperView) {
    state.currentPaperView = "recommended";
  }

  setActiveView("report");
  const counts = splitReport(report);
  const candidateTotal = report.candidateCount ?? counts.all.length;
  const rangePapers = counts.recommended.length ? counts.recommended : counts.all;
  const rangeLabel = counts.recommended.length ? "推荐论文时间范围" : "候选论文时间范围";
  elements.generateReadingList.disabled = !counts.all.length || state.taskLocked;
  elements.generateReadingList.textContent = readingListActionLabel(report.readingList);
  setReadingListUseOriginalText(report.readingList?.useOriginalText ?? true);

  setHeader({
    eyebrow: "推荐报告",
    title: reportDisplayTitle(report),
    description: `${rangeLabel}：${paperDateRange(rangePapers)}。候选 ${candidateTotal} 篇，推荐 ${counts.recommended.length} 篇，隐藏 ${counts.hidden.length} 篇。`,
    showBack: true
  });
  renderBreadcrumb([
    { label: "推荐列表", onClick: () => showHome() },
    { label: reportDisplayTitle(report) }
  ]);
  setMetricsForReport(report);
  renderPaperCards();
}

function createDetailSection(title, items) {
  const section = document.createElement("section");
  const heading = document.createElement("h4");
  heading.textContent = title;
  section.append(heading);

  const paragraphs = Array.isArray(items) ? items : [{ body: items }];
  paragraphs.forEach((item) => {
    const paragraph = document.createElement("p");

    if (item.label) {
      const label = document.createElement("strong");
      label.textContent = `${item.label}：`;
      paragraph.append(label, document.createTextNode(item.body));
    } else {
      paragraph.textContent = item.body;
    }

    section.append(paragraph);
  });

  return section;
}

function returnToPaperList() {
  if (state.paperReturnView === "explore") {
    showExplore();
    return;
  }

  if (state.paperReturnReport) {
    openReport(state.paperReturnReport, { keepPaperView: true });
    return;
  }

  showHome();
}

function openPaper(paper, options = {}) {
  state.currentPaper = paper;
  state.paperReturnView = options.from || (state.view === "explore" ? "explore" : "report");
  state.paperReturnReport = options.report || state.currentReport || null;
  setActiveView("paper");
  setHeader({
    eyebrow: state.paperReturnView === "explore" ? "论文探索 / 单篇分析" : "推荐报告 / 单篇分析",
    title: paper.title || "论文分析",
    description: `${formatDate(paper.published)} · ${paperCategoryLabel(paper)} · ${interestLabelForPaper(paper)} · 推荐分 ${paperScore(paper)}。`,
    showBack: true,
    backLabel: state.paperReturnView === "explore" ? "返回探索" : "返回报告"
  });

  if (state.paperReturnView === "explore") {
    renderBreadcrumb([
      { label: "论文探索", onClick: () => showExplore() },
      { label: paper.title || "论文详情" }
    ]);
  } else {
    renderBreadcrumb([
      { label: "推荐列表", onClick: () => showHome() },
      {
        label: state.paperReturnReport ? reportDisplayTitle(state.paperReturnReport) : "推荐报告",
        onClick: () => state.paperReturnReport ? openReport(state.paperReturnReport, { keepPaperView: true }) : showHome()
      },
      { label: paper.title || "论文详情" }
    ]);
  }

  hideStatus();
  renderPaperDetail(paper);
  requestAnimationFrame(() => {
    window.scrollTo({ top: 0, behavior: "smooth" });
  });
}

function renderPaperDetail(paper) {
  elements.analysisDetail.textContent = "";

  const header = document.createElement("header");
  header.className = "analysis-detail-header";

  const meta = document.createElement("div");
  meta.className = "paper-meta";

  const score = document.createElement("span");
  score.className = "score-pill";
  setScorePill(score, paper);

  const date = document.createElement("span");
  date.className = "date-pill";
  date.textContent = formatDate(paper.published);

  const category = document.createElement("span");
  category.className = "category-pill";
  category.textContent = paperCategoryLabel(paper);

  meta.append(score, date, category);
  appendIndustryTagPills(meta, paper);

  const title = document.createElement("h3");
  title.textContent = paper.title || "未命名论文";

  const authors = document.createElement("p");
  authors.className = "authors";
  authors.textContent = paper.authors?.slice(0, 12).join(", ") || "Unknown authors";

  const tldr = document.createElement("p");
  tldr.className = "tldr";
  tldr.textContent = analysisText(paper, "tldr", "大模型未返回一句话概要。");

  const actions = document.createElement("div");
  actions.className = "paper-actions";

  const back = document.createElement("button");
  back.className = "secondary-action";
  back.type = "button";
  back.textContent = state.paperReturnView === "explore" ? "返回探索" : "返回报告";
  back.addEventListener("click", returnToPaperList);

  const absLink = document.createElement("a");
  absLink.className = "paper-link";
  absLink.target = "_blank";
  absLink.rel = "noreferrer";
  absLink.href = paper.absLink || paper.id || "#";
  absLink.textContent = "打开论文页面";

  actions.append(back, absLink);
  header.append(meta, title, authors, tldr, actions);

  const sections = document.createElement("div");
  sections.className = "analysis-detail-body";
  const detailSections = [
    createDetailSection("研究重点与方向", [
      { label: "研究重点", body: `${researchFocusLabelForPaper(paper)}（排序校准 ${researchFocusAdjustmentText(paper)} 分）` },
      { label: "重点依据", body: researchFocusReasonForPaper(paper) },
      { label: "兴趣分类", body: interestLabelForPaper(paper) },
      { label: "判断依据", body: interestReasonForPaper(paper) }
    ]),
    createDetailSection("背景与问题", [
      { label: "背景", body: analysisText(paper, "background") },
      { label: "问题", body: analysisText(paper, "problem") }
    ]),
    createDetailSection("方法与技术路线", [
      { label: "核心方法", body: analysisText(paper, "method") },
      { label: "技术细节", body: analysisText(paper, "technicalDetails") }
    ]),
    createDetailSection("贡献、实验与可信度", [
      { label: "主要贡献", body: analysisText(paper, "contribution") },
      { label: "实验与证据", body: analysisText(paper, "experiment") }
    ]),
    createDetailSection("网络价值与局限", [
      { label: "潜在价值", body: analysisText(paper, "networkUseCase") },
      { label: "局限风险", body: analysisText(paper, "limitations") }
    ])
  ];

  const notRecommendReason = notRecommendReasonForPaper(paper);
  if (notRecommendReason) {
    detailSections.push(createDetailSection("不推荐原因", notRecommendReason));
  }

  const highValueSignal = highValueSignalForPaper(paper);
  if (highValueSignal) {
    detailSections.push(createDetailSection("高分信号", highValueSignal));
  }

  detailSections.push(
    createDetailSection("阅读建议与推荐理由", [
      { label: "阅读建议", body: analysisText(paper, "recommendedReadingPath") },
      { label: "推荐理由", body: analysisText(paper, "whyRecommend") }
    ])
  );
  sections.append(...detailSections);

  elements.analysisDetail.append(header, sections);
}

async function confirmCandidates() {
  const selected = state.candidatePapers.filter((paper) => state.selectedCandidateIds.has(paper.id));

  if (!selected.length) {
    showStatus("请至少选择 1 篇候选论文。", "warning");
    return;
  }

  try {
    await analyzeConfirmedPapers(selected);
  } catch (error) {
    resetProgressTimer();
    setTaskLocked(false);
    setTaskStatus(
      `AI 分析失败：${error.message}`,
      "error",
      rememberRecommendationRetry("analysis", error)
    );
  }
}

elements.filters.addEventListener("submit", (event) => {
  event.preventDefault();
  if (state.taskLocked) {
    return;
  }
  fetchCandidates();
});

elements.thresholdInput.addEventListener("input", () => {
  elements.thresholdValue.textContent = elements.thresholdInput.value;
  state.currentThreshold = Number(elements.thresholdInput.value);
});

elements.minRecommendedInput.addEventListener("input", () => {
  state.currentMinRecommended = minRecommendedValue();
});

elements.openQueryDialog.addEventListener("click", () => {
  updateQuerySummary();

  if (typeof elements.queryDialog.showModal === "function") {
    elements.queryDialog.showModal();
  } else {
    elements.queryDialog.setAttribute("open", "");
  }
});

elements.queryClose.addEventListener("click", () => {
  if (typeof elements.queryDialog.close === "function") {
    elements.queryDialog.close();
  } else {
    elements.queryDialog.removeAttribute("open");
  }
});

elements.queryApply.addEventListener("click", () => {
  currentSearchQuery();

  if (typeof elements.queryDialog.close === "function") {
    elements.queryDialog.close();
  } else {
    elements.queryDialog.removeAttribute("open");
  }
});

queryModeButtons.forEach((button) => {
  button.addEventListener("click", () => {
    setQueryMode(button.dataset.queryMode, { sync: button.dataset.queryMode === "builder" });
  });
});

elements.queryText.addEventListener("input", () => {
  setQueryMode("manual", { sync: false });
  localStorage.setItem(storageKeys.query, elements.queryText.value.trim());
  updateQuerySummary();
});

elements.restoreQuery.addEventListener("click", () => {
  setKeywordSelection(defaultQuerySelection());
  setQueryMode("builder", { sync: true });
});

elements.backToReports.addEventListener("click", () => {
  if (state.view === "paper") {
    returnToPaperList();
    return;
  }

  showHome();
});

elements.openRecommendations.addEventListener("click", () => {
  showHome();
});

elements.openExplore.addEventListener("click", () => {
  showExplore();
});

elements.exploreSearch.addEventListener("input", () => {
  state.exploreSearch = elements.exploreSearch.value;
  renderExplorePapers();
});

exploreSortButtons.forEach((button) => {
  button.addEventListener("click", () => {
    state.exploreSort = button.dataset.exploreSort;
    renderExplorePapers();
  });
});

elements.selectAllCandidates.addEventListener("click", () => {
  const allSelected = state.selectedCandidateIds.size === state.candidatePapers.length;
  state.selectedCandidateIds = allSelected
    ? new Set()
    : new Set(state.candidatePapers.map((paper) => paper.id));
  elements.candidateList.querySelectorAll('input[type="checkbox"]').forEach((checkbox) => {
    checkbox.checked = !allSelected;
  });
  updateCandidateActionState();
});

elements.confirmCandidates.addEventListener("click", confirmCandidates);

elements.generateReadingList.addEventListener("click", () => {
  openReadingListDialog(state.currentReport);
});

elements.readingListRegenerate.addEventListener("click", () => {
  generateReadingListForReport(state.currentReadingListReport || state.currentReport, { force: true });
});

elements.readingListDownload.addEventListener("click", downloadReadingListMarkdown);

elements.readingListCopy.addEventListener("click", copyReadingListMarkdown);

elements.readingListSourceToggle?.addEventListener("click", () => {
  if (state.readingListJobId) {
    if (typeof elements.weeklyReportTraceDialog?.showModal === "function" && !elements.weeklyReportTraceDialog.open) {
      elements.weeklyReportTraceDialog.showModal();
    }
    void loadWeeklyReportTrace(state.readingListJobId);
  } else {
    const expanded = !state.readingListSourceExpanded;
    setReadingListSourceExpanded(expanded);
    renderReadingListSourceStatus(state.readingListLiveStatus);
  }
});

elements.weeklyReportTraceClose?.addEventListener("click", () => {
  if (elements.weeklyReportTraceDialog.open) {
    elements.weeklyReportTraceDialog.close();
  }
});

if (elements.weeklyReportTraceReconnect) {
  elements.weeklyReportTraceReconnect.addEventListener("click", async () => {
    if (!state.readingListJobId) return;
    elements.weeklyReportTraceReconnect.disabled = true;
    try {
      const job = await readWeeklyReportJobResponse(`/api/reading-list/jobs/${encodeURIComponent(state.readingListJobId)}`);
      renderWeeklyReportJobProgress(job);
      await loadWeeklyReportTrace(job.jobId);
      showStatus("已刷新当前周报任务状态。", "success");
    } catch (error) {
      renderWeeklyReportJobProgress(state.readingListLatestJob || { state: "running" }, { connectionInterrupted: true });
      showStatus(`仍无法连接服务端：${error.message}。系统会继续查询当前任务，不会创建新任务。`, "warning");
    } finally {
      elements.weeklyReportTraceReconnect.disabled = false;
    }
  });
}

const manualReviewDecisionId = () => (
  typeof globalThis.crypto?.randomUUID === "function"
    ? globalThis.crypto.randomUUID()
    : `manual-${Date.now()}-${Math.random().toString(16).slice(2)}`
);

elements.weeklyReportManualReview?.addEventListener("input", (event) => {
  if (event.target !== elements.weeklyReportManualReviewReason || !state.readingListLatestJob) return;
  renderWeeklyReportManualReview(state.readingListLatestJob);
});

elements.weeklyReportManualReview?.addEventListener("click", async (event) => {
  const itemButton = event.target.closest("[data-manual-review-item]");
  if (itemButton && state.readingListLatestJob) {
    state.manualReviewSelectedItemId = String(itemButton.dataset.manualReviewItem || "");
    state.manualReviewRetryDecision = null;
    renderWeeklyReportManualReview(state.readingListLatestJob);
    return;
  }
  const button = event.target.closest("[data-manual-review-action]");
  if (!button || button.disabled || !state.readingListJobId) return;
  const action = button.dataset.manualReviewAction;
  const review = state.readingListLatestJob?.manualReview;
  const view = weeklyReportManualReviewView(review, state.manualReviewSelectedItemId);
  const selectedItem = view.activeItem || {};
  if (action === "exit_task" && !window.confirm("确认退出当前周报任务？现有草稿和完整 Trace 会保留，但任务不会继续发布。")) return;
  if (action === "skip_paper" && !window.confirm("确认从本期周报移除当前论文？当前稿件不会被采用，系统会移除这篇论文并重新执行横向校准和选稿。")) return;
  if (action === "confirm_evidence") {
    const confirmation = selectedItem.sourceStage === "write_paper_sections"
      ? "确认保留当前这一处稿件表述？该操作不会确认同一稿件的其他问题；全部问题仍需逐项处理，并将决定写入 Trace。"
      : "确认保留当前展示的周报表述？本次确认只放行这些已展示的证据问题，其他质量检查仍会继续，并将决定写入 Trace。";
    if (!window.confirm(confirmation)) return;
  }
  const reason = String(elements.weeklyReportManualReviewReason?.value || "").trim();
  if (action === "include_below_threshold" && reason.length < 8) {
    showStatus("人工纳入需要至少填写 8 个字符的具体理由。", "warning");
    return;
  }
  const existingDecision = state.manualReviewRetryDecision;
  const decisionId = existingDecision
    && existingDecision.jobId === state.readingListJobId
    && existingDecision.itemId === selectedItem.itemId
    && existingDecision.action === action
    ? existingDecision.decisionId
    : manualReviewDecisionId();
  const decision = {
    decisionId,
    itemId: String(selectedItem.itemId || ""),
    action,
    ...(selectedItem.paperId ? { paperId: String(selectedItem.paperId) } : {}),
    ...(action === "include_below_threshold" ? { reason } : {})
  };
  if (action !== "exit_task") {
    state.manualReviewInFlight = {
      jobId: state.readingListJobId,
      decisionId,
      action,
      selectedItem,
      paperId: String(selectedItem.paperId || ""),
      sourceStage: String(selectedItem.sourceStage || review?.stage || ""),
      startedAt: new Date().toISOString()
    };
  }

  const buttons = [...elements.weeklyReportManualReview.querySelectorAll("[data-manual-review-action]")];
  const result = await submitWeeklyReportManualReviewDecision({
    requestDecision: () => readWeeklyReportJobResponse(`/api/reading-list/jobs/${encodeURIComponent(state.readingListJobId)}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(decision)
    }),
    refreshJob: () => readWeeklyReportJobResponse(`/api/reading-list/jobs/${encodeURIComponent(state.readingListJobId)}`),
    onAccepted: (job) => {
      renderWeeklyReportJobProgress(job);
      showStatus(manualReviewDecisionStatusText(action, job), "success");
      void loadWeeklyReportTrace(job.jobId);
    },
    setPending: (pending) => {
      buttons.forEach((item) => { item.disabled = pending; });
    }
  });
  if (result.error) {
    state.manualReviewInFlight = null;
    state.manualReviewRetryDecision = { ...decision, jobId: state.readingListJobId };
    showStatus(`提交管理员决策失败：${result.error.message}。本次选择未提交；恢复连接后可再次操作。`, "error");
    if (result.job) renderWeeklyReportJobProgress(result.job);
    return;
  }
  state.manualReviewRetryDecision = null;
  try {
    const job = result.job;
    renderWeeklyReportJobProgress(job);
  } catch (error) {
    showStatus(`刷新任务状态失败：${error.message}。决策已提交，重新打开页面后会恢复当前任务。`, "warning");
  }
});

elements.weeklyReportTraceCancel?.addEventListener("click", async () => {
  if (!state.readingListJobId) {
    return;
  }
  if (!window.confirm("确认取消当前周报任务？已完成的阶段记录会保留，但未完成的生成不会继续执行。")) {
    return;
  }
  elements.weeklyReportTraceCancel.disabled = true;
  try {
    const job = await readWeeklyReportJobResponse(`/api/reading-list/jobs/${encodeURIComponent(state.readingListJobId)}/cancel`, {
      method: "POST"
    });
    renderWeeklyReportJobProgress(job);
    await loadWeeklyReportTrace(job.jobId);
  } catch (error) {
    showStatus(`取消周报任务失败：${error.message}`, "error");
  } finally {
    elements.weeklyReportTraceCancel.disabled = false;
  }
});

elements.readingListUseOriginalText?.addEventListener("change", () => {
  setReadingListUseOriginalText(elements.readingListUseOriginalText.checked);
});

elements.readingListInlineUseOriginalText?.addEventListener("change", () => {
  setReadingListUseOriginalText(elements.readingListInlineUseOriginalText.checked);
});

elements.readingListCandidateFloor?.addEventListener("input", () => {
  updateReadingListReviewPreview();
});

elements.readingListReviewThreshold?.addEventListener("input", () => {
  updateReadingListReviewPreview();
});

elements.readingListMinSelected?.addEventListener("input", () => {
  updateReadingListReviewPreview();
});

elements.readingListMaxSelected?.addEventListener("input", () => {
  updateReadingListReviewPreview();
});

elements.readingListClose.addEventListener("click", () => {
  stopWeeklyReportAdviceMonitoring();
  resetReadingListTimer();
  resetReadingListStatusTimer();
  if (elements.readingListDialog.open) {
    elements.readingListDialog.close();
  }
});

elements.readingListDialog.addEventListener("cancel", () => {
  stopWeeklyReportAdviceMonitoring();
  resetReadingListTimer();
  resetReadingListStatusTimer();
});

elements.readingListDialog.addEventListener("close", stopWeeklyReportAdviceMonitoring);

window.addEventListener("resize", () => {
  if (elements.readingListDialog.open) {
    adjustReadingListOutputHeight();
  }
});

elements.taskRefreshCandidates.addEventListener("click", () => {
  fetchCandidates({ forceRefresh: true });
});

elements.syncArxiv.addEventListener("click", () => {
  syncArxivLibrary({ force: true });
});

elements.openSyncHistory.addEventListener("click", () => {
  if (typeof elements.syncHistoryDialog.showModal === "function" && !elements.syncHistoryDialog.open) {
    elements.syncHistoryDialog.showModal();
  }

  loadSyncHistory();
});

elements.syncHistoryClose.addEventListener("click", () => {
  if (elements.syncHistoryDialog.open) {
    elements.syncHistoryDialog.close();
  }
});

elements.syncProgressClose.addEventListener("click", () => {
  if (elements.syncProgressDialog.open) {
    elements.syncProgressDialog.close();
  }
});

elements.refreshSyncHistory.addEventListener("click", loadSyncHistory);

function confirmForceArxivFetch() {
  const confirmed = window.confirm(`这会直接连接 export.arxiv.org API 查询${selectedDateWindowLabel()}，可能再次返回 429。确认要继续吗？`);

  if (confirmed) {
    fetchCandidates({ forceRefresh: true, forceArxiv: true });
  }
}

elements.taskForceArxiv.addEventListener("click", confirmForceArxivFetch);
elements.candidateForceArxiv.addEventListener("click", confirmForceArxivFetch);

elements.taskClose.addEventListener("click", () => {
  closeTaskDialog();
  showPausedRecommendationAnalysis();
});

elements.taskDialog.addEventListener("cancel", (event) => {
  if (state.taskLocked) {
    event.preventDefault();
    return;
  }

  showPausedRecommendationAnalysis();
});

async function retryRecommendationOperation() {
  if (state.taskLocked) return;
  const retryOperation = state.recommendationRetryOperation;

  if (retryOperation?.action === "fetch-candidates") {
    await fetchCandidates(retryOperation.options);
    return;
  }

  const retrySession = state.analysisSession;
  if (!retrySession && !state.lastAnalyzePapers.length) {
    throw new Error("没有可重试的候选论文，请重新生成推荐列表。");
  }

  await analyzeConfirmedPapers(retrySession ? retrySession.papers : state.lastAnalyzePapers, retrySession);
}

async function skipCurrentRecommendationPaper() {
  if (state.taskLocked) {
    return false;
  }

  const session = state.analysisSession;
  const paper = currentFailedAnalysisPaper();

  if (!session || !paper) {
    throw new Error("当前没有可跳过的失败论文，请重新生成推荐列表。");
  }

  const apiKeyMessage = `请先设置 ${providerLabel()} API Key，再跳过论文并继续分析。`;
  if (!ensureApiKey(apiKeyMessage)) {
    setTaskStatus(apiKeyMessage, "error");
    return false;
  }

  const title = String(paper.title || paper.id || "当前论文");
  if (!window.confirm(`确认跳过论文“${title}”并继续？已成功完成的论文分析会保留。`)) {
    return false;
  }

  const { skipped } = skipFailedAnalysisPaper(session);
  if (!skipped) {
    throw new Error("当前失败论文已经处理，请刷新任务状态。");
  }

  state.analysisSession = session;
  state.lastAnalyzePapers = [...session.failedPapers];
  hideStatus();
  setTaskStatus(`已跳过“${title}”，正在继续处理其余论文。`, "warning");
  await analyzeConfirmedPapers(session.papers, session);
  return true;
}

$("#resumeAnalysis").addEventListener("click", async () => {
  if (state.taskLocked || !unfinishedAnalysis) return;
  state.analysisSession = unfinishedAnalysis;
  state.recommendationRetryOperation = { action: "resume-analysis" };
  elements.taskRetry.click();
});

elements.taskRetry.addEventListener("click", async () => {
  elements.taskRetry.hidden = true;

  try {
    await retryRecommendationOperation();
  } catch (error) {
    resetProgressTimer();
    setTaskLocked(false);
    setTaskStatus(
      `重试失败：${error.message}`,
      "error",
      rememberRecommendationRetry("analysis", error)
    );
  }
});

elements.taskSkipAnalysisPaper.addEventListener("click", async () => {
  try {
    await skipCurrentRecommendationPaper();
  } catch (error) {
    resetProgressTimer();
    setTaskLocked(false);
    setTaskStatus(
      `跳过后继续失败：${error.message}`,
      "error",
      rememberRecommendationRetry("analysis", error)
    );
  }
});

elements.retryButton.addEventListener("click", async () => {
  elements.retryButton.hidden = true;
  try {
    await retryRecommendationOperation();
  } catch (error) {
    resetProgressTimer();
    setTaskLocked(false);
    if (elements.taskDialog.open) {
      setTaskStatus(`重试失败：${error.message}`, "error", rememberRecommendationRetry("analysis", error));
      return;
    }
    showStatus(
      `重试失败：${error.message}`,
      "error",
      rememberRecommendationRetry("analysis", error)
    );
  }
});

elements.skipAnalysisPaperButton.addEventListener("click", async () => {
  try {
    await skipCurrentRecommendationPaper();
  } catch (error) {
    resetProgressTimer();
    setTaskLocked(false);
    showStatus(
      `跳过后继续失败：${error.message}`,
      "error",
      rememberRecommendationRetry("analysis", error)
    );
  }
});

paperViewButtons.forEach((button) => {
  button.addEventListener("click", () => {
    state.currentPaperView = button.dataset.paperView;
    renderPaperCards();
  });
});

sortButtons.forEach((button) => {
  button.addEventListener("click", () => {
    sortButtons.forEach((item) => item.classList.remove("active"));
    button.classList.add("active");
    state.currentSort = button.dataset.sort;
    renderPaperCards();
  });
});

elements.openApiDialog.addEventListener("click", () => {
  elements.apiKeyInput.value = "";
  renderApiModelOptions(state.runtimeProvider, state.runtimeModel);

  if (typeof elements.apiDialog.showModal === "function") {
    elements.apiDialog.showModal();
  }
});

elements.apiProvider.addEventListener("change", () => {
  renderApiModelOptions(elements.apiProvider.value, modelForProvider(elements.apiProvider.value));
});

elements.apiClose.addEventListener("click", () => {
  elements.apiDialog.close();
});

elements.clearApiKey.addEventListener("click", () => {
  state.runtimeApiKey = "";
  sessionStorage.removeItem(storageKeys.apiKey);
  sessionStorage.removeItem(storageKeys.legacyApiKey);
  updateApiStatus();
  showStatus(`${providerLabel()} API Key 已清除。生成推荐和翻译前需要重新设置。`, "warning");
});

elements.apiForm.addEventListener("submit", (event) => {
  const key = elements.apiKeyInput.value.trim();

  if (!key) {
    event.preventDefault();
    elements.apiKeyInput.focus();
    return;
  }

  state.runtimeProvider = normalizeProviderKey(elements.apiProvider.value);
  state.runtimeApiKey = key;
  state.runtimeModel = elements.apiModel.value;
  sessionStorage.setItem(storageKeys.provider, state.runtimeProvider);
  sessionStorage.setItem(storageKeys.apiKey, state.runtimeApiKey);
  sessionStorage.setItem(storageKeys.model, state.runtimeModel);
  sessionStorage.setItem(providerModelStorageKey(state.runtimeProvider), state.runtimeModel);
  updateApiStatus();
  showStatus(`${providerLabel()} API Key 已加载，可以生成推荐列表。`, "warning");
});

// Defensive cleanup for reports generated by earlier local iterations.
state.reports = state.reports.filter((report) => report && (report.key || report.title));
state.reports = state.reports.slice(0, 20);
updateApiStatus();
showHome();
void checkpoint("get").then(session => {
  if (session && !unfinishedAnalysis && !state.analysisSession
    && !state.reports.some(report => report.key === session.reportKey)) offerResume(session);
}).catch(() => {});
refreshArxivSyncStatus({ autoSync: true });
void restoreActiveWeeklyReportJob();

if (!state.runtimeApiKey && typeof elements.apiDialog.showModal === "function") {
  elements.apiDialog.showModal();
}
