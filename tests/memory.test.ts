import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { MemoryRepository } from "../src/memory.js";

async function removeDirectory(directory: string): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    try {
      rmSync(directory, { recursive: true, force: true });
      return;
    } catch (error: any) {
      if (error.code !== "EBUSY" && error.code !== "EPERM") throw error;
      await delay(25);
    }
  }
  throw new Error(`Could not remove temporary database directory: ${directory}`);
}

test("remember survives in a new repository instance and searches tags", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stateful-mcp-"));
  const dbPath = path.join(dir, "nested", "memory.db");

  try {
    const first = new MemoryRepository(dbPath);
    first.remember({
      namespace: "nsi-seismic",
      type: "decision",
      content: "Use the RSAM 60 second window for the dashboard",
      tags: ["RSAM", "architecture", "RSAM"],
    });
    first.close();

    const second = new MemoryRepository(dbPath);
    const byContent = second.recall("nsi-seismic", "RSAM dashboard", 8);
    assert.equal(byContent.length, 1);
    assert.deepEqual(byContent[0].tags, ["RSAM", "architecture"]);

    const byTag = second.recall("nsi-seismic", "architecture", 8);
    assert.equal(byTag.length, 1);

    const byTagFilter = second.recall("nsi-seismic", "", 8, { tag: "rsam" });
    assert.equal(byTagFilter.length, 1);
    second.close();
  } finally {
    await removeDirectory(dir);
  }
});

test("recall is isolated by namespace", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stateful-mcp-"));
  const dbPath = path.join(dir, "memory.db");

  try {
    const repository = new MemoryRepository(dbPath);
    repository.remember({ namespace: "project-a", type: "fact", content: "Alpha preference" });
    repository.remember({ namespace: "project-b", type: "fact", content: "Beta preference" });

    assert.equal(repository.recall("project-a", "preference", 8).length, 1);
    assert.equal(repository.recall("project-b", "Alpha", 8).length, 0);
    repository.close();
  } finally {
    await removeDirectory(dir);
  }
});

test("migrates v1 database to v5 without losing rows and persists proxy_settings", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stateful-mcp-"));
  const dbPath = path.join(dir, "v1.db");

  try {
    const raw = new DatabaseSync(dbPath);
    raw.exec(`
      CREATE TABLE schema_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL);
      CREATE TABLE memories (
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
      CREATE VIRTUAL TABLE memory_search USING fts5(
        content, namespace UNINDEXED, type UNINDEXED,
        content='memories', content_rowid='id'
      );
      INSERT INTO schema_migrations(version, applied_at) VALUES (1, '2026-01-01T00:00:00.000Z');
      INSERT INTO memories(namespace, type, content, tags, confidence, source, created_at, updated_at)
      VALUES ('legacy', 'fact', 'Legacy seismic calibration constant', '["calibration"]', 1, 'explicit', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
    `);
    raw.close();

    const repo = new MemoryRepository(dbPath);
    const stats = repo.getStats("legacy");
    assert.equal(stats.schemaVersion, 10);
    assert.equal(stats.stats[0].memoriesTotal, 1);
    assert.equal(repo.recall("legacy", "calibration", 8).length, 1);

    repo.saveProxySettings({
      summaryModel: "commandcode/cheap-mini",
      dynamicTools: false,
      llmDynamicTools: false,
      maxTools: 44,
      autoExtractMemories: false,
      rewriteUserPrompt: true,
      embeddingModel: "text-embedding-3-small",
    });
    repo.close();

    const reopened = new MemoryRepository(dbPath);
    const loaded = reopened.getProxySettings();
    assert.equal(loaded.summaryModel, "commandcode/cheap-mini");
    assert.equal(loaded.dynamicTools, false);
    assert.equal(loaded.llmDynamicTools, false);
    assert.equal(loaded.maxTools, 44);
    assert.equal(loaded.autoExtractMemories, false);
    assert.equal(loaded.rewriteUserPrompt, true);
    assert.equal(loaded.embeddingModel, "text-embedding-3-small");
    reopened.close();
  } finally {
    await removeDirectory(dir);
  }
});

