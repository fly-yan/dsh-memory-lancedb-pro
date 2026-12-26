# Roadmap — 补齐 memory-lancedb-pro 的上游能力

> 起点：v0.1.0（2026-12-23）已完成核心记忆闭环：LanceDB 存储、向量 + BM25 混合检索、
> LLM 6 类智能提取、自动捕获/自动召回、作用域隔离、6 个记忆工具。
> 上游基准：CortexReach/memory-lancedb-pro `v1.1.0-beta.11`。
> 目标：把上一轮对照中「只做了一半」和「没迁移」的项按价值分批补齐，每一批都能独立发布、独立验证。

> **TypeScript 迁移说明（2026-12-26）**：源码已从根目录 `index.js`、`client.js`、`lib/*.js` 迁至 `src/index.ts`、`src/client.tsx`、`src/lib/*.ts`（`dist/` 为构建产物）；下文保留各阶段的历史记录与当时使用的旧路径。`vendor/upstream/*.js` 仍是上游编译产物。开发与测试需先运行 `npm run build`（测试从 `dist/` 导入），详见 [README](README.md) 与 [开发参考](docs/DETAIL.md#开发与测试)。

## 优先级总览

| 阶段 | 版本 | 主题 | 规模 | 依赖 |
|---|---|---|---|---|
| P0 | 0.1.x | 召回与生命周期闭环 | S | 无 |
| P1 | 0.2.x | 运维面（导入导出 / 批量操作 / 升级） | M | P0 |
| P2 | 0.3.x | 写入治理（噪声、准入、回声） | M | P0 |
| P3 | 0.4.x | 高级记忆形态（canonical corpus / session / reflection / dreaming） | L | P1、P2 |

---

## P0 — 召回与生命周期闭环（0.1.x）✅ 已完成（v0.1.1，2026-12-23）

把上游已经写好但 v0.1 没接的三块接上。

### P0-1 接入 TierManager
- [x] `lib/service.js` 构造 `createTierManager({...DEFAULT_TIER_CONFIG, ...settings.tier})`
- [x] 在 `recall()` 后（手动召回）评估命中条目 + 该 scope 最近 100 条的 tier 迁移，写回 `metadata.tier` / `tier_updated_at`（只写实际迁移的条目，返回结果同步新 tier）
- [x] 自动召回是否参与迁移做成开关 `tierMaintenanceOnAutoRecall`（默认 false；开启时注入后异步 `recordAutoRecall()`）
- **验收**：单测覆盖 peripheral→working→core 晋升与降级；`memory_recall` 返回的 `tier` 随访问次数变化。
- **完成情况**：`test/service.test.mjs` 的 P0-1 用例覆盖晋升（peripheral→working→core）、降级（被命中的与仅随最近窗口预加载的条目）以及 `recordAutoRecall`；均通过真实 LanceDB + decayEngine + TierManager。

### P0-2 跨轮重复 / 低质召回抑制
- [x] 迁移上游 `recallHistory` / pendingRecall / tier1 抑制策略的最小集：同一记忆连续被自动召回时降权或跳过
- [ ] 记录每条召回的使用反馈（下一轮是否被再次引用）——后续阶段再做
- **验收**：单测模拟连续 3 轮同一 query，第 2/3 轮注入的相同记忆被抑制；不误伤新 query。
- **实际交付（v0.1.1）**：`lib/recall-policy.js`。同一会话连续轮次（间隔 ≤1 turn）出现同一归一化 query 时，已在该连续串中注入过的 id 不再注入（有其它候选则顺位补位，没有则整轮跳过）；新 query、间隔 >1 turn、不同 session 均不抑制。**不是**上游完整 tier1 的降权/反馈闭环——低质反馈部分未做。
- **验收证据**：`test/recall-policy.test.mjs`（7 条）与 `test/plugin-hooks.test.mjs` 的 P0-2 用例。

### P0-3 召回管线可观测
- [x] `memory_recall` 输出检索诊断摘要（vector/bm25 命中数、rerank 模式/输入/输出、fallback、failureStage、耗时）
- [x] 自动召回在 debug 日志打印注入条数/候选数、id 列表、turn、被抑制数、耗时；失败日志带 failureStage
- **验收**：`memory_stats` 增加上一轮检索诊断字段；日志可定位超时阶段。
- **完成情况**：`memory_recall` 结果带 `diagnostics`；`memory_stats` 带 `lastRecall`；失败时 `service.lastRecallDiagnostics` 记录 `errorMessage` / `failureStage` 后仍抛出。证据：`test/service.test.mjs` 的 P0-3 用例。

**P0 回归结果（2026-12-23）**：`npm test` 42/42 通过（原 28 条 + P0 新增 14 条）。

## P1 — 运维面（0.2.x）✅ 已完成（v0.2.0，2026-12-23）

上游 `memory-pro` CLI 在 DSH 里没有对应物；本次用 DSH `commands` 服务注册全局命令 `/memory-pro`（`ctx.commands.register`），
数据层复用上游 `MemoryStore` 现有方法（`list` / `importEntry` / `delete` / `hasId` / `patchMetadata`），不新增存储格式。
实现位于 `lib/args.js`、`lib/maintenance.js`、`lib/commands.js`。

### P1-1 导入 / 导出
- [x] JSON / JSONL 导出（默认全 scope、无 1000 行截断；显式 `--limit` 才截断）
- [x] 导入时校验 schema，保留 id/scope/timestamp/importance/metadata，支持 `--dry-run`
- **验收**：导出→删除库→导入后条目数、id、text、timeline 一致；跨 scope 导出不丢非 global 数据。
- **完成情况**：导出用 `fetchAllEntries()` 按 500 行分页读完（`test/maintenance.test.mjs` 用 1200 行假 store 验证三页无截断）；`--format json|jsonl`、`--output <file>`。导入支持 `{memories:[...]}`、裸数组、JSONL；已有 id 跳过（幂等），缺失 id 生成 UUID；无效条目计数并报前 20 条原因。`--scope` 覆盖所有条目 scope，否则保留每条原 scope。round-trip 断言 id/text/scope/timestamp/importance/metadata 全等。

### P1-2 批量删除 / 清理
- [x] `delete <id|prefix>`、`delete-bulk --scope --before --dry-run`
- [x] 高风险操作必须先预览、再显式 `--apply` 才执行（默认 dry-run）
- **验收**：无过滤条件的批量删除被拒绝；dry-run 不写库。
- **实现说明**：原计划的 DSH `approval` 交互经 `cordis_inspect` 核对不可用于此处——`ctx.approval.request()` 要求存在 open turn 且需要 `toolName`，而 slash command 在 turn 之外执行；因此改为「先跑 dry-run 预览，再加 `--apply` 执行」的显式确认门。`delete-bulk` 强制要求 `--before` 和/或 `--category` 作为收窄条件（否则直接报错），作用域限定在一个 `resolveScope()` 结果内；`--limit` 可再限制执行条数。

### P1-3 升级与重嵌入
- [x] `upgrade`（legacy metadata → smart metadata，支持 `--no-llm`、`--dry-run`、`--limit`、`--scope`、`--batch-size`）
- [x] `reembed --source-db <old>`：**只允许新 dbPath**，拒绝原地强制（无 `--force`）；保留 id/scope/timestamp/metadata；`--dry-run`、`--skip-existing`、`--limit`、`--batch-size`
- **验收**：fixture 旧库升级后语义字段完整；reembed 后向量维度正确且行数不变。
- **完成情况**：`upgrade` 复用上游 `createMemoryUpgrader()`；`--no-llm` 传入 null LLM；`--dry-run` 只 `countLegacy`。`reembed` 用 `loadLanceDB()` 直接只读源库，目标为当前 `dbPath`；源/目标 realpath 相同即拒绝；批量 `embedBatchPassage()` 后用 `importEntry` 写回，缺 scope 的行计入 `scopeless` 跳过。证据：`test/maintenance.test.mjs` 的 upgrade / reembed 用例。

### P1-4 统计与列表的 CLI 化
- [x] `list / search / stats` 对齐现有 `memory_list / memory_recall / memory_stats`（同一 service 方法）
- **验收**：CLI 与工具输出同源。
- **完成情况**：`/memory-pro list|search|stats` 直接调用 `service.listMemories / recall / stats`；`search` 同时打印 `lastRecallDiagnostics` 摘要。

**P1 回归结果（2026-12-23）**：`npm test` 56/56 通过（P0 后 42 条 + P1 新增 14 条）。

## P2 — 写入治理（0.3.x）✅ 已完成（v0.3.0，2026-12-24）

### P2-1 噪声原型库
- [x] 构造 `NoisePrototypeBank` 并传入 `SmartExtractor({ noiseBank })`
- [x] 提供 `filterNoiseByEmbedding` 开关（默认跟随 smartExtraction；配置项 `noisePrototypes`，默认 true）
- **验收**：相似噪声句被嵌入预过滤拦截；阈值/开关有测试。
- **完成情况**：`noisePrototypes !== false` 时构造 bank（init 失败仅 debug 日志，不阻断启动）；自动捕获在抽取前调用 `filterNoiseByEmbeddingWithIndices()`，全部被滤则本轮不调用模型、清空缓冲。**注意**：`embedding.mode: local` 的哈希向量没有语义几何，原型过滤只在配置真实 OpenAI 兼容 embedding 时有效；哈希模式下仅近字面重合才会命中，需在 README 说明。

### P2-2 准入控制（admission control）
- [x] 透传 `admissionControl` 配置并构造 `createAdmissionController`
- [x] 拒绝审计写本地 JSONL（`admissionRejectionAuditWriter` 等价物）
- **验收**：重复/低质候选被拒；审计文件落盘；关闭时行为与 v0.1 一致。
- **完成情况**：`config.js` 的 `normalizeAdmissionControl()` 只保留上游认可键；service 用 `normalizeAdmissionControlConfig()` 归一化，默认 `enabled:false` 保持 v0.1 行为；开启时把 `admissionConfig`、`admissionController`、`onAdmissionRejected`(JSONL 审计 writer) 一同传给 `SmartExtractor`。审计路径遵守上游 `resolveRejectedAuditFilePath()`（`admissionControl.rejectedAuditFilePath`，否则 `<dbPath>/../admission-audit/rejections.jsonl`），仅 `persistRejectedAudits: true` 时写入；写入失败只 warn。

### P2-3 回声 / 边界 / 策略
- [x] `ManualEchoLedger` 接入手动 store 与抽取，抑制「刚手动写入的文本又被自动抽取重复入库」
- [x] `workspaceBoundary`、`extractionPolicy`、`extractionThrottle` 配置透传
- **验收**：手动写入后同一文本的自动捕获被去重；策略 `none` scope 零 LLM 调用。
- **完成情况**：`manualEchoGuard`（默认 true）时 service 的 `storeMemory` 记录、`updateMemory`/`forgetMemory` 更新 ledger；`_storeFallback` 写入前检查 `manualEchoLedger.match()` 丢弃回声；extractor 配置传入 `manualEchoLedger`。`extractionPolicy` 按 scope/glob 解析，`none` 时 `captureTurn` 直接返回 `policy-none`、零 LLM 调用。`extractionThrottle.maxExtractionsPerHour`（默认 30）用上游 `createExtractionRateLimiter` 实现，限流时 `captureTurn` 返回 `throttled` 并保留缓冲；**仅在模型给出可用结果后计入额度**。`workspaceBoundary.userMdExclusive` 透传给 extractor，并在 `recall()` 用 `filterUserMdExclusiveRecallResults()` 过滤召回结果。

**P2 回归结果（2026-12-24）**：`npm test` 63/63 通过（P1 后 56 条 + P2 新增 7 条）。

## P3 — 高级记忆形态（0.4.x）✅ 已完成（v0.4.0，2026-12-24）

> DSH API 调研结论（供后续维护）：会话日志事件通过 `ctx.on('session/event', (session, event))`，压缩摘要事件为 `event.type === 'compaction/summary'`，`event.data.summary` 是摘要文本、`compactionId` 是幂等键；`compaction/summary` 携带 `provider/model/shadowedRange/usage` 等。DSH 没有 `session/end` 事件，会话收尾用 `agent/disposed`（在 registry 移除、driver 静止后触发，`payload.agent.session.deriveMessages()` 仍可用）。工作区目录由 `ctx.get('workingDirectory').get(session)` 取，缺失时回退 `session.header.cwd`。

### P3-1 Canonical corpus
- [x] 索引工作区 `MEMORY.md` / `memory/**.md`，保留路径、行号、内容 hash
- [x] 增量同步（`syncOnSearch`），写入需显式开启
- **验收**：修改文件后索引更新；引用返回 path + 行范围。
- **完成情况**：`lib/corpus.js` 包装上游 `CanonicalCorpusIndexer`，用合成 workspace 列表喂给它；`includeSessionTranscripts` 强制 false（OpenClaw session 目录在 DSH 不存在）；`canonicalCorpus.enabled` 显式开启后才构造。`recall` 在检索前 `syncOnSearch`（受 `syncIntervalMs` 节流），返回项带 `corpus/path/startLine/endLine/workspace`。命令 `corpus status|sync [--force]|read <path> [--from n] [--lines n]`。测试：`test/p3.test.mjs` P3-1 两条（新建索引、修改后增量同步与行范围、非 md 忽略、未变 chunk 计数、read）。**限制**：语料统一写入 `global` scope（上游 `memoryScopeForAgent('main')` 的规则），`scopeMode: agent` 下不会自动隔离；workspaces 只接受显式绝对路径或 process.cwd() 回退。

### P3-2 Session memory
- [x] 轮次压缩后写 session summary 记忆（`metadata.type = session-summary`），默认关闭
- **验收**：开启后新会话可召回摘要；不挤占普通记忆 tier。
- **完成情况**：`sessionMemory.enabled` 默认 false；开启后注册 `session/event` 监听 `compaction/summary`，调 `service.captureSessionSummary({sessionId, agentId, summary, compactionId})` → 一条 `category: fact`、`memory_category: patterns`、`tier: peripheral`、`type: session-summary` 的记忆（含 compactionId/sessionId/agentId/date）；同一 compactionId 第二次返回 `duplicate`。tier 维护过滤 `type === session-summary`，不参与晋升/降级。测试：P3-2 三条（存储/幂等/可召回/默认关闭/hook 实际落库）。

### P3-3 Reflection / self-improvement
- [x] 会话结束提炼反思并回灌；对齐上游 `self_improvement_*` 工具
- **验收**：反思记忆可被召回且可追溯来源。
- **完成情况**：`memoryReflection.enabled` 默认 false；开启后 `agent/disposed`（`onSessionEnd !== false`）或 `/memory-pro reflect [--scope s]` 用当前 LLM 生成含全部上游标题的反思 Markdown，经 `storeReflectionToLanceDB()` 落库（`category: reflection`、含 slices/eventId）。LLM 或落库失败只记日志。`lib/self-improvement.js` 移植上游 3 工具：`self_improvement_log`（写 `.learnings/LEARNINGS.md` 或 `ERRORS.md`，ID 如 LRN-YYYYMMDD-001）、`self_improvement_review`（总数/pending/high/promoted 与限额）、`self_improvement_extract_skill`（生成 `skills/<name>/SKILL.md` 脚手架并标记 `promoted_to_skill`）。修复了上游提取条目时 `m` 标志导致只匹配标题行的正则问题（改为单行 `$` 语义）。测试：P3-3 三条。**注意**：`memoryReflection` 曾与 `smartExtraction:false` 冲突——现在 LLM 客户端在「smartExtraction 开或 memoryReflection 开」时都会构建，但 SmartExtractor/噪声库/准入仅 smartExtraction 开时构建。

### P3-4 Dreaming
- [x] 定期离线整合（合并近重复、生成高层摘要），定时任务需用户显式开启
- [ ] dry-run 可见合并计划；应用后可回滚（**未实现**，见下）
- **完成情况**：`dreaming.enabled` 默认 false 时构造并持有 `createDreamingEngine(...)`；`/memory-pro dream [--scope s] [--all]` 调 `runSweep()`，结果写 `memory_stats.advanced.dreaming.lastSweep`；`autoIntervalMinutes > 0` 时 `setInterval`（unref，卸载 clearInterval）。light phase 用真实向量相似度去重归档；deep/rem 需满足各自阈值。测试：P3-4 两条（真实去重归档、disabled 报错）。**未完成项**：dreaming 的 dry-run 预演/回滚上游引擎不提供，本轮未自行实现；执行 sweep 前请 `/memory-pro export` 备份。另外 light phase 的去重依赖真实语义向量，`embedding.mode: local` 哈希向量只有近乎相同文本的 cosine 才会 ≥ 阈值。

## P4 — 配置 UI（0.5.x）✅ 已完成（v0.5.0，2026-12-24）

> 起因：P0–P3 只有 YAML 配置，用户要求把配置做成 DSH 里的界面。

### P4-1 侧边栏入口 + 配置页 + 原生插件页槽位
- [x] `client.js` 注册 `sidebar.panellist`（id `memory-lancedb-pro`，label「长期记忆」，order 31）
- [x] `main`（key `memory-lancedb-pro`）主面板配置页；`plugins.bundle.config`（key `dsh-memory-lancedb-pro`）同一页嵌入「插件」页
- [x] 分组表单 + 状态卡片；只提交改动字段；API Key不回显；保存走 `ctx.configEditor.edit(entry, change)`；Host 侧白名单校验与同源/connection.admit 鉴权
- [x] `lib/settings-bridge.js`：`/api/memory-lancedb-pro-settings/describe`、`/save`，通过 `ctx.inject(['webServer'], …)` + `sctx.effect(() => webServer.register(route))` 注册
- **验收**：client 槽位注册断言、路由 describe/save/错误/鉴权/只读降级、`index.apply` webServer 路由集成；共 7 条新测试（总 80）。
- **完成情况 / 证据**：`test/settings-bridge.test.mjs` 7 条全过；`cordis_inspect` 客户端 `sidebar.panellist` occupants 中确认 `memory-lancedb-pro` active=true，order=31。**运行中 Host 热重载限制**：`client.js` 已由客户端热更新生效；Host 新桥接代码在现有应用进程里因 ESM 缓存未重新执行（`memory_stats.version` 仍报 0.4.0，subagent 同样），需重启一次 DSH 应用后 bridge 才会生效，随后点「长期记忆」即可。由于桌面 CUA 授权超时未能实际点击页面验证；`index.apply` 的 HTTP 假请求集成测试已覆盖 bridge 行为。重启后若页面提示无法连接 Host，请先确认这一项。
- **未做**：自定义主题以外皮肤、密钥管理 UI（API Key 写入仍建议走 DSH 凭据 `apiKeyEnv`）、多 profile 切换。

## P5 — 国产 Embedding 预设（0.6.x）✅ 已完成（v0.6.0，2026-12-25）

> 用户要求「优先适配国产的 embedding」：默认提供国产服务商的一行配置。

- [x] `lib/embedding-presets.js`：8 个 OpenAI 兼容预设（`dashscope` / `siliconflow` / `zhipu` / `ark` / `hunyuan` / `modelscope` / `ollama` / `xinference`），国产云按国产优先排序，含默认 baseURL/model/dimensions/apiKeyEnv。
- [x] `embedding.provider` 选用预设后自动填充缺失字段；显式 `baseURL/model/dimensions/apiKeyEnv/apiKey` 优先；`dashscope`/`zhipu` 自动补 `requestDimensions`。
- [x] `mode: auto` 下「预设需要 Key 但未解析到」→ 回退本地哈希并警告（不拿假 Key 打远端）；`ollama`/`xinference` 免 Key 远端。
- [x] 设置页 `embedding.provider` 下拉列出预设（含默认模型/维度/Key 变量），新增 `requestDimensions` 字段；`memory_stats.embeddingProvider`。
- **验收证据**：`test/embedding-presets.test.mjs` 6 条；总测试 86/86；README「国产 Embedding 预设」表。
- **注意**：模型名/维度以截至 2026-12-25 的公开文档为准。阿里云百炼官方 OpenAI 兼容页已核对 `text-embedding-v4` 默认 1024 维（可选 2048/1536/1024/768/512/256/128/64），并记下新增的专属域名（`https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1`，默认用通用域名即可）；智谱官方 embedding-3 页核对为 256–2048 维（默认 2048，本预设选 1024 并发送 dimensions）；其余模型名/维度来自公开检索与常见配置（Ark 模型需按控制台可用 Model ID/接入点覆盖，ModelScope 换模型需同步改 dimensions）。

## 明确不做 / 暂缓

- OpenClaw 专属宿主集成（native memory provider runtime、dreaming bridge、protected transcript recall）：与 DSH API 不兼容，除非有明确需求。
- OpenAI Codex OAuth 登录（`llm.auth: "oauth"` / `memory-pro auth login`）：明确不做。DSH 已统一模型凭据，`llm.mode: dsh` 与 `llm.mode: openai` + `apiKeyEnv` 已覆盖；若要用 ChatGPT/Codex 额度，请在 DSH 侧配置 provider，而不是由本插件自带 OAuth。
- Redis 跨机锁：单机多进程由 `proper-lockfile` 覆盖；多机共享目录需求出现后再评估。

## 全局质量要求

- 每个阶段新增对应 `test/*.test.mjs`；`npm test` 必须全绿。
- 改动上游内核时优先通过配置/参数透传，不 fork 上游逻辑；确需修改时在 `vendor/upstream/` 补丁处注明。
- 涉及 DSH 扩展点（`ctx.commands`、`ctx.sessions`、`ctx.storage`）先用 `cordis_inspect` 核对实际可用 API，再写代码。
- 新能力在 live profile 安装后，用真实工具调用验证一次再勾选完成。
