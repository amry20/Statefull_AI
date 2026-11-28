import assert from "node:assert/strict";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { MemoryRepository } from "../src/memory.js";
import { createStatefulServer } from "../src/server.js";

function parseJsonText(result: any): any {
  assert.ok(Array.isArray(result.content));
  const first = result.content[0];
  assert.equal(first.type, "text");
  return JSON.parse(first.text);
}

test("MCP server exposes all 14 tools and executes end-to-end", async () => {
  const repo = new MemoryRepository(":memory:");
  const server = createStatefulServer(repo);
  const client = new Client({ name: "test-client", version: "1.0.0" });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

  await Promise.all([
    server.connect(serverTransport),
    client.connect(clientTransport),
  ]);

  try {
    const { tools } = await client.listTools();
    const names = tools.map((t) => t.name).sort();
    assert.deepEqual(names, [
      "checkpoint_latest",
      "checkpoint_save",
      "context_pack",
      "memory_export",
      "memory_forget",
      "memory_import",
      "memory_purge",
      "memory_recall",
      "memory_remember",
      "memory_stats",
      "memory_update",
      "task_list",
      "task_upsert",
      "turn_search",
    ]);

    const rememberRes = await client.callTool({
      name: "memory_remember",
      arguments: {
        namespace: "ws",
        key: "k1",
        type: "decision",
        content: "Use TypeScript strict mode",
        tags: ["ts", "config"],
      },
    });
    const mem = parseJsonText(rememberRes);
    assert.equal(mem.key, "k1");

    const updateRes = await client.callTool({
      name: "memory_update",
      arguments: {
        namespace: "ws",
        id: mem.id,
        content: "Use TypeScript strict mode with NodeNext",
      },
    });
    assert.equal(parseJsonText(updateRes).content, "Use TypeScript strict mode with NodeNext");

    const recallRes = await client.callTool({
      name: "memory_recall",
      arguments: { namespace: "ws", query: "NodeNext", limit: 5 },
    });
    assert.equal(parseJsonText(recallRes).length, 1);

    const taskRes = await client.callTool({
      name: "task_upsert",
      arguments: {
        namespace: "ws",
        key: "task-1",
        title: "Verify MCP tools",
        status: "in_progress",
        priority: 1,
      },
    });
    const task = parseJsonText(taskRes);

    await client.callTool({
      name: "checkpoint_save",
      arguments: {
        namespace: "ws",
        taskId: task.id,
        summary: "All tools registered",
        nextSteps: ["Run npm test"],
        activeFiles: ["src/server.ts"],
      },
    });

    const latestCp = parseJsonText(
      await client.callTool({
        name: "checkpoint_latest",
        arguments: { namespace: "ws", limit: 1 },
      }),
    );
    assert.equal(latestCp.length, 1);
    assert.equal(latestCp[0].taskId, task.id);

    const tasks = parseJsonText(
      await client.callTool({
        name: "task_list",
        arguments: { namespace: "ws", status: "active" },
      }),
    );
    assert.equal(tasks.length, 1);

    const exported = parseJsonText(
      await client.callTool({
        name: "memory_export",
        arguments: { namespace: "ws" },
      }),
    );
    assert.equal(exported.format, "stateful-ai-mcp/v1");

    // Unconfirmed purge must fail safely
    const cancelledPurge = await client.callTool({
      name: "memory_purge",
      arguments: { namespace: "ws", scope: "all", confirm: false },
    });
    assert.equal(cancelledPurge.isError, true);

    // Confirmed purge succeeds
    const confirmedPurge = parseJsonText(
      await client.callTool({
        name: "memory_purge",
        arguments: { namespace: "ws", scope: "all", confirm: true },
      }),
    );
    assert.equal(confirmedPurge.deletedMemories, 1);
    assert.equal(confirmedPurge.deletedTasks, 1);
    assert.equal(confirmedPurge.deletedCheckpoints, 1);

    // Re-import into another namespace
    const imported = parseJsonText(
      await client.callTool({
        name: "memory_import",
        arguments: {
          bundle: JSON.stringify(exported),
          namespaceOverride: "ws-restored",
          mode: "skip",
        },
      }),
    );
    assert.equal(imported.importedMemories, 1);
    assert.equal(imported.importedTasks, 1);
    assert.equal(imported.importedCheckpoints, 1);

    const stats = parseJsonText(
      await client.callTool({
        name: "memory_stats",
        arguments: { namespace: "ws-restored" },
      }),
    );
    assert.equal(stats.stats[0].memoriesTotal, 1);

    const forgot = parseJsonText(
      await client.callTool({
        name: "memory_forget",
        arguments: { namespace: "ws-restored", key: "k1" },
      }),
    );
    assert.equal(forgot.deleted, true);

    repo.syncSessionTurns({
      namespace: "ws-restored",
      sessionId: "s-mcp",
      messages: [
        { role: "user", contentText: "Investigate RSAM anomaly spike", msgHash: "m0", tokenEst: 8 },
        { role: "assistant", contentText: "Spike occurred in channel BHZ", msgHash: "m1", tokenEst: 8 },
      ],
    });
    const turnHits = parseJsonText(
      await client.callTool({
        name: "turn_search",
        arguments: { namespace: "ws-restored", query: "BHZ", limit: 5 },
      }),
    );
    assert.equal(turnHits.count, 1);

    const pack = parseJsonText(
      await client.callTool({
        name: "context_pack",
        arguments: {
          namespace: "ws-restored",
          sessionId: "s-mcp",
          query: "RSAM BHZ",
          maxTokens: 1000,
        },
      }),
    );
    assert.equal(pack.turnsCount, 2);
    assert.match(pack.text, /BHZ/);
  } finally {
    await Promise.all([client.close(), server.close()]);
    repo.close();
  }
});
