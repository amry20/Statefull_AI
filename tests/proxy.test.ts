import assert from "node:assert/strict";
import http from "node:http";
import test from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { MemoryRepository } from "../src/memory.js";
import {
  buildUpstreamUrl,
  createStatefulProxyServer,
  findSafeOpenAICutIndex,
  parseProxyRoute,
} from "../src/proxy.js";

async function startServer(server: http.Server): Promise<number> {
  await new Promise<void>((resolve) => {
    server.listen(0, "127.0.0.1", () => resolve());
  });
  const addr = server.address();
  if (!addr || typeof addr === "string") {
    throw new Error("Unexpected server address");
  }
  return addr.port;
}

async function closeServer(server: http.Server): Promise<void> {
  await new Promise<void>((resolve, reject) => {
    server.close((err) => (err ? reject(err) : resolve()));
  });
}

test("route parser and 9router upstream URL builder avoid double /v1", () => {
  assert.equal(
    buildUpstreamUrl("http://127.0.0.1:20128/v1", "/v1/chat/completions"),
    "http://127.0.0.1:20128/v1/chat/completions",
  );
  assert.equal(
    buildUpstreamUrl("http://127.0.0.1:20128", "/v1/chat/completions"),
    "http://127.0.0.1:20128/v1/chat/completions",
  );
  assert.equal(
    buildUpstreamUrl("http://127.0.0.1:20128/v1/", "/models", "?limit=10"),
    "http://127.0.0.1:20128/v1/models?limit=10",
  );

  const r1 = parseProxyRoute(
    "/ns/seismic/s/sess-42/v1/chat/completions",
    {},
    "default",
  );
  assert.equal(r1.namespace, "seismic");
  assert.equal(r1.sessionId, "sess-42");
  assert.equal(r1.upstreamPath, "/v1/chat/completions");

  const r2 = parseProxyRoute(
    "/ns/ignored/v1/messages",
    {
      "x-stateful-namespace": "override-ns",
      "x-stateful-session": "override-sess",
    },
    "default",
  );
  assert.equal(r2.namespace, "override-ns");
  assert.equal(r2.sessionId, "override-sess");
  assert.equal(r2.upstreamPath, "/v1/messages");
});

