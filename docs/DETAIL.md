# LanceDB memory

为 DSH 提供本地长期记忆：自动捕获、自动召回、混合检索与生命周期衰减。

## 功能

- 基于 LanceDB 的本地记忆库，默认位于 `~/.dsh/memory-lancedb-pro`
- 混合检索：向量 + BM25，可配置交叉编码器重排
- 自动召回：在步骤进入前把相关记忆以 `<relevant-memories>` 安全包裹注入上下文
- 自动捕获：轮结束时缓冲对话，经 LLM 提取 / 去重 / 合并写入记忆；模型不可用时保留缓冲重试
- 6 个工具：`memory_recall`、`memory_store`、`memory_update`、`memory_forget`、`memory_stats`、`memory_list`
- 作用域隔离：`global` 或按 agent 隔离，可配置额外作用域白名单
- 生命周期：Weibull 衰减、访问强化、tier 晋升/降级（手动召回后由 TierManager 维护，可配置阈值）
- 召回质量：连续同 query 的自动召回不重复注入同一记忆；`memory_recall` 返回检索诊断（命中的 vector/bm25 条数、rerank、耗时）
- 运维命令 `/memory-pro`：`list / search / stats / export / import / delete / delete-bulk / upgrade / reembed`；导出默认覆盖全部 scope，批量删除默认 dry-run

## 快速开始

安装后无需任何 API Key：`embedding.mode: auto` 在没有配置 provider 时自动使用内置词法哈希向量（512 维），检索偏向 BM25；`llm.mode: dsh` 通过 DSH 默认模型执行智能提取。

要获得语义向量召回，请在插件配置中设置 OpenAI 兼容 embedding 服务，例如：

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
