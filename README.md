# Stateful AI MCP + Context Proxy

Local-first MCP server + Stateful Context Proxy (`v0.3.0`) using `node:sqlite` + FTS5. Enables long single-session coding with flat input tokens across BYOK tools (Cline, Roo Code, Continue, OpenCode, custom apps) chained in front of **9router** (or any OpenAI/Anthropic-compatible upstream).

## Architecture (Chained with 9router)

```text
BYOK Client (Cline / Roo / Continue / OpenCode)
  --> Stateful Context Proxy (http://127.0.0.1:4310)
        - Syncs turns into SQLite + FTS5 (`data/stateful-ai.db`)
        - Keeps recent turns (preserving tool_calls / tool_use pairs)
        - Replaces evicted history with rolling summary + checkpoint + tasks + FTS5 memories/turns
  --> 9router (STATEFUL_PROXY_UPSTREAM, default http://127.0.0.1:20128/v1)
  --> Upstream LLM Providers
```

## Commands

- `npm install`
- `npm run typecheck`
- `npm run build`
- `npm test`
- `npm start` — start stdio MCP server (`dist/index.js`)
- `npm run proxy` — start Stateful Context Proxy (`dist/proxy-cli.js`)

## Proxy Configuration (Environment Variables)

- `STATEFUL_PROXY_HOST` (default `127.0.0.1`)
- `STATEFUL_PROXY_PORT` (default `4310`)
- `STATEFUL_PROXY_UPSTREAM` (default `http://127.0.0.1:20128/v1`, point to your 9router URL)
- `STATEFUL_PROXY_UPSTREAM_KEY` (optional fallback API key if client omits auth header)
- `STATEFUL_MCP_DB` (default `data/stateful-ai.db`)
- `STATEFUL_PROXY_NAMESPACE` (default `default`)
- `STATEFUL_PROXY_RECENT_MESSAGES` (default `8`)
- `STATEFUL_PROXY_RECENT_TOKENS` (default `4200`)
- `STATEFUL_PROXY_PASSTHROUGH_TOKENS` (default `4800`)
- `STATEFUL_PROXY_CONTEXT_TOKENS` (default `1800`)
- `STATEFUL_PROXY_SUMMARY_MODEL` (optional background summary refiner model ID on 9router)
- `STATEFUL_PROXY_AUTO_EXTRACT_MEMORIES` (default `true`, automatically saves durable facts/decisions emitted during background summary refinement)
- `STATEFUL_PROXY_EMBEDDING_MODEL` (optional `/v1/embeddings` model ID for semantic memory recall + background backfill; falls back cleanly to FTS5 if unset/unavailable)

See `.env.example` for all supported variables and `scripts/raspi-update.sh` for single-command Raspberry Pi updates.

## BYOK Client Setup (with 9router upstream)

- **Universal / Global OpenAI-compatible (9Router Copilot / Cline / Roo Code / Continue / OpenCode)**:
  - Base URL: `http://127.0.0.1:4310/v1` (shared across all projects; each chat thread still gets its own isolated `auto-...` session)
  - API Key: your 9router API key (or leave blank if `STATEFUL_PROXY_UPSTREAM_KEY` is set in `.env`)
  - Model: any 9router model ID / alias
- **Universal / Global Anthropic-compatible (`ANTHROPIC_BASE_URL` / Claude Code / Roo Anthropic)**:
  - Base URL: `http://127.0.0.1:4310`
  - API Key: your 9router API key (or `STATEFUL_PROXY_UPSTREAM_KEY` fallback)
- **Optional per-project namespace isolation**:
  - OpenAI Base URL: `http://127.0.0.1:4310/ns/<project>/v1`
  - Anthropic Base URL: `http://127.0.0.1:4310/ns/<project>`
  - Or pass header `x-stateful-namespace: <project>`
- **Diagnostics & Remote MCP**:
  - `GET http://127.0.0.1:4310/ui` (or `/`) — local Web Dashboard UI (stats, sessions, sticky tools & tool token savings, request timeline logs, memories, tasks, checkpoints, turn search, live Settings for Summary/Embedding models & Auto-Extract)
  - `POST http://127.0.0.1:4310/mcp` (or `/ns/<project>/mcp`) — Stateless Remote MCP over Streamable HTTP exposing all 14 stateful tools
  - `GET http://127.0.0.1:4310/health`
  - `GET http://127.0.0.1:4310/stateful/stats`
  - `GET http://127.0.0.1:4310/stateful/overview`
  - `GET http://127.0.0.1:4310/stateful/turns`
  - `GET http://127.0.0.1:4310/stateful/models` & `POST http://127.0.0.1:4310/stateful/config` (live runtime config persisted in SQLite `proxy_settings`)
  - `POST http://127.0.0.1:4310/stateful/maintenance` (trim compacted `raw_json`, FIFO session retention, `VACUUM`)
  - Response headers: `x-stateful-mode`, `x-stateful-session`, `x-stateful-original-tokens-est`, `x-stateful-sent-tokens-est`, `x-stateful-saved-tokens-est`, `x-stateful-tools-original`, `x-stateful-tools-sent`, `x-stateful-tools-saved-tokens-est`
  - Bypass per request: `x-stateful-bypass: 1` (full bypass) or `x-stateful-bypass-tools: 1` (tools bypass)

## MCP Tools (14 total)

- **Memory**: `memory_remember`, `memory_recall`, `memory_update`, `memory_forget`, `memory_purge`, `memory_stats`
- **Tasks & Checkpoints**: `task_upsert`, `task_list`, `checkpoint_save`, `checkpoint_latest`
- **Context & Turns**: `context_pack`, `turn_search`
- **Portability**: `memory_export`, `memory_import`
