# Changelog

## Unreleased — TypeScript 迁移

- Host 适配层、工具与设置桥迁至 `src/index.ts`、`src/config/schema.ts` 与 `src/lib/*.ts`，客户端迁至 `src/client.tsx`；`tsc` 输出 Host 构建产物，`esbuild` 将客户端打包为 `dist/client.js`。
- `package.json` 入口改为 `dist/index.js`：`main`、`exports.types`、`exports["."]` 与 `./client` 均指向构建产物。源码、测试与构建产物已分离，`dist/` 不纳入版本控制。
- 测试改为从 `dist/` 导入构建产物，保持 86 条测试；`prepublishOnly` 与 GitHub Actions 发布工作流都会验证类型、构建和测试。开发时请依次运行 `npm run typecheck && npm run build && npm test`。
- 设置页配置白名单与 defaults 集中到 `src/config/schema.ts`；运行时归一化仍在 `src/lib/config.ts`。
- 更新 README、docs/DETAIL.md 与 ROADMAP.md 中的 TypeScript 源码路径和开发命令；`package.json` 的 `files` 增加 `CHANGELOG.md`，发布包将包含本文件。

## 0.6.0 — P5 国产 Embedding 预设（优先适配）

- 新增 `lib/embedding-presets.js`：8 个 OpenAI 兼容的国产服务商预设，按国产优先排序：
  `dashscope`（阿里云百炼，`text-embedding-v4`，1024 维，base `https://dashscope.aliyuncs.com/compatible-mode/v1`，`DASHSCOPE_API_KEY`）、
  `siliconflow`（硅基流动，`BAAI/bge-m3`，1024 维，`https://api.siliconflow.cn/v1`，`SILICONFLOW_API_KEY`）、
  `zhipu`（智谱，`embedding-3`，1024 维，`https://open.bigmodel.cn/api/paas/v4`，`ZHIPU_API_KEY`）、
  `ark`（火山方舟，`doubao-embedding-large-text-250515`，2048 维，`https://ark.cn-beijing.volces.com/api/v3`，`ARK_API_KEY`）、
  `hunyuan`（腾讯混元，`hunyuan-embedding`，1024 维，`https://api.hunyuan.cloud.tencent.com/v1`，`HUNYUAN_API_KEY`）、
  `modelscope`（魔搭，`Qwen/Qwen3-Embedding-8B`，4096 维，`https://api-inference.modelscope.cn/v1`，`MODELSCOPE_API_KEY`）、
  `ollama`（本地，`bge-m3`，1024 维，`http://127.0.0.1:11434/v1`，免 Key）、
  `xinference`（本地，`bge-m3`，1024 维，`http://127.0.0.1:9997/v1`，免 Key）。
- 配置只写 `embedding.provider: 'dashscope'`（或任一 preset）即可：`baseURL`/`model`/`dimensions`/`apiKeyEnv` 自动填充；显式字段始终优先。`dashscope`/`zhipu` 预设会把 `requestDimensions` 自动设为 `dimensions`，让 API 按指定维度输出。默认 `embedding.provider` 改为 `auto`、`embedding.model` 默认为空（由预设决定），无预设时仍回退 `text-embedding-3-small`。
- `mode: auto` 下，选了需要 Key 的国产预设但没解析到凭据时，**回退本地哈希向量并打印警告**（不再用假 Key 打远端）；`openai-compatible` 仍可强制远端；`ollama`/`xinference` 免 Key 直接远端。
- `memory_stats` 新增 `embeddingProvider`；设置页 describe 接口新增 `embeddingPresets`，页面 `embedding.provider` 下拉框列出国产预设（含默认模型/维度/Key 变量提示），并新增 `requestDimensions` 字段。
- 新增 `test/embedding-presets.test.mjs` 6 条（总 86 条）；README 增加国产预设表与示例；docs/DETAIL、ROADMAP 更新。
- 为发布 npm：包名由 `@local/memory-lancedb-pro` 改为 **`dsh-memory-lancedb-pro`**（去掉 `private`，补充 repository/homepage/bugs/publishConfig），`cordis.patch.yml`、`client.js`（模块 id 与 `plugins.bundle.config` key）、测试与文档同步改名；本地 desktop profile 已按新包名重新 link 安装并确认 `memory_stats` = 0.6.0。
- 注意：预设里的模型名/维度按截至 2026-12 的公开文档取值（阿里百炼 text-embedding-v4 已核对官方兼容页；智谱 embedding-3 256–2048 维为官方文档）；模型可用性与计费以各控制台为准，可在配置中覆盖 `model`/`dimensions`。

