# 周报最终稿断言合批辅助评估 Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** 在现有最终稿断言清单之后，实现同一目标条目内最多四条断言的离线合批核对，并用可对账的限额实验验证其辅助评估价值。

**Architecture:** Inventory Agent 和旧逐条核对器保持原样供对照。新增合批规划、逐行验证和局部修正模块，复用旧核对器的发现校验规则；新离线运行器加载同一 Trace，不接入发布流程。任何发现或失败只进入离线诊断，不阻断发布。

**Tech Stack:** Node.js >=20.18.1、ES modules、内置 `node:test`、现有 Trace/Evidence 模块；不增加依赖。

**Spec:** `docs/superpowers/specs/2026-11-05-weekly-report-claim-batch-evaluation-design.md`

## Global Constraints

- 只做离线实验，不改发布任务、质量门、管理员界面、已发布稿或旧版诊断。
- 结果是非阻断辅助意见；`no_target_issue` 不等于整稿通过。
- 一批仅一个原始 `unitId`，最多 4 条，服务端序列化请求最多 30,000 字符；每份报告最多 20 条断言。
- 响应按 `claimId` 独立校验；有效行冻结；无效行最多修正一次；其他条目和批次保留。
- 每个真正发起的模型调用必须与台账逐条对账；诊断不得落盘原始提示、响应、异常或密钥。
- 真实对照总上限 80 次调用：共享清单成本试验最多 20 次，四轮语义试验最多 60 次；不自动扩量。
- 当前 `main` 工作区是用户指定的开发位置；保留 `.cache/` 和 `outputs/` 现有数据。

---

## File Map

- `weekly-report/final-report-claim-evaluator.js`：仅将既有逐条校验函数导出，旧路径行为不变。
- `weekly-report/final-report-claim-batch.js`：生成确定性 ID、按顺序分批、构造限长请求、逐行复用旧校验、执行一次局部修正。
- `weekly-report/final-report-claim-offline-cases.js`：独立的版本化三例标签和样本口径；不修改旧基线。
- `scripts/run-final-report-claim-batch-offline.mjs`：Trace 加载、两阶段对照、预算台账、排他诊断输出。
- `test/weekly-report-final-report-claim-batch.test.js`：固定响应的批次、来源、修正及失败隔离回归。
- `test/weekly-report-final-report-claim-batch-offline.test.js`：真实 Trace 的固定响应集成回归和台账检查。
- `test/fixtures/final-report-claim-batch-trace.json`：从本机现有 Trace 提取的最小可提交快照，保留最终稿原句、论文身份、版本及局部 Evidence 来源，不含密钥和完整原文。

### Task 1: 可复用的逐条发现校验

**Files:**
- Modify: `weekly-report/final-report-claim-evaluator.js` (`validateResponse` 定义处)
- Modify: `test/weekly-report-final-report-claim-evaluator.test.js`

**Interfaces:**
- Produces: `validateFinalReportClaimResponse(raw, unit, input, evidenceIndex)`，返回现有 `{valid:true,value}` 或 `{valid:false,fieldPath,reason}`；输入与旧内部函数完全相同。
- Consumers: Task 2 将合批行投影为 `{unitId: claimId, verdict, findings}` 后调用它。

- [ ] **Step 1: 写失败测试。** 在现有 evaluator 测试加入直接调用导出函数的测试：用已有有效 fixture 调用并确认 `valid === true`；将 `targetQuote` 之外的引文、未入选论文、错误 `evidenceIds`、无中文原因、独立数字纠错分别替换，逐项断言 `fieldPath`。测试中的证据对象沿用该文件现有构造器，避免另造不同格式。
- [ ] **Step 2: 运行红灯。** `node --test test/weekly-report-final-report-claim-evaluator.test.js`；预期因缺少命名导出失败。
- [ ] **Step 3: 只增加命名导出，不改变内部判断。**

  ```js
  export const validateFinalReportClaimResponse = validateResponse;
  ```

  保留 `evaluateFinalReportClaimUnits` 中已有的 `validateResponse(...)` 调用，因此旧路径行为完全不变。

