# Changelog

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
