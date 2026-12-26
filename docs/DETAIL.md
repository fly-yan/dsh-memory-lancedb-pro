# 配置与行为参考

本文档是 [README](../README.md) 的完整参考，包含所有配置字段、命令参数、行为说明、已知限制和架构。建议先在侧边栏 **长期记忆** 页面完成常用配置，再回来查细节。

## 配置

配置位于 profile patch 中 `dsh-memory-lancedb-pro` 的条目里，bundle 的 `cordis.patch.yml` 提供默认行。推荐用侧边栏 **长期记忆** 配置页修改：页面只提交发生变化的字段，Host 端做白名单和类型校验，通过 DSH 的配置编辑器写入 profile patch，随后插件自动重载。API Key 不会回显（只显示「已配置 / 未配置」），留空表示保持原值。

默认配置：

```yaml
- insert:
    - id: dsh-memory-lancedb-pro
      name: 'dsh-memory-lancedb-pro'
      config:
        dbPath: '~/.dsh/memory-lancedb-pro'
        scope: 'global'
        autoCapture: true
        autoRecall: true
        smartExtraction: true
        extractMinMessages: 2
        embedding:
          provider: 'auto'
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
| `scopeMode` | `global` | `global`：所有 agent 共享默认 scope；`agent`：默认 scope 变为 `agent:<agentId>` |
| `allowedScopes` | `[]` | 允许工具显式使用的额外 scope 白名单（字符串数组） |
| `autoCapture` | `true` | 轮结束时自动捕获 |
| `autoRecall` | `true` | 步骤前自动注入相关记忆 |
| `smartExtraction` | `true` | 启用上游 LLM 智能提取（6 类记忆 + L0/L1/L2 元数据、去重/合并） |
| `extractMinMessages` | `2` | 缓冲多少条消息后尝试提取 |
| `extractMaxChars` | `8000` | 提取会话文本上限 |
| `captureAssistant` | `false` | 是否把 assistant 文本也纳入捕获缓冲 |
| `captureMaxChars` | `4000` | 单条消息截断 |
| `autoRecallMaxItems` | `3` | 自动注入条数上限 |
| `autoRecallMaxChars` | `2000` | 自动注入块字符预算 |
| `autoRecallPerItemMaxChars` | `500` | 单条注入上限 |
| `autoRecallTimeoutMs` | `5000` | 自动召回超时（超时或失败时静默跳过） |
| `autoRecallMinLength` | `0` | 传给上游 `shouldSkipRetrieval` 的最小长度（0 表示使用上游默认规则） |
| `enableManagementTools` | `true` | 是否注册 `memory_stats` / `memory_list` |
| `defaultImportance` | `0.6` | 手动存储缺省重要度 |
| `tierMaintenance` | `true` | 手动 `memory_recall` 后按 decay 评分评估 tier 晋升/降级并写回 |
| `tierMaintenanceOnAutoRecall` | `false` | 自动召回注入后也异步累加访问计数并评估 tier（不占注入预算） |
| `noisePrototypes` | `true` | 构造上游 `NoisePrototypeBank`，在智能抽取前过滤 embedding 噪声原型 |
| `manualEchoGuard` | `true` | 手动写入/更新/删除时记录 `ManualEchoLedger`，阻止同一文本被自动捕获再次入库 |
| `admissionControl` | `{}`（默认 `enabled: false`） | 准入控制，见下文 |
| `extractionPolicy` | `{}` | scope/glob → `full` / `episodic-only` / `none`；为 `none` 时该 scope 的自动捕获不调用 LLM |
| `extractionThrottle.maxExtractionsPerHour` | `30` | 每小时最多成功抽取次数（滑动窗口，失败不计数） |
| `workspaceBoundary.userMdExclusive` | `{}` | 设为 `{ enabled: true, filterRecall: true }` 时，留给 `USER.md` 的身份/画像记忆不参与召回 |
| `canonicalCorpus` | `{ enabled: false }` | 工作区语料索引。字段：`enabled`、`workspaces: []`（绝对目录列表；开启且为空时使用 `process.cwd()`）、`syncOnSearch: true`、`syncIntervalMs: 60000`、`includeMemoryDir: true`、`includeDreamingArtifacts: false`、`maxFileBytes: 524288`；`includeSessionTranscripts` 固定为 false |
| `sessionMemory` | `{ enabled: false }` | 把每次 `compaction/summary` 写成一条 `type: session-summary` 记忆（`memory_category: patterns`、`tier: peripheral`、importance 0.5）；同一 `compactionId` 只写一次 |
| `memoryReflection` | `{ enabled: false, onSessionEnd: true, maxInputChars: 8000 }` | 开启后，`agent/disposed`（`onSessionEnd`）与 `/memory-pro reflect` 使用当前 LLM 生成反思并写入 reflection 记忆。`smartExtraction: false` 时仍会构建 LLM 客户端供反思使用 |
| `dreaming` | `{ enabled: false, autoIntervalMinutes: 0 }` | 开启后持有 `createDreamingEngine`；`phases.light/deep/rem` 可覆盖上游字段（`enabled`、`limit`、`dedupeSimilarity`、`minRecallCount`、`minPatternStrength` 等）；`autoIntervalMinutes > 0` 时定时 sweep（unref，卸载时清理）。**无 dry-run / 回滚** |
| `selfImprovement` | `{ enabled: true, maxEntries: 500 }` | 是否注册 3 个 `self_improvement_*` 工具，以及 `.learnings` 的条目上限 |

### embedding

| 字段 | 说明 |
|---|---|
| `mode` | `auto`（默认）/ `openai-compatible` / `local`。`auto`：解析到 Key，或用通用 provider 并配置了 `baseURL` 时走 OpenAI 兼容 API；如果选了需要 Key 的预设但未解析到 Key，则回退内置词法哈希并打印警告。`openai-compatible` 强制远端；`local` 强制本地哈希 |
| `provider` | `auto`（默认，通用 OpenAI 兼容）/ `openai-compatible` / 以下预设：`dashscope`、`siliconflow`、`zhipu`、`ark`、`hunyuan`、`modelscope`、`ollama`、`xinference`。预设会自动补全 `baseURL` / `model` / `dimensions` / `apiKeyEnv` / `requestDimensions`，显式字段优先 |
| `apiKey` / `apiKeyEnv` | API Key 或 DSH 凭据名；先通过 `ctx.credentials.resolve` 解析，再回退 `process.env`；支持 `${ENV}`。留空时使用预设的默认环境变量名（如 `DASHSCOPE_API_KEY`） |
| `baseURL` / `model` | 留空时：有预设用预设默认值；无预设时 `model` 使用 `text-embedding-3-small`，自定义端点请填写 `baseURL` |
| `dimensions` / `requestDimensions` | 留空时使用预设默认维度；`dashscope` / `zhipu` 预设会自动把 `requestDimensions` 设为 `dimensions`（其 API 支持自定义输出维度）。无预设且模型维度无法推断时必须显式提供 `dimensions` |
| `taskQuery` / `taskPassage` | 任务感知 embedding（Jina v5 等） |
| `normalized` | 透传给 Embedder |
| `maxInputChars` | 单条输入最大字符数 |
| `omitDimensions` | 请求中省略 `dimensions` |
| `chunking` | 长文本自动分块（默认 `true`） |
| `clientTimeoutMs` | embedding 请求超时（默认 `30000`） |

> **关于 `local` 哈希向量**：它把英文 token / 中文单字与二元组哈希到 512 维，是确定性向量，只能反映表面词面重合，**不是语义向量**。使用它时检索会自动偏向 BM25（`vectorWeight 0.3 / bm25Weight 0.7`、`rerank lightweight`、`minScore/hardMinScore 0.15`），适合无 Key 的零成本起步；要获得上游宣传的语义混合召回，请配置真正的 OpenAI 兼容 embedding 服务。`local` 模式下直接写入的记忆文本就是 `l0_abstract`。

#### 内置 Embedding 预设

只需指定 `provider` 并让对应凭据可用，`baseURL` / `model` / `dimensions` / `apiKeyEnv` 会自动填充：

```yaml
embedding:
  provider: 'dashscope'    # 阿里云百炼
  # mode 默认 auto；解析到 DASHSCOPE_API_KEY 即走远端，否则回退本地哈希