test("supports key upsert, update, forget, purge, and FTS fallback", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stateful-mcp-"));
  const dbPath = path.join(dir, "memory.db");

  try {
    const repo = new MemoryRepository(dbPath);
    const created = repo.remember({
      namespace: "ns",
      key: "db-choice",
      type: "decision",
      content: "Use SQLite WAL mode",
      tags: ["sqlite"],
    });
    const upserted = repo.remember({
      namespace: "ns",
      key: "db-choice",
      type: "decision",
      content: "Use node:sqlite with WAL and FTS5",
      tags: ["sqlite", "fts5"],
    });
    assert.equal(upserted.id, created.id);
    assert.equal(repo.recall("ns", "", 10).length, 1);

    // Partial match OR fallback + punctuation safety
    const fallback = repo.recall("ns", "node:sqlite nonexistent*()", 10);
    assert.equal(fallback.length, 1);

    const updated = repo.updateMemory({
      namespace: "ns",
      id: created.id,
      content: "Use node:sqlite with FTS5 triggers",
    });
    assert.equal(updated?.content, "Use node:sqlite with FTS5 triggers");
    assert.equal(repo.recall("ns", "WAL", 10).length, 0);
    assert.equal(repo.recall("ns", "triggers", 10).length, 1);

    const forgot = repo.forgetMemory("ns", { key: "db-choice" });
    assert.equal(forgot.deleted, true);
    assert.equal(repo.recall("ns", "triggers", 10).length, 0);

    repo.remember({ namespace: "ns", type: "fact", content: "One" });
    repo.remember({ namespace: "other", type: "fact", content: "Two" });
    const purged = repo.purgeNamespace("ns", "all");
    assert.equal(purged.deletedMemories, 1);
    assert.equal(repo.recall("other", "", 10).length, 1);
    repo.close();
  } finally {
    await removeDirectory(dir);
  }
});

test("tasks, checkpoints, export, and import preserve state", async () => {
  const dir = mkdtempSync(path.join(tmpdir(), "stateful-mcp-"));
  const db1 = path.join(dir, "one.db");
  const db2 = path.join(dir, "two.db");

  try {
    const source = new MemoryRepository(db1);
    source.remember({
      namespace: "app",
      key: "arch-1",
      type: "decision",
      content: "Keep MCP local over stdio",
      tags: ["mcp"],
    });
    const task = source.upsertTask({
      namespace: "app",
      key: "t-1",
      title: "Build FTS5 triggers",
      status: "in_progress",
      priority: 1,
      notes: "Working on migration v2",
      tags: ["sqlite"],
    });
    source.upsertTask({
      namespace: "app",
      key: "t-2",
      title: "Done task",
      status: "completed",
      priority: 2,
    });
    const activeTasks = source.listTasks("app", { status: "active" });
    assert.equal(activeTasks.length, 1);
    assert.equal(activeTasks[0].key, "t-1");

    const cp = source.saveCheckpoint({
      namespace: "app",
      taskId: task.id,
      summary: "Migration v2 implemented and verified",
      nextSteps: ["Run server integration tests"],
      activeFiles: ["src/memory.ts", "src/server.ts"],
      blockers: [],
    });
    assert.equal(cp.taskId, task.id);
    assert.equal(source.latestCheckpoints("app", 1).length, 1);

    const bundle = source.exportBundle("app");
    source.close();

    const target = new MemoryRepository(db2);
    const firstImport = target.importBundle(bundle, { mode: "skip" });
    assert.equal(firstImport.importedMemories, 1);
    assert.equal(firstImport.importedTasks, 2);
    assert.equal(firstImport.importedCheckpoints, 1);

    const secondImport = target.importBundle(bundle, { mode: "skip" });
    assert.equal(secondImport.skippedMemories, 1);
    assert.equal(secondImport.skippedTasks, 2);
    assert.equal(secondImport.importedCheckpoints, 0);

    const latestCp = target.latestCheckpoints("app", 1)[0];
    assert.ok(latestCp.taskId !== null);
    target.close();
  } finally {
    await removeDirectory(dir);
  }
});

