# Project Memory — Stateful AI MCP + Context Proxy

## Ringkasan Proyek
- **Nama / Versi**: `stateful-ai-mcp` (`v0.3.0`)
- **Lokasi**: `d:\National Seismic Instrument\AI\Statefull AI MCP`
- **Live Server (Raspberry Pi)**: `nsi@nsi-raspi.local:/home/nsi/Statefull_AI`, unit `stateful-ai-proxy.service`, port `4310`, dashboard `http://nsi-raspi.local:4310/ui`, DB `/home/nsi/Statefull_AI/data/stateful-ai.db`
- **Runtime**: Node.js `>=22.13.0`, TypeScript (`ES2022` / `NodeNext`, ESM), `node:sqlite` + FTS5 (`unicode61`)
- **Dependensi utama**: `@modelcontextprotocol/sdk` (`^1.25.1`), `zod` (`^4.6.7`)

## Arsitektur & File Utama
- `src/index.ts`: Entrypoint stdio MCP server (`dist/index.js`), membaca `STATEFUL_MCP_DB` (default `data/stateful-ai.db`).
- `src/server.ts`: `createStatefulServer` mendaftarkan 14 MCP tools:
  - **Memory**: `memory_remember`, `memory_recall`, `memory_update`, `memory_forget`, `memory_purge`, `memory_stats`
  - **Tasks & Checkpoints**: `task_upsert`, `task_list`, `checkpoint_save`, `checkpoint_latest`
  - **Context & Turns**: `context_pack`, `turn_search`
  - **Portability**: `memory_export`, `memory_import` (`stateful-ai-mcp/v1`)
- `src/memory.ts`: `MemoryRepository` mengelola SQLite WAL (`busy_timeout = 5000`), migrasi skema `v1 -> v10` (`schema_migrations`, kolom `session_states.active_tools`, `tool_last_used`, `tools_saved_tokens_total`, `summary_source`, `summary_refined_at`, `summary_error`, `memories.embedding`, `proxy_settings`, serta `request_logs` dengan kolom `prompt_rewrite_status`, `prompt_rewrite_note`, `tool_select_status`, `tool_select_note`), FTS5 triggers (`memory_search`, `turns_search`), `syncSessionTurns` (deteksi prefix divergence via `msg_hash`), `recordProxyUsage`, `listRecentRequestLogs`, `semanticRecall`, `upsertSessionActiveTools`, `recordSummaryRefinementError`, `getProxySettings`/`saveProxySettings`, retensi otomatis (`upsertSessionSummary` memangkas `raw_json = '{}'`, `pruneOldSessions`, `pruneOldRequestLogs`, `compactDatabase` `VACUUM`, `runRetentionMaintenance`), dan `buildContextPack` (hybrid FTS5 + prefix `*` + fuzzy similarity + semantic embeddings opsional, filter scaffolding VS Code, snippet hingga `560` char, dan backfill turn relevan lintas sesi `| prev-session`).
- `src/compactor.ts`: Estimasi token (`length / 3.8`), `truncateHeadTail`, `compactOldToolOutput` (mempertahankan awal, ekor, stack trace `e:`/`FAILURE`/`Exception`/`Error:`, dan marker status), ekstraksi kata kunci FTS (`extractKeywordsForSearch` + pembobotan istilah teknis), skor kemiripan (`computeFuzzySimilarity`), snippet terfokus (`extractQueryFocusedSnippet`), deteksi/pemisahan scaffolding IDE (`countLeadingBootstrapMessages`, `extractUserRequestText`, `isScaffoldingUserMessage`), serta `compactEvictedTurns`.
- `src/tool-pruner.ts`: Dynamic Tools 5-lapis (`pruneToolsForRequest`, plus `listCoreToolNames` dan `buildMcpGroupCatalog`) untuk OpenAI Chat, Anthropic Messages, dan OpenAI Responses: menjaga core tools + `tool_choice` + nama tool eksplisit, mendukung pilihan grup dari AI pembantu (`llmSelectedGroups` + `llmToolsDecisionRan`), ekspansi intent bilingual ID/EN, cap auto-unlock maksimal `6` tool utama per grup MCP (`perGroupAutoCap = 6` dengan prioritas kata kerja aksi utama), sticky toolset 2-tier TTL (`speculativeTtl = 2` untuk tool belum dipanggil vs `ttlLimit` default `6` untuk tool terpakai + pruning instan saat AI pembantu mengembalikan `[]`), serta katalog grup tersembunyi auto-unlock.
- `src/proxy.ts`: `createStatefulProxyServer` menangani OpenAI `/v1/chat/completions`, Anthropic `/v1/messages`, OpenAI `/v1/responses`, Remote MCP `/mcp` (dan `/ns/<project>/mcp`), `/ui`, `/health`, `/stateful/stats`, `/stateful/overview`, `/stateful/turns`, `/stateful/models`, `POST /stateful/config`, dan `POST /stateful/maintenance`:
  - **Bootstrap & Session Stability**: `pinnedBootstrapMsgs` mem-pin instruksi IDE terdepan (`<instructions>`, `<modeInstructions>`, `<environment_info>`, `<workspace_info>`) pada `role: "user"` (aman terhadap upstream yang menolak system prompt pihak ketiga), dan `deriveSessionId` menstabilkan session ID menggunakan `VSCODE_TARGET_SESSION_LOG` (atau `<workspace_info>` + giliran pertama) meski ganti model di tengah sesi.
  - **Turn Assistance Paralel (`prepareTurnAssistance`)**: Menjalankan `maybeRewriteLastUserPrompt` (koreksi typo ringan, dilewati pada tool-loop) dan `selectToolGroupsWithHelperModel` (mengirim prompt user, daftar hingga 14 tool IDE bawaan, konteks 2 giliran terakhir, grup sticky aktif, dan katalog MCP; aturan eksplisit mengembalikan `[]` untuk tanya-jawab konseptual/perbandingan).
  - **Anti-Halusinasi & Passthrough Recall**: `detectGroundingWarning` menyuntikkan `[Grounding Guard]` bila output tool terakhir `(no output)`, kosong, atau mengandung error/exit failure; `detectToolLoopWarning` menyisipkan `[Loop Guard]`; `buildPassthroughExtraContext` menyuntikkan memori & checkpoint relevan (maks `700` token) bahkan saat `passthrough-short`; `scheduleBackgroundSummaryRefinement` menerapkan `Strict Evidence Rule` dan mengekstrak `<memories>` + `<checkpoint>` ke SQLite.
