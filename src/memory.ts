import { existsSync, mkdirSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  computeFuzzySimilarity,
  estimateTokens,
  extractKeywordsForSearch,
  extractQueryFocusedSnippet,
  isScaffoldingUserMessage,
  truncateChars,
} from "./compactor.js";

export const MEMORY_TYPES = [
  "fact",
  "preference",
  "decision",
  "goal",
  "commitment",
  "context",
  "event",
  "learning",
  "observation",
  "error",
  "artifact",
  "instruction",
] as const;

export type MemoryType = (typeof MEMORY_TYPES)[number];

export const TASK_STATUSES = [
  "pending",
  "in_progress",
  "blocked",
  "completed",
  "cancelled",
] as const;

export type TaskStatus = (typeof TASK_STATUSES)[number];

export interface MemoryRecord {
  id: number;
  namespace: string;
  key: string | null;
  type: MemoryType;
  content: string;
  tags: string[];
  confidence: number;
  source: string;
  createdAt: string;
  updatedAt: string;
}

export interface TaskRecord {
  id: number;
  namespace: string;
  key: string | null;
  title: string;
  status: TaskStatus;
  priority: number;
  notes: string;
  tags: string[];
  createdAt: string;
  updatedAt: string;
}

export interface CheckpointRecord {
  id: number;
  namespace: string;
  taskId: number | null;
  summary: string;
  nextSteps: string[];
  activeFiles: string[];
  blockers: string[];
  createdAt: string;
}

export interface TurnRecord {
  id: number;
  namespace: string;
  sessionId: string;
  seq: number;
  msgHash: string;
  role: string;
  contentText: string;
  rawJson: string;
  tokenEst: number;
  createdAt: string;
}

export interface SessionStateRecord {
  namespace: string;
  sessionId: string;
  summary: string;
  lastCompactedSeq: number;
  activeTools: string[];
  toolLastUsed: Record<string, number>;
  summarySource: string;
  summaryRefinedAt: string | null;
  summaryError: string | null;
  requestsTotal: number;
  originalTokensTotal: number;
  sentTokensTotal: number;
  savedTokensTotal: number;
  toolsSavedTokensTotal: number;
  updatedAt: string;
}

export interface RequestLogRecord {
  id: number;
  namespace: string;
  sessionId: string;
  endpoint: string;
  mode: string;
  model: string;
  originalTokens: number;
  sentTokens: number;
  savedTokens: number;
  toolsOriginal: number;
  toolsSent: number;
  toolsSavedTokens: number;
  promptRewriteStatus: string;
  promptRewriteNote: string;
  toolSelectStatus: string;
  toolSelectNote: string;
  createdAt: string;
}

export interface ProxyRuntimeOverrides {
  summaryModel?: string | null;
  dynamicTools?: boolean;
  llmDynamicTools?: boolean;
  maxTools?: number;
  recentMessages?: number;
  contextTokenBudget?: number;
  autoExtractMemories?: boolean;
  rewriteUserPrompt?: boolean;
  embeddingModel?: string | null;
}

export interface RetentionOptions {
  maxSessionsPerNamespace?: number;
  maxSessionAgeDays?: number;
  trimCompactedRawJson?: boolean;
  vacuumIfNeeded?: boolean;
  forceVacuum?: boolean;
  minFreelistPages?: number;
}

export interface DatabaseMetrics {
  dbSizeBytes: number;
  freelistPages: number;
  turnsContentBytes: number;
  turnsRawBytes: number;
}

export interface MaintenanceResult {
  trimmedRawJsonRows: number;
  prunedSessions: number;
  prunedTurns: number;
  vacuumed: boolean;
  freelistPagesBefore: number;
  freelistPagesAfter: number;
  dbSizeBytes: number;
}

export interface ContextPackResult {
  namespace: string;
  sessionId: string | null;
  text: string;
  estimatedTokens: number;
  hasSummary: boolean;
  hasCheckpoint: boolean;
  tasksCount: number;
  memoriesCount: number;
  turnsCount: number;
}

export interface NamespaceStats {
  namespace: string;
  memoriesTotal: number;
  memoriesByType: Record<string, number>;
  tasksTotal: number;
  tasksByStatus: Record<string, number>;
  checkpointsTotal: number;
  turnsTotal: number;
  sessionsTotal: number;
  savedTokensTotal: number;
}

export interface StatsSummary {
  schemaVersion: number;
  namespaces: string[];
  stats: NamespaceStats[];
}

export interface ExportBundle {
  format: "stateful-ai-mcp/v1";
  exportedAt: string;
  namespace: string;
  memories: Array<{
    namespace: string;
    key: string | null;
    type: MemoryType;
    content: string;
    tags: string[];
    confidence: number;
    source: string;
    createdAt: string;
    updatedAt: string;
  }>;
  tasks: Array<{
    namespace: string;
    key: string | null;
    title: string;
    status: TaskStatus;
    priority: number;
    notes: string;
    tags: string[];
    createdAt: string;
    updatedAt: string;
  }>;
  checkpoints: Array<{
    namespace: string;
    taskKey: string | null;
    summary: string;
    nextSteps: string[];
    activeFiles: string[];
    blockers: string[];
    createdAt: string;
  }>;
}

export interface ImportResult {
  importedMemories: number;
  updatedMemories: number;
  skippedMemories: number;
  importedTasks: number;
  updatedTasks: number;
  skippedTasks: number;
  importedCheckpoints: number;
}

function normalizeStringList(items?: string[]): string[] {
  if (!items || items.length === 0) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const raw of items) {
    const trimmed = raw.trim();
    if (!trimmed) continue;
    const lowered = trimmed.toLowerCase();
    if (seen.has(lowered)) continue;
    seen.add(lowered);
    result.push(trimmed);
  }
  return result;
}