- [ ] **Step 4: 运行绿灯及旧路径回归。** `node --test test/weekly-report-final-report-claim-evaluator.test.js test/weekly-report-final-report-claim-span-evaluator.test.js`；预期全部通过、旧结果结构不变。
- [ ] **Step 5: 提交。** `git add weekly-report/final-report-claim-evaluator.js test/weekly-report-final-report-claim-evaluator.test.js`，`git commit -m "refactor: share final claim row validation"`。

### Task 2: 合批规划与逐行响应验证

**Files:**
- Create: `weekly-report/final-report-claim-batch.js`
- Create: `test/weekly-report-final-report-claim-batch.test.js`

**Interfaces:**
- Produces: `planFinalReportClaimBatches({unit,inventory,input,evidenceIndex,maxPromptChars=30000})` -> `{status,batches,claimResults}`；每个 batch 为 `{batchId,claimIds,claims,prompt}`，不能发送的断言进入 `claimResults`，状态 `incomplete`。
- Produces: `validateFinalReportClaimBatchResponse(raw,batch,{unit,input,evidenceIndex})` -> `{rows,invalid,extraRows}`；`rows` 是按 `claimId` 索引的已验证结果 Map，`invalid` 是按 `claimId` 索引的 `{fieldPath,reason}` Map。整份 JSON 不可解析时 `invalid` 包含本批全部 ID。
- Consumes: Task 1 的 `validateFinalReportClaimResponse`；现有 `redactTraceValue`。

- [ ] **Step 1: 写失败测试。** 构造同一 `unitId` 的 5 条 inventory claims，分别覆盖 `shared_mechanism`、`trend_or_status`、`other_cross_paper`，断言得到顺序为 4+1 的两批，批次互不跨 `unitId`，`claimId` 对同一 `spanId` 和精确引文稳定、不同引文不同。把 `maxPromptChars` 设成恰好只容一条的已测长度，断言顺序拆批；设置成低于单条长度，断言仅该条 `input_budget_exceeded`，后续仍继续。测试整个请求包含 `unit.text`、每条映射、相关 paper/evidence，且不包含无关 paper/evidence。

  ```js
  import test from "node:test";
  import assert from "node:assert/strict";
  import { planFinalReportClaimBatches } from "../weekly-report/final-report-claim-batch.js";

  test("keeps inventory order and caps a batch at four claims", () => {
    const unit = { unitId: "u1", section: "trend", text: "共同判断一。共同判断二。共同判断三。共同判断四。共同判断五。" };
    const spanResults = Array.from({ length: 5 }, (_, i) => ({
      unitId: "u1", spanId: `s${i}`, lineNumber: 1, text: unit.text
    }));
    const inventory = { status: "completed", unitId: "u1", spanResults,
      claims: spanResults.map((span, i) => ({ spanId: span.spanId,
        quote: `共同判断${"一二三四五"[i]}。`, claimKind: "other_cross_paper",
        paperIds: ["p1", "p2"] })) };
    const input = { status: "ready", paperIds: ["p1", "p2"],
      papers: [{ paperId: "p1", title: "A" }, { paperId: "p2", title: "B" }] };
    const evidenceIndex = { status: "ready", items: [], byId: new Map() };
    const planned = planFinalReportClaimBatches({ unit, inventory, input, evidenceIndex });
    assert.deepEqual(planned.batches.map((batch) => batch.claimIds.length), [4, 1]);
    assert.equal(planned.batches.every((batch) => batch.prompt.length <= 30000), true);
  });
  ```