- `src/ui.ts`: `renderDashboardHtml` menyajikan Web Dashboard UI (`/ui`) dengan ringkasan token/tool pruning, daftar sesi (`sticky` = tool MCP aktif terpin), **Request Logs** (kolom `Tools` dengan badge `ai:`/`regex`/`fallback` dan `TypoFix`), `memories`, `tasks`, `checkpoints`, `turns`, dan **Settings** live (`summaryModel`, `embeddingModel`, `rewriteUserPrompt`, `llmDynamicTools`, `dynamicTools`, `autoExtractMemories`).
- `src/proxy-cli.ts`: Entrypoint HTTP proxy (`dist/proxy-cli.js`), memuat `.env` via `process.loadEnvFile`.
- `.env.example` & `scripts/raspi-update.sh`: Template env proxy dan skrip update Raspi (`git pull`, `npm ci`, `npm run build`, restart systemd).
- `.vscode/mcp.json`: Konfigurasi lokal MCP stdio (biarkan perubahan lokal tidak dicommit bila dimodifikasi lokal).

## Keputusan & Konfigurasi Penting
- **Routing & Isolasi**: Namespace dari header `x-stateful-namespace`, prefix `/ns/<project>/...`, atau `STATEFUL_PROXY_NAMESPACE` (`default`). `buildUpstreamUrl` mencegah duplikasi `/v1/v1`.
- **Helper Model (`summaryModel`)**: Di Raspi memakai model cepat (`cmc/deepseek/deepseek-v4-flash-fast`, ~1.3–2s) agar tidak timeout di batas `STATEFUL_PROXY_REWRITE_TIMEOUT_MS` (`4000` ms).
- **Compaction Aman**: `findSafeOpenAICutIndex` / `findSafeAnthropicCutIndex` menjaga pasangan `tool_calls`/`tool_use` <-> `tool`/`tool_result`; `<userRequest>` aktif tetap dipertahankan (`[Active User Request]`).
- **Variabel Lingkungan (`.env`)**:
  - `STATEFUL_PROXY_HOST` (`127.0.0.1`), `STATEFUL_PROXY_PORT` (`4310`), `STATEFUL_PROXY_UPSTREAM` (upstream 9router, contoh Raspi `http://127.0.0.1:20128/v1`), `STATEFUL_PROXY_NAMESPACE` (`default`)
  - `STATEFUL_PROXY_RECENT_MESSAGES` (`8`), `STATEFUL_PROXY_RECENT_TOKENS` (`4200`), `STATEFUL_PROXY_PASSTHROUGH_TOKENS` (`4800`), `STATEFUL_PROXY_CONTEXT_TOKENS` (`1800`), `STATEFUL_PROXY_MAX_SUMMARY_CHARS` (`2800`), `STATEFUL_PROXY_MAX_OLD_TOOL_CHARS` (`4500`)
  - `STATEFUL_PROXY_SUMMARY_MODEL`, `STATEFUL_PROXY_AUTO_EXTRACT_MEMORIES` (`true`), `STATEFUL_PROXY_REWRITE_USER_PROMPT` (`false`), `STATEFUL_PROXY_REWRITE_TIMEOUT_MS` (`4000`), `STATEFUL_PROXY_EMBEDDING_MODEL`
  - `STATEFUL_PROXY_DYNAMIC_TOOLS` (`true`), `STATEFUL_PROXY_LLM_DYNAMIC_TOOLS` (`true`), `STATEFUL_PROXY_MAX_TOOLS` (`32`), `STATEFUL_PROXY_MIN_TOOLS_TO_FILTER` (`20`), `STATEFUL_PROXY_MIN_TOOLS_TOKENS` (`2500`), `STATEFUL_PROXY_TOOL_TTL` (`6`), `STATEFUL_PROXY_ALWAYS_KEEP_TOOLS`; bypass via header `x-stateful-bypass-tools: 1`
  - `STATEFUL_PROXY_MAX_SESSIONS` (`50`), `STATEFUL_PROXY_SESSION_MAX_AGE_DAYS` (`30`)

## Perintah Build & Verifikasi
- `npm run typecheck` — `tsc --noEmit -p tsconfig.json`
- `npm run build` — kompilasi ke `dist/` (wajib sebelum restart `npm start` / `npm run proxy`)
- `npm test` — `tsx --test tests/*.test.ts` (**29 test cases** di `tests/memory.test.ts`, `tests/proxy.test.ts`, `tests/server.test.ts`)
- `npm run proxy` — jalankan HTTP proxy (`dist/proxy-cli.js`)
- `npm start` — jalankan stdio MCP server (`dist/index.js`)