test("syncs turns, handles prefix divergence, searches turns, and builds context_pack", () => {
  const repo = new MemoryRepository(":memory:");
  try {
    repo.remember({
      namespace: "nsi",
      key: "calib",
      type: "decision",
      content: "Calibration gain uses 1e-6 V/count for Guralp sensor",
      tags: ["calibration"],
    });
    repo.upsertTask({
      namespace: "nsi",
      key: "t-calib",
      title: "Fix calibration parser",
      status: "in_progress",
      priority: 1,
    });
    repo.saveCheckpoint({
      namespace: "nsi",
      summary: "Parsed MiniSEED header successfully",
      nextSteps: ["Verify gain multiplier"],
    });

    const firstSync = repo.syncSessionTurns({
      namespace: "nsi",
      sessionId: "sess-1",
      messages: [
        { role: "user", contentText: "Check Guralp sensor calibration gain", msgHash: "h0", tokenEst: 10 },
        { role: "assistant", contentText: "Gain factor is 1e-6 V/count", msgHash: "h1", tokenEst: 10 },
        { role: "user", contentText: "Now inspect MiniSEED sample rate", msgHash: "h2", tokenEst: 10 },
      ],
    });
    assert.equal(firstSync.inserted, 3);
    assert.equal(firstSync.divergedAt, null);

    // Re-sync with 1 new message appended
    const secondSync = repo.syncSessionTurns({
      namespace: "nsi",
      sessionId: "sess-1",
      messages: [
        { role: "user", contentText: "Check Guralp sensor calibration gain", msgHash: "h0", tokenEst: 10 },
        { role: "assistant", contentText: "Gain factor is 1e-6 V/count", msgHash: "h1", tokenEst: 10 },
        { role: "user", contentText: "Now inspect MiniSEED sample rate", msgHash: "h2", tokenEst: 10 },
        { role: "assistant", contentText: "Sample rate is 100 Hz", msgHash: "h3", tokenEst: 10 },
      ],
    });
    assert.equal(secondSync.inserted, 1);

    repo.upsertSessionSummary({
      namespace: "nsi",
      sessionId: "sess-1",
      summary: "Goal: Check Guralp sensor calibration.\nProgress:\n- [#0] user: Check Guralp",
      lastCompactedSeq: 1,
    });

    const hits = repo.searchTurns("nsi", "Guralp", {
      sessionId: "sess-1",
      maxSeqExclusive: 2,
      limit: 5,
    });
    assert.equal(hits.length, 1);

    const pack = repo.buildContextPack({
      namespace: "nsi",
      sessionId: "sess-1",
      query: "What was the Guralp calibration gain?",
      maxTokens: 1200,
      excludeTurnSeqFrom: 2,
    });
    assert.equal(pack.hasSummary, true);
    assert.equal(pack.hasCheckpoint, true);
    assert.equal(pack.tasksCount, 1);
    assert.equal(pack.memoriesCount, 1);
    assert.equal(pack.turnsCount, 1);
    assert.match(pack.text, /Guralp/);

    // Prefix divergence rewinds from divergent index
    const diverged = repo.syncSessionTurns({
      namespace: "nsi",
      sessionId: "sess-1",
      messages: [
        { role: "user", contentText: "Check Guralp sensor calibration gain", msgHash: "h0", tokenEst: 10 },
        { role: "assistant", contentText: "Edited gain factor", msgHash: "h1-edited", tokenEst: 10 },
      ],
    });
    assert.equal(diverged.divergedAt, 1);
    assert.equal(diverged.totalStored, 2);
    assert.equal(repo.getSessionState("nsi", "sess-1")?.lastCompactedSeq, -1);
    assert.match(repo.getSessionState("nsi", "sess-1")?.summary ?? "", /Guralp/);

    // Explicit empty sync resets summary as well
    repo.syncSessionTurns({
      namespace: "nsi",
      sessionId: "sess-1",
      messages: [],
    });
    assert.equal(repo.getSessionState("nsi", "sess-1")?.summary, "");
  } finally {
    repo.close();
  }
});