## 0.5.2 — 修复设置桥鉴权：注入 connection.authentication

- 实测报错：`host admission check failed: cannot get property "connection.authentication" without inject`。DSH 的 `connection.admit()` 会读取嵌套服务 `connection.authentication`，Cordis 要求解析 `connection` 的那个上下文显式声明该嵌套依赖。
- `lib/settings-bridge.js` 的注入列表改为 `['webServer', 'connection', 'connection.authentication', 'configEditor']`（与 dsh-free-search 的做法一致），路由在注入后的 `sctx` 上构建，`ctx.get('connection')` 返回的服务代理因此可正常调用 `admit()`。
- 测试新增断言：`inject` 调用参数中包含 `connection.authentication`；其余 80 条保持通过。

## 0.5.1 — 修复配置页「host admission check failed」

- `lib/settings-bridge.js`：设置桥现在通过 `ctx.inject(['webServer', 'connection', 'configEditor'], …)` 在**拥有这些依赖的服务上下文**上构建路由与鉴权，不再直接 `ctx.get('connection')`（在未声明 `connection` 依赖的插件上下文里取用会抛错，被旧代码的宽 catch 吞成“host admission check failed”）。
- 鉴权调用改为 `connection.admit.call(connection, req)`（与 dsh-free-search 一致），并按真实返回值形状判定：`{ peer }` → 放行；`{ rejection: 401|403|503 }` → 返回该状态。`requestRejection` 旧接口同样带 `this` 调用。
- 503 响应把底层异常信息附在 `error` 中（`host admission check failed: <message>`），便于下次直接定位；测试里的连接桩改为类方法（读 `this`），`index.apply` 集成测试继续通过。
- 版本 0.5.1；80 条测试全绿。

## 0.5.0 — P4 配置 UI（侧边栏入口 + 配置页）

- 新增客户端模块 `client.js`（包 `./client` 导出，`dsh.client: { platform: 'web', immediately: true }`），注册：
  - `sidebar.panellist`：左侧列表新增「长期记忆」入口（id `memory-lancedb-pro`，order 31，位于「免费搜索」之后、「MCP 连接器」之前）；
  - `main`（key `memory-lancedb-pro`）：配置页；
  - `plugins.bundle.config`（key `@local/memory-lancedb-pro`）：同样的配置页嵌在「插件」页该 bundle 详情里。
- 配置页内容：运行状态卡片（embedding 引擎/维度、记忆条数、FTS、智能提取、`/memory-pro` 是否注册、数据库路径、写入权限、上次召回）；基础与开关、Embedding、LLM、检索 retrieval、P2 写入治理、P3 高级形态各分组表单。只列出真正可改的字段；API Key 不回显（只显示已配置/未配置，留空保持）。
- 新增 Host 桥 `lib/settings-bridge.js`：在 `webServer` 上注册两个鉴权 POST 路由 `/api/memory-lancedb-pro-settings/describe` 与 `/save`；同源校验 + DSH `connection.admit` 准入；写入走 `ctx.configEditor.edit(entry, change)`，绝不自行改 profile 的 YAML。保存只发送相对初始表单有变化的字段，嵌套对象按 key 合并、数组整体替换、空 secret 不覆盖已存值；服务端对白名单之外的字段/类型错误返回 400。`describe` 在缺少 `configEditor` 或 entry 时标为只读并说明原因，保存返回 409。
- `memory_stats.version` 变为 0.5.0（`package.json` 同步）；`memory_stats` 没有新增字段（UI 状态走桥的 describe）。
- 新增 `test/settings-bridge.test.mjs`（7 条）：patch 校验/合并、脱敏、路由 describe/save/错误路径、鉴权拒绝、无编辑器只读、client 注册断言、`index.apply` 的 webServer 路由集成。共 80 条测试。
- **注意**：Host 侧新桥接需要重启 DSH 应用后才会在正在运行的进程里生效（纯 Host 模块有 ESM 缓存）；客户端侧 `client.js` 已通过客户端热更新注册成功。重启后打开「长期记忆」即可看到配置页。

## 0.4.0 — P3 高级记忆形态

