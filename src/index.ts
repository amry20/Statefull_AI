import path from "node:path";
import { fileURLToPath } from "node:url";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { MemoryRepository } from "./memory.js";
import { createStatefulServer } from "./server.js";

const here = path.dirname(fileURLToPath(import.meta.url));
const dbPath =
  process.env.STATEFUL_MCP_DB ??
  path.resolve(here, "..", "data", "stateful-ai.db");

const repository = new MemoryRepository(dbPath);
const server = createStatefulServer(repository);
const transport = new StdioServerTransport();

await server.connect(transport);

let shuttingDown = false;
async function shutdown(): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  try {
    await server.close();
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