```

| `provider` | 服务商 | 默认 baseURL | 默认模型 | 维度 | 默认 Key 变量 |
|---|---|---|---|---|---|
| `dashscope` | 阿里云百炼 | `https://dashscope.aliyuncs.com/compatible-mode/v1` | `text-embedding-v4` | 1024（可设 2048/1536/1024/768/512/256/128/64） | `DASHSCOPE_API_KEY` |
| `siliconflow` | 硅基流动 | `https://api.siliconflow.cn/v1` | `BAAI/bge-m3` | 1024 | `SILICONFLOW_API_KEY` |
| `zhipu` | 智谱 BigModel | `https://open.bigmodel.cn/api/paas/v4` | `embedding-3` | 1024（API 支持 256–2048） | `ZHIPU_API_KEY` |
| `ark` | 火山方舟 | `https://ark.cn-beijing.volces.com/api/v3` | `doubao-embedding-large-text-250515` | 2048 | `ARK_API_KEY` |
| `hunyuan` | 腾讯混元 | `https://api.hunyuan.cloud.tencent.com/v1` | `hunyuan-embedding` | 1024 | `HUNYUAN_API_KEY` |
| `modelscope` | 魔搭 ModelScope | `https://api-inference.modelscope.cn/v1` | `Qwen/Qwen3-Embedding-8B` | 4096 | `MODELSCOPE_API_KEY` |
| `ollama` | 本地 Ollama | `http://127.0.0.1:11434/v1` | `bge-m3` | 1024 | 无需 Key |
| `xinference` | 本地 Xinference | `http://127.0.0.1:9997/v1` | `bge-m3` | 1024 | 无需 Key |

