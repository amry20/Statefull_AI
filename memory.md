# Project Memory — Stateful AI MCP + Context Proxy

## Ringkasan Proyek
- **Nama / Versi**: `stateful-ai-mcp` (`v0.3.0`)
- **Lokasi**: `d:\National Seismic Instrument\AI\Statefull AI MCP`
- **Runtime**: Node.js `>=22.13.0`, TypeScript (`ES2022` / `NodeNext`, ESM), `node:sqlite` + FTS5 (`unicode61`)
- **Dependensi utama**: `@modelcontextprotocol/sdk` (`^1.25.1`), `zod` (`^4.6.7`)

## Arsitektur & File Utama
- `src/index.ts`: Entrypoint stdio MCP server (`dist/index.js`), membaca `STATEFUL_MCP_DB` (default `data/stateful-ai.db`).
- `src/server.ts`: `createStatefulServer` mendaftarkan 14 MCP tools:
  - **Memory**: `memory_remember`, `memory_recall`, `memory_update`, `memory_forget`, `memory_purge`, `memory_stats`
  - **Tasks & Checkpoints**: `task_upsert`, `task_list`, `checkpoint_save`, `checkpoint_latest`
  - **Context & Turns**: `context_pack`, `turn_search`
  - **Portability**: `memory_export`, `memory_import` (`stateful-ai-mcp/v1`)
- `src/memory.ts`: `MemoryRepository` mengelola SQLite WAL (`busy_timeout = 5000`), migrasi skema `v1 -> v8` (`schema_migrations`, kolom `session_states.active_tools`, `tool_last_used`, `tools_saved_tokens_total`, `summary_source`, `summary_refined_at`, `summary_error`, `memories.embedding`, tabel `proxy_settings` dan `request_logs`), FTS5 triggers (`memory_search`, `turns_search`), `syncSessionTurns` (deteksi prefix divergence via `msg_hash`), `recordProxyUsage` (mencatat penghematan pesan + tools serta mengisi `request_logs`), `listRecentRequestLogs`, `semanticRecall` (cosine similarity opsional digabung dengan FTS5 di `buildContextPack`), `upsertSessionActiveTools`, `recordSummaryRefinementError`, `getProxySettings`/`saveProxySettings`, retensi otomatis (`upsertSessionSummary` memangkas `raw_json = '{}'`, `pruneOldSessions` FIFO per namespace + batas hari, `pruneOldRequestLogs`, `compactDatabase` `VACUUM`, `runRetentionMaintenance`), dan `buildContextPack` (hybrid FTS5 + prefix `*` + fuzzy similarity + semantic embeddings opsional, filter scaffolding VS Code, query-focused snippet hingga `560` char, dan backfill turn relevan lintas sesi dalam namespace yang sama berlabel `| prev-session`).
- `src/compactor.ts`: Estimasi token (`length / 3.8`), `truncateHeadTail` (menjaga awal + akhir pesan saat input panjang seperti log + pertanyaan di akhir), ekstraksi kata kunci FTS (`extractKeywordsForSearch` dengan pemecahan `camelCase`/`snake_case`/path dan menjaga angka teknis 3+ digit, stopword EN + ID), skor kemiripan trigram/stem (`computeFuzzySimilarity`), pemotongan snippet terfokus pada kata kunci (`extractQueryFocusedSnippet`), deteksi boilerplate VS Code (`extractUserRequestText`, `isScaffoldingUserMessage`), serta ringkasan deterministik `compactEvictedTurns` yang mengekstrak header `Files:`.
- `src/tool-pruner.ts`: Dynamic Tools 5-lapis (`pruneToolsForRequest`) untuk OpenAI Chat, Anthropic Messages, dan OpenAI Responses: menjaga core tools + tool aktif + `tool_choice` + nama tool eksplisit (hanya dari `query` aktif, bukan dari summary/assistant), ekspansi intent bilingual ID/EN (`expandBilingualIntentQuery`), scoring `name + description + parameter keys`, co-aktivasi grup MCP, sticky toolset dengan TTL decay (`STATEFUL_PROXY_TOOL_TTL` default `8` request) di SQLite (`active_tools`, `tool_last_used`), dan katalog grup tersembunyi auto-unlock.
- `src/proxy.ts`: `createStatefulProxyServer` menangani OpenAI `/v1/chat/completions`, Anthropic `/v1/messages`, OpenAI `/v1/responses`, Remote MCP `/mcp` (dan `/ns/<project>/mcp` via stateless `StreamableHTTPServerTransport`), `/ui` (dan `/`), `/health`, `/stateful/stats`, `/stateful/overview`, `/stateful/turns`, `/stateful/models`, `POST /stateful/config`, dan `POST /stateful/maintenance` (plus auto-maintenance saat startup & periodik tiap 6 jam). Mendukung ekspansi query otomatis untuk prompt pendek ambigu (`buildRetrievalQuery`), Dynamic Tools pruning (`applyDynamicTools`), `scheduleBackgroundSummaryRefinement` (beserta ekstraksi `<memories>` otomatis saat `autoExtractMemories` aktif), dan semantic embeddings backfill + retrieval via `/v1/embeddings` saat `embeddingModel` diset.
- `src/ui.ts`: `renderDashboardHtml` menyajikan Web Dashboard UI offline (`GET /ui` dan `/`) untuk melihat penghematan token + tool pruning, sesi aktif, sticky `activeTools`, tab **Request Logs**, `memories`, `tasks`, `checkpoints`, pencarian `turns`, serta tab **Settings** untuk memilih `summaryModel`, `embeddingModel`, dan `autoExtractMemories` secara live.
- `src/proxy-cli.ts`: Entrypoint HTTP proxy (`dist/proxy-cli.js`), memuat `.env` via `process.loadEnvFile`.
- `.env.example` & `scripts/raspi-update.sh`: Template variabel lingkungan proxy (tanpa secret) dan skrip update otomatis untuk Raspberry Pi (`git pull`, `npm ci`, `npm run build`, restart systemd).
- `.vscode/mcp.json`: Konfigurasi MCP server `stateful-ai` (stdio -> `dist/index.js`, DB `data/stateful-ai.db`).

