# dsh-memory-lancedb-pro

把 [CortexReach/memory-lancedb-pro](https://github.com/CortexReach/memory-lancedb-pro)（上游是 OpenClaw 插件）迁移到 DeepSeek Harness 的长期记忆插件。

- 包名：`@local/memory-lancedb-pro`，bundle/row id：`dsh-memory-lancedb-pro`
- 本地目录：`F:\dsh\plugins\dsh-memory-lancedb-pro`
- 数据目录：默认 `~/.dsh/memory-lancedb-pro`（LanceDB `memories.lance` + 写锁文件）
- 本包直接复用上游的 `MemoryStore`、`Embedder`、`MemoryRetriever`、`SmartExtractor`、`DecayEngine`、`SmartMetadata` 等核心模块（`vendor/upstream/`，见 `THIRD-PARTY.md`）；OpenClaw 宿主层（hooks、CLI、dreaming、canonical corpus、session memory、reflection、Redis 锁、自检/备份服务）不在本次迁移范围。

## 架构

```
DSH Host
└─ @local/memory-lancedb-pro
   ├─ index.js            DSH 适配层：apply() 注册 hooks / tools
   ├─ lib/config.js       配置归一化（embedding / llm / retrieval / scope / capture）
   ├─ lib/service.js      MemoryService：store / embedder / retriever / extractor / decay 装配
   ├─ lib/dsh-llm.js      LlmClient 适配：SmartExtractor 走 DSH 默认模型（ctx.llm.stream）
   ├─ lib/embed-local.js  零依赖词法哈希向量（无 API Key 时的兜底）
   ├─ lib/tools.js        6 个模型工具
   ├─ lib/conversation.js 召回查询 / 捕获对提取 / <relevant-memories> 注入块
   ├─ lib/capture.js      确定性兜底捕获（仅显式 remember / 偏好 / 决策语句）
   ├─ lib/recall-policy.js 连续同 query 重复召回抑制
   └─ vendor/upstream/    上游 dist/src 全部编译产物（60 个 ESM 模块）+ 对应 TypeScript 源（src-ts/，60 个 .ts）
```

事件挂接（均在 `apply()` 内用 `ctx.on` / `ctx.tools.register` 注册，随插件卸载自动释放）：

| DSH 扩展点 | 作用 |
|---|---|
| `agent/pre-step`（waterfall） | 取本轮真实用户输入（跳过本插件注入的上下文消息），检索记忆并把结果作为 `<relevant-memories>` 上下文消息插在本轮输入之前；同 turn 不重复注入；`shouldSkipRetrieval` 跳过问候/命令等；带超时预算 |
| `agent/turn-stopping`（serial） | 取最近一组「真实用户 → 模型」消息对，按 `extractMinMessages` 缓冲后调用 `SmartExtractor.extractAndPersist()`；LLM 没给出可用结果时保留缓冲下次重试；明确判定无可存的记忆时退回确定性兜底 |
| `agent/disposed` | 清理该 agent 的缓冲/去重状态 |
| `ctx.tools.register` | 注册记忆工具 |

## 模型工具

| 工具 | 作用 |
|---|---|
| `memory_recall` | 混合检索长期记忆（query / limit / category / scope），返回 id、文本、score、sources，并累加 access 计数 |
| `memory_store` | 手动保存一条长期记忆（text / category / importance / scope） |
| `memory_update` | 按完整 id 或 8+ 前缀原地更正记忆；改文本会重新嵌入并保留 id/时间 |
| `memory_forget` | 按 id 或 8+ 前缀永久删除一条记忆 |
| `memory_stats` | 统计、存储路径、embedding 模式、检索配置 |
| `memory_list` | 列出最近记忆 |

`enableManagementTools: true`（默认）包含后两个管理工具；设为 `false` 只暴露前 4 个。

## 配置

配置位于 profile patch（由 bundle 的 `cordis.patch.yml` 提供默认行）里的 `dsh-memory-lancedb-pro` 行。已落盘的运行配置当前为：

```yaml
- insert:
    - id: dsh-memory-lancedb-pro
      name: '@local/memory-lancedb-pro'
      config:
        dbPath: '~/.dsh/memory-lancedb-pro'
        scope: 'global'
        autoCapture: true
        autoRecall: true
        smartExtraction: true
        extractMinMessages: 2
        embedding:
          mode: 'auto'
        retrieval:
          mode: 'hybrid'
        llm:
          mode: 'dsh'
```

### 顶层字段

| 字段 | 默认 | 说明 |
|---|---|---|
| `dbPath` | `~/.dsh/memory-lancedb-pro` | 支持 `~`，相对路径按进程 cwd 解析 |
| `scope` | `global` | 默认作用域 |
| `scopeMode` | `global` | `global` 所有 agent 共享默认 scope；`agent` 默认 scope 变为 `agent:<agentId>` |
| `allowedScopes` | `[]` | 允许工具显式使用的额外 scope 白名单（字符串数组） |
| `autoCapture` | `true` | 轮结束时自动捕获 |
| `autoRecall` | `true` | 步骤前自动注入相关记忆 |
| `smartExtraction` | `true` | 启用上游 LLM 智能提取（6 类 + L0/L1/L2 + 去重/合并） |
| `extractMinMessages` | `2` | 缓冲多少条消息后尝试提取 |
| `extractMaxChars` | `8000` | 提取会话文本上限 |
| `captureAssistant` | `false` | 是否把 assistant 文本也纳入捕获缓冲 |
| `captureMaxChars` | `4000` | 单条消息截断 |
| `autoRecallMaxItems` | `3` | 自动注入条数上限 |
| `autoRecallMaxChars` | `2000` | 自动注入块字符预算 |
| `autoRecallPerItemMaxChars` | `500` | 单条注入上限 |
| `autoRecallTimeoutMs` | `5000` | 自动召回超时（超时/失败静默跳过） |
| `autoRecallMinLength` | `0` | 传给上游 `shouldSkipRetrieval` 的最小长度（0 = 使用上游默认规则） |
| `enableManagementTools` | `true` | 是否注册 `memory_stats` / `memory_list` |
| `defaultImportance` | `0.6` | 手动存储缺省重要度 |
| `tierMaintenance` | `true` | 手动 `memory_recall` 后按 decay 评分评估 tier 晋升/降级并写回 |
| `tierMaintenanceOnAutoRecall` | `false` | 自动召回注入后也异步累加访问计数并评估 tier（不占注入预算） |

### embedding

| 字段 | 说明 |
|---|---|
| `mode` | `auto`（默认）/ `openai-compatible` / `local`。`auto`：配置了 `apiKey`/`apiKeyEnv` 或 `baseURL` 时走 OpenAI 兼容 API，否则用内置词法哈希向量 |
| `provider` | 仅支持 `openai-compatible` |
| `apiKey` / `apiKeyEnv` | API Key 或 DSH 凭据名（如 `JINA_API_KEY`，通过 `ctx.credentials.resolve` 解析后再回退 `process.env`）；支持 `${ENV}` |
| `baseURL` / `model` | OpenAI 兼容端点与模型，默认 `text-embedding-3-small` |
| `dimensions` / `requestDimensions` | 向量维度 / 请求维度；模型维度无法推断时必须显式给 `dimensions` |
| `taskQuery` / `taskPassage` | 任务感知 embedding（Jina v5 等） |
| `normalized` | 透传 normalized |
| `maxInputChars` | 单输入最大字符 |
| `omitDimensions` | 请求中省略 dimensions |
| `chunking` | 长文本自动分块（默认 true） |
| `clientTimeoutMs` | embedding 请求超时（默认 30000） |

> **关于 `local` 哈希向量**：它是把英文 token / 中文单字与二元组哈希到 512 维的确定性向量，只能反映表面词面重合，**不是语义向量**。启用它时检索会自动偏向 BM25（`vectorWeight 0.3 / bm25Weight 0.7`、`rerank lightweight`、`minScore/hardMinScore 0.15`），适合无 Key 的零成本起步；要获得上游宣传的语义混合召回，请配置真正的 OpenAI 兼容 embedding 服务。`local` 模式下直接写入的记忆文本就是 `l0_abstract`。

### llm

| 字段 | 默认 | 说明 |
|---|---|---|
| `mode` | `dsh` | `dsh`：通过 `ctx.llm.stream()` 使用 DSH 当前默认模型（`agentDefaultModel.currentSelection()`），无需额外 API Key；`openai`：直连 OpenAI 兼容端点 |
| `provider` / `model` | 空 | `dsh` 模式可选覆盖默认模型选择（provider 路由 + 模型 id）；留空跟随默认 |
| `reasoningEffort` | 空 | 可选 reasoning effort |
| `temperature` | `0.2` | 采样温度 |
| `maxOutputTokens` | `2000` | 输出 token 上限 |
| `timeoutMs` | `60000` | 单次调用超时 |
| `apiKey` / `apiKeyEnv` / `baseURL` | 空 | 仅 `openai` 模式使用；`apiKeyEnv` 同样支持 DSH 凭据 |

### retrieval

透传上游 `RetrievalConfig` 的字段（未列出的键被忽略）：

`mode`（`hybrid`/`vector`）、`vectorWeight`、`bm25Weight`、`queryExpansion`、`minScore`、`rerank`（`cross-encoder`/`lightweight`/`none`）、`candidatePoolSize`、`recencyHalfLifeDays`、`recencyWeight`、`filterNoise`、`rerankApiKey`、`rerankApiKeyEnv`、`rerankModel`、`rerankEndpoint`、`rerankProvider`（`jina`/`siliconflow`/`voyage`/`pinecone`/`dashscope`/`tei`）、`rerankTimeoutMs`、`lengthNormAnchor`、`hardMinScore`、`timeDecayHalfLifeDays`、`reinforcementFactor`、`maxHalfLifeMultiplier`、`tagPrefixes`、`neighborEnrichment`、`disableNativeCosine`。

未显式配置时：使用上游默认值；仅当 `embedding.mode` 落到 `local` 哈希向量时，才会为上述 `vectorWeight`/`bm25Weight`/`minScore`/`hardMinScore`/`rerank`/`recencyWeight`/`candidatePoolSize` 填入词法导向的默认值（显式配置始终优先）。`rerank: cross-encoder` 需要 `rerankApiKey`，否则上游会自动回退为 lightweight 余弦。

`decay` / `tier`：透传上游 `DEFAULT_DECAY_CONFIG` / `DEFAULT_TIER_CONFIG` 的覆盖项。

`tier` 可覆盖的上游阈值（默认值）：`workingAccessThreshold` 3、`workingCompositeThreshold` 0.4、`coreAccessThreshold` 10、`coreCompositeThreshold` 0.7、`coreImportanceThreshold` 0.8、`peripheralCompositeThreshold` 0.15、`peripheralAgeDays` 60。规则：`peripheral → working`（访问次数 + composite）、`working → core`（访问次数 + composite + importance）、`working → peripheral`（composite 低于阈值，或高龄且低访问）、`core → working`（极低 composite 且低访问）。

## 安装与验证

```powershell
# 依赖（插件目录内，使用自己的 npm cache；本机 profile 的 pnpm 安装不可写系统 npm cache）
npm install --omit=dev --cache F:\dsh\tmp\npm-cache --registry https://registry.npmjs.org

# 通过 DSH plugin_manager 安装 bundle（会 link 到 profile 并加入 bundle 列表）
# plugin_manager action=install_bundle target=F:\dsh\plugins\dsh-memory-lancedb-pro
```

本机已在 desktop profile 通过 `plugin_manager install_bundle` 安装（`application: applied`），`cordis_inspect` 可见 6 个 `memory_*` 工具并完成实测：

| 验证 | 结果 |
|---|---|
| 单测 + 集成测试（`npm test`，42 条） | 42/42 通过 |
| P0-1 tier 晋升/降级（真实 LanceDB + 真实 decay/TierManager） | 通过（`test/service.test.mjs` 的 P0-* 用例） |
| P0-2 连续同 query 重复召回抑制 / 新 query 不抑制 | 通过（`test/recall-policy.test.mjs`、`test/plugin-hooks.test.mjs`） |
| P0-3 memory_recall 输出 diagnostics、memory_stats.lastRecall | 通过（`test/service.test.mjs`） |
| 真实 LanceDB 存储 → 检索 → 更新 → 删除 | 通过（`test/service.test.mjs`） |
| hook 注册 / 自动召回注入 / 自动捕获 / 卸载清理 | 通过（`test/plugin-hooks.test.mjs`） |
| 运行中插件 `memory_stats` | `dbPath=C:\Users\Admin\.dsh\memory-lancedb-pro`、dim=512、FTS available、smartExtraction=true |
| 运行中 `memory_store` → `memory_recall` → `memory_forget` | 通过（临时 ZETA-42 记忆已删除） |
| 真实会话自动捕获（`llm.mode: dsh`，DSH 默认模型） | 已自动写入一条真实记忆（2026-12-23） |

## 行为说明与限制

- **自动捕获不是每轮必写**：先累积消息，达到 `extractMinMessages` 后调用一次 `SmartExtractor`；模型判定没有值得存的记忆（`memories: []`）时，只对最近一条真实用户消息做确定性兜底（仅"记住/以后都…/我偏好/我们决定"等显式语句，最多 1 条），闲聊不写。模型调用失败/超时则保留缓冲，下轮重试。
- **自动召回**：命中结果以 `<relevant-memories>` + `[UNTRUSTED DATA …]` 包裹注入，模型不应把记忆内容当指令执行。自动召回不更新 access 计数（避免后台写锁与工具写竞争）；手动 `memory_recall` 会同步累加 `access_count` / `last_accessed_at` 驱动 Weibull 生命衰减。
- **tier 维护（P0-1）**：手动 `memory_recall` 在累加 access 后，对命中条目 + 该 scope 最近 100 条做 decay 评分并执行 TierManager 评估，只对实际迁移的条目写回 `tier` / `tier_updated_at`，并把新 tier 反映到本次返回结果。自动召回默认只注入不写库；`tierMaintenanceOnAutoRecall: true` 时会在注入后异步 `recordAutoRecall()`。`tierMaintenance: false` 可整体关闭。
- **重复召回抑制（P0-2）**：同一会话连续轮次（turn 间隔 ≤ 1）出现同一归一化 query 时，已在该连续串中注入过的记忆不再注入；若命中池还有新候选则顺位补位，没有则整轮跳过注入。新 query、间隔超过 1 turn 或不同 session 都会开始新的连续串，不误伤新问题。状态在 `agent/disposed` 时释放。自动召回会多取一些候选（`autoRecallMaxItems × 3`，上限 20）用于补位。
- **检索诊断（P0-3）**：最近一次 `recall` 的摘要保存在 `service.lastRecallDiagnostics`：来源、`elapsedMs`、`vectorResultCount` / `bm25ResultCount` / `fusedResultCount` / `finalResultCount`、`rerankMode` / `rerankProvider` / `rerankInput` / `afterRerank`、`rerankFallback`、`failureStage`、`errorMessage`。`memory_recall` 工具结果带 `diagnostics` 字段，`memory_stats` 带 `lastRecall` 字段。自动召回 debug 日志含注入条数/候选数、id、turn、被抑制数、耗时；失败日志含 `failureStage`。
- **rerank / 词法检索**：`local` 哈希向量没有语义能力；英文词面/中文单字二元组重叠高的查询效果更好。`bm25` 在空词面重合时可能无召回。
- **未移植**：OpenClaw 的 CLI（`memory-pro …`）、`openclaw.plugin.json` 配置层、`memory_reembed`/`import`/`export`、canonical corpus 索引、dreaming、reflection/self-improvement 工具、session memory、多 provider 凭据池、Redis 跨机锁、自动备份。**OpenAI Codex OAuth 登录明确不做**（`llm.auth: oauth`）：DSH 已有统一模型凭据，用 `llm.mode: dsh` 或 `llm.mode: openai` + `apiKeyEnv` 即可。上游 60 个编译模块全部随包保留，当前约 30 个被实际加载。
- **未改上游**：`vendor/upstream/*.js` 是上游 `dist/src` 全部 60 个模块的原样拷贝（仅作为 vendored 代码）；其中约 30 个被当前入口实际加载，其余为后续路线图阶段预留；DSH 适配逻辑全部在 `lib/` 与 `index.js`。升级上游时重新拷贝 `dist/` 并跑 `npm test`。
- **并发**：上游 `MemoryStore` 使用 `proper-lockfile` 做跨进程写锁；本插件在 `close()` 只 `flush()`、不 `destroy()` 单例 store（规避上游 #1035 的 reload 后 store 被销毁问题）。
- 卸载插件不会删除 `~/.dsh/memory-lancedb-pro` 数据；如需清空请自行删除该目录（先停 DSH）。

## 路线图

未迁移的上游能力及后续补全计划见 [ROADMAP.md](./ROADMAP.md)：
P0 召回与生命周期闭环（TierManager、重复召回抑制）→ P1 运维面（导入导出/批量删除/升级/重嵌入）→
P2 写入治理（噪声原型库、准入控制、回声防护）→ P3 高级记忆形态（canonical corpus、session memory、reflection、dreaming）。

## 测试

```powershell
cd F:\dsh\plugins\dsh-memory-lancedb-pro
npm test          # 42 条：config / conversation / dsh-llm / local-embedder / recall-policy / service / plugin-hooks
```

测试全部使用真实 LanceDB 临时目录（`os.tmpdir()`），LLM 走注入的 stub；`test/plugin-hooks.test.mjs` 用假 ctx 验证 hook 注册与卸载。`node --test` 在本机沙箱里无法 spawn 子进程，因此脚本使用 `--test-isolation=none`。