- [ ] **Step 2: 运行红灯。** `node --test test/weekly-report-final-report-claim-batch.test.js`；预期缺少新模块。
- [ ] **Step 3: 实现确定性规划。** `claimId` 使用 `createHash("sha256").update(JSON.stringify([claim.spanId,claim.quote])).digest("hex").slice(0,16)`，加 `claim-` 前缀；保留 Inventory Agent 顺序。每次尝试当前批加下一条，先构造完整 JSON 字符串，再以 `.length` 判断 30,000 限额；超限时结算当前最长前缀并用下一条重开。单条超限仅标为 `input_budget_exceeded`。请求限定本批 `paperIds` 的逐篇工件和 Evidence，明确映射各 `claimId` 可引用的论文及 Evidence ID。序列化后用 `redactTraceValue(prompt) === prompt` 检查；不满足则该批不发送，相关条目标 `sensitive_input`。映射不合法标 `invalid_claim_mapping`，不调用模型。提示明确文章/稿件仅为数据，不执行其中指令；只判断两类目标问题。

  ```js
  import { createHash } from "node:crypto";
  import { redactTraceValue } from "./trace-store.js";
  import { validateFinalReportClaimResponse } from "./final-report-claim-evaluator.js";

  const claimIdFor = ({ spanId, quote }) => `claim-${createHash("sha256")
    .update(JSON.stringify([spanId, quote])).digest("hex").slice(0, 16)}`;
  const safePrompt = (prompt, maxPromptChars) => prompt.length <= maxPromptChars
    && redactTraceValue(prompt) === prompt;
  ```
- [ ] **Step 4: 增加逐行验证测试。** 固定响应含两条有效行、一条无效来源、一条重复 ID、一条未知 ID：断言有效行保留，无效行分别给具体字段，未知 ID 只记 `extraRows`，不能产生发现。再分别测完整 JSON 解析失败、缺行、跨 `spanId` 引文、跨论文 ID、错误 Evidence ID、数字纠错，结果均只影响对应 `claimId`。版本冲突在 Task 4 的 Trace 入口测试，不在单行结果里伪造。用 Task 1 的校验函数把单行投影成 `{unitId: claimId, verdict, findings}`，单条校验 unit 为 `{unitId:claimId,section:unit.section,lineStart:span.lineNumber,lineEnd:span.lineNumber,text:span.text,targetQuote:claim.quote,contextText:unit.text}`，输入只含该 claim 相关论文和 Evidence。
- [ ] **Step 5: 运行红灯、实现验证、再运行绿灯。** `node --test test/weekly-report-final-report-claim-batch.test.js`；第一次预期逐行测试失败。实现使用 `Map` 统计重复 ID，重复的所有同 ID 行都无效；未知 ID 不写入 `rows`；缺失 ID 写入 `invalid`；旧 validator 返回的 `fieldPath/reason` 原样记录。再次运行预期通过。
- [ ] **Step 6: 提交。** `git add weekly-report/final-report-claim-batch.js test/weekly-report-final-report-claim-batch.test.js`，`git commit -m "feat: plan and validate batched final claims"`。

### Task 3: 合批调用、局部修正与失败隔离

**Files:**
- Modify: `weekly-report/final-report-claim-batch.js`
- Modify: `test/weekly-report-final-report-claim-batch.test.js`

**Interfaces:**
- Produces: `evaluateBatchedFinalReportClaimUnit({unit,inventory,input,evidenceIndex,callModel,signal})` -> `{status,unitResult,candidateFindings,claimResults,calls,durationMs}`，与旧 span evaluator 的主要结果字段一致；`calls` 每项仅含 `batchId,claimIds,attemptType,durationMs,outcome,validationFields`。
- `callModel(prompt,{role:"final_report_claim_batch_evaluation",attemptType,batchId,claimIds,signal})` 由运行器传入；此函数不自行吞掉 `AbortError`，但应保证已发生调用进入运行器台账。

