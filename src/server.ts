import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { z } from "zod";
import {
  MEMORY_TYPES,
  TASK_STATUSES,
  type ExportBundle,
  type MemoryRepository,
  type MemoryType,
  type TaskStatus,
} from "./memory.js";

function jsonResult(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorResult(message: string) {
  return {
    isError: true,
    content: [{ type: "text" as const, text: message }],
  };
}

const namespaceSchema = z.string().trim().min(1).max(100).default("default");
const optionalKeySchema = z.string().trim().min(1).max(120).optional();
const tagsSchema = z.array(z.string().trim().min(1).max(100)).max(20).optional();

const exportBundleSchema = z.object({
  format: z.literal("stateful-ai-mcp/v1"),
  exportedAt: z.string(),
  namespace: z.string(),
  memories: z.array(
    z.object({
      namespace: z.string().min(1).max(100),
      key: z.string().nullable().optional(),
      type: z.enum(MEMORY_TYPES),
      content: z.string().min(1).max(20_000),
      tags: z.array(z.string()).default([]),
      confidence: z.number().min(0).max(1).default(1),
      source: z.string().default("import"),
      createdAt: z.string().default(""),
      updatedAt: z.string().default(""),
    }),
  ),
  tasks: z
    .array(
      z.object({
        namespace: z.string().min(1).max(100),
        key: z.string().nullable().optional(),
        title: z.string().min(1).max(300),
        status: z.enum(TASK_STATUSES).default("pending"),
        priority: z.number().int().min(1).max(3).default(2),
        notes: z.string().default(""),
        tags: z.array(z.string()).default([]),
        createdAt: z.string().default(""),
        updatedAt: z.string().default(""),
      }),
    )
    .default([]),
  checkpoints: z
    .array(
      z.object({
        namespace: z.string().min(1).max(100),
        taskKey: z.string().nullable().optional(),
        summary: z.string().min(1).max(10_000),
        nextSteps: z.array(z.string()).default([]),
        activeFiles: z.array(z.string()).default([]),
        blockers: z.array(z.string()).default([]),
        createdAt: z.string().default(""),
      }),
    )
    .default([]),
});

export function createStatefulServer(repository: MemoryRepository): McpServer {
  const server = new McpServer({
    name: "stateful-ai-mcp",
    version: "0.2.0",
  });

  server.registerTool(
    "memory_remember",
    {
      title: "Remember durable memory",
      description:
        "Store a concise durable fact, decision, preference, or error in a namespace. Provide an optional key to upsert idempotently.",
      inputSchema: {
        namespace: namespaceSchema,
        key: optionalKeySchema,
        type: z.enum(MEMORY_TYPES),
        content: z.string().trim().min(1).max(20_000),
        tags: tagsSchema,
        confidence: z.number().min(0).max(1).optional(),
        source: z.string().trim().min(1).max(100).optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const record = repository.remember({
          ...input,
          type: input.type as MemoryType,
        });
        return jsonResult(record);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "memory_recall",
    {
      title: "Recall relevant memory",
      description:
        "Recall at most 20 relevant memories using SQLite FTS5 over content and tags. Empty query lists recent memories.",
      inputSchema: {
        namespace: namespaceSchema,
        query: z.string().max(2_000).default(""),
        type: z.enum(MEMORY_TYPES).optional(),
        tag: z.string().trim().min(1).max(100).optional(),
        limit: z.number().int().min(1).max(20).default(8),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const records = repository.recall(input.namespace, input.query, input.limit, {
          type: input.type as MemoryType | undefined,
          tag: input.tag,
        });
        return jsonResult(records);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "memory_update",
    {
      title: "Update existing memory",
      description:
        "Update content, type, tags, confidence, or key of an existing memory by id within a namespace.",
      inputSchema: {
        namespace: namespaceSchema,
        id: z.number().int().positive(),
        key: z.union([z.string().trim().min(1).max(120), z.null()]).optional(),
        type: z.enum(MEMORY_TYPES).optional(),
        content: z.string().trim().min(1).max(20_000).optional(),
        tags: tagsSchema,
        confidence: z.number().min(0).max(1).optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const updated = repository.updateMemory({
          namespace: input.namespace,
          id: input.id,
          key: input.key,
          type: input.type as MemoryType | undefined,
          content: input.content,
          tags: input.tags,
          confidence: input.confidence,
        });
        if (!updated) {
          return errorResult(
            `Memory id=${input.id} not found in namespace "${input.namespace}".`,
          );
        }
        return jsonResult(updated);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "memory_forget",
    {
      title: "Forget a specific memory",
      description:
        "Delete a single memory by id or key within a namespace and sync the FTS5 index.",
      inputSchema: {
        namespace: namespaceSchema,
        id: z.number().int().positive().optional(),
        key: optionalKeySchema,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        if (input.id === undefined && !input.key) {
          return errorResult("Provide either id or key to forget a memory.");
        }
        const res = repository.forgetMemory(input.namespace, {
          id: input.id,
          key: input.key,
        });
        return jsonResult(res);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "memory_purge",
    {
      title: "Purge namespace state",
      description:
        "Destructively clear memories, tasks, checkpoints, turns, or all state in a namespace. Requires confirm=true.",
      inputSchema: {
        namespace: z.string().trim().min(1).max(100),
        scope: z.enum(["memories", "tasks", "checkpoints", "turns", "all"]).default("all"),
        confirm: z.boolean().default(false),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      if (!input.confirm) {
        return errorResult(
          `Purge cancelled: set confirm=true to purge scope="${input.scope}" in namespace="${input.namespace}".`,
        );
      }
      try {
        const res = repository.purgeNamespace(input.namespace, input.scope);
        return jsonResult(res);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "memory_stats",
    {
      title: "Memory and state statistics",
      description:
        "Inspect schema version, namespaces, memory counts by type, task counts by status, and checkpoint counts.",
      inputSchema: {
        namespace: z.string().trim().min(1).max(100).optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        return jsonResult(repository.getStats(input.namespace));
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "task_upsert",
    {
      title: "Create or update task",
      description:
        "Track durable coding tasks per namespace. Match existing task by id or key, or create a new one.",
      inputSchema: {
        namespace: namespaceSchema,
        id: z.number().int().positive().optional(),
        key: optionalKeySchema,
        title: z.string().trim().min(1).max(300).optional(),
        status: z.enum(TASK_STATUSES).optional(),
        priority: z.number().int().min(1).max(3).optional(),
        notes: z.string().max(10_000).optional(),
        tags: tagsSchema,
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const task = repository.upsertTask({
          namespace: input.namespace,
          id: input.id,
          key: input.key,
          title: input.title,
          status: input.status as TaskStatus | undefined,
          priority: input.priority,
          notes: input.notes,
          tags: input.tags,
        });
        return jsonResult(task);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "task_list",
    {
      title: "List tasks",
      description:
        "List tasks in a namespace filtered by status ('active', 'all', or a specific status).",
      inputSchema: {
        namespace: namespaceSchema,
        status: z
          .enum(["active", "all", ...TASK_STATUSES])
          .default("active"),
        limit: z.number().int().min(1).max(50).default(20),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const tasks = repository.listTasks(input.namespace, {
          status: input.status as TaskStatus | "active" | "all",
          limit: input.limit,
        });
        return jsonResult(tasks);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "checkpoint_save",
    {
      title: "Save session checkpoint",
      description:
        "Save a structured session handoff checkpoint (summary, nextSteps, activeFiles, blockers) in a namespace.",
      inputSchema: {
        namespace: namespaceSchema,
        taskId: z.number().int().positive().optional(),
        summary: z.string().trim().min(1).max(10_000),
        nextSteps: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
        activeFiles: z.array(z.string().trim().min(1).max(500)).max(30).optional(),
        blockers: z.array(z.string().trim().min(1).max(500)).max(20).optional(),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const cp = repository.saveCheckpoint(input);
        return jsonResult(cp);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "checkpoint_latest",
    {
      title: "Get latest checkpoints",
      description:
        "Retrieve the most recent session handoff checkpoints for a namespace.",
      inputSchema: {
        namespace: namespaceSchema,
        limit: z.number().int().min(1).max(10).default(1),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        return jsonResult(
          repository.latestCheckpoints(input.namespace, input.limit),
        );
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "memory_export",
    {
      title: "Export namespace state",
      description:
        "Export memories, tasks, and checkpoints as a portable stateful-ai-mcp/v1 JSON bundle.",
      inputSchema: {
        namespace: z.string().trim().min(1).max(100).optional(),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        return jsonResult(repository.exportBundle(input.namespace));
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "memory_import",
    {
      title: "Import namespace state",
      description:
        "Import a stateful-ai-mcp/v1 JSON bundle (string or object) with skip or overwrite conflict mode.",
      inputSchema: {
        bundle: z.union([z.string().min(2), exportBundleSchema]),
        namespaceOverride: z.string().trim().min(1).max(100).optional(),
        mode: z.enum(["skip", "overwrite"]).default("skip"),
      },
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const rawObj =
          typeof input.bundle === "string"
            ? JSON.parse(input.bundle)
            : input.bundle;
        const parsed = exportBundleSchema.parse(rawObj) as ExportBundle;
        const result = repository.importBundle(parsed, {
          namespaceOverride: input.namespaceOverride,
          mode: input.mode,
        });
        return jsonResult(result);
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "context_pack",
    {
      title: "Build compact context pack",
      description:
        "Assemble a token-budgeted context pack (rolling session summary, latest checkpoint, active tasks, relevant memories, and relevant past turns).",
      inputSchema: {
        namespace: namespaceSchema,
        query: z.string().trim().min(1).max(2000),
        sessionId: z.string().trim().min(1).max(200).optional(),
        maxTokens: z.number().int().min(300).max(8000).default(1800),
        memoryLimit: z.number().int().min(1).max(20).default(6),
        turnLimit: z.number().int().min(1).max(20).default(5),
        taskLimit: z.number().int().min(1).max(20).default(5),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        return jsonResult(repository.buildContextPack(input));
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  server.registerTool(
    "turn_search",
    {
      title: "Search stored conversation turns",
      description:
        "Search past proxy-captured conversation turns using FTS5 BM25 ranking.",
      inputSchema: {
        namespace: namespaceSchema,
        query: z.string().trim().max(500).default(""),
        sessionId: z.string().trim().min(1).max(200).optional(),
        limit: z.number().int().min(1).max(30).default(6),
      },
      annotations: {
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async (input) => {
      try {
        const turns = repository.searchTurns(input.namespace, input.query, {
          sessionId: input.sessionId,
          limit: input.limit,
        });
        return jsonResult({
          namespace: input.namespace,
          count: turns.length,
          turns,
        });
      } catch (error) {
        return errorResult(error instanceof Error ? error.message : String(error));
      }
    },
  );

  return server;
}