test("OpenAI proxy compacts long history, preserves tool_calls pairs, and streams SSE via 9router", async () => {
  const capturedBodies: Array<{ path: string; body: any; auth?: string }> = [];

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const text = Buffer.concat(chunks).toString("utf8");
    const parsedBody = text ? JSON.parse(text) : null;
    capturedBodies.push({
      path: req.url || "/",
      body: parsedBody,
      auth: req.headers["authorization"],
    });

    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "9router/auto" }] }));
      return;
    }

    if (parsedBody?.stream) {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write(
        `data: ${JSON.stringify({ id: "c1", choices: [{ delta: { content: "Hello " } }] })}\n\n`,
      );
      res.write(
        `data: ${JSON.stringify({ id: "c1", choices: [{ delta: { content: "world" } }] })}\n\n`,
      );
      res.write("data: [DONE]\n\n");
      res.end();
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-1",
        choices: [{ message: { role: "assistant", content: "Done." } }],
      }),
    );
  });

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  repo.remember({
    namespace: "seismic",
    key: "port-rule",
    type: "decision",
    content: "Station telemetry uses MiniSEED port 18000",
    tags: ["telemetry"],
  });

  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    upstreamApiKey: "9r-secret-key",
    recentMessages: 4,
    recentTokenBudget: 250,
    passThroughTokenBudget: 220,
    contextTokenBudget: 900,
    maxSummaryChars: 1200,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    // 1. Models passthrough
    const modelsRes = await fetch(`http://127.0.0.1:${proxyPort}/ns/seismic/v1/models`);
    assert.equal(modelsRes.status, 200);
    const modelsJson = (await modelsRes.json()) as any;
    assert.equal(modelsJson.data[0].id, "9router/auto");
    assert.equal(capturedBodies[0].path, "/v1/models");
    assert.equal(capturedBodies[0].auth, "Bearer 9r-secret-key");

    // 2. Short chat passes through unmodified
    const shortRes = await fetch(
      `http://127.0.0.1:${proxyPort}/ns/seismic/v1/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "9router/claude",
          messages: [
            { role: "system", content: "You are a coding assistant." },
            { role: "user", content: "Hi" },
          ],
        }),
      },
    );
    assert.equal(shortRes.headers.get("x-stateful-mode"), "passthrough-short");

    // 3. Long conversation with tool_calls + tool results
    const padding = "detailed seismic waveform buffer log ".repeat(25);
    const longMessages = [
      { role: "system", content: "Base system prompt." },
      { role: "user", content: `Check MiniSEED telemetry port 18000. ${padding}` },
      { role: "assistant", content: `Checked port 18000, found buffer lag. ${padding}` },
      { role: "user", content: `Also verify RSAM trigger threshold. ${padding}` },
      { role: "assistant", content: `RSAM threshold is set to 2.5 sigma. ${padding}` },
      { role: "user", content: `Read src/telemetry.ts now.` },
      {
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id: "tc_1",
            type: "function",
            function: { name: "read_file", arguments: '{"path":"src/telemetry.ts"}' },
          },
        ],
      },
      { role: "tool", tool_call_id: "tc_1", content: "export const PORT = 18000;" },
      { role: "user", content: "Remind me what port telemetry uses and summarize next step." },
    ];

    const longRes = await fetch(
      `http://127.0.0.1:${proxyPort}/ns/seismic/v1/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "9router/claude",
          messages: longMessages,
        }),
      },
    );
    assert.equal(longRes.status, 200);
    assert.equal(longRes.headers.get("x-stateful-mode"), "compacted");
    const savedTokens = Number(longRes.headers.get("x-stateful-saved-tokens-est"));
    assert.ok(savedTokens > 0);

    const forwarded = capturedBodies[capturedBodies.length - 1].body;
    // System message #0 retains original prompt and gains [Stateful Context]
    assert.equal(forwarded.messages[0].role, "system");
    assert.match(forwarded.messages[0].content, /Base system prompt\./);
    assert.match(forwarded.messages[0].content, /\[Stateful Context \| namespace=seismic\]/);
    assert.match(forwarded.messages[0].content, /18000/);

    // Verify tool_call + tool result are never orphaned in forwarded messages
    const nonSys = forwarded.messages.slice(1);
    assert.ok(nonSys.length < longMessages.length - 1);
    assert.notEqual(nonSys[0].role, "tool");
    const toolIdx = nonSys.findIndex((m: any) => m.role === "tool");
    assert.ok(toolIdx > 0);
    assert.ok(Array.isArray(nonSys[toolIdx - 1].tool_calls));

    // 4. Streaming SSE passthrough
    const streamRes = await fetch(
      `http://127.0.0.1:${proxyPort}/ns/seismic/v1/chat/completions`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "9router/claude",
          stream: true,
          messages: [
            { role: "user", content: "Stream test" },
          ],
        }),
      },
    );
    const sseText = await streamRes.text();
    assert.match(sseText, /Hello /);
    assert.match(sseText, /\[DONE\]/);

    // 5. Stats & health endpoints
    const statsRes = await fetch(
      `http://127.0.0.1:${proxyPort}/stateful/stats?namespace=seismic`,
    );
    const statsJson = (await statsRes.json()) as any;
    assert.ok(statsJson.sessions.length >= 1);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("Anthropic /v1/messages proxy compacts safely without splitting tool_use and tool_result", async () => {
  let capturedBody: any = null;

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [{ type: "text", text: "OK" }],
      }),
    );
  });

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 3,
    recentTokenBudget: 120,
    passThroughTokenBudget: 150,
    contextTokenBudget: 600,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const pad = "earthquake waveform analytics pipeline ".repeat(15);
    const messages = [
      { role: "user", content: `Start investigating pipeline latency. ${pad}` },
      { role: "assistant", content: [{ type: "text", text: `Latency is 420ms. ${pad}` }] },
      { role: "user", content: `Check FFT module. ${pad}` },
      {
        role: "assistant",
        content: [
          { type: "tool_use", id: "tu_1", name: "read_file", input: { path: "fft.ts" } },
        ],
      },
      {
        role: "user",
        content: [
          { type: "tool_result", tool_use_id: "tu_1", content: "export function runFft() {}" },
        ],
      },
      { role: "user", content: "What did we measure for latency?" },
    ];

    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/fft/v1/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-api-key": "test-key",
        "anthropic-version": "2023-06-01",
      },
      body: JSON.stringify({
        model: "claude-sonnet-4",
        system: "Anthropic system prompt.",
        messages,
      }),
    });

    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-stateful-mode"), "compacted");
    assert.match(capturedBody.system, /Anthropic system prompt\./);
    assert.match(capturedBody.system, /\[Stateful Context \| namespace=fft\]/);
    // First message must remain role === "user" and not a raw tool_result orphan
    assert.equal(capturedBody.messages[0].role, "user");
    const firstBlocks = Array.isArray(capturedBody.messages[0].content)
      ? capturedBody.messages[0].content
      : [];
    assert.equal(
      firstBlocks.some((b: any) => b.type === "tool_result"),
      false,
    );
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("Universal global /v1 route works without /ns/<project> and isolates distinct chat sessions", async () => {
  const capturedPaths: string[] = [];

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedPaths.push(req.url || "/");

    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(JSON.stringify({ data: [{ id: "cmc/claude-sonnet-5-5" }] }));
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-global",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    upstreamApiKey: "global-fallback-key",
    recentMessages: 2,
    recentTokenBudget: 120,
    passThroughTokenBudget: 120,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const modelsRes = await fetch(`http://127.0.0.1:${proxyPort}/v1/models`);
    assert.equal(modelsRes.status, 200);
    assert.equal(capturedPaths[0], "/v1/models");

    const chatARes = await fetch(`http://127.0.0.1:${proxyPort}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "cmc/claude-sonnet-5-5",
        messages: [
          { role: "system", content: "Global prompt." },
          { role: "user", content: "Project Alpha: build waveform viewer" },
        ],
      }),
    });
    assert.equal(chatARes.status, 200);
    assert.equal(chatARes.headers.get("x-stateful-namespace"), "default");
    const sessA = chatARes.headers.get("x-stateful-session");
    assert.ok(sessA && sessA.startsWith("auto-"));

    const chatBRes = await fetch(`http://127.0.0.1:${proxyPort}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "cmc/claude-sonnet-5-5",
        messages: [
          { role: "system", content: "Global prompt." },
          { role: "user", content: "Project Beta: refactor billing API" },
        ],
      }),
    });
    assert.equal(chatBRes.status, 200);
    assert.equal(chatBRes.headers.get("x-stateful-namespace"), "default");
    const sessB = chatBRes.headers.get("x-stateful-session");
    assert.ok(sessB && sessB.startsWith("auto-"));
    assert.notEqual(sessA, sessB);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("VS Code Copilot tool-call loop preserves active <userRequest> and ignores boilerplate Goal", async () => {
  const capturedBodies: any[] = [];

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-vscode",
        choices: [{ message: { role: "assistant", content: "Fixed." } }],
      }),
    );
  });

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  repo.remember({
    namespace: "vscode-test",
    key: "calibration-rule",
    type: "decision",
    content: "Sensor calibration offset is stored in calibration_offset_mv",
    tags: ["calibration"],
  });

  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 4,
    recentTokenBudget: 250,
    passThroughTokenBudget: 200,
    contextTokenBudget: 900,
    maxSummaryChars: 1200,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const toolBlob = "large diagnostic output line ".repeat(25);
    const messages = [
      {
        role: "user",
        content: [
          {
            type: "text",
            text: 'You are an expert AI programming assistant, working with a user in the VS Code editor. When asked for your name, you must respond with "GitHub Copilot".',
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "<environment_info>\nOS: Windows\n</environment_info>\n<workspace_info>\nWorkspace: test\n</workspace_info>",
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "<userRequest>\nCheck calibration_offset_mv bug in sensor parser\n</userRequest>\n",
          },
        ],
      },
      {
        role: "user",
        content: [
          {
            type: "text",
            text: "<context>\nThe current date is 2026-11-28.\n</context>\n<reminderInstructions>\nKeep going until resolved.\n</reminderInstructions>",
          },
        ],
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "tc_a", type: "function", function: { name: "ctx_execute", arguments: '{"step":1}' } },
        ],
      },
      { role: "tool", tool_call_id: "tc_a", content: `Step 1: ${toolBlob}` },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "tc_b", type: "function", function: { name: "ctx_execute", arguments: '{"step":2}' } },
        ],
      },
      { role: "tool", tool_call_id: "tc_b", content: `Step 2: ${toolBlob}` },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "tc_c", type: "function", function: { name: "ctx_execute", arguments: '{"step":3}' } },
        ],
      },
      { role: "tool", tool_call_id: "tc_c", content: `Step 3: ${toolBlob}` },
    ];

    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/vscode-test/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-stateful-mode"), "compacted");
    assert.equal(res.headers.get("x-stateful-bootstrap-pinned"), "2");

    const forwarded = capturedBodies[0];
    assert.equal(forwarded.messages[0].role, "system");
    assert.doesNotMatch(
      forwarded.messages[0].content,
      /You are an expert AI programming assistant/,
    );
    assert.match(forwarded.messages[0].content, /\[Active User Request\]/);
    assert.match(
      forwarded.messages[0].content,
      /Check calibration_offset_mv bug in sensor parser/,
    );
    // FTS5 recall must have used <userRequest> (calibration_offset_mv), not <reminderInstructions>
    assert.match(forwarded.messages[0].content, /Sensor calibration offset is stored in calibration_offset_mv/);
    // Summary Goal must reflect the real <userRequest>, not VS Code boilerplate
    assert.match(
      forwarded.messages[0].content,
      /Goal: Check calibration_offset_mv bug in sensor parser/,
    );
    assert.doesNotMatch(
      forwarded.messages[0].content,
      /Goal: You are an expert AI programming assistant/,
    );

    // Bootstrap prompts stay in role: "user", followed by pinned active user request before assistant(tool_calls)
    assert.equal(forwarded.messages[1].role, "user");
    assert.match(forwarded.messages[1].content[0].text, /You are an expert AI programming assistant/);
    assert.equal(forwarded.messages[2].role, "user");
    assert.match(forwarded.messages[2].content[0].text, /<workspace_info>/);
    assert.equal(forwarded.messages[3].role, "user");
    assert.match(
      forwarded.messages[3].content,
      /Check calibration_offset_mv bug in sensor parser/,
    );
    assert.equal(forwarded.messages[4].role, "assistant");
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("expands ambiguous short prompt from context, tracks Files:, and keeps cache-friendly system order", async () => {
  const capturedBodies: any[] = [];

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-ambiguous",
        choices: [{ message: { role: "assistant", content: "Continued." } }],
      }),
    );
  });

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  repo.remember({
    namespace: "ambig-ns",
    key: "seedlink-fix",
    type: "decision",
    content: "SeedLink reconnect backoff in src/seedlink_client.ts uses 5000ms cap",
    tags: ["seedlink"],
  });

  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 3,
    recentTokenBudget: 200,
    passThroughTokenBudget: 150,
    contextTokenBudget: 900,
    maxSummaryChars: 1400,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const pad = "telemetry packet frame ".repeat(20);
    const messages = [
      {
        role: "user",
        content: `Debug SeedLink reconnect backoff in src/seedlink_client.ts. ${pad}`,
      },
      {
        role: "assistant",
        content: `Inspected src/seedlink_client.ts and saw reconnect loop. ${pad}`,
      },
      {
        role: "user",
        content: "lanjutkan yang tadi",
      },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "tc_1", type: "function", function: { name: "read_file", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "tc_1", content: `Reading file... ${pad}` },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "tc_2", type: "function", function: { name: "read_file", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "tc_2", content: `Done reading. ${pad}` },
    ];

    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/ambig-ns/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-stateful-mode"), "compacted");

    const sysContent = capturedBodies[0].messages[0].content as string;
    // Contextual expansion from preceding turns must recall the SeedLink memory
    assert.match(sysContent, /SeedLink reconnect backoff in src\/seedlink_client\.ts uses 5000ms cap/);
    // Structured summary includes Files:
    assert.match(sysContent, /Files:.*src\/seedlink_client\.ts/);
    // Cache-friendly ordering: stable [Rolling Session Summary] precedes dynamic [Active User Request]
    const summaryIdx = sysContent.indexOf("[Rolling Session Summary]");
    const activeReqIdx = sysContent.indexOf("[Active User Request]");
    assert.ok(summaryIdx !== -1 && activeReqIdx !== -1 && summaryIdx < activeReqIdx);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("Dynamic tools 5-layer pruning preserves core, used, forced, sticky, and auto-unlocks groups", async () => {
  const capturedBodies: any[] = [];

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-tools",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const makeOpenAITool = (name: string, description: string, props: Record<string, any> = {}) => ({
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties: props },
    },
  });

  const allTools = [
    makeOpenAITool("read_file", "Read source file from workspace", { path: { type: "string" } }),
    makeOpenAITool("edit_file", "Edit source file in workspace", { path: { type: "string" } }),
    makeOpenAITool("run_command", "Execute shell command", { command: { type: "string" } }),
    makeOpenAITool("mcp_chrome-devtools_navigate_page", "Navigate browser page URL", { url: { type: "string" } }),
    makeOpenAITool("mcp_chrome-devtools_take_screenshot", "Capture browser screenshot", { fullPage: { type: "boolean" } }),
    makeOpenAITool("mcp_chrome-devtools_list_console_messages", "List browser console logs", { level: { type: "string" } }),
    makeOpenAITool("mcp_freecad_create_object", "Create 3D CAD mesh geometry object", { doc_name: { type: "string" } }),
    makeOpenAITool("mcp_freecad_run_fem_analysis", "Run FEM structural simulation", { solver_mesh: { type: "string" } }),
    makeOpenAITool("mcp_freecad_get_view", "Render 3D CAD viewport image", { camera: { type: "string" } }),
    makeOpenAITool("mcp_codebase-memory_search_graph", "Search codebase knowledge graph", { name_pattern: { type: "string" } }),
    makeOpenAITool("mcp_codebase-memory_trace_path", "Trace caller and callee chain", { function_name: { type: "string" } }),
    makeOpenAITool("mcp_context7_query-docs", "Query external library documentation", { libraryId: { type: "string" } }),
  ];

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    dynamicTools: true,
    maxTools: 7,
    minToolsToFilter: 6,
    minToolsTokenThreshold: 100,
    recentMessages: 6,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    // Turn 1: Indonesian browser prompt + used tool_calls + forced tool_choice
    const res1 = await fetch(`http://127.0.0.1:${proxyPort}/ns/dyn/s/sess-dyn/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools: allTools,
        tool_choice: { type: "function", function: { name: "mcp_context7_query-docs" } },
        messages: [
          { role: "system", content: "Base system." },
          { role: "user", content: "cek halaman browser localhost sekarang" },
          {
            role: "assistant",
            content: null,
            tool_calls: [
              { id: "tc1", type: "function", function: { name: "mcp_codebase-memory_trace_path", arguments: "{}" } },
            ],
          },
          { role: "tool", tool_call_id: "tc1", content: "trace ok" },
        ],
      }),
    });
    assert.equal(res1.status, 200);
    assert.equal(res1.headers.get("x-stateful-tools-original"), "12");
    const sentCount1 = Number(res1.headers.get("x-stateful-tools-sent"));
    assert.ok(sentCount1 < 12 && sentCount1 >= 6);
    assert.ok(Number(res1.headers.get("x-stateful-tools-saved-tokens-est")) > 0);

    const names1 = (capturedBodies[0].tools as any[]).map((t) => t.function.name);
    // Core tools always kept
    assert.ok(names1.includes("read_file"));
    assert.ok(names1.includes("edit_file"));
    assert.ok(names1.includes("run_command"));
    // Used & forced tools always kept
    assert.ok(names1.includes("mcp_codebase-memory_trace_path"));
    assert.ok(names1.includes("mcp_context7_query-docs"));
    // Indonesian intent "cek halaman browser" activates chrome-devtools
    assert.ok(names1.some((n) => n.startsWith("mcp_chrome-devtools_")));
    // Unrelated freecad pruned and listed in hidden catalog notice
    assert.equal(names1.some((n) => n.startsWith("mcp_freecad_")), false);
    assert.match(capturedBodies[0].messages[0].content, /\[Hidden Tool Groups Available.*freecad\(3\)/);

    // Turn 2: Mentioning "freecad" auto-unlocks freecad while keeping previous sticky tools in original order
    const res2 = await fetch(`http://127.0.0.1:${proxyPort}/ns/dyn/s/sess-dyn/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools: allTools,
        messages: [
          { role: "system", content: "Base system." },
          { role: "user", content: "cek halaman browser localhost sekarang" },
          { role: "assistant", content: "Checked." },
          { role: "user", content: "sekarang buka freecad untuk solver_mesh" },
        ],
      }),
    });
    assert.equal(res2.status, 200);
    const names2 = (capturedBodies[1].tools as any[]).map((t) => t.function.name);
    assert.ok(names2.includes("mcp_freecad_run_fem_analysis"));
    assert.ok(names2.includes("mcp_codebase-memory_trace_path"));
    assert.ok(names2.some((n) => n.startsWith("mcp_chrome-devtools_")));
    // Verify original relative ordering is preserved
    const origOrder = allTools.map((t) => t.function.name).filter((n) => names2.includes(n));
    assert.deepEqual(names2, origOrder);

    // Turn 3: Bypass header sends all 12 tools untouched
    const res3 = await fetch(`http://127.0.0.1:${proxyPort}/ns/dyn/s/sess-dyn/v1/chat/completions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-stateful-bypass-tools": "1",
      },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools: allTools,
        messages: [{ role: "user", content: "hi" }],
      }),
    });
    assert.equal(res3.status, 200);
    assert.equal(capturedBodies[2].tools.length, 12);

    // Anthropic /v1/messages pruning preserves tool_use and input_schema.properties
    const anthRes = await fetch(`http://127.0.0.1:${proxyPort}/ns/dyn/s/sess-anth/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": "k" },
      body: JSON.stringify({
        model: "claude-sonnet-4",
        system: "Anthropic base.",
        tools: allTools.map((t) => ({
          name: t.function.name,
          description: t.function.description,
          input_schema: t.function.parameters,
        })),
        messages: [
          { role: "user", content: "cek solver_mesh" },
          {
            role: "assistant",
            content: [{ type: "tool_use", id: "tu1", name: "mcp_context7_query-docs", input: {} }],
          },
          {
            role: "user",
            content: [{ type: "tool_result", tool_use_id: "tu1", content: "ok" }],
          },
        ],
      }),
    });
    assert.equal(anthRes.status, 200);
    const anthBody = capturedBodies[3];
    const anthNames = (anthBody.tools as any[]).map((t) => t.name);
    assert.ok(anthNames.includes("mcp_context7_query-docs"));
    assert.ok(anthNames.includes("mcp_freecad_run_fem_analysis"));
    assert.ok(anthNames.length < 12);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("Dashboard UI (/ui, /) and overview/turns/models/config endpoints work offline", async () => {
  const mock9Router = http.createServer((req, res) => {
    if (req.url === "/v1/models") {
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          data: [{ id: "commandcode/cheap-mini" }, { id: "9router/auto" }],
        }),
      );
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end("{}");
  });
  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");

  repo.remember({
    namespace: "ui-ns",
    key: "k-ui",
    type: "decision",
    content: "Dashboard serves local HTML without CDN",
    tags: ["ui"],
  });
  repo.upsertTask({
    namespace: "ui-ns",
    key: "t-ui",
    title: "Verify telemetry dashboard",
    status: "in_progress",
    priority: 1,
  });
  repo.saveCheckpoint({
    namespace: "ui-ns",
    summary: "UI endpoints wired",
    nextSteps: ["Open /ui"],
    activeFiles: ["src/ui.ts"],
  });
  repo.syncSessionTurns({
    namespace: "ui-ns",
    sessionId: "sess-ui",
    messages: [
      { role: "user", contentText: "Check telemetry packet parser", msgHash: "u0", tokenEst: 10 },
      { role: "assistant", contentText: "Telemetry parser OK", msgHash: "a0", tokenEst: 10 },
    ],
  });
  repo.recordProxyUsage({
    namespace: "ui-ns",
    sessionId: "sess-ui",
    originalTokens: 1000,
    sentTokens: 250,
  });
  repo.recordProxyUsage({
    namespace: "alpha-empty-ns",
    sessionId: "sess-empty",
    originalTokens: 50,
    sentTokens: 50,
  });

  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const uiRes = await fetch(`http://127.0.0.1:${proxyPort}/ui`);
    assert.equal(uiRes.status, 200);
    assert.match(uiRes.headers.get("content-type") || "", /text\/html/);
    const html = await uiRes.text();
    assert.match(html, /Stateful Context Proxy/);
    const scriptMatch = html.match(/<script>([\s\S]*?)<\/script>/);
    assert.ok(scriptMatch);
    assert.doesNotThrow(() => new Function(scriptMatch[1]));

    const rootRes = await fetch(`http://127.0.0.1:${proxyPort}/`);
    assert.equal(rootRes.status, 200);
    assert.match(rootRes.headers.get("content-type") || "", /text\/html/);

    const overviewRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/overview?namespace=ui-ns`);
    assert.equal(overviewRes.status, 200);
    const overview = (await overviewRes.json()) as any;
    assert.equal(overview.ok, true);
    assert.equal(overview.sessions.length, 1);
    assert.equal(overview.sessions[0].savedTokensTotal, 750);
    assert.equal(overview.memories.length, 1);
    assert.equal(overview.tasks.length, 1);
    assert.equal(overview.checkpoints.length, 1);

    const allOverviewRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/overview`);
    assert.equal(allOverviewRes.status, 200);
    const allOverview = (await allOverviewRes.json()) as any;
    assert.equal(allOverview.activeNamespace, "all");
    assert.equal(allOverview.memories.length, 1);
    assert.equal(allOverview.memories[0].namespace, "ui-ns");
    assert.equal(allOverview.tasks.length, 1);
    assert.equal(allOverview.checkpoints.length, 1);

    const allTurnsRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/turns?q=telemetry`);
    assert.equal(allTurnsRes.status, 200);
    const allTurnsJson = (await allTurnsRes.json()) as any;
    assert.equal(allTurnsJson.namespace, "all");
    assert.ok(allTurnsJson.count >= 1);

    const turnsRes = await fetch(
      `http://127.0.0.1:${proxyPort}/stateful/turns?namespace=ui-ns&q=telemetry`,
    );
    assert.equal(turnsRes.status, 200);
    const turnsJson = (await turnsRes.json()) as any;
    assert.ok(turnsJson.count >= 1);

    const modelsRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/models`);
    assert.equal(modelsRes.status, 200);
    const modelsJson = (await modelsRes.json()) as any;
    assert.equal(modelsJson.ok, true);
    assert.ok(modelsJson.models.includes("commandcode/cheap-mini"));

    const saveRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        summaryModel: "commandcode/cheap-mini",
        maxTools: 40,
        dynamicTools: true,
      }),
    });
    assert.equal(saveRes.status, 200);
    const saveJson = (await saveRes.json()) as any;
    assert.equal(saveJson.ok, true);
    assert.equal(saveJson.config.summaryModel, "commandcode/cheap-mini");
    assert.equal(saveJson.config.maxTools, 40);

    const healthAfter = (await (await fetch(`http://127.0.0.1:${proxyPort}/health`)).json()) as any;
    assert.equal(healthAfter.config.summaryModel, "commandcode/cheap-mini");
    assert.equal(repo.getProxySettings().summaryModel, "commandcode/cheap-mini");

    const overviewAfter = (await (
      await fetch(`http://127.0.0.1:${proxyPort}/stateful/overview?namespace=ui-ns`)
    ).json()) as any;
    assert.ok(overviewAfter.dbInfo && overviewAfter.dbInfo.dbSizeBytes > 0);

    const maintRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/maintenance`, {
      method: "POST",
    });
    assert.equal(maintRes.status, 200);
    const maintJson = (await maintRes.json()) as any;
    assert.equal(maintJson.ok, true);
    assert.equal(maintJson.result.vacuumed, true);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("Background summary refinement records LLM source on success and error message on failure", async () => {
  let summaryMode: "ok" | "fail" | "slow-race" = "ok";
  let summaryCalls = 0;

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (body?.model === "commandcode/cheap-mini") {
      summaryCalls += 1;
      assert.ok(Number(body.max_tokens) >= 1000);
      if (summaryMode === "fail") {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("upstream summary overload");
        return;
      }
      if (summaryMode === "slow-race") {
        await new Promise((r) => setTimeout(r, 120));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            id: "sum-race",
            choices: [
              {
                message: {
                  role: "assistant",
                  content: [
                    {
                      type: "text",
                      text: "Goal: Fix MiniSEED parser.\nSummary: Slow LLM summary preserved.",
                    },
                  ],
                },
              },
            ],
          }),
        );
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "sum-1",
          choices: [
            {
              message: {
                role: "assistant",
                content: "Goal: Fix MiniSEED parser.\nFiles: src/parser.ts\nSummary: Refined by LLM.",
              },
            },
          ],
        }),
      );
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "main-1",
        choices: [{ message: { role: "assistant", content: "Done." } }],
      }),
    );
  });

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    summaryModel: "commandcode/cheap-mini",
    recentMessages: 2,
    recentTokenBudget: 120,
    passThroughTokenBudget: 120,
  });
  const proxyPort = await startServer(proxy.server);

  const waitForState = async (
    ns: string,
    sid: string,
    predicate: (s: any) => boolean,
  ): Promise<any> => {
    for (let i = 0; i < 40; i += 1) {
      const s = repo.getSessionState(ns, sid);
      if (s && predicate(s)) return s;
      await new Promise((r) => setTimeout(r, 25));
    }
    return repo.getSessionState(ns, sid);
  };

  try {
    const pad = "waveform buffer packet ".repeat(15);
    const messages1 = [
      { role: "user", content: `Inspect src/parser.ts bug. ${pad}` },
      { role: "assistant", content: `Found framing bug. ${pad}` },
      { role: "user", content: `Check header offset. ${pad}` },
      { role: "assistant", content: `Offset is 48 bytes. ${pad}` },
      { role: "user", content: "Summarize current status" },
    ];

    const res1 = await fetch(`http://127.0.0.1:${proxyPort}/ns/sum-ns/s/sess-sum/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages: messages1 }),
    });
    assert.equal(res1.status, 200);

    const refined = await waitForState(
      "sum-ns",
      "sess-sum",
      (s) => s.summarySource === "llm:commandcode/cheap-mini",
    );
    assert.equal(refined.summarySource, "llm:commandcode/cheap-mini");
    assert.ok(refined.summaryRefinedAt !== null);
    assert.equal(refined.summaryError, null);
    assert.match(refined.summary, /Refined by LLM/);

    // Trigger another eviction where summary model returns HTTP 500
    summaryMode = "fail";
    const messages2 = [
      ...messages1,
      { role: "assistant", content: `Next step ready. ${pad}` },
      { role: "user", content: `Run tests now. ${pad}` },
      { role: "assistant", content: `Tests running. ${pad}` },
      { role: "user", content: "What failed?" },
    ];
    const res2 = await fetch(`http://127.0.0.1:${proxyPort}/ns/sum-ns/s/sess-sum/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages: messages2 }),
    });
    assert.equal(res2.status, 200);

    const errored = await waitForState(
      "sum-ns",
      "sess-sum",
      (s) => typeof s.summaryError === "string" && s.summaryError.includes("HTTP 500"),
    );
    assert.match(errored.summaryError || "", /HTTP 500/);
    assert.ok(errored.summary.length > 0);

    // Fast-turn race condition: summary model takes 120ms while another turn advances lastCompactedSeq
    summaryMode = "slow-race";
    summaryCalls = 0;
    const messages3a = [
      ...messages2,
      { role: "assistant", content: `Checking crc32. ${pad}` },
      { role: "user", content: "Next check?" },
    ];
    const messages3b = [
      ...messages3a,
      { role: "assistant", content: `CRC32 mismatch on frame 4. ${pad}` },
      { role: "user", content: "Verify fix" },
    ];

    const res3a = await fetch(`http://127.0.0.1:${proxyPort}/ns/sum-ns/s/sess-race/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages: messages3a }),
    });
    assert.equal(res3a.status, 200);

    // Immediately send follow-up before 120ms summary completes
    const res3b = await fetch(`http://127.0.0.1:${proxyPort}/ns/sum-ns/s/sess-race/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages: messages3b }),
    });
    assert.equal(res3b.status, 200);
    const seqAfterB = repo.getSessionState("sum-ns", "sess-race")!.lastCompactedSeq;

    const raceResolved = await waitForState(
      "sum-ns",
      "sess-race",
      (s) => s.summarySource === "llm:commandcode/cheap-mini",
    );
    assert.equal(summaryCalls, 1);
    assert.equal(raceResolved.summarySource, "llm:commandcode/cheap-mini");
    assert.match(raceResolved.summary, /Slow LLM summary preserved/);
    assert.equal(raceResolved.lastCompactedSeq, seqAfterB);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("Background summary refinement skips VS Code scaffolding and unwraps <userRequest>", async () => {
  const summaryPrompts: string[] = [];

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (body?.model === "commandcode/cheap-mini") {
      summaryPrompts.push(String(body.messages?.[1]?.content || ""));
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "sum-scaff",
          choices: [
            {
              message: {
                role: "assistant",
                content: "Goal: Fix SPI DMA buffer in src/dma.c.",
              },
            },
          ],
        }),
      );
      return;
    }

    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "main-scaff",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    summaryModel: "commandcode/cheap-mini",
    recentMessages: 2,
    recentTokenBudget: 120,
    passThroughTokenBudget: 120,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const personaBoilerplate =
      "You are an expert AI programming assistant, working with a user in the VS Code editor. " +
      "Follow the user's requirements carefully & to the letter. " +
      "Keep answers concise. ".repeat(30);
    const envBoilerplate =
      "<environment_info>OS: Windows</environment_info>\n<workspace_info>- d:\\Project</workspace_info>";
    const reminderWrap =
      "<context>Date: 2026-11-29</context>\n<reminderInstructions>" +
      "Prefer replace_string_in_file over insert_edit_into_file. ".repeat(20) +
      "</reminderInstructions>\n<userRequest>\nFix SPI DMA buffer in src/dma.c\n</userRequest>";

    // Case 1: Only scaffolding turns evicted -> summary model should NOT be called
    const res1 = await fetch(`http://127.0.0.1:${proxyPort}/ns/scaff-ns/s/sess-only-scaff/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [
          { role: "user", content: personaBoilerplate },
          { role: "user", content: envBoilerplate },
          { role: "user", content: "<userRequest>\nHello\n</userRequest>" },
          { role: "assistant", content: "Hi, how can I help?" },
        ],
      }),
    });
    assert.equal(res1.status, 200);
    await new Promise((r) => setTimeout(r, 120));
    assert.equal(summaryPrompts.length, 0);

    // Case 2: Scaffolding + wrapped <userRequest> evicted -> summary prompt omits persona/reminder and keeps <userRequest>
    const res2 = await fetch(`http://127.0.0.1:${proxyPort}/ns/scaff-ns/s/sess-wrapped/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [
          { role: "user", content: personaBoilerplate },
          { role: "user", content: reminderWrap },
          { role: "assistant", content: "Inspecting src/dma.c ring buffer alignment." },
          { role: "user", content: "Any update?" },
        ],
      }),
    });
    assert.equal(res2.status, 200);

    for (let i = 0; i < 40; i += 1) {
      const st = repo.getSessionState("scaff-ns", "sess-wrapped");
      if (summaryPrompts.length > 0 && st?.summarySource === "llm:commandcode/cheap-mini") break;
      await new Promise((r) => setTimeout(r, 25));
    }
    assert.equal(summaryPrompts.length, 1);
    assert.doesNotMatch(summaryPrompts[0], /expert AI programming assistant/);
    assert.doesNotMatch(summaryPrompts[0], /Prefer replace_string_in_file/);
    assert.match(summaryPrompts[0], /Fix SPI DMA buffer in src\/dma\.c/);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("Head-tail preserves end question inside long pasted <userRequest> and Loop Guard triggers on repeated tool calls", async () => {
  const capturedBodies: any[] = [];

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-loop",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 8,
    recentTokenBudget: 900,
    passThroughTokenBudget: 300,
    contextTokenBudget: 1200,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const pastedLogs = "[17:01:13] POST ag/gemini-4-hydrogen-high IN 18811 OUT 429\n".repeat(45);
    const tailQuestion = "padahal isinya cuma chat biasa, apa penyebabnya?";
    const toolOut = "read chunk output ".repeat(30);

    const messages = [
      {
        role: "user",
        content: `<userRequest>\n${pastedLogs}\n${tailQuestion}\n</userRequest>`,
      },
      { role: "assistant", content: null, tool_calls: [{ id: "t1", type: "function", function: { name: "ctx_execute", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "t1", content: toolOut },
      { role: "assistant", content: null, tool_calls: [{ id: "t2", type: "function", function: { name: "ctx_execute", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "t2", content: toolOut },
      { role: "assistant", content: null, tool_calls: [{ id: "t3", type: "function", function: { name: "ctx_execute", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "t3", content: toolOut },
      { role: "assistant", content: null, tool_calls: [{ id: "t4", type: "function", function: { name: "ctx_execute", arguments: "{}" } }] },
      { role: "tool", tool_call_id: "t4", content: toolOut },
    ];

    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/loop-ns/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-stateful-mode"), "compacted");

    const sysMsg = capturedBodies[0].messages[0].content as string;
    const pinnedMsg = capturedBodies[0].messages[1].content as string;
    assert.match(sysMsg, /padahal isinya cuma chat biasa, apa penyebabnya\?/);
    assert.match(pinnedMsg, /padahal isinya cuma chat biasa, apa penyebabnya\?/);
    assert.match(sysMsg, /\[Loop Guard\].*ctx_execute.*4 times/);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("Old tool output capping preserves middle stack trace and Loop Guard ignores 6 distinct commands", async () => {
  const capturedBodies: any[] = [];

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-stack",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 12,
    recentTokenBudget: 1300,
    passThroughTokenBudget: 200,
    maxOldToolChars: 1200,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const headNoise = Array.from({ length: 25 }, (_, i) => `11-29 10:00:0${i % 9}.100  1234  1234 I ActivityManager: boot step ${i}`).join("\n");
    const crashBlock = [
      "11-29 10:01:00.000  9999  9999 E AndroidRuntime: FATAL EXCEPTION: main",
      "11-29 10:01:00.001  9999  9999 E AndroidRuntime: Process: com.example.aiagent, PID: 9999",
      "11-29 10:01:00.002  9999  9999 E AndroidRuntime: java.lang.IllegalStateException: Missing API key",
      "11-29 10:01:00.003  9999  9999 E AndroidRuntime: \tat com.example.aiagent.agent.AgentEngine.runTurn(AgentEngine.kt:84)",
      "11-29 10:01:00.004  9999  9999 E AndroidRuntime: Shutting down VM",
    ].join("\n");
    const tailNoise = Array.from({ length: 25 }, (_, i) => `11-29 10:02:0${i % 9}.200  1234  1234 D WifiStateMachine: idle tick ${i}`).join("\n");
    const bigLogcat = `${headNoise}\n${crashBlock}\n${tailNoise}`;
    const filler = "earlier android session history ".repeat(40);

    const messages = [
      { role: "user", content: `Setup android project ${filler}` },
      { role: "assistant", content: `Ready. ${filler}` },
      { role: "user", content: `Build initial APK ${filler}` },
      { role: "assistant", content: `Built v0.4.2. ${filler}` },
      { role: "user", content: "Debug crash AndroidRuntime di device" },
      { role: "assistant", content: null, tool_calls: [{ id: "c1", type: "function", function: { name: "ctx_execute", arguments: "{\"code\":\"adb logcat -d\"}" } }] },
      { role: "tool", tool_call_id: "c1", content: bigLogcat },
      { role: "assistant", content: null, tool_calls: [{ id: "c2", type: "function", function: { name: "ctx_execute", arguments: "{\"code\":\"adb shell dumpsys package\"}" } }] },
      { role: "tool", tool_call_id: "c2", content: "versionCode=14 versionName=0.4.2" },
      { role: "assistant", content: null, tool_calls: [{ id: "c3", type: "function", function: { name: "ctx_execute", arguments: "{\"code\":\"adb shell input tap 984 2016\"}" } }] },
      { role: "tool", tool_call_id: "c3", content: "tap ok" },
      { role: "assistant", content: null, tool_calls: [{ id: "c4", type: "function", function: { name: "ctx_execute", arguments: "{\"code\":\"adb shell uiautomator dump\"}" } }] },
      { role: "tool", tool_call_id: "c4", content: "dump ok" },
      { role: "assistant", content: null, tool_calls: [{ id: "c5", type: "function", function: { name: "ctx_execute", arguments: "{\"code\":\"git status\"}" } }] },
      { role: "tool", tool_call_id: "c5", content: "clean" },
      { role: "assistant", content: null, tool_calls: [{ id: "c6", type: "function", function: { name: "ctx_execute", arguments: "{\"code\":\"./gradlew assembleDebug\"}" } }] },
      { role: "tool", tool_call_id: "c6", content: "BUILD SUCCESSFUL" },
    ];

    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/stack-ns/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-stateful-mode"), "compacted");

    const sentMsgs = capturedBodies[0].messages as any[];
    const sysText = String(sentMsgs[0].content || "");
    assert.doesNotMatch(sysText, /\[Loop Guard\]/);

    const cappedToolMsg = sentMsgs.find((m) => m.tool_call_id === "c1");
    assert.ok(cappedToolMsg);
    assert.ok(cappedToolMsg.content.length <= 1200);
    assert.match(cappedToolMsg.content, /AndroidRuntime: FATAL EXCEPTION/);
    assert.match(cappedToolMsg.content, /Shutting down VM/);
    assert.match(cappedToolMsg.content, /AgentEngine\.runTurn/);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("Dynamic tools ignore assistant/summary chatter and decay idle tools after TTL", async () => {
  const capturedBodies: any[] = [];

  const mock9Router = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-ttl",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const makeTool = (name: string, description: string, props: Record<string, any> = {}) => ({
    type: "function",
    function: { name, description, parameters: { type: "object", properties: props } },
  });

  const tools = [
    makeTool("read_file", "Read workspace file", { path: { type: "string" } }),
    makeTool("edit_file", "Edit workspace file", { path: { type: "string" } }),
    makeTool("mcp_chrome-devtools_navigate_page", "Navigate browser page URL", { url: { type: "string" } }),
    makeTool("mcp_chrome-devtools_take_screenshot", "Capture browser screenshot", { fullPage: { type: "boolean" } }),
    makeTool("mcp_freecad_create_object", "Create 3D CAD mesh geometry object", { doc_name: { type: "string" } }),
    makeTool("mcp_freecad_run_fem_analysis", "Run FEM structural simulation", { solver_mesh: { type: "string" } }),
    makeTool("mcp_context7_query-docs", "Query external library documentation", { libraryId: { type: "string" } }),
    makeTool("mcp_codebase-memory_search_graph", "Search codebase knowledge graph", { name_pattern: { type: "string" } }),
  ];

  const upstreamPort = await startServer(mock9Router);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    dynamicTools: true,
    maxTools: 6,
    minToolsToFilter: 4,
    minToolsTokenThreshold: 100,
    toolTtlRequests: 2,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    // Req 1: Activate chrome-devtools via user prompt
    await fetch(`http://127.0.0.1:${proxyPort}/ns/ttl-ns/s/sess-ttl/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools,
        messages: [{ role: "user", content: "cek halaman browser localhost" }],
      }),
    });
    const names1 = (capturedBodies[0].tools as any[]).map((t) => t.function.name);
    assert.ok(names1.includes("mcp_chrome-devtools_navigate_page"));

    // Req 2: Assistant mentions freecad & context7, but user only chats normally -> must NOT unlock them
    await fetch(`http://127.0.0.1:${proxyPort}/ns/ttl-ns/s/sess-ttl/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools,
        messages: [
          { role: "user", content: "cek halaman browser localhost" },
          { role: "assistant", content: "Selain browser, ada juga freecad dan context7 di sistem." },
          { role: "user", content: "terima kasih, jelaskan saja ringkasannya" },
        ],
      }),
    });
    const names2 = (capturedBodies[1].tools as any[]).map((t) => t.function.name);
    assert.equal(names2.some((n) => n.startsWith("mcp_freecad_")), false);
    assert.equal(names2.some((n) => n.startsWith("mcp_context7_")), false);
    // Still within TTL=2 (req 2 - lastUsed 1 = 1 < 2), so chrome-devtools stays pinned
    assert.ok(names2.includes("mcp_chrome-devtools_navigate_page"));

    // Req 3: Another normal unrelated chat -> TTL=2 expires (3 - 1 = 2 >= 2), chrome-devtools decays out
    await fetch(`http://127.0.0.1:${proxyPort}/ns/ttl-ns/s/sess-ttl/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools,
        messages: [
          { role: "user", content: "cek halaman browser localhost" },
          { role: "assistant", content: "Selain browser, ada juga freecad dan context7 di sistem." },
          { role: "user", content: "terima kasih, jelaskan saja ringkasannya" },
          { role: "assistant", content: "Sudah dijelaskan." },
          { role: "user", content: "oke mantap, lanjut bahas teori saja" },
        ],
      }),
    });
    const names3 = (capturedBodies[2].tools as any[]).map((t) => t.function.name);
    assert.equal(names3.some((n) => n.startsWith("mcp_chrome-devtools_")), false);
    const savedState = repo.getSessionState("ttl-ns", "sess-ttl")!;
    assert.equal(savedState.activeTools.some((n) => n.startsWith("mcp_chrome-devtools_")), false);
  } finally {
    await proxy.close();
    await closeServer(mock9Router);
    repo.close();
  }
});