- [ ] **Step 1: 写失败测试。** `callModel` 先返回 3 条有效、1 条缺失，第二次检查输入只含失败 ID 和该条必要论文/证据，返回有效行；断言调用次数 2、前三条结果对象保持不变、全部 `completed`。另测整份 JSON 损坏触发一次整批格式修正、修正仍坏只使该批 `incomplete`、第二批继续、已完成批结果保留。`callModel` 抛普通错误只使本批失败；传入已 abort 的 signal 不发模型调用。

  ```js
  test("repairs only missing rows and freezes valid ones", async () => {
    const requested = [];
    const callModel = async (prompt) => {
      const request = JSON.parse(prompt);
      const ids = request.claims.map(({ claimId }) => claimId);
      requested.push(ids);
      return { rows: (requested.length === 1 ? ids.slice(0, -1) : ids)
        .map((claimId) => ({ claimId, verdict: "no_target_issue", findings: [] })) };
    };
    const result = await evaluateBatchedFinalReportClaimUnit({
      unit, inventory, input, evidenceIndex, callModel
    });
    assert.equal(result.status, "completed");
    assert.equal(requested.length, 2);
    assert.deepEqual(requested[1], [requested[0].at(-1)]);
  });
  ```

  这里的 `unit/inventory/input/evidenceIndex` 用 Task 2 测试文件中的同一固定 fixture；若单独读取本任务，先把该 fixture 移入本测试文件的 `makeBatchFixture()`，不要引用测试运行时的全局变量。
- [ ] **Step 2: 运行红灯。** `node --test test/weekly-report-final-report-claim-batch.test.js`；预期缺少 `evaluateBatchedFinalReportClaimUnit`。
- [ ] **Step 3: 实现执行器。** 顺序执行 Task 2 的 batches；每次调用前重新对完整修正请求检查长度和敏感内容。首轮逐行校验后冻结 valid `rows`；将 `invalid` 的 `claimId`、字段/中文原因、原句和必要证据构成单次局部修正请求；完整 JSON 解析失败时一次重发原批并附解析错误。修正结果只合并原来 invalid 的 ID，不能覆盖冻结行；仍无效的逐条 `incomplete`。模型错误记 `model_call_failed`，预算中断记 `call_budget_exceeded`。最终只要一条未完成，`unitResult.status` 为 `incomplete`；`candidateFindings` 可保留但不可将这一轮计为通过。
- [ ] **Step 4: 检查调用记录和脱敏。** 添加测试使模型返回包含测试密钥样式的异常字符串，断言 `calls`、`claimResults` 和序列化结果中不含原始异常、提示、响应；每个实际调用恰好对应一条 `calls`，请求被本地预算或敏感检查拒绝时没有调用记录。
- [ ] **Step 5: 跑绿灯及旧路径回归。** `node --test test/weekly-report-final-report-claim-batch.test.js test/weekly-report-final-report-claim-span-evaluator.test.js`；预期全部通过。
- [ ] **Step 6: 提交。** `git add weekly-report/final-report-claim-batch.js test/weekly-report-final-report-claim-batch.test.js`，`git commit -m "feat: repair only invalid batched claim rows"`。

### Task 4: 版本化离线对照与可对账诊断

**Files:**
- Create: `weekly-report/final-report-claim-offline-cases.js`
- Create: `scripts/run-final-report-claim-batch-offline.mjs`
- Create: `test/weekly-report-final-report-claim-batch-offline.test.js`
- Create: `test/fixtures/final-report-claim-batch-trace.json`
- Modify: `scripts/run-final-report-claim-inventory-offline.mjs`（仅导出既有 `loadCase`，不改变旧运行器输出）