- **P3-1 Canonical corpus**（`canonicalCorpus.enabled`，默认 false）：复用上游 `CanonicalCorpusIndexer` 索引工作区 `MEMORY.md` 与 `memory/**.md`（`memory/*.txt` 等非 Markdown 忽略）；`workspaces` 为绝对目录列表（默认 `process.cwd()`）。OpenClaw 的 session JSONL 源在 DSH 不适用，强制关闭 `includeSessionTranscripts`。`recall` 返回的语料块带 `corpus: true`、`path`、`startLine`、`endLine`、`workspace`；`syncOnSearch`（默认 true）在每次检索前触发上游增量同步（受 `syncIntervalMs` 节流，未变块不重嵌）。命令：`/memory-pro corpus status|sync [--force]|read <path> [--from n] [--lines n]`。新增 `lib/corpus.js`。
- **P3-2 Session memory**（`sessionMemory.enabled`，默认 false）：监听 DSH `session/event` 的 `compaction/summary`，把 `event.data.summary` 写成一条 `type: session-summary` 的记忆（`memory_category: patterns`、`tier: peripheral`、importance 0.5、含 compactionId/sessionId/agentId/date），同一 `compactionId` 只写一次；仅显式开启时注册。
- **P3-3 Reflection + self-improvement**：
  - `memoryReflection.enabled`（默认 false）：`/memory-pro reflect [--scope s]` 或会话结束（`agent/disposed`、`onSessionEnd`）时，把会话消息交给当前 LLM 生成上游格式的反思 Markdown（含 `## Invariants` / `## Derived` 等节），经上游 `storeReflectionToLanceDB()` 切片为 reflection 记忆落库。LLM/落库失败不阻断会话。
  - 移植上游 `self_improvement_log` / `self_improvement_review` / `self_improvement_extract_skill` 3 个工具（默认随 `selfImprovement.enabled` 注册），写/读工作区 `.learnings/LEARNINGS.md`、`ERRORS.md`，可从学习条目生成 `skills/<name>/SKILL.md` 脚手架并标记 `promoted_to_skill`。新增 `lib/self-improvement.js`、`lib/reflection.js`。
- **P3-4 Dreaming**（`dreaming.enabled`，默认 false）：构造上游 `createDreamingEngine()`（light 去重归档、deep 晋升、rem 模式反思）；命令 `/memory-pro dream [--scope s] [--all]` 手动执行一次 sweep；`dreaming.autoIntervalMinutes > 0`（默认 0，显式开启）时按间隔自动 sweep（unref 定时器，卸载时清理）。统计在 `memory_stats.advanced.dreaming.lastSweep`。
  - 未实现：`dreaming` 的 dry-run 预演与一键回滚（上游引擎本身不提供这两项）；执行前请从 `/memory-pro export` 备份，或先关闭不想执行的 phase。
- `memory_stats` 新增 `advanced`（canonicalCorpus status、sessionMemory、memoryReflection、dreaming、selfImprovement）。
- 新增 `test/p3.test.mjs`（10 条）；共 73 条测试。`memory_stats.version` = 0.4.0。

## 0.3.0 — P2 写入治理

- `noisePrototypes`（默认 true）：构造上游 `NoisePrototypeBank` 传入 `SmartExtractor`；自动捕获在人脑提取前调用 `filterNoiseByEmbeddingWithIndices()`，全部被过滤则本轮不调用模型。`embedding.mode: local` 哈希向量无语义几何，仅近字面重合会命中（真实 embedding 提供语义原型检测）。
- `admissionControl`（默认关闭）：透传 `enabled/preset/utilityMode/weights/rejectThreshold/admitThreshold/utilityVetoThreshold/...`；开启时构造 `createAdmissionController()` 并接 `onAdmissionRejected` 写 JSONL 审计（`rejectedAuditFilePath` 默认 `<dbPath>/../admission-audit/rejections.jsonl`，仅 `persistRejectedAudits: true` 时写）。
- `manualEchoGuard`（默认 true）：`ManualEchoLedger` 接入手动 `memory_store`/`update`/`forget` 与 `SmartExtractor`、兜底捕获。手动写入后同一文本的自动捕获/兜底被去重。
- `extractionPolicy`（scope/glob → `full`/`episodic-only`/`none`）：`none` 直接跳过捕获，零 LLM 调用。
- `extractionThrottle.maxExtractionsPerHour`（默认 30）：用上游 `createExtractionRateLimiter` 滑动小时窗口限流，限流返回 `throttled` 并保留缓冲；仅成功产出计入额度。
- `workspaceBoundary.userMdExclusive`：透传给 extractor，并在 `recall()` 过滤 `USER.md` 保留记忆。
- `memory_stats` 新增 `governance` 摘要（noisePrototypes/admissionControl/audit 路径/策略/限流计数）；`captureTurn` 新增 `policy-none`、`noise-filtered`、`throttled` 状态。
- 新增 `test/governance.test.mjs`（7 条）；共 63 条测试。

## 0.2.0 — P1 运维面（`/memory-pro` 命令）