function buildFtsTerms(query: string): string[] {
  const tokens = query
    .trim()
    .replace(/["*():^{}~]/g, " ")
    .split(/\s+/)
    .map((term) => term.trim())
    .filter(Boolean);

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const token of tokens) {
    const lowered = token.toLowerCase();
    if (seen.has(lowered)) continue;
    seen.add(lowered);
    unique.push(`"${token}"`);
  }
  return unique;
}

function buildFtsPrefixTerms(query: string): string[] {
  const tokens = query
    .trim()
    .replace(/["*():^{}~]/g, " ")
    .split(/\s+/)
    .map((term) => term.replace(/^[^\p{L}\p{N}_]+|[^\p{L}\p{N}_]+$/gu, ""))
    .filter((term) => term.length >= 3);

  const seen = new Set<string>();
  const unique: string[] = [];
  for (const token of tokens) {
    const lowered = token.toLowerCase();
    if (seen.has(lowered)) continue;
    seen.add(lowered);
    unique.push(`"${token}"*`);
  }
  return unique;
}

export class MemoryRepository {
  private readonly db: DatabaseSync;
  private readonly dbPath: string;

  constructor(dbPath: string) {
    this.dbPath = dbPath;
    if (dbPath !== ":memory:" && !dbPath.startsWith("file:")) {
      mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    this.db = new DatabaseSync(dbPath);
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec("PRAGMA foreign_keys = ON;");
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.migrate();
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS schema_migrations (
        version INTEGER PRIMARY KEY,
        applied_at TEXT NOT NULL
      );
    `);

    const row = this.db
      .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations")
      .get() as { version: number };
    let currentVersion = Number(row?.version ?? 0);

    if (currentVersion < 1) {
      this.withTransaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS memories (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            namespace TEXT NOT NULL,
            type TEXT NOT NULL,
            content TEXT NOT NULL,
            tags TEXT NOT NULL DEFAULT '[]',
            confidence REAL NOT NULL DEFAULT 1,
            source TEXT NOT NULL DEFAULT 'explicit',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_memories_namespace
            ON memories(namespace, updated_at DESC);

          CREATE VIRTUAL TABLE IF NOT EXISTS memory_search USING fts5(
            content, namespace UNINDEXED, type UNINDEXED,
            content='memories', content_rowid='id'
          );

          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
      currentVersion = 1;
    }

    if (currentVersion < 2) {
      this.withTransaction(() => {
        const columns = this.db
          .prepare("PRAGMA table_info(memories)")
          .all() as Array<{ name: string }>;
        if (!columns.some((col) => col.name === "key")) {
          this.db.exec("ALTER TABLE memories ADD COLUMN key TEXT;");
        }

        this.db.exec(`
          CREATE UNIQUE INDEX IF NOT EXISTS idx_memories_namespace_key
            ON memories(namespace, key) WHERE key IS NOT NULL;

          DROP TRIGGER IF EXISTS memories_ai;
          DROP TRIGGER IF EXISTS memories_ad;
          DROP TRIGGER IF EXISTS memories_au;
          DROP TABLE IF EXISTS memory_search;

          CREATE VIRTUAL TABLE memory_search USING fts5(
            content,
            tags,
            namespace UNINDEXED,
            type UNINDEXED,
            content='memories',
            content_rowid='id',
            tokenize='unicode61'
          );

          CREATE TRIGGER memories_ai AFTER INSERT ON memories BEGIN
            INSERT INTO memory_search(rowid, content, tags, namespace, type)
            VALUES (new.id, new.content, new.tags, new.namespace, new.type);
          END;

          CREATE TRIGGER memories_ad AFTER DELETE ON memories BEGIN
            INSERT INTO memory_search(memory_search, rowid, content, tags, namespace, type)
            VALUES ('delete', old.id, old.content, old.tags, old.namespace, old.type);
          END;

          CREATE TRIGGER memories_au AFTER UPDATE ON memories BEGIN
            INSERT INTO memory_search(memory_search, rowid, content, tags, namespace, type)
            VALUES ('delete', old.id, old.content, old.tags, old.namespace, old.type);
            INSERT INTO memory_search(rowid, content, tags, namespace, type)
            VALUES (new.id, new.content, new.tags, new.namespace, new.type);
          END;

          INSERT INTO memory_search(memory_search) VALUES('rebuild');

          CREATE TABLE IF NOT EXISTS tasks (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            namespace TEXT NOT NULL,
            key TEXT,
            title TEXT NOT NULL,
            status TEXT NOT NULL DEFAULT 'pending',
            priority INTEGER NOT NULL DEFAULT 2,
            notes TEXT NOT NULL DEFAULT '',
            tags TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_namespace_key
            ON tasks(namespace, key) WHERE key IS NOT NULL;

          CREATE INDEX IF NOT EXISTS idx_tasks_namespace_status
            ON tasks(namespace, status, priority ASC, updated_at DESC);

          CREATE TABLE IF NOT EXISTS checkpoints (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            namespace TEXT NOT NULL,
            task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
            summary TEXT NOT NULL,
            next_steps TEXT NOT NULL DEFAULT '[]',
            active_files TEXT NOT NULL DEFAULT '[]',
            blockers TEXT NOT NULL DEFAULT '[]',
            created_at TEXT NOT NULL
          );

          CREATE INDEX IF NOT EXISTS idx_checkpoints_namespace
            ON checkpoints(namespace, created_at DESC, id DESC);

          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (2, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
      currentVersion = 2;
    }

    if (currentVersion < 3) {
      this.withTransaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS turns (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            namespace TEXT NOT NULL,
            session_id TEXT NOT NULL,
            seq INTEGER NOT NULL,
            msg_hash TEXT NOT NULL,
            role TEXT NOT NULL,
            content_text TEXT NOT NULL,
            raw_json TEXT NOT NULL DEFAULT '{}',
            token_est INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
          );

          CREATE UNIQUE INDEX IF NOT EXISTS idx_turns_ns_session_seq
            ON turns(namespace, session_id, seq);

          CREATE INDEX IF NOT EXISTS idx_turns_ns_created
            ON turns(namespace, created_at DESC, id DESC);

          CREATE VIRTUAL TABLE IF NOT EXISTS turns_search USING fts5(
            content_text,
            namespace UNINDEXED,
            session_id UNINDEXED,
            role UNINDEXED,
            content='turns',
            content_rowid='id',
            tokenize='unicode61'
          );

          CREATE TRIGGER IF NOT EXISTS turns_ai AFTER INSERT ON turns BEGIN
            INSERT INTO turns_search(rowid, content_text, namespace, session_id, role)
            VALUES (new.id, new.content_text, new.namespace, new.session_id, new.role);
          END;

          CREATE TRIGGER IF NOT EXISTS turns_ad AFTER DELETE ON turns BEGIN
            INSERT INTO turns_search(turns_search, rowid, content_text, namespace, session_id, role)
            VALUES ('delete', old.id, old.content_text, old.namespace, old.session_id, old.role);
          END;

          CREATE TRIGGER IF NOT EXISTS turns_au AFTER UPDATE ON turns BEGIN
            INSERT INTO turns_search(turns_search, rowid, content_text, namespace, session_id, role)
            VALUES ('delete', old.id, old.content_text, old.namespace, old.session_id, old.role);
            INSERT INTO turns_search(rowid, content_text, namespace, session_id, role)
            VALUES (new.id, new.content_text, new.namespace, new.session_id, new.role);
          END;

          INSERT INTO turns_search(turns_search) VALUES('rebuild');

          CREATE TABLE IF NOT EXISTS session_states (
            namespace TEXT NOT NULL,
            session_id TEXT NOT NULL,
            summary TEXT NOT NULL DEFAULT '',
            last_compacted_seq INTEGER NOT NULL DEFAULT -1,
            requests_total INTEGER NOT NULL DEFAULT 0,
            original_tokens_total INTEGER NOT NULL DEFAULT 0,
            sent_tokens_total INTEGER NOT NULL DEFAULT 0,
            saved_tokens_total INTEGER NOT NULL DEFAULT 0,
            updated_at TEXT NOT NULL,
            PRIMARY KEY (namespace, session_id)
          );

          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (3, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
      currentVersion = 3;
    }

    if (currentVersion < 4) {
      this.withTransaction(() => {
        const columns = this.db
          .prepare("PRAGMA table_info(session_states)")
          .all() as Array<{ name: string }>;
        if (!columns.some((col) => col.name === "active_tools")) {
          this.db.exec(
            "ALTER TABLE session_states ADD COLUMN active_tools TEXT NOT NULL DEFAULT '[]';",
          );
        }
        this.db.exec(`
          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (4, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
      currentVersion = 4;
    }

    if (currentVersion < 5) {
      this.withTransaction(() => {
        this.db.exec(`
          CREATE TABLE IF NOT EXISTS proxy_settings (
            key TEXT PRIMARY KEY,
            value TEXT NOT NULL,
            updated_at TEXT NOT NULL
          );

          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (5, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
      currentVersion = 5;
    }

    if (currentVersion < 6) {
      this.withTransaction(() => {
        const columns = this.db
          .prepare("PRAGMA table_info(session_states)")
          .all() as Array<{ name: string }>;
        if (!columns.some((col) => col.name === "summary_source")) {
          this.db.exec(
            "ALTER TABLE session_states ADD COLUMN summary_source TEXT NOT NULL DEFAULT 'heuristic';",
          );
        }
        if (!columns.some((col) => col.name === "summary_refined_at")) {
          this.db.exec(
            "ALTER TABLE session_states ADD COLUMN summary_refined_at TEXT;",
          );
        }
        if (!columns.some((col) => col.name === "summary_error")) {
          this.db.exec(
            "ALTER TABLE session_states ADD COLUMN summary_error TEXT;",
          );
        }
        this.db.exec(`
          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (6, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
      currentVersion = 6;
    }

    if (currentVersion < 7) {
      this.withTransaction(() => {
        const columns = this.db
          .prepare("PRAGMA table_info(session_states)")
          .all() as Array<{ name: string }>;
        if (!columns.some((col) => col.name === "tool_last_used")) {
          this.db.exec(
            "ALTER TABLE session_states ADD COLUMN tool_last_used TEXT NOT NULL DEFAULT '{}';",
          );
        }
        this.db.exec(`
          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (7, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
    }

    if (currentVersion < 8) {
      this.withTransaction(() => {
        const sessionCols = this.db
          .prepare("PRAGMA table_info(session_states)")
          .all() as Array<{ name: string }>;
        if (!sessionCols.some((col) => col.name === "tools_saved_tokens_total")) {
          this.db.exec(
            "ALTER TABLE session_states ADD COLUMN tools_saved_tokens_total INTEGER NOT NULL DEFAULT 0;",
          );
        }

        const memoryCols = this.db
          .prepare("PRAGMA table_info(memories)")
          .all() as Array<{ name: string }>;
        if (!memoryCols.some((col) => col.name === "embedding")) {
          this.db.exec("ALTER TABLE memories ADD COLUMN embedding TEXT;");
        }

        this.db.exec(`
          CREATE TABLE IF NOT EXISTS request_logs (
            id INTEGER PRIMARY KEY AUTOINCREMENT,
            namespace TEXT NOT NULL,
            session_id TEXT NOT NULL,
            endpoint TEXT NOT NULL,
            mode TEXT NOT NULL,
            model TEXT NOT NULL DEFAULT '',
            original_tokens INTEGER NOT NULL DEFAULT 0,
            sent_tokens INTEGER NOT NULL DEFAULT 0,
            saved_tokens INTEGER NOT NULL DEFAULT 0,
            tools_original INTEGER NOT NULL DEFAULT 0,
            tools_sent INTEGER NOT NULL DEFAULT 0,
            tools_saved_tokens INTEGER NOT NULL DEFAULT 0,
            created_at TEXT NOT NULL
          );
          CREATE INDEX IF NOT EXISTS idx_request_logs_ns_id
            ON request_logs(namespace, id DESC);
          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (8, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
    }

    if (currentVersion < 9) {
      this.withTransaction(() => {
        const logCols = this.db
          .prepare("PRAGMA table_info(request_logs)")
          .all() as Array<{ name: string }>;
        if (!logCols.some((col) => col.name === "prompt_rewrite_status")) {
          this.db.exec(
            "ALTER TABLE request_logs ADD COLUMN prompt_rewrite_status TEXT NOT NULL DEFAULT '';",
          );
        }
        if (!logCols.some((col) => col.name === "prompt_rewrite_note")) {
          this.db.exec(
            "ALTER TABLE request_logs ADD COLUMN prompt_rewrite_note TEXT NOT NULL DEFAULT '';",
          );
        }
        this.db.exec(`
          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (9, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
    }

    if (currentVersion < 10) {
      this.withTransaction(() => {
        const logCols = this.db
          .prepare("PRAGMA table_info(request_logs)")
          .all() as Array<{ name: string }>;
        if (!logCols.some((col) => col.name === "tool_select_status")) {
          this.db.exec(
            "ALTER TABLE request_logs ADD COLUMN tool_select_status TEXT NOT NULL DEFAULT '';",
          );
        }
        if (!logCols.some((col) => col.name === "tool_select_note")) {
          this.db.exec(
            "ALTER TABLE request_logs ADD COLUMN tool_select_note TEXT NOT NULL DEFAULT '';",
          );
        }
        this.db.exec(`
          INSERT OR IGNORE INTO schema_migrations(version, applied_at)
          VALUES (10, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
        `);
      });
    }
  }

  private withTransaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE;");
    try {
      const result = fn();
      this.db.exec("COMMIT;");
      return result;
    } catch (error) {
      try {
        this.db.exec("ROLLBACK;");
      } catch {
        // Ignore rollback failure when transaction is already closed.
      }
      throw error;
    }
  }

  remember(input: {
    namespace: string;
    key?: string;
    type: MemoryType;
    content: string;
    tags?: string[];
    confidence?: number;
    source?: string;
  }): MemoryRecord {
    const now = new Date().toISOString();
    const cleanKey = input.key?.trim() || null;
    const cleanTags = normalizeStringList(input.tags);
    const confidence = input.confidence ?? 1;
    const source = input.source ?? "explicit";

    if (cleanKey) {
      const existing = this.getByKey(input.namespace, cleanKey);
      if (existing) {
        const contentChanged = existing.content !== input.content;
        this.db
          .prepare(`
            UPDATE memories
            SET type = ?, content = ?, tags = ?, confidence = ?, source = ?, updated_at = ?${contentChanged ? ", embedding = NULL" : ""}
            WHERE id = ? AND namespace = ?
          `)
          .run(
            input.type,
            input.content,
            JSON.stringify(cleanTags),
            confidence,
            source,
            now,
            existing.id,
            input.namespace,
          );
        return this.getById(existing.id, input.namespace)!;
      }
    }

    const result = this.db
      .prepare(`
        INSERT INTO memories(namespace, key, type, content, tags, confidence, source, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.namespace,
        cleanKey,
        input.type,
        input.content,
        JSON.stringify(cleanTags),
        confidence,
        source,
        now,
        now,
      );

    return this.getById(Number(result.lastInsertRowid), input.namespace)!;
  }

  recall(
    namespace: string | undefined,
    query: string,
    limit = 8,
    options?: { type?: MemoryType; tag?: string },
  ): MemoryRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const terms = buildFtsTerms(query);
    const filters: string[] = [];
    const params: Array<string | number> = [];

    const ns = namespace?.trim();
    if (ns) {
      filters.push("m.namespace = ?");
      params.push(ns);
    }
    if (options?.type) {
      filters.push("m.type = ?");
      params.push(options.type);
    }
    if (options?.tag?.trim()) {
      filters.push(
        "EXISTS (SELECT 1 FROM json_each(m.tags) WHERE LOWER(value) = LOWER(?))",
      );
      params.push(options.tag.trim());
    }

    const whereClause = filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : "";
    const andFilterSql = filters.length > 0 ? ` AND ${filters.join(" AND ")}` : "";

    if (terms.length === 0) {
      const rows = this.db
        .prepare(`
          SELECT m.* FROM memories m
          ${whereClause}
          ORDER BY m.updated_at DESC, m.id DESC
          LIMIT ?
        `)
        .all(...params, safeLimit) as any[];
      return rows.map((row) => this.mapMemoryRow(row));
    }

    const searchSql = `
      SELECT m.* FROM memory_search s
      JOIN memories m ON m.id = s.rowid
      WHERE memory_search MATCH ?${andFilterSql}
      ORDER BY bm25(memory_search, 1.0, 0.75), m.updated_at DESC, m.id DESC
      LIMIT ?
    `;

    let rows = this.db
      .prepare(searchSql)
      .all(terms.join(" AND "), ...params, safeLimit) as any[];

    if (rows.length === 0 && terms.length > 1) {
      rows = this.db
        .prepare(searchSql)
        .all(terms.join(" OR "), ...params, safeLimit) as any[];
    }

    if (rows.length === 0) {
      const prefixTerms = buildFtsPrefixTerms(query);
      if (prefixTerms.length > 0) {
        try {
          rows = this.db
            .prepare(searchSql)
            .all(prefixTerms.join(" OR "), ...params, safeLimit) as any[];
        } catch {
          // Ignore malformed prefix syntax and fall back to fuzzy scan.
        }
      }
    }

    if (rows.length === 0) {
      const candidates = this.db
        .prepare(`
          SELECT m.* FROM memories m
          ${whereClause}
          ORDER BY m.updated_at DESC, m.id DESC
          LIMIT 200
        `)
        .all(...params) as any[];
      rows = candidates
        .map((row) => ({
          row,
          score: computeFuzzySimilarity(query, `${row.content} ${row.tags}`),
        }))
        .filter((item) => item.score >= 0.22)
        .sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return String(b.row.updated_at).localeCompare(String(a.row.updated_at));
        })
        .slice(0, safeLimit)
        .map((item) => item.row);
    }

    return rows.map((row) => this.mapMemoryRow(row));
  }

  updateMemory(input: {
    namespace: string;
    id: number;
    type?: MemoryType;
    content?: string;
    tags?: string[];
    confidence?: number;
    key?: string | null;
  }): MemoryRecord | undefined {
    const existing = this.getById(input.id, input.namespace);
    if (!existing) return undefined;

    const now = new Date().toISOString();
    const nextKey =
      input.key === undefined ? existing.key : input.key?.trim() || null;
    const nextContent = input.content ?? existing.content;
    const contentChanged = nextContent !== existing.content;

    this.db
      .prepare(`
        UPDATE memories
        SET key = ?, type = ?, content = ?, tags = ?, confidence = ?, updated_at = ?${contentChanged ? ", embedding = NULL" : ""}
        WHERE id = ? AND namespace = ?
      `)
      .run(
        nextKey,
        input.type ?? existing.type,
        nextContent,
        JSON.stringify(
          input.tags !== undefined ? normalizeStringList(input.tags) : existing.tags,
        ),
        input.confidence ?? existing.confidence,
        now,
        input.id,
        input.namespace,
      );

    return this.getById(input.id, input.namespace);
  }

  setMemoryEmbedding(id: number, embedding: number[] | null): void {
    const serialized =
      embedding && embedding.length > 0 ? JSON.stringify(embedding) : null;
    this.db
      .prepare("UPDATE memories SET embedding = ? WHERE id = ?")
      .run(serialized, id);
  }

  listMemoriesMissingEmbedding(
    limit = 20,
  ): Array<{ id: number; namespace: string; content: string; tags: string[] }> {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = this.db
      .prepare(`
        SELECT id, namespace, content, tags
        FROM memories
        WHERE embedding IS NULL OR embedding = ''
        ORDER BY updated_at DESC, id DESC
        LIMIT ?
      `)
      .all(safeLimit) as Array<{
      id: number;
      namespace: string;
      content: string;
      tags: string;
    }>;
    return rows.map((row) => ({
      id: Number(row.id),
      namespace: row.namespace,
      content: row.content,
      tags: (() => {
        try {
          const parsed = JSON.parse(row.tags || "[]");
          return Array.isArray(parsed)
            ? parsed.filter((v): v is string => typeof v === "string")
            : [];
        } catch {
          return [];
        }
      })(),
    }));
  }

  semanticRecall(
    namespace: string,
    queryEmbedding: number[],
    limit = 6,
    minScore = 0.35,
  ): MemoryRecord[] {
    if (!Array.isArray(queryEmbedding) || queryEmbedding.length === 0) {
      return [];
    }
    const safeLimit = Math.max(1, Math.min(limit, 20));
    const rows = this.db
      .prepare(`
        SELECT * FROM memories
        WHERE namespace = ? AND embedding IS NOT NULL AND embedding != ''
        ORDER BY updated_at DESC, id DESC
        LIMIT 250
      `)
      .all(namespace) as any[];

    const scored: Array<{ row: any; score: number }> = [];
    for (const row of rows) {
      try {
        const vec = JSON.parse(row.embedding);
        if (!Array.isArray(vec) || vec.length !== queryEmbedding.length) {
          continue;
        }
        const score = cosineSimilarity(queryEmbedding, vec);
        if (score >= minScore) {
          scored.push({ row, score });
        }
      } catch {
        // Ignore malformed embedding JSON
      }
    }

    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      return String(b.row.updated_at).localeCompare(String(a.row.updated_at));
    });

    return scored.slice(0, safeLimit).map((item) => this.mapMemoryRow(item.row));
  }

  forgetMemory(
    namespace: string,
    target: { id?: number; key?: string },
  ): { deleted: boolean; id?: number; key?: string } {
    if (target.id !== undefined) {
      const existing = this.getById(target.id, namespace);
      if (!existing) return { deleted: false, id: target.id };
      this.db
        .prepare("DELETE FROM memories WHERE id = ? AND namespace = ?")
        .run(target.id, namespace);
      return { deleted: true, id: existing.id, key: existing.key ?? undefined };
    }

    if (target.key?.trim()) {
      const cleanKey = target.key.trim();
      const existing = this.getByKey(namespace, cleanKey);
      if (!existing) return { deleted: false, key: cleanKey };
      this.db
        .prepare("DELETE FROM memories WHERE id = ? AND namespace = ?")
        .run(existing.id, namespace);
      return { deleted: true, id: existing.id, key: cleanKey };
    }

    throw new Error("Either id or key must be provided to forget a memory.");
  }

  purgeNamespace(
    namespace: string,
    scope: "memories" | "tasks" | "checkpoints" | "turns" | "all" = "all",
  ): {
    namespace: string;
    scope: string;
    deletedMemories: number;
    deletedTasks: number;
    deletedCheckpoints: number;
    deletedTurns: number;
    deletedSessions: number;
  } {
    return this.withTransaction(() => {
      let deletedMemories = 0;
      let deletedTasks = 0;
      let deletedCheckpoints = 0;
      let deletedTurns = 0;
      let deletedSessions = 0;

      if (scope === "checkpoints" || scope === "all") {
        const res = this.db
          .prepare("DELETE FROM checkpoints WHERE namespace = ?")
          .run(namespace);
        deletedCheckpoints = Number(res.changes);
      }

      if (scope === "tasks" || scope === "all") {
        const res = this.db
          .prepare("DELETE FROM tasks WHERE namespace = ?")
          .run(namespace);
        deletedTasks = Number(res.changes);
      }

      if (scope === "memories" || scope === "all") {
        const res = this.db
          .prepare("DELETE FROM memories WHERE namespace = ?")
          .run(namespace);
        deletedMemories = Number(res.changes);
      }

      if (scope === "turns" || scope === "all") {
        const tRes = this.db
          .prepare("DELETE FROM turns WHERE namespace = ?")
          .run(namespace);
        deletedTurns = Number(tRes.changes);
        const sRes = this.db
          .prepare("DELETE FROM session_states WHERE namespace = ?")
          .run(namespace);
        deletedSessions = Number(sRes.changes);
      }

      return {
        namespace,
        scope,
        deletedMemories,
        deletedTasks,
        deletedCheckpoints,
        deletedTurns,
        deletedSessions,
      };
    });
  }

  getById(id: number, namespace?: string): MemoryRecord | undefined {
    const row = namespace
      ? (this.db
          .prepare("SELECT * FROM memories WHERE id = ? AND namespace = ?")
          .get(id, namespace) as any)
      : (this.db.prepare("SELECT * FROM memories WHERE id = ?").get(id) as any);
    return row ? this.mapMemoryRow(row) : undefined;
  }

  getByKey(namespace: string, key: string): MemoryRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM memories WHERE namespace = ? AND key = ?")
      .get(namespace, key) as any;
    return row ? this.mapMemoryRow(row) : undefined;
  }

  upsertTask(input: {
    namespace: string;
    id?: number;
    key?: string;
    title?: string;
    status?: TaskStatus;
    priority?: number;
    notes?: string;
    tags?: string[];
  }): TaskRecord {
    const now = new Date().toISOString();
    const cleanKey = input.key?.trim() || null;

    let existing: TaskRecord | undefined;
    if (input.id !== undefined) {
      existing = this.getTaskById(input.id, input.namespace);
      if (!existing) {
        throw new Error(
          `Task id=${input.id} not found in namespace "${input.namespace}".`,
        );
      }
    } else if (cleanKey) {
      existing = this.getTaskByKey(input.namespace, cleanKey);
    }

    if (existing) {
      this.db
        .prepare(`
          UPDATE tasks
          SET key = ?, title = ?, status = ?, priority = ?, notes = ?, tags = ?, updated_at = ?
          WHERE id = ? AND namespace = ?
        `)
        .run(
          cleanKey ?? existing.key,
          input.title ?? existing.title,
          input.status ?? existing.status,
          input.priority ?? existing.priority,
          input.notes ?? existing.notes,
          JSON.stringify(
            input.tags !== undefined ? normalizeStringList(input.tags) : existing.tags,
          ),
          now,
          existing.id,
          input.namespace,
        );
      return this.getTaskById(existing.id, input.namespace)!;
    }

    if (!input.title?.trim()) {
      throw new Error("title is required when creating a new task.");
    }

    const result = this.db
      .prepare(`
        INSERT INTO tasks(namespace, key, title, status, priority, notes, tags, created_at, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.namespace,
        cleanKey,
        input.title.trim(),
        input.status ?? "pending",
        input.priority ?? 2,
        input.notes ?? "",
        JSON.stringify(normalizeStringList(input.tags)),
        now,
        now,
      );

    return this.getTaskById(Number(result.lastInsertRowid), input.namespace)!;
  }

  listTasks(
    namespace: string | undefined,
    options?: { status?: TaskStatus | "active" | "all"; limit?: number },
  ): TaskRecord[] {
    const safeLimit = Math.max(1, Math.min(options?.limit ?? 20, 50));
    const status = options?.status ?? "active";
    const filters: string[] = [];
    const params: Array<string | number> = [];

    const ns = namespace?.trim();
    if (ns) {
      filters.push("namespace = ?");
      params.push(ns);
    }

    let orderBy = "ORDER BY priority ASC, updated_at DESC, id DESC";
    if (status === "active") {
      filters.push("status IN ('pending', 'in_progress', 'blocked')");
      orderBy = `ORDER BY
        CASE status WHEN 'in_progress' THEN 0 WHEN 'blocked' THEN 1 ELSE 2 END,
        priority ASC,
        updated_at DESC,
        id DESC`;
    } else if (status !== "all") {
      filters.push("status = ?");
      params.push(status);
    }

    const whereClause = filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : "";
    const rows = this.db
      .prepare(`
        SELECT * FROM tasks
        ${whereClause}
        ${orderBy}
        LIMIT ?
      `)
      .all(...params, safeLimit) as any[];

    return rows.map((row) => this.mapTaskRow(row));
  }

  getTaskById(id: number, namespace?: string): TaskRecord | undefined {
    const row = namespace
      ? (this.db
          .prepare("SELECT * FROM tasks WHERE id = ? AND namespace = ?")
          .get(id, namespace) as any)
      : (this.db.prepare("SELECT * FROM tasks WHERE id = ?").get(id) as any);
    return row ? this.mapTaskRow(row) : undefined;
  }

  getTaskByKey(namespace: string, key: string): TaskRecord | undefined {
    const row = this.db
      .prepare("SELECT * FROM tasks WHERE namespace = ? AND key = ?")
      .get(namespace, key) as any;
    return row ? this.mapTaskRow(row) : undefined;
  }

  saveCheckpoint(input: {
    namespace: string;
    taskId?: number;
    summary: string;
    nextSteps?: string[];
    activeFiles?: string[];
    blockers?: string[];
  }): CheckpointRecord {
    if (input.taskId !== undefined) {
      const task = this.getTaskById(input.taskId, input.namespace);
      if (!task) {
        throw new Error(
          `Task id=${input.taskId} not found in namespace "${input.namespace}".`,
        );
      }
    }

    const now = new Date().toISOString();
    const result = this.db
      .prepare(`
        INSERT INTO checkpoints(namespace, task_id, summary, next_steps, active_files, blockers, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.namespace,
        input.taskId ?? null,
        input.summary.trim(),
        JSON.stringify(normalizeStringList(input.nextSteps)),
        JSON.stringify(normalizeStringList(input.activeFiles)),
        JSON.stringify(normalizeStringList(input.blockers)),
        now,
      );

    const row = this.db
      .prepare("SELECT * FROM checkpoints WHERE id = ?")
      .get(Number(result.lastInsertRowid)) as any;
    return this.mapCheckpointRow(row);
  }

  latestCheckpoints(namespace: string | undefined, limit = 1): CheckpointRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 10));
    const ns = namespace?.trim();
    const rows = (
      ns
        ? this.db
            .prepare(`
              SELECT * FROM checkpoints
              WHERE namespace = ?
              ORDER BY created_at DESC, id DESC
              LIMIT ?
            `)
            .all(ns, safeLimit)
        : this.db
            .prepare(`
              SELECT * FROM checkpoints
              ORDER BY created_at DESC, id DESC
              LIMIT ?
            `)
            .all(safeLimit)
    ) as any[];
    return rows.map((row) => this.mapCheckpointRow(row));
  }

  getStats(namespace?: string): StatsSummary {
    const versionRow = this.db
      .prepare("SELECT COALESCE(MAX(version), 0) AS version FROM schema_migrations")
      .get() as { version: number };

    const allNamespacesRows = this.db
      .prepare(`
        SELECT namespace FROM memories
        UNION
        SELECT namespace FROM tasks
        UNION
        SELECT namespace FROM checkpoints
        UNION
        SELECT namespace FROM turns
        UNION
        SELECT namespace FROM session_states
        ORDER BY namespace ASC
      `)
      .all() as Array<{ namespace: string }>;

    const allNamespaces = allNamespacesRows.map((r) => r.namespace);
    const targets = namespace ? [namespace] : allNamespaces;

    const stats: NamespaceStats[] = targets.map((ns) => {
      const memRows = this.db
        .prepare("SELECT type, COUNT(*) AS count FROM memories WHERE namespace = ? GROUP BY type")
        .all(ns) as Array<{ type: string; count: number }>;
      const memoriesByType: Record<string, number> = {};
      let memoriesTotal = 0;
      for (const r of memRows) {
        memoriesByType[r.type] = Number(r.count);
        memoriesTotal += Number(r.count);
      }

      const taskRows = this.db
        .prepare("SELECT status, COUNT(*) AS count FROM tasks WHERE namespace = ? GROUP BY status")
        .all(ns) as Array<{ status: string; count: number }>;
      const tasksByStatus: Record<string, number> = {};
      let tasksTotal = 0;
      for (const r of taskRows) {
        tasksByStatus[r.status] = Number(r.count);
        tasksTotal += Number(r.count);
      }

      const cpRow = this.db
        .prepare("SELECT COUNT(*) AS count FROM checkpoints WHERE namespace = ?")
        .get(ns) as { count: number };

      const turnRow = this.db
        .prepare("SELECT COUNT(*) AS count FROM turns WHERE namespace = ?")
        .get(ns) as { count: number };

      const sessRow = this.db
        .prepare(
          "SELECT COUNT(*) AS count, COALESCE(SUM(saved_tokens_total), 0) AS saved FROM session_states WHERE namespace = ?",
        )
        .get(ns) as { count: number; saved: number };

      return {
        namespace: ns,
        memoriesTotal,
        memoriesByType,
        tasksTotal,
        tasksByStatus,
        checkpointsTotal: Number(cpRow?.count ?? 0),
        turnsTotal: Number(turnRow?.count ?? 0),
        sessionsTotal: Number(sessRow?.count ?? 0),
        savedTokensTotal: Number(sessRow?.saved ?? 0),
      };
    });

    return {
      schemaVersion: Number(versionRow?.version ?? 0),
      namespaces: allNamespaces,
      stats,
    };
  }

  exportBundle(namespace?: string): ExportBundle {
    const memories = (
      namespace
        ? this.db
            .prepare("SELECT * FROM memories WHERE namespace = ? ORDER BY id ASC")
            .all(namespace)
        : this.db.prepare("SELECT * FROM memories ORDER BY id ASC").all()
    ) as any[];

    const tasks = (
      namespace
        ? this.db
            .prepare("SELECT * FROM tasks WHERE namespace = ? ORDER BY id ASC")
            .all(namespace)
        : this.db.prepare("SELECT * FROM tasks ORDER BY id ASC").all()
    ) as any[];

    const taskKeyById = new Map<number, string | null>();
    for (const t of tasks) {
      taskKeyById.set(Number(t.id), t.key ?? null);
    }

    const checkpoints = (
      namespace
        ? this.db
            .prepare("SELECT * FROM checkpoints WHERE namespace = ? ORDER BY id ASC")
            .all(namespace)
        : this.db.prepare("SELECT * FROM checkpoints ORDER BY id ASC").all()
    ) as any[];

    return {
      format: "stateful-ai-mcp/v1",
      exportedAt: new Date().toISOString(),
      namespace: namespace ?? "*",
      memories: memories.map((r) => ({
        namespace: r.namespace,
        key: r.key ?? null,
        type: r.type,
        content: r.content,
        tags: JSON.parse(r.tags),
        confidence: r.confidence,
        source: r.source,
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
      tasks: tasks.map((r) => ({
        namespace: r.namespace,
        key: r.key ?? null,
        title: r.title,
        status: r.status,
        priority: r.priority,
        notes: r.notes,
        tags: JSON.parse(r.tags),
        createdAt: r.created_at,
        updatedAt: r.updated_at,
      })),
      checkpoints: checkpoints.map((r) => ({
        namespace: r.namespace,
        taskKey: r.task_id ? taskKeyById.get(Number(r.task_id)) ?? null : null,
        summary: r.summary,
        nextSteps: JSON.parse(r.next_steps),
        activeFiles: JSON.parse(r.active_files),
        blockers: JSON.parse(r.blockers),
        createdAt: r.created_at,
      })),
    };
  }

  importBundle(
    bundle: ExportBundle,
    options?: { namespaceOverride?: string; mode?: "skip" | "overwrite" },
  ): ImportResult {
    if (bundle.format !== "stateful-ai-mcp/v1") {
      throw new Error(`Unsupported export format: ${String((bundle as any).format)}`);
    }

    const mode = options?.mode ?? "skip";
    const nsOverride = options?.namespaceOverride?.trim() || undefined;

    return this.withTransaction(() => {
      let importedMemories = 0;
      let updatedMemories = 0;
      let skippedMemories = 0;
      let importedTasks = 0;
      let updatedTasks = 0;
      let skippedTasks = 0;
      let importedCheckpoints = 0;

      for (const mem of bundle.memories ?? []) {
        const ns = nsOverride ?? mem.namespace;
        const cleanKey = mem.key?.trim() || null;
        const tagsJson = JSON.stringify(normalizeStringList(mem.tags));

        if (cleanKey) {
          const existing = this.getByKey(ns, cleanKey);
          if (existing) {
            if (mode === "overwrite") {
              this.db
                .prepare(`
                  UPDATE memories
                  SET type = ?, content = ?, tags = ?, confidence = ?, source = ?, updated_at = ?
                  WHERE id = ? AND namespace = ?
                `)
                .run(
                  mem.type,
                  mem.content,
                  tagsJson,
                  mem.confidence ?? 1,
                  mem.source ?? "import",
                  mem.updatedAt || new Date().toISOString(),
                  existing.id,
                  ns,
                );
              updatedMemories += 1;
            } else {
              skippedMemories += 1;
            }
            continue;
          }
        } else {
          const dup = this.db
            .prepare(
              "SELECT id FROM memories WHERE namespace = ? AND type = ? AND content = ? LIMIT 1",
            )
            .get(ns, mem.type, mem.content) as { id: number } | undefined;
          if (dup) {
            skippedMemories += 1;
            continue;
          }
        }

        const now = new Date().toISOString();
        this.db
          .prepare(`
            INSERT INTO memories(namespace, key, type, content, tags, confidence, source, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            ns,
            cleanKey,
            mem.type,
            mem.content,
            tagsJson,
            mem.confidence ?? 1,
            mem.source ?? "import",
            mem.createdAt || now,
            mem.updatedAt || now,
          );
        importedMemories += 1;
      }

      for (const task of bundle.tasks ?? []) {
        const ns = nsOverride ?? task.namespace;
        const cleanKey = task.key?.trim() || null;
        const tagsJson = JSON.stringify(normalizeStringList(task.tags));

        if (cleanKey) {
          const existing = this.getTaskByKey(ns, cleanKey);
          if (existing) {
            if (mode === "overwrite") {
              this.db
                .prepare(`
                  UPDATE tasks
                  SET title = ?, status = ?, priority = ?, notes = ?, tags = ?, updated_at = ?
                  WHERE id = ? AND namespace = ?
                `)
                .run(
                  task.title,
                  task.status,
                  task.priority ?? 2,
                  task.notes ?? "",
                  tagsJson,
                  task.updatedAt || new Date().toISOString(),
                  existing.id,
                  ns,
                );
              updatedTasks += 1;
            } else {
              skippedTasks += 1;
            }
            continue;
          }
        } else {
          const dup = this.db
            .prepare(
              "SELECT id FROM tasks WHERE namespace = ? AND title = ? LIMIT 1",
            )
            .get(ns, task.title) as { id: number } | undefined;
          if (dup) {
            skippedTasks += 1;
            continue;
          }
        }

        const now = new Date().toISOString();
        this.db
          .prepare(`
            INSERT INTO tasks(namespace, key, title, status, priority, notes, tags, created_at, updated_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            ns,
            cleanKey,
            task.title,
            task.status ?? "pending",
            task.priority ?? 2,
            task.notes ?? "",
            tagsJson,
            task.createdAt || now,
            task.updatedAt || now,
          );
        importedTasks += 1;
      }

      for (const cp of bundle.checkpoints ?? []) {
        const ns = nsOverride ?? cp.namespace;
        const taskId = cp.taskKey
          ? this.getTaskByKey(ns, cp.taskKey)?.id ?? null
          : null;
        const dup = this.db
          .prepare(
            "SELECT id FROM checkpoints WHERE namespace = ? AND summary = ? AND created_at = ? LIMIT 1",
          )
          .get(ns, cp.summary, cp.createdAt) as { id: number } | undefined;
        if (dup) continue;

        this.db
          .prepare(`
            INSERT INTO checkpoints(namespace, task_id, summary, next_steps, active_files, blockers, created_at)
            VALUES (?, ?, ?, ?, ?, ?, ?)
          `)
          .run(
            ns,
            taskId,
            cp.summary,
            JSON.stringify(normalizeStringList(cp.nextSteps)),
            JSON.stringify(normalizeStringList(cp.activeFiles)),
            JSON.stringify(normalizeStringList(cp.blockers)),
            cp.createdAt || new Date().toISOString(),
          );
        importedCheckpoints += 1;
      }

      return {
        importedMemories,
        updatedMemories,
        skippedMemories,
        importedTasks,
        updatedTasks,
        skippedTasks,
        importedCheckpoints,
      };
    });
  }

  syncSessionTurns(input: {
    namespace: string;
    sessionId: string;
    messages: Array<{
      role: string;
      contentText: string;
      msgHash: string;
      tokenEst: number;
      rawJson?: string;
    }>;
  }): { inserted: number; totalStored: number; divergedAt: number | null } {
    return this.withTransaction(() => {
      const existing = this.db
        .prepare(
          "SELECT seq, msg_hash FROM turns WHERE namespace = ? AND session_id = ? ORDER BY seq ASC",
        )
        .all(input.namespace, input.sessionId) as Array<{
        seq: number;
        msg_hash: string;
      }>;

      let matchPrefix = 0;
      const minLen = Math.min(existing.length, input.messages.length);
      while (
        matchPrefix < minLen &&
        existing[matchPrefix].seq === matchPrefix &&
        existing[matchPrefix].msg_hash === input.messages[matchPrefix].msgHash
      ) {
        matchPrefix += 1;
      }

      let divergedAt: number | null = null;
      if (matchPrefix < existing.length) {
        divergedAt = matchPrefix;
        this.db
          .prepare(
            "DELETE FROM turns WHERE namespace = ? AND session_id = ? AND seq >= ?",
          )
          .run(input.namespace, input.sessionId, matchPrefix);

        const state = this.getSessionState(input.namespace, input.sessionId);
        if (state && input.messages.length === 0) {
          this.db
            .prepare(
              "UPDATE session_states SET summary = '', last_compacted_seq = -1, summary_source = 'heuristic', summary_refined_at = NULL, summary_error = NULL, updated_at = ? WHERE namespace = ? AND session_id = ?",
            )
            .run(new Date().toISOString(), input.namespace, input.sessionId);
        } else if (state && state.lastCompactedSeq >= matchPrefix) {
          // Preserve accumulated rolling summary when client trims/edits earlier turns;
          // only rewind last_compacted_seq so newly aligned turns can compact cleanly.
          this.db
            .prepare(
              "UPDATE session_states SET last_compacted_seq = -1, updated_at = ? WHERE namespace = ? AND session_id = ?",
            )
            .run(new Date().toISOString(), input.namespace, input.sessionId);
        }
      }

      const now = new Date().toISOString();
      const insertStmt = this.db.prepare(`
        INSERT INTO turns(namespace, session_id, seq, msg_hash, role, content_text, raw_json, token_est, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);

      let inserted = 0;
      for (let seq = matchPrefix; seq < input.messages.length; seq += 1) {
        const msg = input.messages[seq];
        insertStmt.run(
          input.namespace,
          input.sessionId,
          seq,
          msg.msgHash,
          msg.role,
          msg.contentText,
          msg.rawJson ?? "{}",
          msg.tokenEst,
          now,
        );
        inserted += 1;
      }

      return {
        inserted,
        totalStored: input.messages.length,
        divergedAt,
      };
    });
  }

  getTurns(
    namespace: string,
    sessionId: string,
    options?: { fromSeq?: number; toSeqExclusive?: number; limit?: number },
  ): TurnRecord[] {
    const filters = ["namespace = ?", "session_id = ?"];
    const params: Array<string | number> = [namespace, sessionId];

    if (options?.fromSeq !== undefined) {
      filters.push("seq >= ?");
      params.push(options.fromSeq);
    }
    if (options?.toSeqExclusive !== undefined) {
      filters.push("seq < ?");
      params.push(options.toSeqExclusive);
    }

    const limitSql =
      options?.limit !== undefined ? "LIMIT ?" : "";
    if (options?.limit !== undefined) {
      params.push(Math.max(1, Math.min(options.limit, 500)));
    }

    const rows = this.db
      .prepare(
        `SELECT * FROM turns WHERE ${filters.join(" AND ")} ORDER BY seq ASC ${limitSql}`,
      )
      .all(...params) as any[];
    return rows.map((row) => this.mapTurnRow(row));
  }

  searchTurns(
    namespace: string | undefined,
    query: string,
    options?: {
      sessionId?: string;
      excludeSessionId?: string;
      maxSeqExclusive?: number;
      limit?: number;
      excludeScaffolding?: boolean;
    },
  ): TurnRecord[] {
    const safeLimit = Math.max(1, Math.min(options?.limit ?? 6, 30));
    const excludeScaffolding = options?.excludeScaffolding ?? true;
    const terms = buildFtsTerms(query);
    const filters: string[] = [];
    const params: Array<string | number> = [];

    const ns = namespace?.trim();
    if (ns) {
      filters.push("t.namespace = ?");
      params.push(ns);
    }
    if (options?.sessionId) {
      filters.push("t.session_id = ?");
      params.push(options.sessionId);
    }
    if (options?.excludeSessionId) {
      filters.push("t.session_id != ?");
      params.push(options.excludeSessionId);
    }
    if (options?.maxSeqExclusive !== undefined) {
      filters.push("t.seq < ?");
      params.push(options.maxSeqExclusive);
    }

    const whereClause = filters.length > 0 ? `WHERE ${filters.join(" AND ")}` : "";
    const andFilterSql = filters.length > 0 ? ` AND ${filters.join(" AND ")}` : "";

    const filterRows = (candidates: any[]): any[] =>
      excludeScaffolding
        ? candidates.filter(
            (r) => !(r.role === "user" && isScaffoldingUserMessage(String(r.content_text ?? ""))),
          )
        : candidates;

    if (terms.length === 0) {
      const fetchLimit = excludeScaffolding ? Math.min(safeLimit * 3, 60) : safeLimit;
      const rows = this.db
        .prepare(`
          SELECT t.* FROM turns t
          ${whereClause}
          ORDER BY t.seq DESC, t.id DESC
          LIMIT ?
        `)
        .all(...params, fetchLimit) as any[];
      return filterRows(rows).slice(0, safeLimit).map((row) => this.mapTurnRow(row));
    }

    const fetchLimit = excludeScaffolding ? Math.min(safeLimit * 3, 60) : safeLimit;
    const searchSql = `
      SELECT t.* FROM turns_search s
      JOIN turns t ON t.id = s.rowid
      WHERE turns_search MATCH ?${andFilterSql}
      ORDER BY bm25(turns_search), t.seq DESC
      LIMIT ?
    `;

    let rows = filterRows(
      this.db.prepare(searchSql).all(terms.join(" AND "), ...params, fetchLimit) as any[],
    );

    if (rows.length === 0 && terms.length > 1) {
      rows = filterRows(
        this.db.prepare(searchSql).all(terms.join(" OR "), ...params, fetchLimit) as any[],
      );
    }

    if (rows.length === 0) {
      const prefixTerms = buildFtsPrefixTerms(query);
      if (prefixTerms.length > 0) {
        try {
          rows = filterRows(
            this.db
              .prepare(searchSql)
              .all(prefixTerms.join(" OR "), ...params, fetchLimit) as any[],
          );
        } catch {
          // Ignore malformed prefix syntax and fall back to fuzzy scan.
        }
      }
    }

    if (query.trim() && rows.length === 0) {
      const candidates = filterRows(
        this.db
          .prepare(`
            SELECT t.* FROM turns t
            ${whereClause}
            ORDER BY t.seq DESC, t.id DESC
            LIMIT 250
          `)
          .all(...params) as any[],
      );
      const fuzzyMatches = candidates
        .map((row) => ({
          row,
          score: computeFuzzySimilarity(query, String(row.content_text ?? "")),
        }))
        .filter((item) => item.score >= 0.22)
        .sort((a, b) => {
          if (b.score !== a.score) return b.score - a.score;
          return Number(b.row.seq) - Number(a.row.seq);
        });
      for (const match of fuzzyMatches) {
        if (rows.length >= safeLimit) break;
        rows.push(match.row);
      }
    }

    return rows.slice(0, safeLimit).map((row) => this.mapTurnRow(row));
  }

  getSessionState(
    namespace: string,
    sessionId: string,
  ): SessionStateRecord | undefined {
    const row = this.db
      .prepare(
        "SELECT * FROM session_states WHERE namespace = ? AND session_id = ?",
      )
      .get(namespace, sessionId) as any;
    return row ? this.mapSessionStateRow(row) : undefined;
  }

  upsertSessionSummary(input: {
    namespace: string;
    sessionId: string;
    summary: string;
    lastCompactedSeq: number;
    summarySource?: string;
    summaryRefinedAt?: string | null;
    summaryError?: string | null;
  }): SessionStateRecord {
    const now = new Date().toISOString();
    const source = input.summarySource ?? "heuristic";
    const hasRefinedAt = input.summaryRefinedAt !== undefined;
    const hasError = input.summaryError !== undefined;

    this.db
      .prepare(`
        INSERT INTO session_states(
          namespace, session_id, summary, last_compacted_seq,
          summary_source, summary_refined_at, summary_error, updated_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(namespace, session_id) DO UPDATE SET
          summary = excluded.summary,
          last_compacted_seq = excluded.last_compacted_seq,
          summary_source = excluded.summary_source,
          summary_refined_at = CASE WHEN ? THEN excluded.summary_refined_at ELSE session_states.summary_refined_at END,
          summary_error = CASE WHEN ? THEN excluded.summary_error ELSE session_states.summary_error END,
          updated_at = excluded.updated_at
      `)
      .run(
        input.namespace,
        input.sessionId,
        input.summary,
        input.lastCompactedSeq,
        source,
        hasRefinedAt ? input.summaryRefinedAt! : null,
        hasError ? input.summaryError! : null,
        now,
        hasRefinedAt ? 1 : 0,
        hasError ? 1 : 0,
      );
    // Automatically trim raw_json for already-compacted turns in this session (keeps msg_hash & content_text intact).
    this.db
      .prepare(
        "UPDATE turns SET raw_json = '{}' WHERE namespace = ? AND session_id = ? AND seq <= ? AND raw_json != '{}'",
      )
      .run(input.namespace, input.sessionId, input.lastCompactedSeq);
    return this.getSessionState(input.namespace, input.sessionId)!;
  }

  trimAllCompactedRawJson(): number {
    const res = this.db
      .prepare(`
        UPDATE turns
        SET raw_json = '{}'
        WHERE raw_json != '{}'
          AND EXISTS (
            SELECT 1 FROM session_states s
            WHERE s.namespace = turns.namespace
              AND s.session_id = turns.session_id
              AND turns.seq <= s.last_compacted_seq
          )
      `)
      .run();
    return Number(res.changes);
  }

  pruneOldSessions(options?: {
    maxSessionsPerNamespace?: number;
    maxSessionAgeDays?: number;
  }): { prunedSessions: number; prunedTurns: number } {
    const maxSessions = options?.maxSessionsPerNamespace ?? 50;
    const maxAgeDays = options?.maxSessionAgeDays ?? 30;
    if (maxSessions <= 0 && maxAgeDays <= 0) {
      return { prunedSessions: 0, prunedTurns: 0 };
    }

    return this.withTransaction(() => {
      const toDelete = new Map<string, { namespace: string; sessionId: string }>();

      if (maxAgeDays > 0) {
        const cutoff = new Date(Date.now() - maxAgeDays * 86_400_000).toISOString();
        const aged = this.db
          .prepare("SELECT namespace, session_id FROM session_states WHERE updated_at < ?")
          .all(cutoff) as Array<{ namespace: string; session_id: string }>;
        for (const row of aged) {
          toDelete.set(`${row.namespace}\0${row.session_id}`, {
            namespace: row.namespace,
            sessionId: row.session_id,
          });
        }
        const orphanAged = this.db
          .prepare(`
            SELECT t.namespace, t.session_id
            FROM turns t
            LEFT JOIN session_states s
              ON s.namespace = t.namespace AND s.session_id = t.session_id
            WHERE s.session_id IS NULL
            GROUP BY t.namespace, t.session_id
            HAVING MAX(t.created_at) < ?
          `)
          .all(cutoff) as Array<{ namespace: string; session_id: string }>;
        for (const row of orphanAged) {
          toDelete.set(`${row.namespace}\0${row.session_id}`, {
            namespace: row.namespace,
            sessionId: row.session_id,
          });
        }
      }

      if (maxSessions > 0) {
        const namespaces = this.db
          .prepare("SELECT DISTINCT namespace FROM session_states")
          .all() as Array<{ namespace: string }>;
        for (const { namespace } of namespaces) {
          const overflow = this.db
            .prepare(`
              SELECT session_id FROM session_states
              WHERE namespace = ?
              ORDER BY updated_at DESC
              LIMIT -1 OFFSET ?
            `)
            .all(namespace, maxSessions) as Array<{ session_id: string }>;
          for (const row of overflow) {
            toDelete.set(`${namespace}\0${row.session_id}`, {
              namespace,
              sessionId: row.session_id,
            });
          }
        }
      }

      if (toDelete.size === 0) {
        return { prunedSessions: 0, prunedTurns: 0 };
      }

      const delTurnsStmt = this.db.prepare(
        "DELETE FROM turns WHERE namespace = ? AND session_id = ?",
      );
      const delStateStmt = this.db.prepare(
        "DELETE FROM session_states WHERE namespace = ? AND session_id = ?",
      );
      let prunedTurns = 0;
      let prunedSessions = 0;
      for (const target of toDelete.values()) {
        const tRes = delTurnsStmt.run(target.namespace, target.sessionId);
        prunedTurns += Number(tRes.changes);
        const sRes = delStateStmt.run(target.namespace, target.sessionId);
        prunedSessions += Number(sRes.changes);
      }
      return { prunedSessions, prunedTurns };
    });
  }

  getDatabaseMetrics(): DatabaseMetrics {
    const freelistRow = this.db.prepare("PRAGMA freelist_count;").get() as {
      freelist_count?: number;
    };
    const freelistPages = Number(freelistRow?.freelist_count ?? 0);

    const turnBytesRow = this.db
      .prepare(
        "SELECT COALESCE(SUM(LENGTH(content_text)), 0) AS content_bytes, COALESCE(SUM(LENGTH(raw_json)), 0) AS raw_bytes FROM turns",
      )
      .get() as { content_bytes?: number; raw_bytes?: number };

    let dbSizeBytes = 0;
    if (this.dbPath !== ":memory:" && !this.dbPath.startsWith("file:")) {
      for (const suffix of ["", "-wal", "-shm"]) {
        const p = `${this.dbPath}${suffix}`;
        if (existsSync(p)) {
          dbSizeBytes += statSync(p).size;
        }
      }
    } else {
      const pageCount = Number(
        (this.db.prepare("PRAGMA page_count;").get() as any)?.page_count ?? 0,
      );
      const pageSize = Number(
        (this.db.prepare("PRAGMA page_size;").get() as any)?.page_size ?? 4096,
      );
      dbSizeBytes = pageCount * pageSize;
    }

    return {
      dbSizeBytes,
      freelistPages,
      turnsContentBytes: Number(turnBytesRow?.content_bytes ?? 0),
      turnsRawBytes: Number(turnBytesRow?.raw_bytes ?? 0),
    };
  }

  compactDatabase(options?: {
    forceVacuum?: boolean;
    minFreelistPages?: number;
  }): {
    vacuumed: boolean;
    freelistPagesBefore: number;
    freelistPagesAfter: number;
  } {
    const before = Number(
      (this.db.prepare("PRAGMA freelist_count;").get() as any)?.freelist_count ?? 0,
    );
    const threshold = options?.minFreelistPages ?? 256;
    let vacuumed = false;
    if (options?.forceVacuum || before >= threshold) {
      if (this.dbPath !== ":memory:" && !this.dbPath.startsWith("file:")) {
        this.db.exec("PRAGMA wal_checkpoint(TRUNCATE);");
      }
      this.db.exec("VACUUM;");
      vacuumed = true;
    }
    const after = Number(
      (this.db.prepare("PRAGMA freelist_count;").get() as any)?.freelist_count ?? 0,
    );
    return {
      vacuumed,
      freelistPagesBefore: before,
      freelistPagesAfter: after,
    };
  }

  runRetentionMaintenance(options?: RetentionOptions): MaintenanceResult {
    const trimmedRawJsonRows =
      options?.trimCompactedRawJson !== false ? this.trimAllCompactedRawJson() : 0;
    const { prunedSessions, prunedTurns } = this.pruneOldSessions({
      maxSessionsPerNamespace: options?.maxSessionsPerNamespace,
      maxSessionAgeDays: options?.maxSessionAgeDays,
    });
    this.pruneOldRequestLogs(300);
    const vacuumStats =
      options?.forceVacuum || options?.vacuumIfNeeded !== false
        ? this.compactDatabase({
            forceVacuum: options?.forceVacuum,
            minFreelistPages: options?.minFreelistPages,
          })
        : {
            vacuumed: false,
            freelistPagesBefore: this.getDatabaseMetrics().freelistPages,
            freelistPagesAfter: this.getDatabaseMetrics().freelistPages,
          };
    const metrics = this.getDatabaseMetrics();
    return {
      trimmedRawJsonRows,
      prunedSessions,
      prunedTurns,
      ...vacuumStats,
      dbSizeBytes: metrics.dbSizeBytes,
    };
  }

  pruneOldRequestLogs(keepCount = 300): number {
    const safeKeep = Math.max(0, Math.round(keepCount));
    if (safeKeep === 0) {
      const res = this.db.prepare("DELETE FROM request_logs").run();
      return Number(res.changes);
    }
    const res = this.db
      .prepare(`
        DELETE FROM request_logs
        WHERE id NOT IN (
          SELECT id FROM request_logs ORDER BY id DESC LIMIT ?
        )
      `)
      .run(safeKeep);
    return Number(res.changes);
  }

  recordSummaryRefinementError(
    namespace: string,
    sessionId: string,
    errorMessage: string,
  ): void {
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO session_states(namespace, session_id, summary_error, updated_at)
        VALUES (?, ?, ?, ?)
        ON CONFLICT(namespace, session_id) DO UPDATE SET
          summary_error = excluded.summary_error,
          updated_at = excluded.updated_at
      `)
      .run(namespace, sessionId, truncateChars(errorMessage, 300), now);
  }

  upsertSessionActiveTools(
    namespace: string,
    sessionId: string,
    activeTools: string[],
    toolLastUsed?: Record<string, number>,
  ): SessionStateRecord {
    const now = new Date().toISOString();
    const serialized = JSON.stringify(normalizeStringList(activeTools));
    const hasLastUsed = toolLastUsed !== undefined;
    const serializedLastUsed = JSON.stringify(toolLastUsed ?? {});
    this.db
      .prepare(`
        INSERT INTO session_states(namespace, session_id, active_tools, tool_last_used, updated_at)
        VALUES (?, ?, ?, ?, ?)
        ON CONFLICT(namespace, session_id) DO UPDATE SET
          active_tools = excluded.active_tools,
          tool_last_used = CASE WHEN ? THEN excluded.tool_last_used ELSE session_states.tool_last_used END,
          updated_at = excluded.updated_at
      `)
      .run(
        namespace,
        sessionId,
        serialized,
        serializedLastUsed,
        now,
        hasLastUsed ? 1 : 0,
      );
    return this.getSessionState(namespace, sessionId)!;
  }

  getProxySettings(): ProxyRuntimeOverrides {
    const rows = this.db
      .prepare("SELECT key, value FROM proxy_settings")
      .all() as Array<{ key: string; value: string }>;
    const out: ProxyRuntimeOverrides = {};
    for (const row of rows) {
      try {
        const parsed = JSON.parse(row.value);
        if (row.key === "summaryModel") {
          out.summaryModel = typeof parsed === "string" && parsed.trim() ? parsed.trim() : null;
        } else if (row.key === "dynamicTools" && typeof parsed === "boolean") {
          out.dynamicTools = parsed;
        } else if (row.key === "llmDynamicTools" && typeof parsed === "boolean") {
          out.llmDynamicTools = parsed;
        } else if (row.key === "maxTools" && typeof parsed === "number" && Number.isFinite(parsed)) {
          out.maxTools = parsed;
        } else if (row.key === "recentMessages" && typeof parsed === "number" && Number.isFinite(parsed)) {
          out.recentMessages = parsed;
        } else if (row.key === "contextTokenBudget" && typeof parsed === "number" && Number.isFinite(parsed)) {
          out.contextTokenBudget = parsed;
        } else if (row.key === "autoExtractMemories" && typeof parsed === "boolean") {
          out.autoExtractMemories = parsed;
        } else if (row.key === "rewriteUserPrompt" && typeof parsed === "boolean") {
          out.rewriteUserPrompt = parsed;
        } else if (row.key === "embeddingModel") {
          out.embeddingModel = typeof parsed === "string" && parsed.trim() ? parsed.trim() : null;
        }
      } catch {
        // Ignore corrupted row
      }
    }
    return out;
  }

  saveProxySettings(patch: ProxyRuntimeOverrides): ProxyRuntimeOverrides {
    const now = new Date().toISOString();
    const entries: Array<[string, unknown]> = [];
    if (patch.summaryModel !== undefined) {
      const clean = typeof patch.summaryModel === "string" && patch.summaryModel.trim()
        ? patch.summaryModel.trim()
        : null;
      entries.push(["summaryModel", clean]);
    }
    if (patch.dynamicTools !== undefined) {
      entries.push(["dynamicTools", Boolean(patch.dynamicTools)]);
    }
    if (patch.llmDynamicTools !== undefined) {
      entries.push(["llmDynamicTools", Boolean(patch.llmDynamicTools)]);
    }
    if (patch.maxTools !== undefined) {
      entries.push(["maxTools", Math.max(4, Math.min(128, Math.round(patch.maxTools)))]);
    }
    if (patch.recentMessages !== undefined) {
      entries.push(["recentMessages", Math.max(2, Math.min(40, Math.round(patch.recentMessages)))]);
    }
    if (patch.contextTokenBudget !== undefined) {
      entries.push(["contextTokenBudget", Math.max(300, Math.min(8000, Math.round(patch.contextTokenBudget)))]);
    }
    if (patch.autoExtractMemories !== undefined) {
      entries.push(["autoExtractMemories", Boolean(patch.autoExtractMemories)]);
    }
    if (patch.rewriteUserPrompt !== undefined) {
      entries.push(["rewriteUserPrompt", Boolean(patch.rewriteUserPrompt)]);
    }
    if (patch.embeddingModel !== undefined) {
      const cleanEmb = typeof patch.embeddingModel === "string" && patch.embeddingModel.trim()
        ? patch.embeddingModel.trim()
        : null;
      entries.push(["embeddingModel", cleanEmb]);
    }

    if (entries.length > 0) {
      this.withTransaction(() => {
        const stmt = this.db.prepare(`
          INSERT INTO proxy_settings(key, value, updated_at)
          VALUES (?, ?, ?)
          ON CONFLICT(key) DO UPDATE SET
            value = excluded.value,
            updated_at = excluded.updated_at
        `);
        for (const [key, val] of entries) {
          stmt.run(key, JSON.stringify(val), now);
        }
      });
    }
    return this.getProxySettings();
  }

  recordProxyUsage(input: {
    namespace: string;
    sessionId: string;
    originalTokens: number;
    sentTokens: number;
    toolsOriginal?: number;
    toolsSent?: number;
    toolsSavedTokens?: number;
    endpoint?: string;
    mode?: string;
    model?: string;
    promptRewriteStatus?: string;
    promptRewriteNote?: string;
    toolSelectStatus?: string;
    toolSelectNote?: string;
  }): SessionStateRecord {
    const saved = Math.max(0, input.originalTokens - input.sentTokens);
    const toolsSaved = Math.max(0, Math.round(input.toolsSavedTokens ?? 0));
    const toolsOriginal = Math.max(0, Math.round(input.toolsOriginal ?? 0));
    const toolsSent = Math.max(0, Math.round(input.toolsSent ?? 0));
    const rewriteStatus = (input.promptRewriteStatus ?? "").slice(0, 32);
    const rewriteNote = truncateChars(input.promptRewriteNote ?? "", 320);
    const toolSelectStatus = (input.toolSelectStatus ?? "").slice(0, 32);
    const toolSelectNote = truncateChars(input.toolSelectNote ?? "", 320);
    const now = new Date().toISOString();
    this.db
      .prepare(`
        INSERT INTO session_states(
          namespace, session_id, summary, last_compacted_seq,
          requests_total, original_tokens_total, sent_tokens_total, saved_tokens_total, tools_saved_tokens_total, updated_at
        )
        VALUES (?, ?, '', -1, 1, ?, ?, ?, ?, ?)
        ON CONFLICT(namespace, session_id) DO UPDATE SET
          requests_total = session_states.requests_total + 1,
          original_tokens_total = session_states.original_tokens_total + excluded.original_tokens_total,
          sent_tokens_total = session_states.sent_tokens_total + excluded.sent_tokens_total,
          saved_tokens_total = session_states.saved_tokens_total + excluded.saved_tokens_total,
          tools_saved_tokens_total = session_states.tools_saved_tokens_total + excluded.tools_saved_tokens_total,
          updated_at = excluded.updated_at
      `)
      .run(
        input.namespace,
        input.sessionId,
        input.originalTokens,
        input.sentTokens,
        saved,
        toolsSaved,
        now,
      );

    this.db
      .prepare(`
        INSERT INTO request_logs(
          namespace, session_id, endpoint, mode, model,
          original_tokens, sent_tokens, saved_tokens,
          tools_original, tools_sent, tools_saved_tokens,
          prompt_rewrite_status, prompt_rewrite_note,
          tool_select_status, tool_select_note, created_at
        )
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        input.namespace,
        input.sessionId,
        input.endpoint ?? "unknown",
        input.mode ?? "passthrough",
        input.model ?? "",
        Math.round(input.originalTokens),
        Math.round(input.sentTokens),
        Math.round(saved),
        toolsOriginal,
        toolsSent,
        toolsSaved,
        rewriteStatus,
        rewriteNote,
        toolSelectStatus,
        toolSelectNote,
        now,
      );

    this.db
      .prepare(`
        DELETE FROM request_logs
        WHERE id <= (
          SELECT id FROM request_logs ORDER BY id DESC LIMIT 1 OFFSET 500
        )
      `)
      .run();

    return this.getSessionState(input.namespace, input.sessionId)!;
  }

  listRecentRequestLogs(namespace?: string, limit = 50): RequestLogRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 200));
    const rows = (
      namespace
        ? this.db
            .prepare(
              "SELECT * FROM request_logs WHERE namespace = ? ORDER BY id DESC LIMIT ?",
            )
            .all(namespace, safeLimit)
        : this.db
            .prepare(
              "SELECT * FROM request_logs ORDER BY id DESC LIMIT ?",
            )
            .all(safeLimit)
    ) as any[];
    return rows.map((row) => ({
      id: Number(row.id),
      namespace: row.namespace,
      sessionId: row.session_id,
      endpoint: row.endpoint,
      mode: row.mode,
      model: row.model ?? "",
      originalTokens: Number(row.original_tokens),
      sentTokens: Number(row.sent_tokens),
      savedTokens: Number(row.saved_tokens),
      toolsOriginal: Number(row.tools_original),
      toolsSent: Number(row.tools_sent),
      toolsSavedTokens: Number(row.tools_saved_tokens),
      promptRewriteStatus: row.prompt_rewrite_status ?? "",
      promptRewriteNote: row.prompt_rewrite_note ?? "",
      toolSelectStatus: row.tool_select_status ?? "",
      toolSelectNote: row.tool_select_note ?? "",
      createdAt: row.created_at,
    }));
  }

  listSessionStates(namespace?: string, limit = 20): SessionStateRecord[] {
    const safeLimit = Math.max(1, Math.min(limit, 100));
    const rows = (
      namespace
        ? this.db
            .prepare(
              "SELECT * FROM session_states WHERE namespace = ? ORDER BY updated_at DESC LIMIT ?",
            )
            .all(namespace, safeLimit)
        : this.db
            .prepare(
              "SELECT * FROM session_states ORDER BY updated_at DESC LIMIT ?",
            )
            .all(safeLimit)
    ) as any[];
    return rows.map((row) => this.mapSessionStateRow(row));
  }

  buildContextPack(input: {
    namespace: string;
    query: string;
    queryEmbedding?: number[];
    sessionId?: string;
    maxTokens?: number;
    memoryLimit?: number;
    turnLimit?: number;
    taskLimit?: number;
    excludeTurnSeqFrom?: number;
    includeCrossSessionTurns?: boolean;
  }): ContextPackResult {
    const maxTokens = Math.max(300, Math.min(input.maxTokens ?? 1800, 8000));
    const charBudget = Math.floor(maxTokens * 3.8);
    const searchQuery = extractKeywordsForSearch(input.query, 12) || input.query;

    const sections: string[] = [];
    let usedChars = 0;

    const pushSection = (section: string): boolean => {
      if (!section.trim()) return false;
      const nextLen = usedChars + section.length + 2;
      if (nextLen <= charBudget) {
        sections.push(section);
        usedChars = nextLen;
        return true;
      }
      const remaining = charBudget - usedChars - 2;
      if (remaining > 140) {
        sections.push(truncateChars(section, remaining));
        usedChars = charBudget;
        return true;
      }
      return false;
    };

    let hasSummary = false;
    if (input.sessionId) {
      const state = this.getSessionState(input.namespace, input.sessionId);
      if (state?.summary.trim()) {
        hasSummary = pushSection(
          `[Rolling Session Summary]\n${truncateChars(state.summary, Math.floor(charBudget * 0.4))}`,
        );
      }
    }

    let hasCheckpoint = false;
    const [latestCp] = this.latestCheckpoints(input.namespace, 1);
    if (latestCp) {
      const cpLines = [`[Latest Checkpoint] ${truncateChars(latestCp.summary, 280)}`];
      if (latestCp.nextSteps.length > 0) {
        cpLines.push(`Next: ${latestCp.nextSteps.slice(0, 3).join("; ")}`);
      }
      if (latestCp.blockers.length > 0) {
        cpLines.push(`Blockers: ${latestCp.blockers.slice(0, 2).join("; ")}`);
      }
      hasCheckpoint = pushSection(cpLines.join("\n"));
    }

    const activeTasks = this.listTasks(input.namespace, {
      status: "active",
      limit: input.taskLimit ?? 5,
    });
    let tasksCount = 0;
    if (activeTasks.length > 0) {
      const taskLines = ["[Active Tasks]"];
      for (const task of activeTasks) {
        taskLines.push(
          `- (${task.status}, p${task.priority}) ${task.title}${task.notes ? `: ${truncateChars(task.notes, 100)}` : ""}`,
        );
      }
      if (pushSection(taskLines.join("\n"))) {
        tasksCount = activeTasks.length;
      }
    }

    const memoryLimit = input.memoryLimit ?? 8;
    const ftsMemories = this.recall(input.namespace, searchQuery, memoryLimit);
    const mergedMap = new Map<number, MemoryRecord>();
    for (const mem of ftsMemories) {
      mergedMap.set(mem.id, mem);
    }
    if (input.queryEmbedding && input.queryEmbedding.length > 0 && mergedMap.size < memoryLimit) {
      const semanticHits = this.semanticRecall(
        input.namespace,
        input.queryEmbedding,
        memoryLimit,
      );
      for (const mem of semanticHits) {
        if (!mergedMap.has(mem.id)) {
          mergedMap.set(mem.id, mem);
          if (mergedMap.size >= memoryLimit) break;
        }
      }
    }
    const memories = Array.from(mergedMap.values());
    let memoriesCount = 0;
    if (memories.length > 0) {
      const memLines = ["[Relevant Memories]"];
      for (const mem of memories) {
        const prefix = mem.key ? `${mem.type}:${mem.key}` : mem.type;
        memLines.push(`- [${prefix}] ${truncateChars(mem.content, 360)}`);
      }
      if (pushSection(memLines.join("\n"))) {
        memoriesCount = memories.length;
      }
    }

    const turnLimit = input.turnLimit ?? 6;
    const turns = this.searchTurns(input.namespace, searchQuery, {
      sessionId: input.sessionId,
      maxSeqExclusive: input.excludeTurnSeqFrom,
      limit: turnLimit,
    });
    if (
      input.sessionId &&
      input.includeCrossSessionTurns !== false &&
      turns.length < turnLimit
    ) {
      const crossTurns = this.searchTurns(input.namespace, searchQuery, {
        excludeSessionId: input.sessionId,
        limit: turnLimit - turns.length,
      });
      turns.push(...crossTurns);
    }
    let turnsCount = 0;
    if (turns.length > 0) {
      const turnLines = ["[Retrieved Earlier Turns]"];
      for (const turn of turns) {
        const label =
          input.sessionId && turn.sessionId !== input.sessionId
            ? `#${turn.seq} ${turn.role} | prev-session`
            : `#${turn.seq} ${turn.role}`;
        turnLines.push(
          `- [${label}] ${extractQueryFocusedSnippet(turn.contentText, input.query, 700)}`,
        );
      }
      if (pushSection(turnLines.join("\n"))) {
        turnsCount = turns.length;
      }
    }

    const text =
      sections.length > 0
        ? `[Stateful Context | namespace=${input.namespace}]\n${sections.join("\n\n")}`
        : "";

    return {
      namespace: input.namespace,
      sessionId: input.sessionId ?? null,
      text,
      estimatedTokens: estimateTokens(text),
      hasSummary,
      hasCheckpoint,
      tasksCount,
      memoriesCount,
      turnsCount,
    };
  }

  close(): void {
    this.db.close();
  }

  private mapMemoryRow(row: any): MemoryRecord {
    return {
      id: Number(row.id),
      namespace: row.namespace,
      key: row.key ?? null,
      type: row.type,
      content: row.content,
      tags: JSON.parse(row.tags),
      confidence: Number(row.confidence),
      source: row.source,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapTaskRow(row: any): TaskRecord {
    return {
      id: Number(row.id),
      namespace: row.namespace,
      key: row.key ?? null,
      title: row.title,
      status: row.status,
      priority: Number(row.priority),
      notes: row.notes,
      tags: JSON.parse(row.tags),
      createdAt: row.created_at,
      updatedAt: row.updated_at,
    };
  }

  private mapCheckpointRow(row: any): CheckpointRecord {
    return {
      id: Number(row.id),
      namespace: row.namespace,
      taskId: row.task_id === null || row.task_id === undefined ? null : Number(row.task_id),
      summary: row.summary,
      nextSteps: JSON.parse(row.next_steps),
      activeFiles: JSON.parse(row.active_files),
      blockers: JSON.parse(row.blockers),
      createdAt: row.created_at,
    };
  }

  private mapTurnRow(row: any): TurnRecord {
    return {
      id: Number(row.id),
      namespace: row.namespace,
      sessionId: row.session_id,
      seq: Number(row.seq),
      msgHash: row.msg_hash,
      role: row.role,
      contentText: row.content_text,
      rawJson: row.raw_json,
      tokenEst: Number(row.token_est),
      createdAt: row.created_at,
    };
  }

  private mapSessionStateRow(row: any): SessionStateRecord {
    let activeTools: string[] = [];
    try {
      const parsed = JSON.parse(row.active_tools || "[]");
      if (Array.isArray(parsed)) {
        activeTools = parsed.filter((v): v is string => typeof v === "string");
      }
    } catch {
      activeTools = [];
    }
    let toolLastUsed: Record<string, number> = {};
    try {
      const parsedLast = JSON.parse(row.tool_last_used || "{}");
      if (parsedLast && typeof parsedLast === "object" && !Array.isArray(parsedLast)) {
        for (const [k, v] of Object.entries(parsedLast)) {
          if (typeof v === "number" && Number.isFinite(v)) {
            toolLastUsed[k] = v;
          }
        }
      }
    } catch {
      toolLastUsed = {};
    }
    return {
      namespace: row.namespace,
      sessionId: row.session_id,
      summary: row.summary,
      lastCompactedSeq: Number(row.last_compacted_seq),
      activeTools,
      toolLastUsed,
      summarySource: row.summary_source || "heuristic",
      summaryRefinedAt: row.summary_refined_at ?? null,
      summaryError: row.summary_error ?? null,
      requestsTotal: Number(row.requests_total),
      originalTokensTotal: Number(row.original_tokens_total),
      sentTokensTotal: Number(row.sent_tokens_total),
      savedTokensTotal: Number(row.saved_tokens_total),
      toolsSavedTokensTotal: Number(row.tools_saved_tokens_total ?? 0),
      updatedAt: row.updated_at,
    };
  }
}

export function cosineSimilarity(a: number[], b: number[]): number {
  if (a.length === 0 || a.length !== b.length) return 0;
  let dot = 0;
  let normA = 0;
  let normB = 0;
  for (let i = 0; i < a.length; i++) {
    const va = a[i];
    const vb = b[i];
    dot += va * vb;
    normA += va * va;
    normB += vb * vb;
  }
  const denom = Math.sqrt(normA) * Math.sqrt(normB);
  return denom > 0 ? dot / denom : 0;
}