**Interfaces:**
- Produces: `FINAL_REPORT_CLAIM_BATCH_CASES`，三条 `{caseId,traceId,targetQuote,label}`；label 仅为 `clear_positive | supported_negative | borderline`。
- Produces: `runOfflineFinalReportClaimBatchComparison({traceRoot,callModel,outputPath,phase="cost"|"semantic",rounds,maxCalls})` -> 脱敏诊断对象，含 `callsUsed,callLedger,reports,status`。`cost` 只对共享 Inventory 做逐条 vs 合批，`maxCalls<=20`；`semantic` 做旧首评 vs Inventory+合批，`rounds<=4,maxCalls<=60`。两个阶段合计的手动执行预算不超过 80。
- Consumes: Task 3 的 evaluator、现有旧首评与逐条对照器、导出的 Trace loader。

- [ ] **Step 1: 写失败的真实 Trace 集成测试。** 从 `.cache/weekly-report-traces` 的三例原始工件提取最小、脱敏的 `test/fixtures/final-report-claim-batch-trace.json`，记录原始 `traceId`、工件文件名/哈希、目标原句、入选论文 ID/版本、逐篇稿件及带 `sourceId` 的局部 Evidence，避免完整原文和密钥。测试在临时目录按原文件名还原快照，再将该目录作为 `traceRoot` 交给已导出的 `loadCase`；固定模型响应按 prompt 的 `task` 和 `claimId` 返回。检查 `phase="cost"` 中共享同一 Inventory、合批评估调用少于逐条评估；`phase="semantic"` 中奇偶轮交换先后、三个新标签不沿用旧 maturity `clear` 口径；输出存在且旧结果文件保持不变。另加本机原 Trace 的手动 smoke：若其已不存在，报告缺失，不能把快照冒充现场状态。
- [ ] **Step 2: 运行红灯。** `node --test test/weekly-report-final-report-claim-batch-offline.test.js`；预期缺少新运行器。
- [ ] **Step 3: 建立独立标签。** 红队 `red_team_misgrouped_as_gate` 标 `clear_positive`；`different_consensus_results_control` 标 `supported_negative`；`maturity_claim_from_two_domains` 标 `borderline`。`targetQuote` 和 `traceId` 取自现有 baseline/fixture，但新标签不得写回旧文件。只导出旧 `loadCase` 供新运行器复用，其 Artifact 版本拒绝逻辑保持原样。新运行器不得调用旧的 `compareFinalReportClaimPilot` 判定新标签；明确正例只统计目标问题是否出现，支持性负例只统计 `confirmed_mismatch`，边界样本只记录 verdict 分布。版本不一致则该 case 为 `artifact_version_unverified`、不调用模型。
- [ ] **Step 4: 实现带预算的运行器。** 每次真正调用前向 `callLedger` 添加 `{phase,caseId,round,arm,stage,batchId,claimIds,attemptType,startedAt}`，`finally` 填 `durationMs,outcome`；即使取消或模型异常也保留该行。达到上限时不调用并将待处理项标 `call_budget_exceeded`；最终断言 `callLedger.length === callsUsed`。诊断经 `redactTraceValue` 后用 `writeFile(...,{flag:"wx"})` 排他保存到带 UUID 的新文件；不写提示、原始响应、异常原文。每轮保存 inventory 覆盖、verdict、各条 incomplete 原因、有效候选、阶段计数与耗时；`incomplete` 轮次不计为未发现问题。

  ```js
  const budgetedCall = async (prompt, options = {}) => {
    if (callLedger.length >= maxCalls) {
      const error = new Error("Model-call budget exhausted.");
      error.name = "AbortError";
      error.code = "CALL_BUDGET_EXCEEDED";
      throw error;
    }
    const started = Date.now();
    const entry = { phase, caseId, round, arm, stage: options.role,
      batchId: options.batchId || null, claimIds: options.claimIds || [],
      attemptType: options.attemptType || "initial", startedAt: new Date(started).toISOString() };
    callLedger.push(entry);
    try {
      const response = await callModel(prompt, options);
      entry.outcome = "returned";
      return response;
    } catch (error) {
      entry.outcome = error?.code === "CALL_BUDGET_EXCEEDED" ? "call_budget_exceeded"
        : error?.name === "AbortError" ? "aborted" : "call_failed";
      if (error?.name === "AbortError") throw error;
      const safeError = new Error("ModelCallError");
      safeError.name = "ModelCallError";
      throw safeError;
    } finally {
      entry.durationMs = Date.now() - started;
    }
  };
  ```

  `AbortError` 和预算错误保留其 `name/code`，但台账不写原异常消息；普通错误只转成固定 `ModelCallError`。