test("supports prefix/fuzzy recall, query-focused snippets >260 chars, and cross-session backfill", () => {
  const repo = new MemoryRepository(":memory:");
  try {
    repo.remember({
      namespace: "nsi",
      key: "calib-offset",
      type: "decision",
      content: "Cara perbaiki sensor drift memakai calibration_offset_mv pada modul ADC",
      tags: ["calibration"],
    });

    // Prefix + morphological inflection match ("memperbaiki" -> "perbaiki", "calib" -> "calibration")
    const prefixHits = repo.recall("nsi", "calib", 5);
    assert.equal(prefixHits.length, 1);
    assert.equal(prefixHits[0].key, "calib-offset");

    const fuzzyHits = repo.recall("nsi", "memperbaiki drift sensor", 5);
    assert.equal(fuzzyHits.length, 1);
    assert.equal(fuzzyHits[0].key, "calib-offset");

    // Previous session holds long turn where keyword appears past offset 400
    const longFiller = "log telemetry header frame normal ".repeat(14); // > 470 chars
    repo.syncSessionTurns({
      namespace: "nsi",
      sessionId: "sess-old",
      messages: [
        {
          role: "assistant",
          contentText: `${longFiller} ROOT_CAUSE: calibration_offset_mv overflowed in ring buffer at port 18000.`,
          msgHash: "old-0",
          tokenEst: 150,
        },
      ],
    });

    repo.syncSessionTurns({
      namespace: "nsi",
      sessionId: "sess-new",
      messages: [
        {
          role: "user",
          contentText: "You are an expert AI programming assistant, working with a user in the VS Code editor.",
          msgHash: "new-0",
          tokenEst: 20,
        },
      ],
    });

    const pack = repo.buildContextPack({
      namespace: "nsi",
      sessionId: "sess-new",
      query: "memperbaiki calibration_offset_mv 18000",
      maxTokens: 1600,
    });
    assert.equal(pack.turnsCount, 1);
    assert.match(pack.text, /prev-session/);
    assert.match(pack.text, /calibration_offset_mv overflowed/);
    assert.doesNotMatch(pack.text, /expert AI programming assistant/);
  } finally {
    repo.close();
  }
});

test("trims compacted raw_json, prunes old FIFO sessions while preserving memories, and runs VACUUM", () => {
  const repo = new MemoryRepository(":memory:");
  try {
    repo.remember({
      namespace: "ret",
      key: "durable-fact",
      type: "fact",
      content: "Keep durable memories after session pruning",
    });

    // Insert 3 sessions with distinct updated_at timestamps
    for (const [sid, ts] of [
      ["s-oldest", "2026-01-01T00:00:00.000Z"],
      ["s-mid", "2026-11-20T00:00:00.000Z"],
      ["s-newest", "2026-11-28T00:00:00.000Z"],
    ] as const) {
      repo.syncSessionTurns({
        namespace: "ret",
        sessionId: sid,
        messages: [
          {
            role: "user",
            contentText: `Question in ${sid} about seismic telemetry`,
            msgHash: `${sid}-0`,
            tokenEst: 12,
            rawJson: '{"big":"payload-to-trim"}',
          },
          {
            role: "assistant",
            contentText: `Recent answer in ${sid}`,
            msgHash: `${sid}-1`,
            tokenEst: 10,
            rawJson: '{"keep":"recent-turn"}',
          },
        ],
      });
      repo.upsertSessionSummary({
        namespace: "ret",
        sessionId: sid,
        summary: `Goal: ${sid}`,
        lastCompactedSeq: 0,
      });
      // Force deterministic updated_at ordering via raw SQL on session_states
      (repo as any).db
        .prepare("UPDATE session_states SET updated_at = ? WHERE namespace = ? AND session_id = ?")
        .run(ts, "ret", sid);
    }

    // seq <= 0 must have raw_json trimmed to '{}', while seq=1 retains raw_json and FTS search still works
    const newestTurns = repo.getTurns("ret", "s-newest");
    assert.equal(newestTurns[0].rawJson, "{}");
    assert.equal(newestTurns[1].rawJson, '{"keep":"recent-turn"}');
    assert.equal(repo.searchTurns("ret", "telemetry", { sessionId: "s-newest" }).length, 1);

    // Run maintenance: maxSessionsPerNamespace = 2 keeps s-newest & s-mid, prunes s-oldest
    const maint = repo.runRetentionMaintenance({
      maxSessionsPerNamespace: 2,
      maxSessionAgeDays: 365,
      forceVacuum: true,
    });
    assert.equal(maint.prunedSessions, 1);
    assert.equal(maint.prunedTurns, 2);
    assert.equal(maint.vacuumed, true);
    assert.equal(maint.freelistPagesAfter, 0);

    assert.equal(repo.getSessionState("ret", "s-oldest"), undefined);
    assert.ok(repo.getSessionState("ret", "s-mid"));
    assert.ok(repo.getSessionState("ret", "s-newest"));
    // Durable memory must survive session pruning
    assert.equal(repo.recall("ret", "durable", 5).length, 1);
  } finally {
    repo.close();
  }
});