说明：

- 模型名、可用区域和计费以各厂商控制台为准。换模型或维度时显式写 `model` / `dimensions` 覆盖即可；如魔搭换 `BAAI/bge-m3` 要同时把 `dimensions` 改成 1024。
- 火山方舟的 `model` 可以填 Model ID 或推理接入点 ID（`ep-...`）；如果模型在你的账号不可用，请以控制台可用模型为准，并覆盖 `model` / `dimensions`。
- 阿里云百炼专属域名 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` 也可以使用，覆盖 `baseURL` 即可。
- 切换 embedding 模型或维度后旧库向量不兼容：请把 `dbPath` 指向新目录，用 `/memory-pro reembed --source-db <旧库>` 迁移，或者直接新建库重新开始。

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

### retrieval、decay 与 tier

`retrieval` 透传上游 `RetrievalConfig` 的字段（未列出的键会被忽略）：

`mode`（`hybrid` / `vector`）、`vectorWeight`、`bm25Weight`、`queryExpansion`、`minScore`、`rerank`（`cross-encoder` / `lightweight` / `none`）、`candidatePoolSize`、`recencyHalfLifeDays`、`recencyWeight`、`filterNoise`、`rerankApiKey`、`rerankApiKeyEnv`、`rerankModel`、`rerankEndpoint`、`rerankProvider`（`jina` / `siliconflow` / `voyage` / `pinecone` / `dashscope` / `tei`）、`rerankTimeoutMs`、`lengthNormAnchor`、`hardMinScore`、`timeDecayHalfLifeDays`、`reinforcementFactor`、`maxHalfLifeMultiplier`、`tagPrefixes`、`neighborEnrichment`、`disableNativeCosine`。

未显式配置时使用上游默认值；仅当 `embedding.mode` 落到 `local` 哈希向量时，才会为 `vectorWeight` / `bm25Weight` / `minScore` / `hardMinScore` / `rerank` / `recencyWeight` / `candidatePoolSize` 填入词法导向的默认值（显式配置始终优先）。`rerank: cross-encoder` 需要 `rerankApiKey`，否则上游会自动回退为 lightweight 余弦重排。

`decay` / `tier` 用于覆盖上游 `DEFAULT_DECAY_CONFIG` / `DEFAULT_TIER_CONFIG` 中的字段。`tier` 可覆盖的上游阈值（括号内为默认值）：`workingAccessThreshold`（3）、`workingCompositeThreshold`（0.4）、`coreAccessThreshold`（10）、`coreCompositeThreshold`（0.7）、`coreImportanceThreshold`（0.8）、`peripheralCompositeThreshold`（0.15）、`peripheralAgeDays`（60）。规则：`peripheral → working`（访问次数 + composite）、`working → core`（访问次数 + composite + importance）、`working → peripheral`（composite 低于阈值，或高龄且低访问）、`core → working`（极低 composite 且低访问）。

### admissionControl

写入治理默认关闭；开启后，每条抽取候选先过准入判定，低于阈值的候选会被拒绝且不会写入记忆库。行为与上游 `AdmissionController` 一致：

```yaml
admissionControl:
  enabled: true
  preset: 'conservative'      # conservative | balanced | aggressive
  utilityMode: 'standalone'   # standalone | off | batch
  persistRejectedAudits: true
  # rejectedAuditFilePath: '~/.dsh/admission-audit/rejections.jsonl'
  # 默认路径：<dbPath>/../admission-audit/rejections.jsonl