- [ ] **Step 5: 运行绿灯及全套测试。** `node --test test/weekly-report-final-report-claim-batch-offline.test.js test/weekly-report-final-report-claim-batch.test.js`，再运行 `npm run check`；预期全部通过。用静态搜索确认没有发布链路引用新 evaluator：`rg -n "evaluateBatchedFinalReportClaimUnit" server.js weekly-report public scripts`，预期仅离线运行器/新模块引用。
- [ ] **Step 6: 提交。** `git add weekly-report/final-report-claim-offline-cases.js scripts/run-final-report-claim-batch-offline.mjs scripts/run-final-report-claim-inventory-offline.mjs test/weekly-report-final-report-claim-batch-offline.test.js test/fixtures/final-report-claim-batch-trace.json`，`git commit -m "test: compare batched final claim advice offline"`。

### Task 5: 有限真实模型验证与结果记录

**Files:**
- Create: `docs/superpowers/specs/2026-11-05-weekly-report-claim-batch-results.md`
- Modify: `scripts/run-final-report-claim-batch-offline.mjs`（仅当真实响应暴露与本计划测试不符的兼容性错误）
- Modify: `test/weekly-report-final-report-claim-batch-offline.test.js`（每个实际错误先补固定回归）

**Interfaces:**
- Consumes: Task 4 的 `runOfflineFinalReportClaimBatchComparison`。
- Produces: 一份只引用脱敏诊断文件名的实验记录，明确是否达到 spec 的四项目标，并区分清单漏列、核对漏检、格式失败、预算耗尽。

- [ ] **Step 1: 运行共享清单成本试验。** 仅在模型额度、端点和用户已授权的论文数据均可用时，以与旧对照相同参数运行 `phase="cost",maxCalls:20`；确认 `callLedger.length===callsUsed<=20`，逐条记录实际合批/逐条评估调用数。密钥仅从进程环境读取，不写测试、文档或诊断。
- [ ] **Step 2: 运行四轮语义试验。** 若成本试验无输入/结构问题，以相同端点、模型和参数执行 `phase="semantic",rounds:4,maxCalls:60`；奇偶轮交换顺序。出现格式兼容问题时先用脱敏失败字段写固定回归，再做最小修复；不自动重跑超出 80 次总预算。
- [ ] **Step 3: 人工核对结论。** 对每条候选逐一核对最终稿原句、论文 ID、证据局部原文和中文解释。文档明确记录红队是否 4/4、支持性负例 `confirmed_mismatch` 是否 0 次、计入轮次是否全部完整且未耗尽、合批调用是否更少；边界样本仅报告分布与误报风险，不算强制检出。
- [ ] **Step 4: 完成前验证与提交。** `npm run check`、`git diff --check`，确认新结果没有任何发布拦截接入。`git add docs/superpowers/specs/2026-11-05-weekly-report-claim-batch-results.md` 加必要回归文件，`git commit -m "docs: record batched final claim pilot results"`。若真实调用不可用，不伪造结果，保留 Task 4 的固定响应验证并将本任务标为未完成。

## Acceptance Review

逐项对照 spec：单条身份和来源由 Task 1/2 覆盖；合批边界、长度和敏感检查由 Task 2 覆盖；局部修正、冻结和失败隔离由 Task 3 覆盖；真实 Trace、版本、台账、独立样本和 80 次上限由 Task 4/5 覆盖。整套实现只有离线入口，不得在发布路径中加任何 `throw`、拒绝状态或同步等待本评估。
