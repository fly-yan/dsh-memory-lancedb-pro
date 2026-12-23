# Third-party notices

## memory-lancedb-pro (vendored core)

`vendor/upstream/*.js` contains the unmodified compiled output (`dist/src`, 60 ESM modules) from
[CortexReach/memory-lancedb-pro](https://github.com/CortexReach/memory-lancedb-pro)
(version `1.1.0-beta.11`, commit `9463e5be4c82d41b540ce9cd699a559d8ee843f2`, master branch snapshot).
`vendor/upstream/src-ts/` keeps the 60 matching TypeScript sources for readability only.

The upstream project declares the MIT License in its `package.json`; the
snapshot used here did not include a root LICENSE file. Copyright belongs to
the upstream authors (CortexReach / memory-lancedb-pro contributors).

The current DSH adapter loads roughly 30 of these modules (the dependency
closure of `store`, `embedder`, `retriever`, `smart-extractor`, `llm-client`,
`scopes`, `decay-engine`, `tier-manager`, `smart-metadata`, `noise-filter`,
`adaptive-retrieval`, `access-tracker`, `auto-capture-cleanup`). The remaining
modules are carried unmodified so later roadmap phases (noise prototypes,
admission control, canonical corpus, reflection, dreaming, ...) can be wired
without re-vendoring.

### Runtime dependencies (installed via npm, not vendored)

| Package | License |
|---|---|
| `@lancedb/lancedb` | Apache-2.0 |
| `openai` | Apache-2.0 |
| `proper-lockfile` | MIT |
| `apache-arrow` (transitive) | Apache-2.0 |
| `json5` (transitive) | MIT |

See the respective package LICENSE files under `node_modules/` for full text.
