# LanceDB memory

为 DSH 提供本地长期记忆：自动捕获、自动召回、混合检索与生命周期衰减。

## 功能

- 基于 LanceDB 的本地记忆库，默认位于 `~/.dsh/memory-lancedb-pro`
- 混合检索：向量 + BM25，可配置交叉编码器重排
- 自动召回：在步骤进入前把相关记忆以 `<relevant-memories>` 安全包裹注入上下文
- 自动捕获：轮结束时缓冲对话，经 LLM 提取 / 去重 / 合并写入记忆；模型不可用时保留缓冲重试
- 6 个记忆工具：`memory_recall`、`memory_store`、`memory_update`、`memory_forget`、`memory_stats`、`memory_list`；另有 3 个自我改进工具 `self_improvement_log / review / extract_skill`（写工作区 `.learnings/`，默认开启）
- 作用域隔离：`global` 或按 agent 隔离，可配置额外作用域白名单
- 生命周期：Weibull 衰减、访问强化、tier 晋升/降级（手动召回后由 TierManager 维护，可配置阈值）
- 召回质量：连续同 query 的自动召回不重复注入同一记忆；`memory_recall` 返回检索诊断（命中的 vector/bm25 条数、rerank、耗时）
- 运维命令 `/memory-pro`：`list / search / stats / export / import / delete / delete-bulk / upgrade / reembed`；导出默认覆盖全部 scope，批量删除默认 dry-run
- 高级形态（默认关闭，需配置开启）：`canonicalCorpus` 索引工作区 `MEMORY.md` / `memory/**.md`（带 path+行号）；`sessionMemory` 把 DSH `compaction/summary` 写成 session-summary 记忆；`memoryReflection` 在会话结束/`/memory-pro reflect` 生成反思记忆；`dreaming` 通过 `/memory-pro dream` 或显式间隔做去重归档/晋升/模式反思

命令还支持 `corpus status|sync|read`、`reflect`、`dream`。

## 侧边栏「长期记忆」配置页

左侧全局列表（插件 / 插件市场 / 上下文洞察 / 免费搜索 这一栏）中新增 **长期记忆** 入口；「插件」页里本 bundle 的详情页内也嵌有同一配置页。页面显示运行状态（embedding 引擎、记忆条数、FTS、上次召回）并可编辑基础开关、Embedding、LLM、检索、写入治理与高级形态配置；保存后通过 DSH 配置编辑器写回，插件自动重载。API Key 不回显。首次使用 0.5.0 需重启一次 DSH 应用以加载 Host 侧设置桥。

## 快速开始

安装后无需任何 API Key：`embedding.mode: auto` 在没有配置 provider 时自动使用内置词法哈希向量（512 维），检索偏向 BM25；`llm.mode: dsh` 通过 DSH 默认模型执行智能提取。

要获得语义向量召回，请在插件配置中设置 OpenAI 兼容 embedding 服务，例如：

国产服务商已做预设（优先适配）：把 `embedding.provider` 设为 `dashscope`（阿里云百炼 `text-embedding-v4`，1024 维）、`siliconflow`（硅基流动 `BAAI/bge-m3`，1024 维）、`zhipu`（智谱 `embedding-3`，1024 维）、`ark`（火山方舟，2048 维）、`hunyuan`（腾讯混元，1024 维）、`modelscope`（魔搭 Qwen3-Embedding-8B，4096 维），或本地 `ollama` / `xinference`（bge-m3，无需 Key），`baseURL`/`model`/`dimensions`/`apiKeyEnv` 都会自动填好；显式字段优先。没有 Key 时自动回退内置词法哈希向量。完整预设表与地址见包内 README「国产 Embedding 预设」。

```yaml
embedding:
  mode: 'openai-compatible'
  apiKeyEnv: 'JINA_API_KEY'
  baseURL: 'https://api.jina.ai/v1'
  model: 'jina-embeddings-v5-text-small'
  dimensions: 1024
```

API Key 通过 DSH 凭据名（`apiKeyEnv`）解析，不会明文写进插件配置。

## 用法

直接对模型说「记住……」或使用记忆工具。自动召回会在相关提问前注入历史记忆，无需手动调用。

完整配置项、行为说明、未移植的上游能力与验证记录见包内 README。
