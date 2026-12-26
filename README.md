# dsh-memory-lancedb-pro

**为 DeepSeek Harness 提供本地长期记忆：自动召回、自动捕获、混合检索与生命周期管理。**

[![npm version](https://img.shields.io/npm/v/dsh-memory-lancedb-pro.svg)](https://www.npmjs.com/package/dsh-memory-lancedb-pro)
[![license](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)
![DeepSeek Harness plugin](https://img.shields.io/badge/DeepSeek%20Harness-plugin-4f46e5)

本插件把 [CortexReach/memory-lancedb-pro](https://github.com/CortexReach/memory-lancedb-pro) 的长期记忆能力移植到了 DeepSeek Harness。记忆保存在本机的 LanceDB 中：对话开始前自动注入相关记忆，对话结束后自动提取值得保留的信息，并且可以用模型工具或 `/memory-pro` 命令查看、整理和迁移。

[快速开始](#快速开始) · [配置参考](docs/DETAIL.md) · [更新日志](CHANGELOG.md) · [路线图](ROADMAP.md)

## 特性

- **自动召回**：每轮推理前检索相关记忆，以 `<relevant-memories>` 上下文注入；连续重复提问不会重复注入同一条记忆。
- **自动捕获**：轮次结束后缓冲对话，由 LLM 提取、去重、合并并写入长期记忆；模型不可用时保留缓冲等待重试。
- **混合检索**：LanceDB 向量检索 + BM25，可选重排；`memory_recall` 会返回检索诊断信息。
- **本地优先**：记忆默认存放在 `~/.dsh/memory-lancedb-pro`，不依赖外部数据库服务；没有配置 Embedding Key 时也能零成本起步。
- **长期维护**：访问强化、时间衰减、tier 晋升/降级、写入治理和可选的高级记忆形态。
- **原生集成**：自动挂接 DSH 的对话生命周期，提供 9 个模型工具、全局命令和侧边栏配置页。

## 安装

需要已经安装并可使用 DeepSeek Harness。通过 DSH 的插件管理安装 npm 包：

```sh
dsh plugin --profile desktop add dsh-memory-lancedb-pro
```

把 `desktop` 替换为你实际使用的 profile 名称（例如 `web`）。也可以在 DSH 的插件管理界面中按 npm 包名安装。

安装后重启一次 DSH。左侧导航会出现 **长期记忆**；「插件」页里的 `dsh-memory-lancedb-pro` 详情也会嵌入同一个配置页。

> 如果此前从本地路径或 GitHub 安装过，请先从 profile 移除旧条目再安装 npm 版，避免同时启用两个安装源。

## 快速开始

安装后即可直接对话，**无需额外配置 API Key**。默认行为：

- 自动召回相关记忆，并在推理前注入上下文。
- 自动捕获值得保留的对话内容（`llm.mode: dsh`，使用 DSH 当前默认模型）。
- 没有配置 Embedding 服务时，使用内置的 512 维词法哈希向量；它不是语义向量，检索会偏向 BM25。要获得真正的语义召回，请配置 Embedding 服务。

### 启用语义召回（推荐）

在侧边栏 **长期记忆 → Embedding** 中选择服务商，或在插件配置中写入：

```yaml
embedding:
  provider: 'dashscope'   # 阿里云百炼；也可以是下面的其他预设
```

内置预设：`dashscope`（阿里云百炼）、`siliconflow`（硅基流动）、`zhipu`（智谱）、`ark`（火山方舟）、`hunyuan`（腾讯混元）、`modelscope`（魔搭）、`ollama`（本地 Ollama）、`xinference`（本地 Xinference）。

设置 `provider` 后，对应的 `baseURL` / `model` / `dimensions` / `apiKeyEnv` 会自动补齐；显式写的字段优先。提供对应服务商的 Key（DSH 凭据或环境变量，例如 `DASHSCOPE_API_KEY`）即可；`ollama` 和 `xinference` 无需 Key。完整默认值见 [Embedding 配置参考](docs/DETAIL.md#embedding)。

> **切换模型或维度后，旧向量库不兼容。** 请把 `dbPath` 指向新目录后用 `/memory-pro reembed --source-db <旧库>` 迁移，或直接新建记忆库。

### 默认配置

```yaml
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

常用配置项：

| 字段 | 默认 | 说明 |
|---|---|---|
| `dbPath` | `~/.dsh/memory-lancedb-pro` | LanceDB 数据目录，支持 `~` |
| `scope` / `scopeMode` | `global` / `global` | 默认作用域；`scopeMode: agent` 时按 agent 隔离 |
| `autoRecall` | `true` | 推理前自动注入相关记忆 |
| `autoCapture` | `true` | 轮次结束后自动提取并保存记忆 |
| `smartExtraction` | `true` | 使用 LLM 智能提取 6 类记忆和 L0/L1/L2 元数据 |
| `embedding.mode` | `auto` | `auto` / `openai-compatible` / `local` |
| `embedding.provider` | `auto` | 选择内置 Embedding 预设，详见上文 |
| `llm.mode` | `dsh` | `dsh` 使用 DSH 默认模型；`openai` 使用独立的 OpenAI 兼容端点 |
| `retrieval.mode` | `hybrid` | `hybrid` / `vector`；还可配置权重、重排、时间衰减等 |
| `enableManagementTools` | `true` | 为 `false` 时不再注册 `memory_stats` 和 `memory_list` |
| `selfImprovement.enabled` | `true` | 为 `false` 时不再注册 3 个 `self_improvement_*` 工具 |

完整字段、默认值、写入治理、检索重排和高级形态的配置见 [配置与行为参考](docs/DETAIL.md)。

## 使用

正常对话即可；你也可以直接对模型说「请记住……」「以后都按这个来」来帮助自动捕获。手动管理和迁移使用下面的工具或命令。

### 模型工具

| 工具 | 用途 |
|---|---|
| `memory_recall` | 混合检索长期记忆；支持 `query` / `limit` / `category` / `scope`，并累加访问计数 |
| `memory_store` | 手动保存一条长期记忆（`text` / `category` / `importance` / `scope`） |
| `memory_update` | 按完整 id 或 8 位以上前缀原地更正记忆；修改文本会重新嵌入并保留 id 和时间 |
| `memory_forget` | 按完整 id 或 8 位以上前缀永久删除一条记忆 |
| `memory_stats` | 查看记忆数量、存储路径、Embedding 模式、检索配置和上次召回诊断 |
| `memory_list` | 列出最近记忆 |

另有 `self_improvement_log`、`self_improvement_review`、`self_improvement_extract_skill`，用于把学习和错误记录到工作区 `.learnings/`，并可按需生成 `skills/<name>/SKILL.md` 脚手架。

### `/memory-pro` 命令

在输入框输入 `/memory-pro help` 可查看完整用法。

| 用途 | 子命令 |
|---|---|
| 查看 | `list`、`search <query>`、`stats`、`help` |
| 备份与迁移 | `export`、`import <file>`、`reembed` |
| 清理与升级 | `delete <id\|prefix>`、`delete-bulk`、`upgrade` |
| 高级形态 | `corpus`（`status` / `sync` / `read`）、`reflect`、`dream` |

```text
/memory-pro stats
/memory-pro search "用户的咖啡偏好"
/memory-pro export --output memories-backup.json
/memory-pro delete-bulk --before 2026-01-01 --scope global
```

- `export` 默认导出全部 scope 和全部行，不包含向量，适合做备份。
- `delete-bulk` 必须用 `--before` 和/或 `--category` 收窄范围，默认 dry-run；确认后加 `--apply` 才会删除。
- `dream` 没有 dry-run 或回滚，执行前请先用 `/memory-pro export` 备份。
- 完整参数和每条命令的安全约束见 [命令参考](docs/DETAIL.md#memory-pro-完整命令)。

### 可选高级能力

以下能力默认关闭，按需在「长期记忆」配置页或 profile 配置中启用：

| 配置 | 作用 |
|---|---|
| `canonicalCorpus` | 索引工作区 `MEMORY.md` 和 `memory/**.md`，检索结果带文件路径和行号 |
| `sessionMemory` | 将 DSH 的 `compaction/summary` 保存为 session-summary 记忆 |
| `memoryReflection` | 在会话结束或 `/memory-pro reflect` 时生成本次对话的反思记忆 |
| `dreaming` | 通过 `/memory-pro dream` 或定时任务做 light / deep / rem sweep |
| `admissionControl` | 在自动捕获写入前过滤低质量候选，并可把拒绝记录写入 JSONL 审计文件 |

写入治理相关的 `noisePrototypes`、`manualEchoGuard` 等默认开启；适用范围和行为说明请查看 [行为与限制](docs/DETAIL.md)。

## 数据与安全

- **数据位置**：默认在 `~/.dsh/memory-lancedb-pro`。卸载插件不会删除记忆；如需清空，请先停止 DSH 再手动删除该目录。
- **提示注入防护**：自动召回的内容会被包在 `<relevant-memories>` 和 `[UNTRUSTED DATA …]` 中，模型不应把记忆内容当成指令执行。
- **凭据**：推荐用 DSH 凭据或环境变量提供 API Key；配置页不会回显已保存的 Key。`delete-bulk` 默认 dry-run，破坏性操作需要显式确认。
- **备份**：在执行 `dream`、`delete-bulk --apply`、`upgrade` 等维护操作前，建议先运行 `/memory-pro export`。

## 开发与贡献

推荐使用 Node.js 24：

```sh
npm ci
npm run typecheck
npm run build
npm test
```

当前有 86 条测试，覆盖参数解析、配置、召回与捕获、LanceDB 集成、运维命令、写入治理、高级能力、设置桥和 Embedding 预设。测试使用临时 LanceDB 目录，LLM 使用注入的 stub，并从 `dist/` 导入构建产物，因此干净 clone 需先运行 `npm run build`。核心适配代码位于 `src/index.ts`、`src/lib/` 和 `src/client.tsx`；`src/config/schema.ts` 定义设置页的配置 schema，`vendor/upstream/` 保留上游未修改的 JavaScript 模块及其 TypeScript 源码。架构、事件挂接和开发说明见 [开发参考](docs/DETAIL.md#架构)。

欢迎提交 Issue 和 PR。提交前请运行 `npm run typecheck && npm run build && npm test`，并尽量附上 DSH 版本、错误日志和复现步骤。

## 致谢与许可证

- 上游项目：[CortexReach/memory-lancedb-pro](https://github.com/CortexReach/memory-lancedb-pro)
- 复用上游 `MemoryStore`、`Embedder`、`MemoryRetriever`、`SmartExtractor`、`DecayEngine` 等模块；第三方许可见 [THIRD-PARTY.md](THIRD-PARTY.md)
- 本项目采用 MIT 许可证，见 [LICENSE](LICENSE)

如果这个插件对你有帮助，欢迎给仓库点一个 Star。
