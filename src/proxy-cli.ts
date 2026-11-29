import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { MemoryRepository } from "./memory.js";
import { createStatefulProxyServer } from "./proxy.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const envPath = path.resolve(here, "..", ".env");
if (fs.existsSync(envPath) && typeof process.loadEnvFile === "function") {
  process.loadEnvFile(envPath);
}

function parseIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseListEnv(name: string): string[] {
  const raw = process.env[name];
  if (!raw) return [];
  return raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

const dbPath =
  process.env.STATEFUL_MCP_DB ??
  path.resolve(here, "..", "data", "stateful-ai.db");

const host = process.env.STATEFUL_PROXY_HOST ?? "127.0.0.1";
const port = parseIntEnv("STATEFUL_PROXY_PORT", 4310);
const upstream =
  process.env.STATEFUL_PROXY_UPSTREAM ?? "http://127.0.0.1:20128/v1";

const repository = new MemoryRepository(dbPath);
const proxy = createStatefulProxyServer(repository, {
  upstream,
  upstreamApiKey: process.env.STATEFUL_PROXY_UPSTREAM_KEY,
  defaultNamespace: process.env.STATEFUL_PROXY_NAMESPACE ?? "default",
  recentMessages: parseIntEnv("STATEFUL_PROXY_RECENT_MESSAGES", 16),
  recentTokenBudget: parseIntEnv("STATEFUL_PROXY_RECENT_TOKENS", 12000),
  passThroughTokenBudget: parseIntEnv("STATEFUL_PROXY_PASSTHROUGH_TOKENS", 4800),
  contextTokenBudget: parseIntEnv("STATEFUL_PROXY_CONTEXT_TOKENS", 1800),
  maxSummaryChars: parseIntEnv("STATEFUL_PROXY_MAX_SUMMARY_CHARS", 2800),
  maxOldToolChars: parseIntEnv("STATEFUL_PROXY_MAX_OLD_TOOL_CHARS", 4800),
  summaryModel: process.env.STATEFUL_PROXY_SUMMARY_MODEL || undefined,
  autoExtractMemories:
    process.env.STATEFUL_PROXY_AUTO_EXTRACT_MEMORIES !== "false" &&
    process.env.STATEFUL_PROXY_AUTO_EXTRACT_MEMORIES !== "0",
  rewriteUserPrompt:
    process.env.STATEFUL_PROXY_REWRITE_USER_PROMPT === "true" ||
    process.env.STATEFUL_PROXY_REWRITE_USER_PROMPT === "1",
  promptRewriteTimeoutMs: parseIntEnv("STATEFUL_PROXY_REWRITE_TIMEOUT_MS", 4000),
  embeddingModel: process.env.STATEFUL_PROXY_EMBEDDING_MODEL || undefined,
  enabled: process.env.STATEFUL_PROXY_ENABLED !== "false",
  requestTimeoutMs: parseIntEnv("STATEFUL_PROXY_TIMEOUT_MS", 180_000),
  dynamicTools:
    process.env.STATEFUL_PROXY_DYNAMIC_TOOLS !== "false" &&
    process.env.STATEFUL_PROXY_DYNAMIC_TOOLS !== "0",
  llmDynamicTools:
    process.env.STATEFUL_PROXY_LLM_DYNAMIC_TOOLS !== "false" &&
    process.env.STATEFUL_PROXY_LLM_DYNAMIC_TOOLS !== "0",
  llmRetrieval:
    process.env.STATEFUL_PROXY_LLM_RETRIEVAL !== "false" &&
    process.env.STATEFUL_PROXY_LLM_RETRIEVAL !== "0",
  maxTools: parseIntEnv("STATEFUL_PROXY_MAX_TOOLS", 32),
  minToolsToFilter: parseIntEnv("STATEFUL_PROXY_MIN_TOOLS_TO_FILTER", 20),
  minToolsTokenThreshold: parseIntEnv("STATEFUL_PROXY_MIN_TOOLS_TOKENS", 2500),
  toolTtlRequests: parseIntEnv("STATEFUL_PROXY_TOOL_TTL", 6),
  alwaysKeepTools:
    process.env.STATEFUL_PROXY_ALWAYS_KEEP_TOOLS !== undefined
      ? parseListEnv("STATEFUL_PROXY_ALWAYS_KEEP_TOOLS")
      : ["heavy-compressed", "mcp-compressor", "sqz", "codebase-memory"],
  maxSessionsPerNamespace: parseIntEnv("STATEFUL_PROXY_MAX_SESSIONS", 50),
  maxSessionAgeDays: parseIntEnv("STATEFUL_PROXY_SESSION_MAX_AGE_DAYS", 30),
});

proxy.server.listen(port, host, () => {
  console.log(`[stateful-context-proxy] listening on http://${host}:${port}`);
  console.log(`[stateful-context-proxy] upstream (9router): ${upstream}`);
  console.log(`[stateful-context-proxy] database: ${dbPath}`);
  console.log(
    `[stateful-context-proxy] Universal OpenAI Base URL: http://${host}:${port}/v1 (default namespace="${process.env.STATEFUL_PROXY_NAMESPACE ?? "default"}")`,
  );
  console.log(
    `[stateful-context-proxy] Universal Anthropic Base URL: http://${host}:${port}`,
  );
  console.log(
    `[stateful-context-proxy] Optional per-project URL: http://${host}:${port}/ns/<project>/v1 (or header x-stateful-namespace)`,
  );
  console.log(
    `[stateful-context-proxy] Dashboard UI: http://${host}:${port}/ui | Remote MCP: http://${host}:${port}/mcp | Health: http://${host}:${port}/health`,
  );
});

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await proxy.close();
  } finally {
    repository.close();
  }
  process.exit(0);
}

process.once("SIGTERM", () => {
  void shutdown();
});
process.once("SIGINT", () => {
  void shutdown();
});