## Keputusan & Perilaku Penting
- **Routing & Isolasi**:
  - Namespace ditentukan oleh header `x-stateful-namespace`, URL prefix `/ns/<project>/...`, atau `STATEFUL_PROXY_NAMESPACE` (default `default`).
  - Session ID ditentukan oleh `x-stateful-session`, URL prefix `/s/<id>/...`, atau hash `auto-<sha256_16>` dari `namespace` + pesan non-system pertama (`deriveSessionId`).
  - `buildUpstreamUrl` menghindari duplikasi `/v1/v1` jika `STATEFUL_PROXY_UPSTREAM` sudah berakhiran `/v1`.
- **Compaction Aman & Penanganan VS Code Copilot Loop**:
  - Sesi pendek (`<= STATEFUL_PROXY_RECENT_MESSAGES` [8] atau `<= STATEFUL_PROXY_PASSTHROUGH_TOKENS` [4800]) dilewatkan via `passthrough-short` (budget recent default `4200` token).
  - Pemotongan history (`findSafeOpenAICutIndex`, `findSafeAnthropicCutIndex`) tidak pernah memisahkan pasangan `assistant(tool_calls)` <-> `tool` maupun `assistant(tool_use)` <-> `user(tool_result)`.
  - Pesan scaffolding VS Code (`You are an expert AI programming assistant...`, `<environment_info>`, `<workspace_info>`, `<context>`, `<editorContext>`, `<reminderInstructions>`) diabaikan dari `Goal:` dan `Progress:` ringkasan; `Goal:` dan query FTS5 memprioritaskan isi `<userRequest>`.
  - Jika `<userRequest>` aktif berada sebelum `cutIdx` saat agent melakukan banyak tool call beruntun, proxy menyuntikkan `[Active User Request]` (dipotong head+tail maks `2200` char) di akhir blok system context (menjaga prefix cache upstream tetap stabil) dan mem-pin pesan `user` aktif sebelum `assistant(tool_calls)` (OpenAI Chat / Responses) agar model tidak kehilangan tugas utama, serta menyisipkan `[Loop Guard]` jika tool yang sama dipanggil `>= 4` kali berturut-turut.

## Konfigurasi Lingkungan (`.env`)
- `STATEFUL_PROXY_HOST`: `127.0.0.1`
- `STATEFUL_PROXY_PORT`: `4310`
- `STATEFUL_PROXY_UPSTREAM`: `http://nsi-raspi.local:20128/v1`
- `STATEFUL_PROXY_UPSTREAM_KEY`: diset di `.env` (jangan simpan nilai secret di dokumentasi)
- `STATEFUL_PROXY_NAMESPACE`: `default`
- Dynamic Tools env (opsional): `STATEFUL_PROXY_DYNAMIC_TOOLS` (default `true`), `STATEFUL_PROXY_MAX_TOOLS` (`32`), `STATEFUL_PROXY_MIN_TOOLS_TO_FILTER` (`20`), `STATEFUL_PROXY_MIN_TOOLS_TOKENS` (`2500`), `STATEFUL_PROXY_TOOL_TTL` (`8`), `STATEFUL_PROXY_ALWAYS_KEEP_TOOLS` (comma-separated); bypass per request lewat header `x-stateful-bypass-tools: 1`; diagnostik lewat header `x-stateful-tools-original`, `x-stateful-tools-sent`, `x-stateful-tools-saved-tokens-est`.
- Opsional tambahan: `STATEFUL_PROXY_SUMMARY_MODEL`, `STATEFUL_PROXY_AUTO_EXTRACT_MEMORIES` (default `true`), `STATEFUL_PROXY_EMBEDDING_MODEL`.
- Endpoint Remote MCP: `POST http://127.0.0.1:4310/mcp` (atau `/ns/<project>/mcp`).

## Perintah Build & Verifikasi
- `npm run typecheck` — `tsc --noEmit -p tsconfig.json`
- `npm run build` — kompilasi ke `dist/` (wajib dijalankan sebelum restart `npm start` / `npm run proxy`)
- Retensi DB env (opsional): `STATEFUL_PROXY_MAX_SESSIONS` (default `50` per namespace), `STATEFUL_PROXY_SESSION_MAX_AGE_DAYS` (`30`).
- `npm test` — `tsx --test tests/*.test.ts` (20 test cases di `tests/memory.test.ts`, `tests/proxy.test.ts`, `tests/server.test.ts`)
- `npm run proxy` — jalankan proxy (`node --disable-warning=ExperimentalWarning dist/proxy-cli.js`)
- `npm start` — jalankan stdio MCP server (`node --disable-warning=ExperimentalWarning dist/index.js`)