- 新增 DSH 全局命令 `/memory-pro`（`ctx.commands.register`，缺少 commands 服务的 profile 自动跳过）：
  - `list` / `search <query>` / `stats`：与 `memory_list` / `memory_recall` / `memory_stats` 同源。
  - `export [--scope s] [--category c] [--format json|jsonl] [--output file] [--limit n]`：默认导出全部 scope，500 行分页读完全库（无 1000 行截断）；仅显式 `--limit` 才截断；不含向量。
  - `import <file> [--scope s] [--dry-run]`：支持 `{memories:[...]}` / JSON 数组 / JSONL；校验 schema、跳过已存在 id、保留 id/scope/timestamp/importance/metadata，文本用当前 embedder 重嵌入；无 id 生成 UUID。
  - `delete <id|prefix> [--scope s]`；`delete-bulk [--scope s] [--before date] [--category c] [--limit n] [--apply]`：强制收窄条件（`--before` 和/或 `--category`），默认 dry-run，仅 `--apply` 执行。
  - `upgrade [--scope s] [--dry-run] [--no-llm] [--limit n] [--batch-size n]`：复用上游 `MemoryUpgrader`（legacy metadata → L0/L1/L2 smart metadata）。
  - `reembed --source-db <old> [--dry-run] [--skip-existing] [--limit n] [--batch-size n]`：只读源库、写入当前 `dbPath`；源与目标 realpath 相同直接拒绝（无 `--force`）；保留 id/scope/timestamp/metadata。
- 新增 `lib/args.js`（引号/Windows 路径安全的 tokenizer + flag 解析）、`lib/maintenance.js`、`lib/commands.js`。
- 新增 `test/args.test.mjs`、`test/maintenance.test.mjs`（真实 LanceDB，含 1200 行分页/round-trip/幂等/dry-run/原地 reembed 拒绝），`test/plugin-hooks.test.mjs` 增加命令注册与卸载断言；共 56 条测试。
- 确认 DSH `approval.request()` 要求 open turn，slash command 在 turn 之外不能使用，改用显式 `--apply` 确认门。

## 0.1.1 — P0 召回与生命周期闭环

- **P0-1 TierManager**：`lib/service.js` 构造上游 `createTierManager()`，手动 `memory_recall` 在更新访问计数后，对命中条目 + 该 scope 最近 100 条做衰减评分并执行 tier 晋升/降级，只写回实际发生迁移的 `tier` / `tier_updated_at`。支持 `tier.*` 阈值覆盖。
- **P0-1 自动召回可选生命周期**：新增 `tierMaintenance`（默认 true）与 `tierMaintenanceOnAutoRecall`（默认 false）。开启后者时自动召回在注入后异步 `recordAutoRecall()`（访问计数 + tier 评估），不占注入超时预算。
- **P0-2 重复召回抑制**：新增 `lib/recall-policy.js`。同一会话连续轮次（间隔 ≤1 turn）出现同一归一化 query 时，已在该连续串中注入过的记忆不再注入；若还有新候选则顺位补位，没有新候选则整轮跳过注入。新 query 或超过间隔后重新开始，不抑制。状态随 `agent/disposed` 释放。自动召回候选上限扩为 `autoRecallMaxItems × 3`（最多 20）以支持补位。
- **P0-3 可观测**：
  - `service.lastRecallDiagnostics`：来源、耗时、命中数（vector/bm25/fused/final）、rerank 模式/provider/输入数/输出数、fallback、failureStage、errorMessage；失败时记录后仍抛出。
  - `memory_recall` 输出新增 `diagnostics`；`memory_stats` 输出新增 `lastRecall`。
  - 自动召回 debug 日志增加注入条数/候选数、id 列表、turn、被抑制数、耗时；失败日志带 failureStage。
- 测试从 28 条增至 42 条（新增 `test/recall-policy.test.mjs`，扩展 `service.test.mjs` / `plugin-hooks.test.mjs`）。

## 0.1.0 — 核心迁移

- 将 OpenClaw 插件 `memory-lancedb-pro`（v1.1.0-beta.11）的核心能力迁移为 DSH bundle：LanceDB 存储、向量 + BM25 混合检索、交叉编码器重排配置、LLM 智能提取、自动捕获/自动召回、Weibull 衰减评分、scope 隔离、6 个记忆工具。
- DSH 适配：`llm.mode: dsh` 通过 `ctx.llm.stream()` 使用 DSH 默认模型；无 Key 时 `embedding.mode: auto` 使用本地 512 维词法哈希向量 + BM25。
- 文档：README、ROADMAP、THIRD-PARTY、LICENSE、docs/DETAIL.md。