test("supports semantic embeddings recall, invalidates stale embeddings on update, and logs tool savings", () => {
  const repo = new MemoryRepository(":memory:");
  try {
    const m1 = repo.remember({
      namespace: "sem",
      key: "sensor-gain",
      type: "fact",
      content: "Accelerometer gain uses 24-bit ADC reference 2.5V",
      tags: ["hardware"],
    });
    const m2 = repo.remember({
      namespace: "sem",
      key: "network-ntp",
      type: "decision",
      content: "Sync station clock via Chrony GPS PPS",
      tags: ["timing"],
    });

    assert.equal(repo.listMemoriesMissingEmbedding(10).length, 2);
    repo.setMemoryEmbedding(m1.id, [1, 0, 0]);
    repo.setMemoryEmbedding(m2.id, [0, 1, 0]);
    assert.equal(repo.listMemoriesMissingEmbedding(10).length, 0);

    // Query vector points closely to m1 even with zero overlapping FTS keywords
    const pack = repo.buildContextPack({
      namespace: "sem",
      query: "unrelated phrasing zzzqx",
      queryEmbedding: [0.95, 0.05, 0],
    });
    assert.equal(pack.memoriesCount, 1);
    assert.match(pack.text, /24-bit ADC reference/);

    // Updating content resets embedding back to NULL
    repo.remember({
      namespace: "sem",
      key: "sensor-gain",
      type: "fact",
      content: "Accelerometer gain updated to 32-bit ADC reference",
    });
    const missing = repo.listMemoriesMissingEmbedding(10);
    assert.equal(missing.length, 1);
    assert.equal(missing[0].id, m1.id);

    const state = repo.recordProxyUsage({
      namespace: "sem",
      sessionId: "sess-logs",
      originalTokens: 1200,
      sentTokens: 450,
      toolsOriginal: 25,
      toolsSent: 10,
      toolsSavedTokens: 600,
      endpoint: "/v1/chat/completions",
      mode: "compacted",
      model: "gpt-4.1",
    });
    assert.equal(state.toolsSavedTokensTotal, 600);

    const logs = repo.listRecentRequestLogs("sem", 10);
    assert.equal(logs.length, 1);
    assert.equal(logs[0].endpoint, "/v1/chat/completions");
    assert.equal(logs[0].mode, "compacted");
    assert.equal(logs[0].model, "gpt-4.1");
    assert.equal(logs[0].toolsOriginal, 25);
    assert.equal(logs[0].toolsSent, 10);
    assert.equal(logs[0].toolsSavedTokens, 600);
  } finally {
    repo.close();
  }
});