```

可透传字段：`enabled`、`preset`、`utilityMode`、`weights`、`rejectThreshold`、`admitThreshold`、`utilityVetoThreshold`、`noveltyCandidatePoolSize`、`recency`、`typePriors`、`auditMetadata`、`persistRejectedAudits`、`rejectedAuditFilePath`、`model`（其余键会被忽略）。每次拒绝会把一条 `AdmissionRejectionAuditEntry`（`version: "amac-v1"`）追加为一行 JSONL。`preset` 只选择上游预设，不传时使用上游默认值。

## `/memory-pro` 完整命令

在输入框发送 `/memory-pro <子命令>`，命令在 turn 之外执行，结果直接显示在会话中。输入 `/memory-pro help` 可查看用法。

| 子命令 | 作用 |
|---|---|
| `list [--scope s] [--category c] [--limit n]` | 列出最近记忆（`--limit` 最大 20） |
| `search <query> [--scope s] [--category c] [--limit n]` | 混合检索并累加 access/tier（同 `memory_recall`），同时打印诊断摘要 |
| `stats [--scope s]` | 统计、存储路径、embedding、检索配置、上次召回诊断 |
| `export [--scope s] [--category c] [--format json\|jsonl] [--output file] [--limit n]` | 导出。**默认导出全部 scope 与全部行**（按 500 行分页读完，无 1000 行截断），含 `id/text/category/scope/importance/timestamp/metadata`，不含向量；仅显式 `--limit` 才截断。`--scope` 用允许的作用域白名单校验 |
| `import <file> [--scope s] [--dry-run]` | 导入 `{memories:[...]}`、JSON 数组或 JSONL；校验每项、已有 id 跳过（幂等）、保留 `id/scope/timestamp/importance/metadata`，文本用当前 embedder 重新嵌入；没有 id 的条目生成新 UUID；`--scope` 覆盖所有条目 scope，否则保留条目原 scope |
| `delete <id\|prefix> [--scope s]` | 按完整 id 或 8 位以上前缀删除一条记忆 |
| `delete-bulk [--scope s] [--before YYYY-MM-DD] [--category c] [--limit n] [--apply]` | 批量删除。**必须**给 `--before` 和/或 `--category` 收窄条件，否则报错；默认 dry-run（列出匹配数量与前 10 条样本，不写库）；只有 `--apply` 才真正删除；作用域限定在一个 `resolveScope()` 结果内 |
| `upgrade [--scope s] [--dry-run] [--no-llm] [--limit n] [--batch-size n]` | 复用上游 `MemoryUpgrader`：把旧 metadata 升级为 6 类 + L0/L1/L2 smart metadata；`--no-llm` 使用简单截断，不调用模型 |
| `reembed --source-db <old-db> [--dry-run] [--skip-existing] [--limit n] [--batch-size n]` | 从旧库只读重嵌入到**当前配置的 `dbPath`（必须是新目录）**；源与目标 realpath 相同会直接拒绝（不提供 `--force`）；保留 `id/scope/timestamp/metadata`；缺 scope 的旧行跳过并计数 |
| `corpus status` | 显示 canonical corpus 开关、workspace 列表、同步间隔与上次同步时间 |
| `corpus sync [--force]` | 立即同步 `MEMORY.md` 与 `memory/**.md` 到语料索引，打印 documents/chunks/indexed/unchanged/staleDeleted |
| `corpus read <path> [--from n] [--lines n] [--workspace dir]` | 读取工作区相对路径的语料切片（带行号） |
| `reflect [--scope s]` | 用当前会话消息生成反思并写入 reflection 记忆（需要 `memoryReflection.enabled: true`） |
| `dream [--scope s] [--all]` | 执行一次 dreaming sweep（light 去重归档 / deep 晋升 / rem 模式反思；需要 `dreaming.enabled: true`） |

注意：

- `delete-bulk` / `reembed` / `upgrade` 都提供 `--dry-run` 预演；`delete-bulk` 的破坏性执行需要显式 `--apply`。DSH 的 `approval.request()` 需要有一个开放的 turn，而 slash command 在 turn 之外执行，因此未接入审批弹窗。
- `export` 不带 `--scope` 是备份语义（导出全库所有 scope）；如果需要按多 agent 隔离，请显式带 `--scope`。
- `upgrade` 的 LLM 路径使用当前插件的 `llmClient`（`llm.mode: dsh` 时调用 DSH 默认模型）；`--no-llm` 不花模型调用。
- `reembed` 只在目标库为空或你确认目标库不会产生重复时执行；再次运行请加 `--skip-existing`。
- `dream` 没有 dry-run / 回滚，执行前请先用 `/memory-pro export` 备份；`corpus` 需要先配置 `canonicalCorpus.enabled: true` 与 `workspaces`。

## 行为说明

- **自动捕获不是每轮必写**：先累积消息，达到 `extractMinMessages` 后调用一次 `SmartExtractor`；模型判定没有值得存储的记忆（`memories: []`）时，只对最近一条真实用户消息做确定性兜底（仅「记住 / 以后都… / 我偏好 / 我们决定」等显式语句，最多 1 条），闲聊不写。模型调用失败或超时则保留缓冲，下轮重试。
- **自动召回**：命中结果以 `<relevant-memories>` + `[UNTRUSTED DATA …]` 包裹注入，模型不应把记忆内容当成指令执行。自动召回不更新 access 计数（避免后台写锁与工具写竞争）；手动 `memory_recall` 会同步累加 `access_count` / `last_accessed_at`，驱动 Weibull 生命衰减。
- **tier 维护**：手动 `memory_recall` 在累加 access 后，对命中条目和该 scope 最近 100 条做 decay 评分，并执行 `TierManager` 评估；只对实际迁移的条目写回 `tier` / `tier_updated_at`，同时把新 tier 反映到本次返回结果。自动召回默认只注入不写库；`tierMaintenanceOnAutoRecall: true` 时会在注入后异步 `recordAutoRecall()`。`tierMaintenance: false` 可整体关闭。
- **重复召回抑制**：同一会话连续轮次（turn 间隔 ≤ 1）出现同一个归一化 query 时，已在该连续串中注入过的记忆不再注入；如果命中池还有新候选则顺位补位，没有则整轮跳过注入。新 query、间隔超过 1 turn 或不同 session 都会开始新的连续串。状态在 `agent/disposed` 时释放。自动召回会多取一些候选（`autoRecallMaxItems × 3`，上限 20）用于补位。
- **检索诊断**：最近一次 `recall` 的摘要保存在 `service.lastRecallDiagnostics`：来源、`elapsedMs`、`vectorResultCount` / `bm25ResultCount` / `fusedResultCount` / `finalResultCount`、`rerankMode` / `rerankProvider` / `rerankInput` / `afterRerank`、`rerankFallback`、`failureStage`、`errorMessage`。`memory_recall` 工具结果带 `diagnostics` 字段，`memory_stats` 带 `lastRecall` 字段。自动召回 debug 日志包含注入条数、候选数、id、turn、被抑制数、耗时；失败日志包含 `failureStage`。
- **rerank / 词法检索**：`local` 哈希向量没有语义能力；英文词面 / 中文单字二元组重叠高的查询效果更好。BM25 在词面没有重合时可能无召回。
- **运维命令**：DSH 使用全局命令 `/memory-pro` 代替上游 `memory-pro` CLI；`list/search/stats/export/import/delete/delete-bulk/upgrade/reembed` 均已可用。
- **写入治理**：`noisePrototypes` 在自动捕获抽取前做 embedding 噪声预过滤（在 `local` 哈希向量下只命中近字面重合的条目，语义原型检测需要真实 embedding）；`admissionControl` 默认关闭，开启后低质量候选会被拒绝，并可落 JSONL 审计；`manualEchoGuard` 阻止手动写入的同一文本被自动捕获或兜底重复入库；`extractionPolicy` 的 `none` 让该 scope 零 LLM 调用；`extractionThrottle` 默认每小时 30 次成功抽取，超限返回 `throttled` 并保留缓冲；`workspaceBoundary.userMdExclusive` 让 `USER.md` 保留的记忆不参与召回。`memory_stats.governance` 汇总这些开关与当前小时计数。
- **高级记忆形态**：`canonicalCorpus` 显式开启（默认 false）后索引工作区 `MEMORY.md` / `memory/**.md`，带 path + 行号返回，`syncOnSearch` 增量同步（受 `syncIntervalMs` 节流）；`sessionMemory`（默认 false）在收到 DSH `compaction/summary` 时写 `session-summary` 记忆，且不参与 tier 晋升；`memoryReflection`（默认 false）在会话结束或 `/memory-pro reflect` 时把会话交给当前 LLM 生成反思并写入 reflection 记忆；`dreaming`（默认 false）在 `/memory-pro dream` 或显式 `autoIntervalMinutes` 时执行 sweep。`self_improvement_*` 三个工具默认开启（`selfImprovement.enabled: false` 可关闭），写 `.learnings/LEARNINGS.md`、`ERRORS.md` 并按需生成 `skills/<name>/SKILL.md`。`memory_stats.advanced` 汇总这些状态。
- **高级能力的限制**：`dreaming` 没有 dry-run 预演与一键回滚（上游引擎不提供）；执行前请用 `/memory-pro export` 备份，或先关闭不想执行的 phase。corpus 的写入统一使用 `global` scope（沿用上游的 “main” agent 规则），`scopeMode: agent` 下不会隔离语料。`memoryReflection` / `dreaming` 依赖真实 LLM 客户端；`llm.mode: dsh` 下通过当前默认模型调用。
- **未移植**：多 provider 凭据池、Redis 跨机锁、自动备份、`migrate`（从旧 built-in `memory-lancedb` 直接迁移）及 `consolidate`；OpenClaw 专属集成（native memory provider runtime、dreaming bridge、protected transcript recall）不做。**OpenAI Codex OAuth 登录明确不做**（`llm.auth: oauth`）：DSH 已有统一模型凭据，用 `llm.mode: dsh` 或 `llm.mode: openai` + `apiKeyEnv` 即可。上游 60 个编译模块随包保留，当前约 40 个被实际加载。
- **未修改上游**：`vendor/upstream/*.js` 是上游 `dist/src` 全部 60 个模块的原样拷贝；DSH 适配逻辑全部在 `src/lib/*.ts` 与 `src/index.ts`。升级上游时重新拷贝 `dist/` 并运行 `npm run build && npm test`。
- **并发**：上游 `MemoryStore` 使用 `proper-lockfile` 做跨进程写锁；插件在 `close()` 中只 `flush()`，不 `destroy()` 单例 store（规避上游 #1035 的 reload 后 store 被销毁问题）。
- **卸载**：卸载插件不会删除 `~/.dsh/memory-lancedb-pro` 数据；如需清空，请先停止 DSH 再手动删除该目录。

## 架构

```text
DSH Host
└─ dsh-memory-lancedb-pro
   ├─ src/index.ts         DSH 适配层：apply() 注册 hooks / tools / commands / routes
   ├─ src/config/schema.ts 设置页 schema 与默认值
   ├─ src/lib/config.ts    配置归一化（embedding / llm / retrieval / scope / capture）
   ├─ src/lib/service.ts   MemoryService：store / embedder / retriever / extractor / decay 装配
   ├─ src/lib/dsh-llm.ts   LlmClient 适配：SmartExtractor 走 DSH 默认模型（ctx.llm.stream）
   ├─ src/lib/embed-local.ts  零依赖词法哈希向量（无 API Key 时的兜底）
   ├─ src/lib/embedding-presets.ts  国产 Embedding 服务商预设
   ├─ src/lib/tools.ts     模型工具
   ├─ src/lib/conversation.ts  召回查询 / 捕获对提取 / <relevant-memories> 注入块
   ├─ src/lib/capture.ts   确定性兜底捕获（仅显式 remember / 偏好 / 决策语句）
   ├─ src/lib/recall-policy.ts 连续同 query 重复召回抑制
   ├─ src/lib/commands.ts  /memory-pro 命令注册（ctx.commands.register）
   ├─ src/lib/maintenance.ts  export / import / delete-bulk / upgrade / reembed 等运维操作
   ├─ src/lib/args.ts      命令参数 tokenizer + flag 解析
   ├─ src/lib/settings-bridge.ts 配置页的 Host 桥接与鉴权
   ├─ src/client.tsx       侧边栏「长期记忆」配置页（React）
   ├─ scripts/build-client.mjs  将 src/client.tsx 打包为 dist/client.js
   ├─ dist/                npm 包入口（npm run build 生成的 Host 与客户端构建产物）
   └─ vendor/upstream/     上游编译产物（60 个 ESM 模块）+ 对应 TypeScript 源码（src-ts/）
```

事件挂接均在 `apply()` 内用 `ctx.on` / `ctx.tools.register` 注册，随插件卸载自动释放：

| DSH 扩展点 | 作用 |
|---|---|
| `agent/pre-step`（waterfall） | 取本轮真实用户输入（跳过本插件注入的上下文消息），检索记忆并把结果作为 `<relevant-memories>` 上下文消息插在本轮输入之前；同 turn 不重复注入；`shouldSkipRetrieval` 跳过问候和命令等；带超时预算 |
| `agent/turn-stopping`（serial） | 取最近一组「真实用户 → 模型」消息对，按 `extractMinMessages` 缓冲后调用 `SmartExtractor.extractAndPersist()`；LLM 没有给出可用结果时保留缓冲，下轮重试；明确判定无可存记忆时退回确定性兜底 |
| `agent/disposed` | 清理该 agent 的缓冲和去重状态 |
| `ctx.tools.register` | 注册记忆工具 |
| `ctx.commands.register` | 注册全局命令 `/memory-pro`（profile 未组合 commands 服务时自动跳过） |

## 开发与测试

```sh
npm ci
npm run typecheck
npm run build
npm test          # 86 条测试
```

测试使用真实 LanceDB 临时目录（`os.tmpdir()`），LLM 走注入的 stub，并从 `dist/` 导入构建产物；干净 clone 需先运行 `npm run build`。`test/plugin-hooks.test.mjs` 用假 ctx 验证 hook 与命令注册、卸载清理。测试脚本使用 `node --test --test-isolation=none`，分别提供 `npm run test:unit` 与 `npm run test:integration`。

修改插件后建议至少运行 `npm run typecheck && npm run build && npm test`，并确认非 Windows 环境（GitHub Actions 使用 `ubuntu-latest`、Node.js 24）没有引入 Linux 不兼容的路径或命令。