test("auto-extracts memories from LLM summary, supports semantic embeddings & logs, and exposes /mcp HTTP", async () => {
  const capturedChatBodies: any[] = [];
  let embeddingCalls = 0;

  const mockUpstream = http.createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(Buffer.isBuffer(c) ? c : Buffer.from(c)));
    req.on("end", () => {
      const parsed = chunks.length > 0 ? JSON.parse(Buffer.concat(chunks).toString("utf8")) : {};
      if (req.url === "/v1/embeddings") {
        embeddingCalls += 1;
        const inputText = String(parsed.input || "").toLowerCase();
        // Give matching orthogonal vectors for "ringbuffer" / "circular" concept
        const vec =
          inputText.includes("ringbuffer") || inputText.includes("antigravity")
            ? [1, 0, 0]
            : [0, 1, 0];
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ data: [{ embedding: vec, index: 0 }] }));
        return;
      }

      if (parsed.model === "summary-mini") {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    'Summary: Investigated sensor DMA framing.\n\n<memories>[{"type":"decision","key":"dma-ringbuffer","content":"DMA circular ringbuffer uses 4KB pages to prevent overrun","tags":["dma"]}]</memories>\n<checkpoint>{"summary":"DMA ringbuffer sizing verified","nextSteps":["Run HIL soak test"],"activeFiles":["src/dma.c"]}</checkpoint>',
                },
                finish_reason: "stop",
              },
            ],
          }),
        );
        return;
      }

      capturedChatBodies.push(parsed);
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          id: "chat-auto-1",
          choices: [{ message: { role: "assistant", content: "OK" }, finish_reason: "stop" }],
        }),
      );
    });
  });

  const upstreamPort = await startServer(mockUpstream);
  const repo = new MemoryRepository(":memory:");
  // Pre-seed a memory with zero overlapping words with "Antigravity concept" query
  repo.remember({
    namespace: "feat-ns",
    key: "seed-dma",
    type: "fact",
    content: "Hardware ringbuffer allocates contiguous memory pages",
    tags: ["dma"],
  });

  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    summaryModel: "summary-mini",
    autoExtractMemories: true,
    embeddingModel: "emb-small",
    recentMessages: 3,
    recentTokenBudget: 200,
    passThroughTokenBudget: 120,
    contextTokenBudget: 1200,
    dynamicTools: false,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    // 1. Trigger Remote MCP over Streamable HTTP (/mcp)
    const mcpClient = new Client({ name: "remote-test", version: "1.0.0" });
    const mcpTransport = new StreamableHTTPClientTransport(
      new URL(`http://127.0.0.1:${proxyPort}/mcp`),
    );
    await mcpClient.connect(mcpTransport);
    const listed = await mcpClient.listTools();
    assert.equal(listed.tools.length, 14);
    const rememberRes = await mcpClient.callTool({
      name: "memory_remember",
      arguments: {
        namespace: "mcp-remote",
        key: "remote-k",
        type: "fact",
        content: "Stored via Remote /mcp HTTP endpoint",
      },
    });
    assert.equal(Boolean(rememberRes.isError), false);
    assert.equal(repo.getByKey("mcp-remote", "remote-k")?.content, "Stored via Remote /mcp HTTP endpoint");
    await mcpTransport.close();

    // Wait briefly for initial embedding backfill of seed-dma
    for (let i = 0; i < 20; i++) {
      if (repo.listMemoriesMissingEmbedding(10).length === 0) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    assert.ok(embeddingCalls >= 1);

    // 2. Send long chat request so proxy compacts & injects semantic hit + triggers LLM summary w/ <memories>
    const filler = "verbose hardware frame telemetry dump ".repeat(12);
    const chatRes = await fetch(`http://127.0.0.1:${proxyPort}/ns/feat-ns/s/sess-f/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "main-chat",
        messages: [
          { role: "system", content: "Base system prompt" },
          { role: "user", content: `${filler} step 1` },
          { role: "assistant", content: `${filler} ack 1` },
          { role: "user", content: `${filler} step 2` },
          { role: "assistant", content: `${filler} ack 2` },
          { role: "user", content: `${filler} step 3` },
          { role: "assistant", content: `${filler} ack 3` },
          { role: "user", content: "jelaskan konsep antigravity untuk buffer kita" },
        ],
      }),
    });
    assert.equal(chatRes.status, 200);
    assert.equal(chatRes.headers.get("x-stateful-mode"), "compacted");

    // Semantic embedding hit ("Hardware ringbuffer...") must appear even without keyword overlap
    assert.equal(capturedChatBodies.length, 1);
    const sysText = String(capturedChatBodies[0].messages[0].content || "");
    assert.match(sysText, /Hardware ringbuffer allocates contiguous memory pages/);

    // 3. Wait for background summary refinement + auto-extract
    for (let i = 0; i < 25; i++) {
      if (repo.getByKey("feat-ns", "dma-ringbuffer")) break;
      await new Promise((r) => setTimeout(r, 40));
    }
    const autoMem = repo.getByKey("feat-ns", "dma-ringbuffer");
    assert.ok(autoMem);
    assert.equal(autoMem.type, "decision");
    assert.match(autoMem.content, /4KB pages/);

    const st = repo.getSessionState("feat-ns", "sess-f")!;
    assert.match(st.summary, /Investigated sensor DMA framing/);
    assert.doesNotMatch(st.summary, /<memories>/);
    assert.doesNotMatch(st.summary, /<checkpoint>/);

    const [autoCp] = repo.latestCheckpoints("feat-ns", 1);
    assert.ok(autoCp);
    assert.equal(autoCp.summary, "DMA ringbuffer sizing verified");
    assert.deepEqual(autoCp.nextSteps, ["Run HIL soak test"]);
    assert.deepEqual(autoCp.activeFiles, ["src/dma.c"]);

    // 4. Verify /stateful/overview returns recentLogs & UI HTML contains logs tab & config inputs
    const ovRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/overview?namespace=feat-ns`);
    const ov = (await ovRes.json()) as any;
    assert.ok(Array.isArray(ov.recentLogs) && ov.recentLogs.length >= 1);
    assert.equal(ov.recentLogs[0].mode, "compacted");
    assert.equal(ov.recentLogs[0].model, "main-chat");

    const uiHtml = await (await fetch(`http://127.0.0.1:${proxyPort}/ui`)).text();
    assert.match(uiHtml, /Request Logs/);
    assert.match(uiHtml, /cfgEmbeddingModel/);
    assert.match(uiHtml, /cfgAutoExtractMemories/);
    assert.match(uiHtml, /cfgRewriteUserPrompt/);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("Optional real-time prompt typo fixer respects toggle, preserves context/session, skips tool turns, and fails open", async () => {
  let helperMode: "ok" | "error" | "timeout" = "ok";
  let helperCalls = 0;
  const mainBodies: any[] = [];

  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (body?.model === "helper-mini") {
      helperCalls += 1;
      if (helperMode === "error") {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("helper overloaded");
        return;
      }
      if (helperMode === "timeout") {
        await new Promise((r) => setTimeout(r, 120));
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ choices: [{ message: { content: "too late" } }] }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "Tolong cek `AgentEngine.kt` kenapa error",
              },
            },
          ],
        }),
      );
      return;
    }

    mainBodies.push(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "main-rw",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const upstreamPort = await startServer(mockUpstream);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    summaryModel: "helper-mini",
    rewriteUserPrompt: false,
    promptRewriteTimeoutMs: 50,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const wrappedTypo =
      "<context>Date: 2026-11-29</context>\n<userRequest>\ntolng cek `AgentEngine.kt` kenpa erorr\n</userRequest>";

    // 1. Disabled by default -> helper model not called
    const r1 = await fetch(`http://127.0.0.1:${proxyPort}/ns/rw-ns/s/sess-rw/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [{ role: "user", content: wrappedTypo }],
      }),
    });
    assert.equal(r1.status, 200);
    assert.equal(helperCalls, 0);
    assert.match(mainBodies[0].messages[0].content, /kenpa erorr/);

    // 2. Enable live via /stateful/config -> rewrites <userRequest> only, keeps <context> and original turns
    const cfgRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ rewriteUserPrompt: true }),
    });
    assert.equal(cfgRes.status, 200);
    const cfgJson = (await cfgRes.json()) as any;
    assert.equal(cfgJson.config.rewriteUserPrompt, true);

    const r2 = await fetch(`http://127.0.0.1:${proxyPort}/ns/rw-ns/s/sess-rw2/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [{ role: "user", content: wrappedTypo }],
      }),
    });
    assert.equal(r2.status, 200);
    assert.equal(r2.headers.get("x-stateful-prompt-rewritten"), "1");
    assert.equal(helperCalls, 1);
    const sent2 = mainBodies[1].messages[0].content as string;
    assert.match(sent2, /<context>Date: 2026-11-29<\/context>/);
    assert.match(sent2, /<userRequest>\nTolong cek `AgentEngine\.kt` kenapa error\n<\/userRequest>/);
    // DB keeps original client text so session turns remain consistent
    const storedTurns = repo.getTurns("rw-ns", "sess-rw2");
    assert.match(storedTurns[0].contentText, /kenpa erorr/);

    // 3. Tool-result turn -> skips helper rewrite
    const r3 = await fetch(`http://127.0.0.1:${proxyPort}/ns/rw-ns/s/sess-rw2/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [
          { role: "user", content: wrappedTypo },
          { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "read_file", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "tc1", content: "file content" },
        ],
      }),
    });
    assert.equal(r3.status, 200);
    assert.equal(helperCalls, 1);

    // 4. Helper error -> fails open cleanly with original prompt
    helperMode = "error";
    const r4 = await fetch(`http://127.0.0.1:${proxyPort}/ns/rw-ns/s/sess-rw3/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [{ role: "user", content: "tolng cek `AgentEngine.kt` kenpa erorr" }],
      }),
    });
    assert.equal(r4.status, 200);
    assert.equal(r4.headers.get("x-stateful-prompt-rewritten"), "fallback");
    assert.equal(mainBodies[3].messages[0].content, "tolng cek `AgentEngine.kt` kenpa erorr");

    // 5. Helper timeout -> fails open cleanly with original prompt
    helperMode = "timeout";
    const r5 = await fetch(`http://127.0.0.1:${proxyPort}/ns/rw-ns/s/sess-rw4/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [{ role: "user", content: "tolng cek `AgentEngine.kt` kenpa erorr" }],
      }),
    });
    assert.equal(r5.status, 200);
    assert.equal(r5.headers.get("x-stateful-prompt-rewritten"), "fallback");
    assert.equal(mainBodies[4].messages[0].content, "tolng cek `AgentEngine.kt` kenpa erorr");

    // 6. Traceable in Request Logs (/stateful/overview) & UI HTML
    const ovRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/overview?namespace=rw-ns`);
    const ovJson = (await ovRes.json()) as any;
    const logs = ovJson.recentLogs as any[];
    const fixedLog = logs.find((l) => l.sessionId === "sess-rw2" && l.promptRewriteStatus === "rewritten");
    assert.ok(fixedLog);
    assert.match(fixedLog.promptRewriteNote, /kenpa erorr -> Tolong cek/);
    const errLog = logs.find((l) => l.sessionId === "sess-rw3");
    assert.equal(errLog?.promptRewriteStatus, "fallback");
    assert.match(errLog?.promptRewriteNote || "", /HTTP 500/);
    const timeoutLog = logs.find((l) => l.sessionId === "sess-rw4");
    assert.equal(timeoutLog?.promptRewriteStatus, "fallback");
    assert.match(timeoutLog?.promptRewriteNote || "", /timeout/);

    const uiHtml = await (await fetch(`http://127.0.0.1:${proxyPort}/ui`)).text();
    assert.match(uiHtml, /TypoFix/);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("preserves bootstrap AGENT.md/modeInstructions across compaction and keeps same session ID when model changes", async () => {
  const capturedBodies: any[] = [];
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-boot",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const upstreamPort = await startServer(mockUpstream);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 4,
    recentTokenBudget: 200,
    passThroughTokenBudget: 180,
    contextTokenBudget: 800,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const bigTool = "android logcat output ".repeat(25);
    const makeBootstrapMsgs = (
      modelLabel: string,
      editTag: string,
      logId: string | null,
    ) => [
      {
        role: "user",
        content:
          `You are an expert AI programming assistant, working with a user in the VS Code editor.\n` +
          `When asked about the model you are using, you must state that you are using ${modelLabel}.\n` +
          `<instructions>\nFollow coding guidelines strictly.\n</instructions>\n` +
          `<${editTag}>\nUse edits carefully.\n</${editTag}>\n` +
          `<modeInstructions>\nAGENTS.md rule: never claim APK installed without adb dumpsys check.\n</modeInstructions>` +
          (logId
            ? `\n- VSCODE_TARGET_SESSION_LOG: c:\\Users\\dev\\chat\\${logId}`
            : ""),
      },
      {
        role: "user",
        content:
          "<environment_info>\nOS: Windows\n</environment_info>\n<workspace_info>\n- d:\\Work\\AndroidAgent\n</workspace_info>",
      },
      { role: "user", content: "<userRequest>\nbang cek highlight bug\n</userRequest>" },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "tc_1", type: "function", function: { name: "ctx_execute", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "tc_1", content: bigTool },
      {
        role: "assistant",
        content: null,
        tool_calls: [{ id: "tc_2", type: "function", function: { name: "ctx_execute", arguments: "{}" } }],
      },
      { role: "tool", tool_call_id: "tc_2", content: bigTool },
      { role: "user", content: "<userRequest>\ninstall ulang ke hp\n</userRequest>" },
    ];

    // 1. GPT model with VSCODE_TARGET_SESSION_LOG -> compacted, bootstrap preserved in system
    const rGpt = await fetch(`http://127.0.0.1:${proxyPort}/ns/vscode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "cmc/gpt-6-luna",
        messages: makeBootstrapMsgs("Gpt 6 Luna (cmc)", "applyPatchInstructions", "session-uuid-1111"),
      }),
    });
    assert.equal(rGpt.status, 200);
    assert.equal(rGpt.headers.get("x-stateful-mode"), "compacted");
    assert.equal(rGpt.headers.get("x-stateful-bootstrap-pinned"), "2");
    const sidGpt = rGpt.headers.get("x-stateful-session");
    assert.ok(sidGpt);
    const sys1 = capturedBodies[0].messages[0].content as string;
    const boot1 = capturedBodies[0].messages[1];
    const boot2 = capturedBodies[0].messages[2];
    assert.doesNotMatch(sys1, /You are an expert AI programming assistant/);
    assert.match(sys1, /\[Stateful Context/);
    assert.equal(boot1.role, "user");
    assert.match(boot1.content, /<instructions>/);
    assert.match(boot1.content, /AGENTS\.md rule: never claim APK installed without adb dumpsys check/);
    assert.equal(boot2.role, "user");
    assert.match(boot2.content, /<workspace_info>/);

    // 2. Switch model to Gemini in SAME chat tab -> SAME session ID!
    const rGem = await fetch(`http://127.0.0.1:${proxyPort}/ns/vscode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "ag/gemini-4-hydrogen-low",
        messages: makeBootstrapMsgs("Gemini 4 Hydrogen Low (ag)", "editFileInstructions", "session-uuid-1111"),
      }),
    });
    assert.equal(rGem.status, 200);
    assert.equal(rGem.headers.get("x-stateful-session"), sidGpt);

    // 3. Different chat tab in SAME workspace/namespace -> DIFFERENT session ID!
    const rOtherChat = await fetch(`http://127.0.0.1:${proxyPort}/ns/vscode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "ag/gemini-4-hydrogen-low",
        messages: makeBootstrapMsgs("Gemini 4 Hydrogen Low (ag)", "editFileInstructions", "session-uuid-2222"),
      }),
    });
    assert.equal(rOtherChat.status, 200);
    assert.notEqual(rOtherChat.headers.get("x-stateful-session"), sidGpt);

    // 4. Generic client without VSCODE_TARGET_SESSION_LOG switching model -> SAME session ID via workspace+firstUser
    const rGen1 = await fetch(`http://127.0.0.1:${proxyPort}/ns/vscode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "model-a",
        messages: makeBootstrapMsgs("Model A", "applyPatchInstructions", null),
      }),
    });
    const rGen2 = await fetch(`http://127.0.0.1:${proxyPort}/ns/vscode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "model-b",
        messages: makeBootstrapMsgs("Model B", "editFileInstructions", null),
      }),
    });
    assert.equal(rGen1.status, 200);
    assert.equal(rGen2.status, 200);
    assert.equal(rGen1.headers.get("x-stateful-session"), rGen2.headers.get("x-stateful-session"));
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("full-saving dynamic tools prunes idle MCPs on generic chat and auto-unlocks by intent or alwaysKeep", async () => {
  const capturedBodies: any[] = [];
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-ess",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const makeTool = (name: string, description: string) => ({
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties: { q: { type: "string" } } },
    },
  });

  const tools = [
    makeTool("read_file", "Read workspace file"),
    makeTool("replace_string_in_file", "Edit existing file"),
    makeTool("mcp_sqz_sqz_read_file", "Compressed file reader"),
    makeTool("mcp_sqz_sqz_grep", "Compressed grep search"),
    makeTool("mcp_sqz_sqz_list_dir", "Compressed directory listing"),
    makeTool("mcp_context-mode_ctx_execute", "Sandboxed shell execution"),
    makeTool("mcp_context-mode_ctx_search", "Search indexed command output"),
    makeTool("mcp_freecad_create_object", "Create 3D CAD geometry object"),
    makeTool("mcp_freecad_run_fem_analysis", "Run structural FEM mesh solver"),
  ];

  const upstreamPort = await startServer(mockUpstream);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    dynamicTools: true,
    maxTools: 8,
    minToolsToFilter: 4,
    minToolsTokenThreshold: 100,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    // 1. Generic UI bug prompt -> prunes all MCPs (0 MCP token overhead), keeps built-in read/edit
    const rGeneric = await fetch(`http://127.0.0.1:${proxyPort}/ns/vscode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "ag/gemini-4-hydrogen-low",
        tools,
        messages: [
          {
            role: "user",
            content:
              "<userRequest>\naplikasi di workspace ini seleksi teks lalu tap di area lain pada layar chat, seleksi text tidak hilang\n</userRequest>",
          },
        ],
      }),
    });
    assert.equal(rGeneric.status, 200);
    const namesGeneric = (capturedBodies[0].tools as any[]).map((t) => t.function.name);
    assert.deepEqual(namesGeneric, ["read_file", "replace_string_in_file"]);

    // 2. Build/ADB intent prompt -> auto-unlocks context-mode without naming ctx_execute
    const rBuild = await fetch(`http://127.0.0.1:${proxyPort}/ns/vscode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "ag/gemini-4-hydrogen-low",
        tools,
        messages: [
          {
            role: "user",
            content: "<userRequest>\njalankan gradle build lalu install adb ke hp\n</userRequest>",
          },
        ],
      }),
    });
    assert.equal(rBuild.status, 200);
    const namesBuild = (capturedBodies[1].tools as any[]).map((t) => t.function.name);
    assert.ok(namesBuild.includes("mcp_context-mode_ctx_execute"));
    assert.equal(namesBuild.some((n) => n.startsWith("mcp_freecad_")), false);

    // 3. Folder/grep intent prompt -> auto-unlocks sqz tools
    const rSqz = await fetch(`http://127.0.0.1:${proxyPort}/ns/vscode/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "ag/gemini-4-hydrogen-low",
        tools,
        messages: [
          {
            role: "user",
            content: "<userRequest>\ncari berkas dan grep folder src\n</userRequest>",
          },
        ],
      }),
    });
    assert.equal(rSqz.status, 200);
    const namesSqz = (capturedBodies[2].tools as any[]).map((t) => t.function.name);
    assert.ok(namesSqz.includes("mcp_sqz_sqz_read_file"));
    assert.ok(namesSqz.includes("mcp_sqz_sqz_grep"));
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("LLM dynamic tool picker unlocks groups on natural prompts, skips tool loops, fails open, and logs trace", async () => {
  let helperFail = false;
  let helperReply = '["sqz", "context-mode", "unknown_group"]';
  let helperCalls = 0;
  const helperPrompts: string[] = [];
  const mainBodies: any[] = [];

  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (body?.model === "helper-mini") {
      helperCalls += 1;
      helperPrompts.push(String(body.messages?.[1]?.content ?? ""));
      if (helperFail) {
        res.writeHead(500, { "content-type": "text/plain" });
        res.end("helper error");
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [{ message: { role: "assistant", content: helperReply } }],
        }),
      );
      return;
    }

    mainBodies.push(body);
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-llm-tools",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const makeTool = (name: string, description: string) => ({
    type: "function",
    function: {
      name,
      description,
      parameters: { type: "object", properties: { q: { type: "string" } } },
    },
  });

  const tools = [
    makeTool("replace_string_in_file", "Edit existing file"),
    makeTool("mcp_sqz_sqz_read_file", "Compressed file reader"),
    makeTool("mcp_sqz_sqz_grep", "Compressed grep search"),
    makeTool("mcp_sqz_sqz_list_dir", "Compressed directory listing"),
    makeTool("mcp_context-mode_ctx_execute", "Sandboxed shell execution"),
    makeTool("mcp_context-mode_ctx_search", "Search indexed output"),
    makeTool("mcp_freecad_create_object", "Create 3D CAD mesh geometry"),
    makeTool("mcp_freecad_run_fem_analysis", "Run structural FEM solver"),
  ];

  const upstreamPort = await startServer(mockUpstream);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    summaryModel: "helper-mini",
    dynamicTools: true,
    llmDynamicTools: true,
    maxTools: 8,
    minToolsToFilter: 4,
    minToolsTokenThreshold: 100,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    // 1. Natural Indonesian prompt without technical keywords -> AI unlocks sqz & context-mode
    const r1 = await fetch(`http://127.0.0.1:${proxyPort}/ns/smart-ns/s/sess-smart/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools,
        messages: [
          {
            role: "user",
            content:
              "<userRequest>\naplikasi di workspace ini seleksi teks lalu tap di area lain pada layar chat, seleksi text tidak hilang\n</userRequest>",
          },
        ],
      }),
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get("x-stateful-tools-ai"), "ai");
    assert.equal(r1.headers.get("x-stateful-tools-ai-groups"), "sqz,context-mode");
    assert.equal(helperCalls, 1);
    assert.match(helperPrompts[0], /- sqz \(3\):/);
    assert.match(helperPrompts[0], /- context-mode \(2\):/);
    const names1 = (mainBodies[0].tools as any[]).map((t) => t.function.name);
    assert.ok(names1.includes("mcp_sqz_sqz_read_file"));
    assert.ok(names1.includes("mcp_sqz_sqz_grep"));
    assert.ok(names1.includes("mcp_context-mode_ctx_execute"));
    assert.equal(names1.some((n) => n.startsWith("mcp_freecad_")), false);

    // 2. Subsequent tool loop turn -> helper NOT called again (0ms overhead), sticky keeps tools
    const r2 = await fetch(`http://127.0.0.1:${proxyPort}/ns/smart-ns/s/sess-smart/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools,
        messages: [
          { role: "user", content: "<userRequest>\nseleksi teks tidak hilang\n</userRequest>" },
          { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "mcp_sqz_sqz_read_file", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "tc1", content: "file content" },
        ],
      }),
    });
    assert.equal(r2.status, 200);
    assert.equal(helperCalls, 1);
    const names2 = (mainBodies[1].tools as any[]).map((t) => t.function.name);
    assert.ok(names2.includes("mcp_sqz_sqz_read_file"));
    assert.ok(names2.includes("mcp_context-mode_ctx_execute"));

    // 2b. Another tool loop turn (seq=3): uncalled speculative tools (ctx_execute) expire after 2 turns,
    // while actually called tool (mcp_sqz_sqz_read_file) stays sticky!
    const r2b = await fetch(`http://127.0.0.1:${proxyPort}/ns/smart-ns/s/sess-smart/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools,
        messages: [
          { role: "user", content: "<userRequest>\nseleksi teks tidak hilang\n</userRequest>" },
          { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "mcp_sqz_sqz_read_file", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "tc1", content: "file content" },
          { role: "assistant", content: null, tool_calls: [{ id: "tc2", type: "function", function: { name: "mcp_sqz_sqz_read_file", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "tc2", content: "more content" },
        ],
      }),
    });
    assert.equal(r2b.status, 200);
    assert.equal(helperCalls, 1);
    const names2b = (mainBodies[2].tools as any[]).map((t) => t.function.name);
    assert.ok(names2b.includes("mcp_sqz_sqz_read_file"));
    assert.equal(names2b.includes("mcp_context-mode_ctx_execute"), false);

    // 2c. User switches to pure Q&A -> helper sees active sticky groups and returns [],
    // immediately shrinking remaining old MCP tools down to built-in core tools only!
    helperReply = "[]";
    const r2c = await fetch(`http://127.0.0.1:${proxyPort}/ns/smart-ns/s/sess-smart/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools,
        messages: [
          { role: "user", content: "<userRequest>\nseleksi teks tidak hilang\n</userRequest>" },
          { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "mcp_sqz_sqz_read_file", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "tc1", content: "file content" },
          { role: "assistant", content: "Sudah diperbaiki." },
          { role: "user", content: "<userRequest>\njelaskan bedanya remember dan rememberSaveable\n</userRequest>" },
        ],
      }),
    });
    assert.equal(r2c.status, 200);
    assert.equal(helperCalls, 2);
    assert.match(helperPrompts[1], /Already available built-in IDE tools.*: replace_string_in_file/);
    assert.match(helperPrompts[1], /Recent turn context:/);
    assert.match(helperPrompts[1], /Currently active sticky MCP groups: sqz/);
    assert.equal(r2c.headers.get("x-stateful-tools-ai"), "ai");
    assert.equal(r2c.headers.get("x-stateful-tools-ai-groups"), "");
    const names2c = (mainBodies[3].tools as any[]).map((t) => t.function.name);
    assert.deepEqual(names2c, ["replace_string_in_file"]);

    // 3. Helper failure -> fails open cleanly and records fallback trace
    helperFail = true;
    const r3 = await fetch(`http://127.0.0.1:${proxyPort}/ns/smart-ns/s/sess-smart-err/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools,
        messages: [{ role: "user", content: "periksa freecad solver_mesh" }],
      }),
    });
    assert.equal(r3.status, 200);
    assert.equal(r3.headers.get("x-stateful-tools-ai"), "fallback");
    const names3 = (mainBodies[4].tools as any[]).map((t) => t.function.name);
    assert.ok(names3.includes("mcp_freecad_run_fem_analysis"));

    // 4. Toggle llmDynamicTools off -> stops calling helper + traceable in overview & UI
    const cfgRes = await fetch(`http://127.0.0.1:${proxyPort}/stateful/config`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ llmDynamicTools: false }),
    });
    const cfgJson = (await cfgRes.json()) as any;
    assert.equal(cfgJson.config.llmDynamicTools, false);

    const callsBefore = helperCalls;
    const r4 = await fetch(`http://127.0.0.1:${proxyPort}/ns/smart-ns/s/sess-smart-off/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools,
        messages: [{ role: "user", content: "halo test toggle" }],
      }),
    });
    assert.equal(r4.status, 200);
    assert.equal(helperCalls, callsBefore);

    const ov = (await (await fetch(`http://127.0.0.1:${proxyPort}/stateful/overview?namespace=smart-ns`)).json()) as any;
    const aiNotes = (ov.recentLogs as any[])
      .filter((l) => l.sessionId === "sess-smart" && l.toolSelectStatus === "ai")
      .map((l) => l.toolSelectNote);
    assert.ok(aiNotes.includes("sqz, context-mode"));
    assert.ok(aiNotes.includes("none"));
    const fbLog = (ov.recentLogs as any[]).find((l) => l.sessionId === "sess-smart-err");
    assert.equal(fbLog?.toolSelectStatus, "fallback");

    const uiHtml = await (await fetch(`http://127.0.0.1:${proxyPort}/ui`)).text();
    assert.match(uiHtml, /cfgLlmDynamicTools/);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("passthrough injects relevant memories and Grounding Guard warns on empty or failing tool outputs", async () => {
  const capturedBodies: any[] = [];
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-grounding",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const upstreamPort = await startServer(mockUpstream);
  const repo = new MemoryRepository(":memory:");
  repo.remember({
    namespace: "android-ns",
    key: "gradle-build",
    type: "fact",
    content: "Use gradle-9.3.1 with JAVA_HOME=jdk-17 to build APK in this workspace.",
    tags: ["gradle", "build"],
  });

  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 8,
    passThroughTokenBudget: 4800,
    contextTokenBudget: 1800,
    dynamicTools: true,
    minToolsToFilter: 4,
    minToolsTokenThreshold: 100,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    // 1. New short chat receives relevant memory even in passthrough-short mode
    const r1 = await fetch(`http://127.0.0.1:${proxyPort}/ns/android-ns/s/sess-g1/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [{ role: "user", content: "jalankan gradle build APK android" }],
      }),
    });
    assert.equal(r1.status, 200);
    assert.equal(r1.headers.get("x-stateful-mode"), "passthrough-short");
    assert.match(capturedBodies[0].messages[0].content, /Use gradle-9\.3\.1 with JAVA_HOME=jdk-17/);

    // 2. Trailing (no output) tool output triggers [Grounding Guard]
    const r2 = await fetch(`http://127.0.0.1:${proxyPort}/ns/android-ns/s/sess-g1/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [
          { role: "user", content: "install apk" },
          { role: "assistant", content: null, tool_calls: [{ id: "tc1", type: "function", function: { name: "ctx_execute", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "tc1", content: "```shell\ngradle installRelease\n```\n\n(no output)" },
        ],
      }),
    });
    assert.equal(r2.status, 200);
    assert.match(capturedBodies[1].messages[0].content, /\[Grounding Guard\].*\(no output\)/);

    // 3. Trailing CommandNotFoundException triggers error Grounding Guard
    const r3 = await fetch(`http://127.0.0.1:${proxyPort}/ns/android-ns/s/sess-g2/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [
          { role: "user", content: "launch app" },
          { role: "assistant", content: null, tool_calls: [{ id: "tc2", type: "function", function: { name: "run_in_terminal", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "tc2", content: "CommandNotFoundException: adb not found" },
        ],
      }),
    });
    assert.equal(r3.status, 200);
    assert.match(capturedBodies[2].messages[0].content, /\[Grounding Guard\].*error or failure/);

    // 4. Subsequent verified Success clears Grounding Guard
    const r4 = await fetch(`http://127.0.0.1:${proxyPort}/ns/android-ns/s/sess-g2/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [
          { role: "user", content: "launch app" },
          { role: "assistant", content: null, tool_calls: [{ id: "tc3", type: "function", function: { name: "run_in_terminal", arguments: "{}" } }] },
          { role: "tool", tool_call_id: "tc3", content: "Performing Streamed Install\nSuccess" },
        ],
      }),
    });
    assert.equal(r4.status, 200);
    assert.doesNotMatch(capturedBodies[3].messages[0].content, /\[Grounding Guard\]/);

    // 5. Explicit MCP group unlock caps per group to 6 primary tools instead of overflowing maintenance tools
    const bigCtxTools = [
      { type: "function", function: { name: "read_file", description: "Read", parameters: {} } },
      { type: "function", function: { name: "mcp_context-mode_ctx_upgrade", description: "Upgrade", parameters: {} } },
      { type: "function", function: { name: "mcp_context-mode_ctx_doctor", description: "Doctor", parameters: {} } },
      { type: "function", function: { name: "mcp_context-mode_ctx_purge", description: "Purge", parameters: {} } },
      { type: "function", function: { name: "mcp_context-mode_ctx_stats", description: "Stats", parameters: {} } },
      { type: "function", function: { name: "mcp_context-mode_ctx_execute", description: "Execute shell", parameters: {} } },
      { type: "function", function: { name: "mcp_context-mode_ctx_search", description: "Search output", parameters: {} } },
      { type: "function", function: { name: "mcp_context-mode_ctx_batch_execute", description: "Batch", parameters: {} } },
      { type: "function", function: { name: "mcp_context-mode_ctx_index", description: "Index", parameters: {} } },
      { type: "function", function: { name: "mcp_context-mode_ctx_execute_file", description: "Execute file", parameters: {} } },
    ];
    const r5 = await fetch(`http://127.0.0.1:${proxyPort}/ns/android-ns/s/sess-g3/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        tools: bigCtxTools,
        messages: [{ role: "user", content: "aktifkan context-mode" }],
      }),
    });
    assert.equal(r5.status, 200);
    const unlockedNames = (capturedBodies[4].tools as any[]).map((t) => t.function.name);
    assert.ok(unlockedNames.includes("mcp_context-mode_ctx_execute"));
    assert.ok(unlockedNames.includes("mcp_context-mode_ctx_search"));
    assert.equal(unlockedNames.length, 7); // 1 core + 6 capped from context-mode
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("Loop Guard and Turn Executed Tools detect evicted repeats across compaction", async () => {
  const capturedBodies: any[] = [];
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const c of req) chunks.push(c as Buffer);
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-evict-loop",
        choices: [{ message: { role: "assistant", content: "OK" } }],
      }),
    );
  });

  const upstreamPort = await startServer(mockUpstream);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 4,
    recentTokenBudget: 350,
    passThroughTokenBudget: 200,
    contextTokenBudget: 1200,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const codeChunk = "val unused = 1\n".repeat(45);
    const identicalReadArgs = JSON.stringify({
      filePath: "D:\\App\\MainActivity.kt",
      startLine: 1,
      endLine: 100,
    });
    const chatVmArgs = JSON.stringify({
      filePath: "D:\\App\\ChatViewModel.kt",
      startLine: 1,
      endLine: 120,
    });

    // Subcase A: 2 evicted calls + 1 recent call = 3 identical calls across cutIdx
    const messagesExact = [
      { role: "user", content: "Tambahkan icon Orbis AI ke header aplikasi" },
      { role: "assistant", content: null, tool_calls: [{ id: "e1", type: "function", function: { name: "read_file", arguments: identicalReadArgs } }] },
      { role: "tool", tool_call_id: "e1", content: codeChunk },
      { role: "assistant", content: null, tool_calls: [{ id: "e2", type: "function", function: { name: "read_file", arguments: chatVmArgs } }] },
      { role: "tool", tool_call_id: "e2", content: codeChunk },
      { role: "assistant", content: null, tool_calls: [{ id: "e3", type: "function", function: { name: "read_file", arguments: identicalReadArgs } }] },
      { role: "tool", tool_call_id: "e3", content: codeChunk },
      { role: "assistant", content: null, tool_calls: [{ id: "e4", type: "function", function: { name: "read_file", arguments: identicalReadArgs } }] },
      { role: "tool", tool_call_id: "e4", content: codeChunk },
    ];

    const resA = await fetch(`http://127.0.0.1:${proxyPort}/ns/evict-loop/s/sess-a/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages: messagesExact }),
    });
    assert.equal(resA.status, 200);
    assert.equal(resA.headers.get("x-stateful-mode"), "compacted");
    const sysA = capturedBodies[0].messages[0].content as string;
    assert.match(sysA, /\[Turn Executed Tools\].*read_file\(ChatViewModel\.kt:1-120\)/);
    assert.match(sysA, /\[Loop Guard\].*read_file.*3 times/);

    // Subcase B: 5 reads of same file with shifting line ranges across cutIdx
    const rangeCalls = [
      [1, 100],
      [80, 180],
      [160, 260],
      [240, 340],
      [320, 420],
    ];
    const messagesShifting: any[] = [
      { role: "user", content: "Audit MainActivity.kt" },
    ];
    rangeCalls.forEach(([s, e], i) => {
      const id = `r${i + 1}`;
      messagesShifting.push({
        role: "assistant",
        content: null,
        tool_calls: [
          {
            id,
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ filePath: "D:\\App\\MainActivity.kt", startLine: s, endLine: e }),
            },
          },
        ],
      });
      messagesShifting.push({ role: "tool", tool_call_id: id, content: codeChunk });
    });

    const resB = await fetch(`http://127.0.0.1:${proxyPort}/ns/evict-loop/s/sess-b/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages: messagesShifting }),
    });
    assert.equal(resB.status, 200);
    const sysB = capturedBodies[1].messages[0].content as string;
    assert.match(sysB, /\[Loop Guard\].*read_file.*MainActivity\.kt.*5 times/);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("Upstream pre-header socket drop retries once transparently and exposes cause on persistent 502", async () => {
  let hits = 0;
  let forceReset = false;
  const mockUpstream = http.createServer(async (req, res) => {
    hits += 1;
    for await (const _ of req) {
      // drain
    }
    if (forceReset || hits === 1) {
      req.socket.destroy();
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        id: "resp-retry-ok",
        choices: [{ message: { role: "assistant", content: "Recovered cleanly" } }],
      }),
    );
  });

  const upstreamPort = await startServer(mockUpstream);
  const repo = new MemoryRepository(":memory:");
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    dynamicTools: false,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    // 1. First attempt drops socket before headers -> auto-retried once and returns 200 OK
    const r1 = await fetch(`http://127.0.0.1:${proxyPort}/ns/retry-ns/s/sess-r1/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [{ role: "user", content: "Halo" }],
      }),
    });
    assert.equal(r1.status, 200);
    const data1 = (await r1.json()) as any;
    assert.equal(data1.choices[0].message.content, "Recovered cleanly");
    assert.equal(hits, 2);

    // 2. Persistent upstream failure -> returns 502 with root cause instead of opaque "fetch failed"
    forceReset = true;
    const r2 = await fetch(`http://127.0.0.1:${proxyPort}/ns/retry-ns/s/sess-r2/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [{ role: "user", content: "Halo lagi" }],
      }),
    });
    assert.equal(r2.status, 502);
    const data2 = (await r2.json()) as any;
    assert.match(data2.error.message, /Stateful Context Proxy error: fetch failed \(/);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("findSafeOpenAICutIndex caps kept messages under large token budgets", () => {
  const messages = Array.from({ length: 50 }, (_, i) => ({
    role: i % 2 === 0 ? "user" : "assistant",
    content: `short message ${i}`,
  }));
  const normalized = messages.map((m, i) => ({
    role: m.role,
    contentText: m.content,
    msgHash: `h${i}`,
    tokenEst: 10,
    rawJson: JSON.stringify(m),
  }));

  const cutIdx = findSafeOpenAICutIndex(messages, normalized, 8, 50000);
  // maxRecent = max(8 * 2, 8 + 8) = 16 -> 50 - 16 = 34
  assert.equal(cutIdx, 34);
  assert.equal(messages.length - cutIdx, 16);
});

test("AI retrieval query expansion enriches compacted context_pack with helper keywords", async () => {
  const repo = new MemoryRepository(":memory:");
  let helperCalls = 0;
  let capturedMainBody: any = null;

  repo.remember({
    namespace: "ret-ns",
    key: "adc-drift",
    type: "decision",
    content: "Guralp ADC calibration_offset_mv fixed by halving PGA gain register",
    tags: ["calibration", "sensor"],
  });

  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));

    if (body.model === "helper-mini") {
      helperCalls += 1;
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          choices: [
            {
              message: {
                role: "assistant",
                content: "calibration_offset_mv Guralp ADC gain",
              },
            },
          ],
        }),
      );
      return;
    }

    capturedMainBody = body;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(
      JSON.stringify({
        choices: [{ message: { role: "assistant", content: "Checked ADC gain." } }],
      }),
    );
  });

  const upstreamPort = await startServer(mockUpstream);
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    defaultNamespace: "ret-ns",
    recentMessages: 2,
    recentTokenBudget: 80,
    passThroughTokenBudget: 100,
    contextTokenBudget: 1200,
    summaryModel: "helper-mini",
    llmDynamicTools: false,
    llmRetrieval: true,
    rewriteUserPrompt: false,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const messages = [
      { role: "user", content: "Earlier unrelated discussion about UI button colors ".repeat(8) },
      { role: "assistant", content: "Sure, updated CSS theme colors ".repeat(8) },
      { role: "user", content: "Another unrelated topic about Docker build cache ".repeat(8) },
      { role: "assistant", content: "Cleared Docker layer cache ".repeat(8) },
      { role: "user", content: "Tolong cek masalah pembacaan sensor yang melenceng kemarin" },
    ];

    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/ret-ns/s/sess-ret/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "main-model", messages }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-stateful-mode"), "compacted");
    assert.equal(res.headers.get("x-stateful-retrieval-ai"), "used");
    assert.ok(helperCalls >= 1);
    const sysContent = String(capturedMainBody?.messages?.[0]?.content ?? "");
    assert.match(sysContent, /calibration_offset_mv/);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("Dynamic tools prunes specialized IDE tools on generic coding and unlocks on intent", async () => {
  const { pruneToolsForRequest } = await import("../src/tool-pruner.js");
  const coreNames = ["read_file", "edit_file", "grep_search", "run_in_terminal"];
  const specializedIde = [
    "edit_notebook_file",
    "run_notebook_cell",
    "fetch_webpage",
    "open_browser_page",
    "git_diff",
    "get_changed_files",
    "run_tests",
    "install_extension",
    "get_vscode_api",
  ];
  const mcpFiller = Array.from({ length: 12 }, (_, i) => `mcp_extra_tool_${i}`);
  const tools = [...coreNames, ...specializedIde, ...mcpFiller].map((name) => ({
    type: "function",
    function: {
      name,
      description: `Tool ${name}`,
      parameters: { type: "object", properties: {} },
    },
  }));

  const cfg = {
    enabled: true,
    maxTools: 24,
    minToolsToFilter: 10,
    minToolsTokenThreshold: 200,
    toolTtlRequests: 4,
    alwaysKeepPatterns: [],
  };

  const genericRes = pruneToolsForRequest({
    tools,
    format: "openai-chat",
    query: "Perbaiki bug di src/proxy.ts",
    contextText: "",
    usedToolNames: new Set(),
    forcedToolName: null,
    stickyToolNames: [],
    config: cfg,
  });
  const genericNames = genericRes.tools.map((t: any) => t.function.name);
  assert.equal(genericRes.pruned, true);
  assert.ok(genericNames.includes("read_file"));
  assert.ok(genericNames.includes("edit_file"));
  assert.ok(!genericNames.includes("edit_notebook_file"));
  assert.ok(!genericNames.includes("fetch_webpage"));
  assert.ok(!genericNames.includes("install_extension"));

  // Notebook intent prompt: ide-notebook unlocks while other specialized IDE tools stay pruned
  const nbRes = pruneToolsForRequest({
    tools,
    format: "openai-chat",
    query: "Tolong cek cell di notebook ipynb ini",
    contextText: "",
    usedToolNames: new Set(),
    forcedToolName: null,
    stickyToolNames: [],
    config: cfg,
  });
  const nbNames = nbRes.tools.map((t: any) => t.function.name);
  assert.ok(nbNames.includes("edit_notebook_file"));
  assert.ok(nbNames.includes("run_notebook_cell"));
  assert.ok(!nbNames.includes("fetch_webpage"));
  assert.ok(!nbNames.includes("install_extension"));
});

test("ignores <conversation-summary> scaffolding, preserves LLM narrative, and deduplicates parallel tool outputs", async () => {
  const { compactEvictedTurns, isScaffoldingUserMessage } = await import("../src/compactor.js");

  const convSummaryMsg = `<conversation-summary>\n1. Conversation Overview:\n- Primary Objectives: Old stale APK build task\n</conversation-summary>`;
  assert.equal(isScaffoldingUserMessage(convSummaryMsg), true);

  const existingSummary = [
    "Goal: Add chat background wallpaper config in AgentConfig",
    "Files: MainActivity.kt, AgentConfig.kt",
    "Verified that MainActivity.kt currently uses WallpaperManager for device wallpaper, while Markdown.kt handles markdown backgrounds.",
    "Progress:",
    "- [#1] user: Inspect AgentConfig.kt",
  ].join("\n");

  const manyToolTurns = [
    { seq: 2, role: "user", contentText: convSummaryMsg },
    ...Array.from({ length: 16 }, (_, idx) => ({
      seq: idx + 3,
      role: "tool",
      contentText: `[tool_call_id=tc_${idx}] Read line ${idx} of ChatViewModel.kt with extra details ${"x".repeat(120)}`,
    })),
  ];

  const merged = compactEvictedTurns(existingSummary, manyToolTurns, 1400);
  assert.match(merged, /^Goal: Add chat background wallpaper config in AgentConfig/m);
  assert.doesNotMatch(merged, /Old stale APK build task/);
  assert.match(merged, /WallpaperManager for device wallpaper/);

  // Duplicate large tool outputs in the same batch are deduplicated
  const repo = new MemoryRepository(":memory:");
  let capturedBody: any = null;
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }));
  });
  const upstreamPort = await startServer(mockUpstream);
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 8,
    passThroughTokenBudget: 99999,
    dynamicTools: false,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const bigFile = "package com.example.aiagent\n" + "val x = 1\n".repeat(120);
    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/dup-ns/s/sess-dup/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [
          { role: "user", content: "Read MainActivity.kt" },
          {
            role: "assistant",
            content: "",
            tool_calls: [
              { id: "c1", type: "function", function: { name: "read_file", arguments: "{}" } },
              { id: "c2", type: "function", function: { name: "read_file", arguments: "{}" } },
              { id: "c3", type: "function", function: { name: "read_file", arguments: "{}" } },
            ],
          },
          { role: "tool", tool_call_id: "c1", content: bigFile },
          { role: "tool", tool_call_id: "c2", content: bigFile },
          { role: "tool", tool_call_id: "c3", content: bigFile },
        ],
      }),
    });
    assert.equal(res.status, 200);
    const sentToolMsgs = (capturedBody?.messages ?? []).filter((m: any) => m.role === "tool");
    assert.equal(sentToolMsgs.length, 3);
    assert.match(sentToolMsgs[0].content, /^\[Duplicate tool output identical to newer tool_call_id=c3/);
    assert.match(sentToolMsgs[1].content, /^\[Duplicate tool output identical to newer tool_call_id=c3/);
    assert.equal(sentToolMsgs[2].content, bigFile);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("Try Again preserves prior substantive userRequest in active context", async () => {
  const repo = new MemoryRepository(":memory:");
  let capturedBody: any = null;
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }));
  });
  const upstreamPort = await startServer(mockUpstream);
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 2,
    recentTokenBudget: 120,
    passThroughTokenBudget: 100,
    dynamicTools: false,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/retry-goal/s/sess-rg/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [
          {
            role: "user",
            content: "<userRequest>\nTambahkan config background wallpaper di chat AI\n</userRequest>",
          },
          { role: "assistant", content: "Checking MainActivity.kt ".repeat(15) },
          { role: "assistant", content: "Checking ChatViewModel.kt ".repeat(15) },
          { role: "user", content: "<userRequest>\nTry Again\n</userRequest>" },
        ],
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-stateful-mode"), "compacted");
    const sys = String(capturedBody?.messages?.[0]?.content ?? "");
    assert.match(sys, /Tambahkan config background wallpaper di chat AI/);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("Loop Guard reports read_file line ranges and appends warning to trailing tool output", async () => {
  const repo = new MemoryRepository(":memory:");
  let capturedBody: any = null;
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }));
  });
  const upstreamPort = await startServer(mockUpstream);
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 4,
    recentTokenBudget: 80,
    passThroughTokenBudget: 100,
    dynamicTools: false,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const messages: any[] = [
      { role: "user", content: "Fix wallpaper config in MainActivity.kt" },
    ];
    for (const [s, e] of [[1, 100], [101, 200], [201, 300], [301, 400]]) {
      const id = `tc_${s}`;
      messages.push({
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id,
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ filePath: "app/MainActivity.kt", startLine: s, endLine: e }),
            },
          },
        ],
      });
      messages.push({
        role: "tool",
        tool_call_id: id,
        content: `lines ${s}-${e} ` + "code ".repeat(20),
      });
    }

    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/loop-tail/s/sess-lt/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-stateful-mode"), "compacted");
    const sentMsgs = capturedBody?.messages ?? [];
    const sys = String(sentMsgs[0]?.content ?? "");
    const lastMsg = String(sentMsgs[sentMsgs.length - 1]?.content ?? "");
    assert.match(sys, /\[Loop Guard\].*MainActivity\.kt.*ranges already read: 1-100, 101-200, 201-300, 301-400/);
    assert.match(lastMsg, /\[Loop Guard\].*MainActivity\.kt.*1-100/);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("alwaysKeep keeps heavy-compressed, mcp-compressor, sqz, and codebase-memory even with VS Code truncated prefixes", async () => {
  const { pruneToolsForRequest } = await import("../src/tool-pruner.js");
  const tools = [
    "read_file",
    "mcp_heavy-compres_codebase-memory-mcp_get_tool_schema",
    "mcp_mcp-compresso_sqz_get_tool_schema",
    "mcp_sqz_sqz_read_file",
    "mcp_codebase-memo_search_graph",
    "mcp_freecad_create_object",
    "mcp_freecad_run_fem_analysis",
  ].map((name) => ({
    type: "function",
    function: {
      name,
      description: `Tool ${name}`,
      parameters: { type: "object", properties: {} },
    },
  }));

  const res = pruneToolsForRequest({
    tools,
    format: "openai-chat",
    query: "rapikan warna tombol chat",
    contextText: "",
    usedToolNames: new Set(),
    forcedToolName: null,
    stickyToolNames: [],
    config: {
      enabled: true,
      maxTools: 12,
      minToolsToFilter: 4,
      minToolsTokenThreshold: 50,
      toolTtlRequests: 6,
      alwaysKeepPatterns: ["heavy-compressed", "mcp-compressor", "sqz", "codebase-memory"],
    },
  });

  const kept = res.tools.map((t: any) => t.function.name);
  assert.ok(kept.includes("mcp_heavy-compres_codebase-memory-mcp_get_tool_schema"));
  assert.ok(kept.includes("mcp_mcp-compresso_sqz_get_tool_schema"));
  assert.ok(kept.includes("mcp_sqz_sqz_read_file"));
  assert.ok(kept.includes("mcp_codebase-memo_search_graph"));
  assert.equal(kept.includes("mcp_freecad_create_object"), false);
});

test("Protects last 3 read_file rounds from compaction and emits clear proxy marker on 4th", async () => {
  const repo = new MemoryRepository(":memory:");
  const capturedBodies: any[] = [];
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }));
  });
  const upstreamPort = await startServer(mockUpstream);
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 8,
    recentTokenBudget: 1500,
    passThroughTokenBudget: 100,
    maxOldToolChars: 800,
    dynamicTools: false,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const filler = "earlier discussion ".repeat(110);
    const makeChunk = (label: string) =>
      `// chunk ${label}\n` + Array.from({ length: 28 }, (_, i) => `val line_${label}_${i} = ${i} // padding payload`).join("\n");

    const chunk1 = makeChunk("1_200");
    const chunk2 = makeChunk("200_560");
    const chunk3 = makeChunk("560_1165");
    const chunk4 = makeChunk("700_1000");

    const baseMessages: any[] = [
      { role: "user", content: `Setup workspace ${filler}` },
      { role: "assistant", content: `Ready ${filler}` },
      { role: "user", content: `Check gradle ${filler}` },
      { role: "assistant", content: `Checked ${filler}` },
      { role: "user", content: "Fix wallpaper config across files" },
      { role: "assistant", content: "", tool_calls: [{ id: "r1", type: "function", function: { name: "read_file", arguments: JSON.stringify({ filePath: "File1.kt", startLine: 1, endLine: 200 }) } }] },
      { role: "tool", tool_call_id: "r1", content: chunk1 },
      { role: "assistant", content: "", tool_calls: [{ id: "r2", type: "function", function: { name: "read_file", arguments: JSON.stringify({ filePath: "File2.kt", startLine: 200, endLine: 560 }) } }] },
      { role: "tool", tool_call_id: "r2", content: chunk2 },
      { role: "assistant", content: "", tool_calls: [{ id: "r3", type: "function", function: { name: "read_file", arguments: JSON.stringify({ filePath: "File3.kt", startLine: 560, endLine: 1165 }) } }] },
      { role: "tool", tool_call_id: "r3", content: chunk3 },
    ];

    const res3 = await fetch(`http://127.0.0.1:${proxyPort}/ns/prot3/s/sess-p3/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages: baseMessages }),
    });
    assert.equal(res3.status, 200);
    assert.equal(res3.headers.get("x-stateful-mode"), "compacted");
    const sent3 = capturedBodies[0].messages as any[];
    assert.equal(sent3.find((m) => m.tool_call_id === "r1")?.content, chunk1);
    assert.equal(sent3.find((m) => m.tool_call_id === "r2")?.content, chunk2);
    assert.equal(sent3.find((m) => m.tool_call_id === "r3")?.content, chunk3);

    const messages4 = [
      ...baseMessages,
      { role: "assistant", content: "", tool_calls: [{ id: "r4", type: "function", function: { name: "read_file", arguments: JSON.stringify({ filePath: "File4.kt", startLine: 700, endLine: 1000 }) } }] },
      { role: "tool", tool_call_id: "r4", content: chunk4 },
    ];
    const res4 = await fetch(`http://127.0.0.1:${proxyPort}/ns/prot3/s/sess-p4/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages: messages4 }),
    });
    assert.equal(res4.status, 200);
    const sent4 = capturedBodies[1].messages as any[];
    const r1Sent = sent4.find((m) => m.tool_call_id === "r1")?.content ?? "";
    assert.ok(r1Sent.length <= 800);
    assert.match(r1Sent, /earlier tool output compacted by proxy/);
    assert.match(r1Sent, /use grep\/search/);
    assert.doesNotMatch(r1Sent, /\[middle truncated\]/);
    assert.equal(sent4.find((m) => m.tool_call_id === "r2")?.content, chunk2);
    assert.equal(sent4.find((m) => m.tool_call_id === "r3")?.content, chunk3);
    assert.equal(sent4.find((m) => m.tool_call_id === "r4")?.content, chunk4);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("Low-token passthrough-short preserves non-duplicate tool outputs above maxOldToolChars", async () => {
  const repo = new MemoryRepository(":memory:");
  let capturedBody: any = null;
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    capturedBody = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }));
  });
  const upstreamPort = await startServer(mockUpstream);
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 16,
    passThroughTokenBudget: 99999,
    maxOldToolChars: 500,
    dynamicTools: false,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const out1 = "line1\n" + "alpha ".repeat(150) + "\nend1";
    const out2 = "line2\n" + "beta ".repeat(150) + "\nend2";
    const out3 = "line3\n" + "gamma ".repeat(150) + "\nend3";
    const out4 = "line4\n" + "delta ".repeat(150) + "\nend4";
    const res = await fetch(`http://127.0.0.1:${proxyPort}/ns/pass-keep/s/sess-pk/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "gpt-4.1",
        messages: [
          { role: "user", content: "Inspect MainActivity.kt" },
          { role: "assistant", content: "", tool_calls: [{ id: "t1", type: "function", function: { name: "read_file", arguments: "{\"offset\":1,\"limit\":50}" } }] },
          { role: "tool", tool_call_id: "t1", content: out1 },
          { role: "assistant", content: "", tool_calls: [{ id: "t2", type: "function", function: { name: "read_file", arguments: "{\"offset\":51,\"limit\":50}" } }] },
          { role: "tool", tool_call_id: "t2", content: out2 },
          { role: "assistant", content: "", tool_calls: [{ id: "t3", type: "function", function: { name: "read_file", arguments: "{\"offset\":101,\"limit\":50}" } }] },
          { role: "tool", tool_call_id: "t3", content: out3 },
          { role: "assistant", content: "", tool_calls: [{ id: "t4", type: "function", function: { name: "read_file", arguments: "{\"offset\":151,\"limit\":50}" } }] },
          { role: "tool", tool_call_id: "t4", content: out4 },
        ],
      }),
    });
    assert.equal(res.status, 200);
    assert.equal(res.headers.get("x-stateful-mode"), "passthrough-short");
    const sentMsgs = capturedBody?.messages ?? [];
    assert.equal(sentMsgs.find((m: any) => m.tool_call_id === "t1")?.content, out1);
    assert.equal(sentMsgs.find((m: any) => m.tool_call_id === "t2")?.content, out2);
    assert.equal(sentMsgs.find((m: any) => m.tool_call_id === "t3")?.content, out3);
    assert.equal(sentMsgs.find((m: any) => m.tool_call_id === "t4")?.content, out4);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});

test("Passthrough-short delivers trailing Loop Guard for array tool content in OpenAI and Anthropic", async () => {
  const repo = new MemoryRepository(":memory:");
  const capturedBodies: any[] = [];
  const mockUpstream = http.createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(Buffer.from(chunk));
    capturedBodies.push(JSON.parse(Buffer.concat(chunks).toString("utf8")));
    res.writeHead(200, { "content-type": "application/json" });
    if (req.url?.includes("/messages")) {
      res.end(JSON.stringify({ id: "m1", type: "message", role: "assistant", content: [{ type: "text", text: "OK" }] }));
    } else {
      res.end(JSON.stringify({ choices: [{ message: { role: "assistant", content: "OK" } }] }));
    }
  });
  const upstreamPort = await startServer(mockUpstream);
  const proxy = createStatefulProxyServer(repo, {
    upstream: `http://127.0.0.1:${upstreamPort}/v1`,
    recentMessages: 20,
    passThroughTokenBudget: 99999,
    dynamicTools: false,
  });
  const proxyPort = await startServer(proxy.server);

  try {
    const openaiMsgs: any[] = [{ role: "user", content: "Fix wallpaper config in MainActivity.kt" }];
    for (const [offset, limit] of [[1, 100], [101, 100], [201, 100], [301, 100]]) {
      const id = `oa_${offset}`;
      openaiMsgs.push({
        role: "assistant",
        content: "",
        tool_calls: [
          {
            id,
            type: "function",
            function: {
              name: "read_file",
              arguments: JSON.stringify({ path: "app/MainActivity.kt", offset, limit }),
            },
          },
        ],
      });
      openaiMsgs.push({
        role: "tool",
        tool_call_id: id,
        content: [{ type: "text", text: `chunk ${offset}-${offset + limit - 1}` }],
      });
    }

    const resOa = await fetch(`http://127.0.0.1:${proxyPort}/ns/loop-arr/s/sess-oa/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "gpt-4.1", messages: openaiMsgs }),
    });
    assert.equal(resOa.status, 200);
    assert.equal(resOa.headers.get("x-stateful-mode"), "passthrough-short");
    const oaSent = capturedBodies[0]?.messages ?? [];
    const oaSys = String(oaSent[0]?.content ?? "");
    const oaLast = oaSent[oaSent.length - 1];
    assert.match(oaSys, /\[Loop Guard\].*MainActivity\.kt.*ranges already read: 1-100, 101-200, 201-300, 301-400/);
    assert.match(oaSys, /use grep\/text search/);
    assert.ok(Array.isArray(oaLast?.content));
    const oaTrailingText = oaLast.content.map((p: any) => p.text ?? "").join("\n");
    assert.match(oaTrailingText, /\[Loop Guard\].*MainActivity\.kt/);
    assert.match(oaTrailingText, /use grep\/text search/);

    const anthMsgs: any[] = [{ role: "user", content: "Fix wallpaper config in MainActivity.kt" }];
    for (const [s, e] of [[1, 100], [101, 200], [201, 300], [301, 400]]) {
      const id = `an_${s}`;
      anthMsgs.push({
        role: "assistant",
        content: [{ type: "tool_use", id, name: "read_file", input: { filePath: "app/MainActivity.kt", startLine: s, endLine: e } }],
      });
      anthMsgs.push({
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: [{ type: "text", text: `lines ${s}-${e}` }] }],
      });
    }

    const resAn = await fetch(`http://127.0.0.1:${proxyPort}/ns/loop-arr/s/sess-an/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "claude-sonnet-4", system: "System", messages: anthMsgs }),
    });
    assert.equal(resAn.status, 200);
    assert.equal(resAn.headers.get("x-stateful-mode"), "passthrough-short");
    const anPayload = capturedBodies[1];
    assert.match(String(anPayload?.system ?? ""), /\[Loop Guard\].*MainActivity\.kt.*ranges already read: 1-100, 101-200, 201-300, 301-400/);
    const anLastBlock = anPayload?.messages?.[anPayload.messages.length - 1]?.content?.[0];
    assert.ok(Array.isArray(anLastBlock?.content));
    const anTrailingText = anLastBlock.content.map((p: any) => p.text ?? "").join("\n");
    assert.match(anTrailingText, /\[Loop Guard\].*MainActivity\.kt/);
    assert.match(anTrailingText, /use grep\/text search/);
  } finally {
    await proxy.close();
    await closeServer(mockUpstream);
    repo.close();
  }
});
