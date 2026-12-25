# dsh-memory-lancedb-pro

把 [CortexReach/memory-lancedb-pro](https://github.com/CortexReach/memory-lancedb-pro)（上游是 OpenClaw 插件）迁移到 DeepSeek Harness 的长期记忆插件。

- 包名：`dsh-memory-lancedb-pro`，bundle/row id：`dsh-memory-lancedb-pro`
- 本地目录：`F:\dsh\plugins\dsh-memory-lancedb-pro`
- npm：`npm install dsh-memory-lancedb-pro`（或 `dsh plugin --profile web add dsh-memory-lancedb-pro`；GitHub 源：`dsh plugin --profile web add github:fly-yan/dsh-memory-lancedb-pro`）
- 数据目录：默认 `~/.dsh/memory-lancedb-pro`（LanceDB `memories.lance` + 写锁文件）
- 本包直接复用上游的 `MemoryStore`、`Embedder`、`MemoryRetriever`、`SmartExtractor`、`DecayEngine`、`SmartMetadata` 等核心模块（`vendor/upstream/`，见 `THIRD-PARTY.md`）；OpenClaw 宿主层（hooks、CLI、dreaming、canonical corpus、session memory、reflection、Redis 锁、自检/备份服务）不在本次迁移范围。

## 架构

```
DSH Host
└─ dsh-memory-lancedb-pro
   ├─ index.js            DSH 适配层：apply() 注册 hooks / tools
   ├─ lib/config.js       配置归一化（embedding / llm / retrieval / scope / capture）
   ├─ lib/service.js      MemoryService：store / embedder / retriever / extractor / decay 装配
   ├─ lib/dsh-llm.js      LlmClient 适配：SmartExtractor 走 DSH 默认模型（ctx.llm.stream）
   ├─ lib/embed-local.js  零依赖词法哈希向量（无 API Key 时的兜底）
   ├─ lib/tools.js        6 个模型工具
   ├─ lib/conversation.js 召回查询 / 捕获对提取 / <relevant-memories> 注入块
   ├─ lib/capture.js      确定性兜底捕获（仅显式 remember / 偏好 / 决策语句）
   ├─ lib/recall-policy.js 连续同 query 重复召回抑制
   ├─ lib/commands.js     /memory-pro 命令注册（ctx.commands.register）
   ├─ lib/maintenance.js  export / import / delete-bulk / upgrade / reembed 等运维操作
   ├─ lib/args.js         命令参数 tokenizer + flag 解析
   └─ vendor/upstream/    上游 dist/src 全部编译产物（60 个 ESM 模块）+ 对应 TypeScript 源（src-ts/，60 个 .ts）
```

事件挂接（均在 `apply()` 内用 `ctx.on` / `ctx.tools.register` 注册，随插件卸载自动释放）：

| DSH 扩展点 | 作用 |
|---|---|
| `agent/pre-step`（waterfall） | 取本轮真实用户输入（跳过本插件注入的上下文消息），检索记忆并把结果作为 `<relevant-memories>` 上下文消息插在本轮输入之前；同 turn 不重复注入；`shouldSkipRetrieval` 跳过问候/命令等；带超时预算 |
| `agent/turn-stopping`（serial） | 取最近一组「真实用户 → 模型」消息对，按 `extractMinMessages` 缓冲后调用 `SmartExtractor.extractAndPersist()`；LLM 没给出可用结果时保留缓冲下次重试；明确判定无可存的记忆时退回确定性兜底 |
| `agent/disposed` | 清理该 agent 的缓冲/去重状态 |
| `ctx.tools.register` | 注册记忆工具 |
| `ctx.commands.register` | 注册全局命令 `/memory-pro`（profile 未组合 commands 服务时自动跳过） |

## 模型工具

| 工具 | 作用 |
|---|---|
| `memory_recall` | 混合检索长期记忆（query / limit / category / scope），返回 id、文本、score、sources，并累加 access 计数 |
| `memory_store` | 手动保存一条长期记忆（text / category / importance / scope） |
| `memory_update` | 按完整 id 或 8+ 前缀原地更正记忆；改文本会重新嵌入并保留 id/时间 |
| `memory_forget` | 按 id 或 8+ 前缀永久删除一条记忆 |
| `memory_stats` | 统计、存储路径、embedding 模式、检索配置 |
| `memory_list` | 列出最近记忆 |
| `self_improvement_log` | 追加一条 learning/error 到工作区 `.learnings/LEARNINGS.md` 或 `ERRORS.md`（ID 如 `LRN-YYYYMMDD-001`） |
| `self_improvement_review` | 汇总 `.learnings` 治理积压：total / pending / high-critical / promoted 与限额 |
| `self_improvement_extract_skill` | 从学习条目生成 `skills/<name>/SKILL.md` 脚手架并标记 `promoted_to_skill` |

`enableManagementTools: true`（默认）包含后两个管理工具；设为 `false` 只暴露前 4 个。
`selfImprovement.enabled`（默认 true）注册后三个自我改进工具；`selfImprovement.maxEntries`（默认 500）限制每份 `.learnings` 文件的条目数。

## `/memory-pro` 命令（运维面）

在输入框发送 `/memory-pro <子命令>`，命令在 turn 之外执行，结果直接显示在会话中。输入 `/memory-pro help` 查看完整用法。

| 子命令 | 作用 |
|---|---|
| `list [--scope s] [--category c] [--limit n]` | 列出最近记忆（limit 最大 20） |
| `search <query> [--scope s] [--category c] [--limit n]` | 混合检索并累加 access/tier（同 `memory_recall`），同时打印诊断摘要 |
| `stats [--scope s]` | 统计、存储路径、embedding、检索配置、上次召回诊断 |
| `export [--scope s] [--category c] [--format json\|jsonl] [--output file] [--limit n]` | 导出。**默认导出全部 scope 与全部行**（500 行分页读完，无 1000 行截断），含 `id/text/category/scope/importance/timestamp/metadata`、不含向量；仅显式 `--limit` 才截断。`--scope` 用允许的作用域白名单校验 |
| `import <file> [--scope s] [--dry-run]` | 导入 `{memories:[...]}`、JSON 数组或 JSONL；校验每项、已有 id 跳过（幂等）、保留 `id/scope/timestamp/importance/metadata`、文本用当前 embedder 重新嵌入；没有 id 的条目生成新 UUID；`--scope` 覆盖所有条目 scope，否则保留条目原 scope |
| `delete <id\|prefix> [--scope s]` | 按完整 id 或 8+ 字符前缀删除一条记忆 |
| `delete-bulk [--scope s] [--before YYYY-MM-DD] [--category c] [--limit n] [--apply]` | 批量删除。**必须**给 `--before` 和/或 `--category` 收窄条件，否则报错；默认 dry-run（列出匹配数与前 10 条样本，不写库）；只有 `--apply` 才真正删除；作用域限定为一个 `resolveScope()` 结果内 |
| `upgrade [--scope s] [--dry-run] [--no-llm] [--limit n] [--batch-size n]` | 复用上游 `MemoryUpgrader`：把旧 metadata 升级为 6 类 + L0/L1/L2 smart metadata；`--no-llm` 用简单截断不调用模型 |
| `reembed --source-db <old-db> [--dry-run] [--skip-existing] [--limit n] [--batch-size n]` | 从旧库只读重嵌入到**当前配置的 `dbPath`（必须是新目录）**；源与目标 realpath 相同直接拒绝（不提供 `--force`）；保留 `id/scope/timestamp/metadata`；缺 scope 的旧行跳过并计数 |
| `corpus status` | 显示 canonical corpus 开关、workspace 列表、同步间隔与上次同步时间 |
| `corpus sync [--force]` | 立即同步 `MEMORY.md` 与 `memory/**.md` 到语料索引，打印 documents/chunks/indexed/unchanged/staleDeleted |
| `corpus read <path> [--from n] [--lines n] [--workspace dir]` | 读取工作区相对路径的语料切片（带行号） |
| `reflect [--scope s]` | 用当前会话消息生成反思并写入 reflection 记忆（需 `memoryReflection.enabled: true`） |
| `dream [--scope s] [--all]` | 执行一次 dreaming sweep（light 去重归档 / deep 晋升 / rem 模式反思；需 `dreaming.enabled: true`） |

注意：
- 确认方式：`delete-bulk` / `reembed` / `upgrade` 都提供 `--dry-run` 预演；破坏性执行用显式 `--apply`。DSH 的 `approval.request()` 需要 open turn 而 slash command 在 turn 之外执行，因此未接入审批弹窗。
- `export` 不带 `--scope` 是备份语义（导出全库所有 scope）；如要多 agent 隔离请显式带 `--scope`。
- `upgrade` 的 LLM 路径使用当前插件的 `llmClient`（`llm.mode: dsh` 时调用 DSH 默认模型）；`--no-llm` 不花模型调用。
- `reembed` 只在目标库为空或你确认目标库不会重复时执行；再次运行请加 `--skip-existing`。
- `dream` 没有 dry-run/回滚，执行前请先 `/memory-pro export` 备份；`corpus` 需要先配置 `canonicalCorpus.enabled: true` 与 `workspaces`。

## 配置界面（侧边栏「长期记忆」）

插件自带一个客户端配置页（`client.js`，`dsh.client` 清单）：

- **入口**：左侧全局列表（截图里「插件 / 插件市场 / 上下文洞察 / 免费搜索 / MCP 连接器」这一栏）中新增「**长期记忆**」，位于「免费搜索」之后；点开右侧主面板就是配置页。
- **原生插件页**：同一配置页也通过 `plugins.bundle.config` 槽位嵌在「插件」页的 `dsh-memory-lancedb-pro` 详情里。
- **页面内容**：运行状态（embedding 引擎与维度、记忆条数、FTS 可用性、智能提取、`/memory-pro` 是否注册、数据库路径、写入权限、上次召回诊断）+ 分组表单：基础与开关、Embedding、LLM、检索 retrieval、P2 写入治理、P3 高级形态。字段说明与默认值见下方配置章节。
- **保存**：表单只提交你改动过的字段；Host 端做白名单与类型校验，用 `ctx.configEditor.edit()` 写入 profile patch 里 `dsh-memory-lancedb-pro` 的 config，随后插件自动重载。API Key 不回显（只显示「已配置 / 未配置」，留空表示保持原值）。
- **安全**：桥接路由只接受 POST，做同源/Origin 校验并叠加 DSH 的 `connection.admit` 准入；页面自身在缺少 `configEditor` 时降级为只读并显示原因。
- **首次启用 0.5.0**：Host 侧桥接模块是在应用进程启动时加载的，**请重启一次 DSH 应用**再点「长期记忆」；仅更新 `client.js` 的部分已由客户端热更新生效（`sidebar.panellist` 中已能看到 `memory-lancedb-pro` 活跃条目）。若页面显示无法连接 Host 或 read-only，重启 DSH 即可。

桥接接口（仅供页面与测试使用）：`POST /api/memory-lancedb-pro-settings/describe` 返回 `{ writable, writableReason, config, status }`；`POST /api/memory-lancedb-pro-settings/save` body `{ config: {…patch} }`。

## 配置

配置位于 profile patch（由 bundle 的 `cordis.patch.yml` 提供默认行）里的 `dsh-memory-lancedb-pro` 行。已落盘的运行配置当前为：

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
| `noisePrototypes` | `true` | 构造上游 `NoisePrototypeBank`，在人脑抽取前过滤 embedding 噪声原型 |
| `manualEchoGuard` | `true` | 手动写入/更新/删除时记录 `ManualEchoLedger`，阻止同一文本被自动捕获再次入库 |
| `admissionControl` | `{}`（`enabled:false`） | 准入控制，见下节 |
| `extractionPolicy` | `{}` | scope/glob → `full` / `episodic-only` / `none`；`none` 时该 scope 的自动捕获不调用 LLM |
| `extractionThrottle.maxExtractionsPerHour` | `30` | 每小时最多跑多少次成功抽取（滑动窗口，失败不计数） |
| `workspaceBoundary.userMdExclusive` | `{}` | `{ enabled: true, filterRecall: true }` 时，留给 USER.md 的身份/画像记忆不参与召回 |
| `canonicalCorpus` | `{ enabled: false }` | P3-1 工作区语料索引。字段：`enabled`、`workspaces: []`（绝对目录列表；开启且为空时用 `process.cwd()`）、`syncOnSearch: true`、`syncIntervalMs: 60000`、`includeMemoryDir: true`、`includeDreamingArtifacts: false`、`maxFileBytes: 524288`。`includeSessionTranscripts` 固定 false（DSH 无 OpenClaw session JSONL 布局） |
| `sessionMemory` | `{ enabled: false }` | P3-2：开启后把每次 `compaction/summary` 写成一条 `type: session-summary` 记忆（`memory_category: patterns`、`tier: peripheral`、importance 0.5）。同一 compactionId 只写一次 |
| `memoryReflection` | `{ enabled: false, onSessionEnd: true, maxInputChars: 8000 }` | P3-3：开启后 `agent/disposed`（`onSessionEnd`）与 `/memory-pro reflect` 用当前 LLM 生成反思，经 `storeReflectionToLanceDB` 写入 reflection 记忆。`smartExtraction:false` 时仍会构建 LLM 客户端供反思使用 |
| `dreaming` | `{ enabled: false, autoIntervalMinutes: 0 }` | P3-4：开启后持有 `createDreamingEngine`；`phases.light/deep/rem` 可覆盖（`enabled`、`limit`、`dedupeSimilarity`、`minRecallCount`、`minPatternStrength` 等上游字段）；`autoIntervalMinutes > 0` 时定时 sweep（unref，卸载清理）。**无 dry-run / 回滚** |
| `selfImprovement` | `{ enabled: true, maxEntries: 500 }` | P3-3：是否注册 3 个 `self_improvement_*` 工具与 `.learnings` 条目上限 |

### embedding

| 字段 | 说明 |
|---|---|
| `mode` | `auto`（默认）/ `openai-compatible` / `local`。`auto`：解析到 Key，或用通用 provider 并配置了 `baseURL` 时走 OpenAI 兼容 API；若选了国产预设但没解析到 Key，则回退内置词法哈希并打印警告。`openai-compatible` 强制远端；`local` 强制本地哈希 |
| `provider` | `auto`（默认，通用 OpenAI 兼容）/ `openai-compatible` / 以下国产预设：`dashscope`、`siliconflow`、`zhipu`、`ark`、`hunyuan`、`modelscope`、`ollama`、`xinference`。预设自动补 `baseURL`/`model`/`dimensions`/`apiKeyEnv`/`requestDimensions`，**显式写的字段优先** |
| `apiKey` / `apiKeyEnv` | API Key 或 DSH 凭据名；通过 `ctx.credentials.resolve` 解析后再回退 `process.env`；支持 `${ENV}`。留空时用预设的默认环境变量名（如 `DASHSCOPE_API_KEY`） |
| `baseURL` / `model` | 留空时：有预设用预设默认；无预设用 `text-embedding-3-small`。自定义端点时填写 |
| `dimensions` / `requestDimensions` | 留空时用预设默认维度；`dashscope`/`zhipu` 预设会自动把 `requestDimensions` 设为 `dimensions`（其 API 支持自定义输出维度）。无预设且模型维度无法推断时必须显式给 `dimensions` |
| `taskQuery` / `taskPassage` | 任务感知 embedding（Jina v5 等） |
| `normalized` | 透传 normalized |
| `maxInputChars` | 单输入最大字符 |
| `omitDimensions` | 请求中省略 dimensions |
| `chunking` | 长文本自动分块（默认 true） |
| `clientTimeoutMs` | embedding 请求超时（默认 30000） |

> **关于 `local` 哈希向量**：它是把英文 token / 中文单字与二元组哈希到 512 维的确定性向量，只能反映表面词面重合，**不是语义向量**。启用它时检索会自动偏向 BM25（`vectorWeight 0.3 / bm25Weight 0.7`、`rerank lightweight`、`minScore/hardMinScore 0.15`），适合无 Key 的零成本起步；要获得上游宣传的语义混合召回，请配置真正的 OpenAI 兼容 embedding 服务。`local` 模式下直接写入的记忆文本就是 `l0_abstract`。

#### 国产 Embedding 预设（0.6.0 新增，优先适配）

只需指定 `provider` 并让对应凭据可用（DSH 凭据或环境变量），`baseURL`/`model`/`dimensions`/`apiKeyEnv` 全部自动填充：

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
- 模型名、可用区域与计费以各厂商控制台为准（截至 2026-12 的公开文档/通用默认）。换模型/维度时显式写 `model` / `dimensions` 覆盖即可；如魔搭换 `BAAI/bge-m3` 要同时把 `dimensions` 改 1024。
- 火山方舟的 `model` 可填 Model ID 或推理接入点 ID（`ep-...`）；若该模型在你的账号不可用，请以控制台可用模型为准并覆盖 `model`/`dimensions`。
- 阿里云百炼专属域名 `https://{WorkspaceId}.cn-beijing.maas.aliyuncs.com/compatible-mode/v1` 也可用，覆盖 `baseURL` 即可。
- 切换 embedding 模型或维度后旧库向量不兼容：请把 `dbPath` 指到新目录，用 `/memory-pro reembed --source-db <旧库>` 迁移，或直接新建库重来。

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

### admissionControl（P2 写入治理，默认关闭）

开启后每条抽取候选先过准入判定，低于阈值被拒绝且不落库；行为与上游 `AdmissionController` 一致：

```yaml
admissionControl:
  enabled: true
  preset: 'conservative'      # conservative | balanced | aggressive
  utilityMode: 'standalone'   # standalone | off | batch
  persistRejectedAudits: true
  # rejectedAuditFilePath: '~/.dsh/admission-audit/rejections.jsonl'  # 默认 <dbPath>/../admission-audit/rejections.jsonl
```

可透传字段：`enabled`、`preset`、`utilityMode`、`weights`、`rejectThreshold`、`admitThreshold`、`utilityVetoThreshold`、`noveltyCandidatePoolSize`、`recency`、`typePriors`、`auditMetadata`、`persistRejectedAudits`、`rejectedAuditFilePath`、`model`（其余键被忽略）。每次拒绝都会把 `AdmissionRejectionAuditEntry`（`version: "amac-v1"`）追加为一行 JSONL。`preset` 只选上游预设，不传则用上游默认。

## 安装与验证

```powershell
# 依赖（插件目录内，使用自己的 npm cache；本机 profile 的 pnpm 安装不可写系统 npm cache）
npm install --omit=dev --cache F:\dsh\tmp\npm-cache --registry https://registry.npmjs.org

# 通过 DSH plugin_manager 安装 bundle（会 link 到 profile 并加入 bundle 列表）
# plugin_manager action=install_bundle target=F:\dsh\plugins\dsh-memory-lancedb-pro
```

本机已在 desktop profile 通过 `plugin_manager install_bundle` 安装（`application: applied`），`cordis_inspect` 可见 6 个 `memory_*` 工具 + 3 个 `self_improvement_*` 工具并完成实测：

| 验证 | 结果 |
|---|---|
| 单测 + 集成测试（`npm test`，86 条） | 86/86 通过 |
| P0-1 tier 晋升/降级（真实 LanceDB + 真实 decay/TierManager） | 通过（`test/service.test.mjs` 的 P0-* 用例） |
| P0-2 连续同 query 重复召回抑制 / 新 query 不抑制 | 通过（`test/recall-policy.test.mjs`、`test/plugin-hooks.test.mjs`） |
| P0-3 memory_recall 输出 diagnostics、memory_stats.lastRecall | 通过（`test/service.test.mjs`） |
| P1-1 export 全 scope + 分页无截断 / import round-trip / id 幂等 / 无效条目校验 | 通过（`test/maintenance.test.mjs`，含 1200 行假 store 分页用例） |
| P1-2 delete-bulk 无收窄条件拒绝 / dry-run 不写库 / `--apply` 仅删作用域内匹配行 | 通过（`test/maintenance.test.mjs`） |
| P1-3 upgrade dry-run + `--no-llm` 升级 / reembed 原地拒绝 + 保留 id/scope/timestamp + 幂等 | 通过（`test/maintenance.test.mjs`） |
| P1-4 list / search / stats 命令视图 | 通过（`test/maintenance.test.mjs`） |
| `/memory-pro` 命令注册 / help / 卸载清理 | 通过（`test/plugin-hooks.test.mjs`） |
| P2-1 NoisePrototypeBank 初始化 + 传入 SmartExtractor + noisePrototypes 关闭 | 通过（`test/governance.test.mjs`） |
| P2-2 admission control 拒绝候选 + JSONL 审计落盘 + 统计摘要 | 通过（`test/governance.test.mjs`） |
| P2-3 ManualEchoLedger 去重 / extractionPolicy none 零 LLM / throttle / userMdExclusive 召回过滤 | 通过（`test/governance.test.mjs`） |
| P3-1 canonical corpus 新建索引 / 增量同步 / 引用 path+行范围 / 非 md 忽略 / `corpus read` | 通过（`test/p3.test.mjs`） |
| P3-2 compaction/summary → session-summary 记忆（幂等、可召回、hook 落库） | 通过（`test/p3.test.mjs`） |
| P3-3 reflection 切片落库 / `self_improvement_log → review → extract_skill` | 通过（`test/p3.test.mjs`） |
| P3-4 dreaming light phase 归档重复记忆 / disabled 报错 | 通过（`test/p3.test.mjs`） |
| P4 配置 UI：patch 校验/合并/脱敏、describe/save 路由、鉴权拒绝、只读降级、client 槽位注册、`index.apply` 注册 webServer 路由 | 通过（`test/settings-bridge.test.mjs`） |
| P5 国产 Embedding 预设：8 个 preset 结构、`applyEmbeddingPreset` 填充/覆盖/requestDimensions、dashscope 无 Key 回退本地哈希、ollama 免 Key 远端、config provider 校验 | 通过（`test/embedding-presets.test.mjs`） |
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
- **运维命令（P1）**：DSH 用全局命令 `/memory-pro` 替代上游 `memory-pro` CLI；`list/search/stats/export/import/delete/delete-bulk/upgrade/reembed` 已可用。`delete-bulk` 需 `--before`/`--category` 收窄并默认 dry-run，破坏性执行加 `--apply`；`reembed` 只能写入新的 `dbPath`，无 `--force`。未接入审批弹窗（`approval.request` 要求 open turn，slash command 不在 turn 内）。
- **写入治理（P2）**：`noisePrototypes` 在自动捕获抽取前做 embedding 噪声预过滤（在 `local` 哈希向量下仅近字面重合命中，语义原型检测需要真实 embedding）；`admissionControl` 默认关闭，开启后低质候选被拒且可落 JSONL 审计；`manualEchoGuard` 阻止手动写入的同一文本被自动捕获/兜底重复入库；`extractionPolicy` 的 `none` 让该 scope 零 LLM 调用；`extractionThrottle` 默认每小时 30 次成功抽取，超限返回 `throttled` 并保留缓冲；`workspaceBoundary.userMdExclusive` 让 USER.md 保留的记忆不参与召回。`memory_stats.governance` 汇总这些开关与当前小时计数。
- **高级记忆形态（P3）**：`canonicalCorpus` 显式开启（默认 false）后索引工作区 `MEMORY.md` / `memory/**.md`，带 path+行号返回，`syncOnSearch` 增量同步（受 `syncIntervalMs` 节流）；`sessionMemory`（默认 false）在收到 DSH `compaction/summary` 时写 `session-summary` 记忆且不参与 tier 晋升；`memoryReflection`（默认 false）在会话结束或 `/memory-pro reflect` 时把会话交给当前 LLM 生成反思并写入 reflection 记忆；`dreaming`（默认 false）在 `/memory-pro dream` 或显式 `autoIntervalMinutes` 时执行 sweep。`self_improvement_*` 三个工具默认开启（`selfImprovement.enabled: false` 可关闭），写 `.learnings/LEARNINGS.md`、`ERRORS.md` 并按需生成 `skills/<name>/SKILL.md`。`memory_stats.advanced` 汇总这些状态。
  - **未完成**：dreaming 的 dry-run 预演与一键回滚（上游引擎不提供）；执行/定时 sweep 前请 `/memory-pro export` 备份。corpus 写入统一用 `global` scope（上游 agent "main" 规则），`scopeMode: agent` 下不会隔离语料。`memoryReflection`/`dreaming` 依赖真实 LLM 客户端；`llm.mode: dsh` 下通过当前默认模型调用。
- **未移植**：多 provider 凭据池、Redis 跨机锁、自动备份、`migrate`（从旧 built-in `memory-lancedb` 直接迁移）及 `consolidate`；OpenClaw 专属集成（native memory provider runtime、dreaming bridge、protected transcript recall）不做。**OpenAI Codex OAuth 登录明确不做**（`llm.auth: oauth`）：DSH 已有统一模型凭据，用 `llm.mode: dsh` 或 `llm.mode: openai` + `apiKeyEnv` 即可。上游 60 个编译模块全部随包保留，当前约 40 个被实际加载。
- **未改上游**：`vendor/upstream/*.js` 是上游 `dist/src` 全部 60 个模块的原样拷贝（仅作为 vendored 代码）；DSH 适配逻辑全部在 `lib/` 与 `index.js`。升级上游时重新拷贝 `dist/` 并跑 `npm test`。
- **并发**：上游 `MemoryStore` 使用 `proper-lockfile` 做跨进程写锁；本插件在 `close()` 只 `flush()`、不 `destroy()` 单例 store（规避上游 #1035 的 reload 后 store 被销毁问题）。
- 卸载插件不会删除 `~/.dsh/memory-lancedb-pro` 数据；如需清空请自行删除该目录（先停 DSH）。

## 路线图

全部四个阶段已交付，详情与验收证据见 [ROADMAP.md](./ROADMAP.md)：
P0 召回与生命周期闭环（TierManager、重复召回抑制）→ P1 运维面（导入导出/批量删除/升级/重嵌入）→
P2 写入治理（噪声原型库、准入控制、回声防护）→ P3 高级记忆形态（canonical corpus、session memory、reflection、dreaming）。

## 测试

```powershell
cd F:\dsh\plugins\dsh-memory-lancedb-pro
npm test          # 86 条：args / config / conversation / dsh-llm / local-embedder / recall-policy / service / plugin-hooks / maintenance / governance / p3 / settings-bridge / embedding-presets
```

测试全部使用真实 LanceDB 临时目录（`os.tmpdir()`），LLM 走注入的 stub；`test/plugin-hooks.test.mjs` 用假 ctx 验证 hook 注册与卸载。`node --test` 在本机沙箱里无法 spawn 子进程，因此脚本使用 `--test-isolation=none`。
