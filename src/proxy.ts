import http, { IncomingMessage, ServerResponse } from "node:http";
import { URL } from "node:url";
import { StreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/streamableHttp.js";
import {
  compactEvictedTurns,
  compactOldToolOutput,
  countLeadingBootstrapMessages,
  estimateTokens,
  extractKeywordsForSearch,
  extractUserRequestText,
  formatTurnForSummaryPrompt,
  isScaffoldingUserMessage,
  isToolResultOnlyUserMessage,
  sha256Hex,
  truncateChars,
  truncateHeadTail,
} from "./compactor.js";
import {
  MEMORY_TYPES,
  MemoryRepository,
  MemoryType,
  SessionStateRecord,
} from "./memory.js";
import { createStatefulServer } from "./server.js";
import {
  DynamicToolsConfig,
  McpGroupCatalogEntry,
  ToolFormat,
  buildMcpGroupCatalog,
  detectToolGroup,
  extractForcedToolName,
  extractUsedToolNamesFromMessages,
  listCoreToolNames,
  pruneToolsForRequest,
} from "./tool-pruner.js";
import { renderDashboardHtml } from "./ui.js";

export interface StatefulProxyConfig {
  upstream: string;
  upstreamApiKey?: string;
  defaultNamespace?: string;
  recentMessages?: number;
  recentTokenBudget?: number;
  passThroughTokenBudget?: number;
  contextTokenBudget?: number;
  maxSummaryChars?: number;
  maxOldToolChars?: number;
  summaryModel?: string;
  autoExtractMemories?: boolean;
  rewriteUserPrompt?: boolean;
  promptRewriteTimeoutMs?: number;
  embeddingModel?: string;
  enabled?: boolean;
  requestTimeoutMs?: number;
  dynamicTools?: boolean;
  llmDynamicTools?: boolean;
  llmRetrieval?: boolean;
  maxTools?: number;
  minToolsToFilter?: number;
  minToolsTokenThreshold?: number;
  toolTtlRequests?: number;
  alwaysKeepTools?: string[];
  maxSessionsPerNamespace?: number;
  maxSessionAgeDays?: number;
  autoMaintenanceIntervalMs?: number;
}

export interface StatefulProxyHandle {
  server: http.Server;
  close: () => Promise<void>;
}

interface NormalizedMessage {
  role: string;
  contentText: string;
  msgHash: string;
  tokenEst: number;
  rawJson: string;
}

interface ParsedRoute {
  namespace: string;
  sessionId?: string;
  upstreamPath: string;
  search: string;
}

const DEFAULT_RECENT_MESSAGES = 16;
const DEFAULT_RECENT_TOKEN_BUDGET = 12000;
const DEFAULT_PASSTHROUGH_TOKEN_BUDGET = 4800;
const DEFAULT_CONTEXT_TOKEN_BUDGET = 1800;
const DEFAULT_MAX_SUMMARY_CHARS = 2800;
const DEFAULT_MAX_OLD_TOOL_CHARS = 4800;
const DEFAULT_PROMPT_REWRITE_TIMEOUT_MS = 4000;
const DEFAULT_TIMEOUT_MS = 180_000;
const DEFAULT_MAX_TOOLS = 32;
const DEFAULT_MIN_TOOLS_TO_FILTER = 20;
const DEFAULT_MIN_TOOLS_TOKENS = 2500;
const DEFAULT_TOOL_TTL_REQUESTS = 6;
const DEFAULT_ALWAYS_KEEP_TOOLS: string[] = ["heavy-compressed", "mcp-compressor"];

export function parseProxyRoute(
  rawUrl: string,
  headers: http.IncomingHttpHeaders,
  defaultNamespace = "default",
): ParsedRoute {
  const parsed = new URL(rawUrl, "http://localhost");
  let pathname = parsed.pathname || "/";
  let urlNamespace: string | undefined;
  let urlSession: string | undefined;

  const nsSessionMatch = pathname.match(
    /^\/ns\/([^/]+)\/s\/([^/]+)(\/.*)?$/,
  );
  if (nsSessionMatch) {
    urlNamespace = decodeURIComponent(nsSessionMatch[1]);
    urlSession = decodeURIComponent(nsSessionMatch[2]);
    pathname = nsSessionMatch[3] || "/";
  } else {
    const nsMatch = pathname.match(/^\/ns\/([^/]+)(\/.*)?$/);
    if (nsMatch) {
      urlNamespace = decodeURIComponent(nsMatch[1]);
      pathname = nsMatch[2] || "/";
    } else {
      const sMatch = pathname.match(/^\/s\/([^/]+)(\/.*)?$/);
      if (sMatch) {
        urlSession = decodeURIComponent(sMatch[1]);
        pathname = sMatch[2] || "/";
      }
    }
  }

  const headerNs = firstHeaderValue(headers["x-stateful-namespace"]);
  const headerSession = firstHeaderValue(headers["x-stateful-session"]);

  return {
    namespace: (headerNs || urlNamespace || defaultNamespace).trim() || "default",
    sessionId: (headerSession || urlSession)?.trim() || undefined,
    upstreamPath: pathname.startsWith("/") ? pathname : `/${pathname}`,
    search: parsed.search || "",
  };
}

export function buildUpstreamUrl(
  upstreamBase: string,
  upstreamPath: string,
  search = "",
): string {
  const cleanBase = upstreamBase.replace(/\/+$/, "");
  let cleanPath = upstreamPath.startsWith("/") ? upstreamPath : `/${upstreamPath}`;

  // Prevent /v1/v1/... when upstream already ends with /v1 (standard for 9router).
  if (/\/v1$/i.test(cleanBase) && /^\/v1(\/|$)/i.test(cleanPath)) {
    cleanPath = cleanPath.replace(/^\/v1/i, "") || "/";
  }

  return `${cleanBase}${cleanPath}${search}`;
}

function firstHeaderValue(
  value: string | string[] | undefined,
): string | undefined {
  if (Array.isArray(value)) return value[0];
  return value;
}

function readBodyBuffer(req: IncomingMessage, maxBytes = 25 * 1024 * 1024): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let total = 0;
    req.on("data", (chunk: Buffer) => {
      total += chunk.length;
      if (total > maxBytes) {
        reject(new Error(`Request body exceeded ${maxBytes} bytes limit.`));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => resolve(Buffer.concat(chunks)));
    req.on("error", reject);
  });
}

function extractOpenAIMessageText(msg: any): string {
  const parts: string[] = [];

  if (typeof msg?.content === "string") {
    parts.push(msg.content);
  } else if (Array.isArray(msg?.content)) {
    for (const block of msg.content) {
      if (typeof block === "string") {
        parts.push(block);
      } else if (block && typeof block === "object") {
        if (typeof block.text === "string") parts.push(block.text);
        else if (typeof block.content === "string") parts.push(block.content);
        else if (block.type === "image_url") parts.push("[image]");
      }
    }
  }

  if (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0) {
    const calls = msg.tool_calls.map((tc: any) => {
      const name = tc?.function?.name ?? tc?.name ?? "tool";
      const args = tc?.function?.arguments ?? "";
      return `call:${name}(${truncateChars(String(args), 450)})`;
    });
    parts.push(calls.join(" "));
  }

  if (msg?.tool_call_id) {
    parts.unshift(`[tool_call_id=${msg.tool_call_id}]`);
  }

  return parts.join("\n").trim();
}

function normalizeOpenAIMessages(messages: any[]): NormalizedMessage[] {
  return messages.map((msg) => {
    const role = String(msg?.role || "user");
    const contentText = extractOpenAIMessageText(msg);
    const canonical = JSON.stringify({
      role,
      content: msg?.content ?? null,
      tool_calls: msg?.tool_calls ?? null,
      tool_call_id: msg?.tool_call_id ?? null,
      name: msg?.name ?? null,
    });
    return {
      role,
      contentText,
      msgHash: sha256Hex(canonical),
      tokenEst: estimateTokens(contentText || canonical),
      rawJson: truncateChars(canonical, 1000),
    };
  });
}

function extractAnthropicMessageText(msg: any): string {
  const parts: string[] = [];
  if (typeof msg?.content === "string") {
    parts.push(msg.content);
  } else if (Array.isArray(msg?.content)) {
    for (const block of msg.content) {
      if (!block || typeof block !== "object") continue;
      if (block.type === "text" && typeof block.text === "string") {
        parts.push(block.text);
      } else if (block.type === "image") {
        parts.push("[image]");
      } else if (block.type === "thinking" && typeof block.thinking === "string") {
        parts.push(`[thinking] ${truncateChars(block.thinking, 200)}`);
      } else if (block.type === "tool_use") {
        parts.push(
          `call:${block.name ?? "tool"}(${truncateChars(JSON.stringify(block.input ?? {}), 450)})`,
        );
      } else if (block.type === "tool_result") {
        const resText =
          typeof block.content === "string"
            ? block.content
            : Array.isArray(block.content)
              ? block.content
                  .map((c: any) => (typeof c?.text === "string" ? c.text : ""))
                  .join(" ")
              : JSON.stringify(block.content ?? "");
        parts.push(`[tool_result:${block.tool_use_id ?? ""}] ${resText}`);
      }
    }
  }
  return parts.join("\n").trim();
}

function normalizeAnthropicMessages(messages: any[]): NormalizedMessage[] {
  return messages.map((msg) => {
    const role = String(msg?.role || "user");
    const contentText = extractAnthropicMessageText(msg);
    const canonical = JSON.stringify({
      role,
      content: msg?.content ?? null,
    });
    return {
      role,
      contentText,
      msgHash: sha256Hex(canonical),
      tokenEst: estimateTokens(contentText || canonical),
      rawJson: truncateChars(canonical, 1000),
    };
  });
}

function extractVsCodeSessionLogId(text: string): string | null {
  const match = text.match(/VSCODE_TARGET_SESSION_LOG:\s*([^\r\n]+)/i);
  if (!match) return null;
  const cleaned = match[1].trim().replace(/\\/g, "/").toLowerCase();
  return cleaned.length > 0 ? cleaned : null;
}

function extractWorkspaceInfoTag(text: string): string {
  const match = text.match(/<workspace_info>([\s\S]*?)<\/workspace_info>/i);
  return match ? match[1].replace(/\s+/g, " ").trim().toLowerCase() : "";
}

function sumBootstrapTokens(
  normalized: NormalizedMessage[],
  bootstrapCount: number,
): number {
  if (bootstrapCount <= 0) return 0;
  let total = 0;
  for (let i = 0; i < bootstrapCount; i += 1) {
    total += normalized[i]?.tokenEst ?? 0;
  }
  return total;
}

function extractOpenAISystemText(systemMsgs: any[]): string {
  return systemMsgs.map((m) => extractOpenAIMessageText(m)).filter(Boolean).join("\n");
}

function extractAnthropicSystemText(systemField: unknown): string {
  if (typeof systemField === "string") return systemField;
  if (Array.isArray(systemField)) {
    return systemField
      .map((b: any) => (typeof b === "string" ? b : typeof b?.text === "string" ? b.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

function deriveSessionId(
  namespace: string,
  normalized: NormalizedMessage[],
  explicitSessionId?: string,
  systemText = "",
): string {
  if (explicitSessionId) return explicitSessionId;
  const first = normalized[0];
  if (!first) return `${namespace}:ephemeral`;

  const bootstrapCount = countLeadingBootstrapMessages(normalized);
  const scanCount = Math.max(2, bootstrapCount);
  const logSources = [
    systemText,
    ...normalized.slice(0, scanCount).map((m) => m.contentText),
  ];
  for (const src of logSources) {
    if (!src) continue;
    const logId = extractVsCodeSessionLogId(src);
    if (logId) {
      return `auto-${sha256Hex(`${namespace}\0vscode-log:${logId}`).slice(0, 16)}`;
    }
  }

  if (bootstrapCount > 0) {
    const workspaceTag = normalized
      .slice(0, bootstrapCount)
      .map((m) => extractWorkspaceInfoTag(m.contentText))
      .filter(Boolean)
      .join("|");
    const firstReal = normalized[bootstrapCount];
    const realAnchor = firstReal
      ? (extractUserRequestText(firstReal.contentText) ?? firstReal.msgHash)
      : first.msgHash;
    return `auto-${sha256Hex(`${namespace}\0bootstrap\0${workspaceTag}\0${realAnchor}`).slice(0, 16)}`;
  }

  return `auto-${sha256Hex(`${namespace}\0${first.msgHash}`).slice(0, 16)}`;
}

/**
 * Find the largest safe cut index `cutIdx` in `nonSystem` such that:
 * 1) We keep at least `minRecent` messages (and stay near `recentTokenBudget`).
 * 2) We never orphan a `tool` message from its preceding `assistant(tool_calls)`.
 */
export function findSafeOpenAICutIndex(
  messages: any[],
  normalized: NormalizedMessage[],
  minRecent: number,
  recentTokenBudget: number,
): number {
  const n = messages.length;
  if (n <= minRecent) return 0;

  let keepFrom = Math.max(0, n - minRecent);
  let keptTokens = 0;
  for (let i = keepFrom; i < n; i += 1) {
    keptTokens += normalized[i].tokenEst;
  }

  // Expand backwards while under token budget, capped at maxRecent to prevent
  // small tool-call messages from bloating the kept window to 100+ messages.
  const maxRecent = Math.max(minRecent * 2, minRecent + 8);
  while (
    keepFrom > 0 &&
    n - keepFrom < maxRecent &&
    keptTokens + normalized[keepFrom - 1].tokenEst <= recentTokenBudget
  ) {
    keepFrom -= 1;
    keptTokens += normalized[keepFrom].tokenEst;
  }

  // Move keepFrom backwards until it sits on a clean boundary (never on role==='tool'
  // and never right after an assistant message that has tool_calls).
  while (keepFrom > 0) {
    const curr = messages[keepFrom];
    const prev = messages[keepFrom - 1];
    const currIsTool = String(curr?.role) === "tool";
    const prevHasToolCalls =
      String(prev?.role) === "assistant" &&
      Array.isArray(prev?.tool_calls) &&
      prev.tool_calls.length > 0;
    if (currIsTool || prevHasToolCalls) {
      keepFrom -= 1;
    } else {
      break;
    }
  }

  return keepFrom;
}

function hasAnthropicBlockType(msg: any, blockType: string): boolean {
  return (
    Array.isArray(msg?.content) &&
    msg.content.some((b: any) => b && typeof b === "object" && b.type === blockType)
  );
}

/**
 * Find safe cut index for Anthropic `messages[]` so `assistant(tool_use)`
 * and its following `user(tool_result)` are never split.
 */
export function findSafeAnthropicCutIndex(
  messages: any[],
  normalized: NormalizedMessage[],
  minRecent: number,
  recentTokenBudget: number,
): number {
  const n = messages.length;
  if (n <= minRecent) return 0;

  let keepFrom = Math.max(0, n - minRecent);
  let keptTokens = 0;
  for (let i = keepFrom; i < n; i += 1) {
    keptTokens += normalized[i].tokenEst;
  }

  const maxRecent = Math.max(minRecent * 2, minRecent + 8);
  while (
    keepFrom > 0 &&
    n - keepFrom < maxRecent &&
    keptTokens + normalized[keepFrom - 1].tokenEst <= recentTokenBudget
  ) {
    keepFrom -= 1;
    keptTokens += normalized[keepFrom].tokenEst;
  }

  while (keepFrom > 0) {
    const curr = messages[keepFrom];
    const prev = messages[keepFrom - 1];
    const currHasToolResult = hasAnthropicBlockType(curr, "tool_result");
    const prevHasToolUse =
      String(prev?.role) === "assistant" && hasAnthropicBlockType(prev, "tool_use");
    // Anthropic also requires conversation to start with role === "user"
    const currIsAssistant = String(curr?.role) === "assistant";
    if (currHasToolResult || prevHasToolUse || currIsAssistant) {
      keepFrom -= 1;
    } else {
      break;
    }
  }

  return keepFrom;
}

function capOldOpenAIToolOutputs(
  recentMessages: any[],
  maxOldToolChars: number,
  options?: { protectToolRounds?: number; capLength?: boolean },
): any[] {
  // Never truncate tool results belonging to the latest N tool rounds (default 3),
  // and keep the NEWEST copy of duplicate large outputs (>600 chars) intact so the model
  // never loses visibility into the output it just requested.
  const protectToolRounds = Math.max(1, options?.protectToolRounds ?? 3);
  const capLength = options?.capLength ?? true;
  let protectFromIdx = recentMessages.length;
  let roundsSeen = 0;
  let inToolBatch = false;
  for (let idx = recentMessages.length - 1; idx >= 0; idx -= 1) {
    const isTool = String(recentMessages[idx]?.role) === "tool";
    if (isTool) {
      if (!inToolBatch) {
        roundsSeen += 1;
        inToolBatch = true;
      }
      if (roundsSeen <= protectToolRounds) {
        protectFromIdx = idx;
      } else {
        break;
      }
    } else {
      inToolBatch = false;
    }
  }

  const seenToolHashes = new Map<string, string>();
  const out = recentMessages.slice();
  for (let idx = recentMessages.length - 1; idx >= 0; idx -= 1) {
    const msg = recentMessages[idx];
    if (String(msg?.role) === "tool" && typeof msg?.content === "string") {
      if (msg.content.length > 600) {
        const h = sha256Hex(msg.content.trim());
        const newerId = seenToolHashes.get(h);
        if (newerId) {
          out[idx] = {
            ...msg,
            content: `[Duplicate tool output identical to newer tool_call_id=${newerId} (${msg.content.length} chars omitted — use content below)]`,
          };
          continue;
        }
        seenToolHashes.set(h, String(msg.tool_call_id || `msg_${idx}`));
      }
      if (capLength && idx < protectFromIdx && msg.content.length > maxOldToolChars) {
        out[idx] = {
          ...msg,
          content: compactOldToolOutput(msg.content, maxOldToolChars),
        };
      }
    } else if (String(msg?.role) === "tool" && Array.isArray(msg?.content)) {
      let changed = false;
      const nextParts = msg.content.slice();
      for (let pIdx = msg.content.length - 1; pIdx >= 0; pIdx -= 1) {
        const part = msg.content[pIdx];
        if (part?.type === "text" && typeof part?.text === "string") {
          if (part.text.length > 600) {
            const h = sha256Hex(part.text.trim());
            const newerId = seenToolHashes.get(h);
            if (newerId) {
              changed = true;
              nextParts[pIdx] = {
                ...part,
                text: `[Duplicate tool output identical to newer tool_call_id=${newerId} (${part.text.length} chars omitted — use content below)]`,
              };
              continue;
            }
            seenToolHashes.set(h, String(msg.tool_call_id || `msg_${idx}_${pIdx}`));
          }
          if (capLength && idx < protectFromIdx && part.text.length > maxOldToolChars) {
            changed = true;
            nextParts[pIdx] = {
              ...part,
              text: compactOldToolOutput(part.text, maxOldToolChars),
            };
          }
        }
      }
      if (changed) {
        out[idx] = { ...msg, content: nextParts };
      }
    }
  }
  return out;
}

function capOldAnthropicToolOutputs(
  recentMessages: any[],
  maxOldToolChars: number,
  options?: { protectToolRounds?: number; capLength?: boolean },
): any[] {
  const protectToolRounds = Math.max(1, options?.protectToolRounds ?? 3);
  const capLength = options?.capLength ?? true;
  let protectFromIdx = recentMessages.length;
  let roundsSeen = 0;
  for (let idx = recentMessages.length - 1; idx >= 0; idx -= 1) {
    if (hasAnthropicBlockType(recentMessages[idx], "tool_result")) {
      roundsSeen += 1;
      if (roundsSeen <= protectToolRounds) {
        protectFromIdx = idx;
      } else {
        break;
      }
    }
  }

  const seenToolHashes = new Map<string, string>();
  const out = recentMessages.slice();
  for (let idx = recentMessages.length - 1; idx >= 0; idx -= 1) {
    const msg = recentMessages[idx];
    if (!Array.isArray(msg?.content)) continue;
    let changed = false;
    const nextContent = msg.content.slice();
    for (let bIdx = msg.content.length - 1; bIdx >= 0; bIdx -= 1) {
      const block = msg.content[bIdx];
      if (block?.type === "tool_result" && typeof block?.content === "string") {
        if (block.content.length > 600) {
          const h = sha256Hex(block.content.trim());
          const newerId = seenToolHashes.get(h);
          if (newerId) {
            changed = true;
            nextContent[bIdx] = {
              ...block,
              content: `[Duplicate tool output identical to newer tool_use_id=${newerId} (${block.content.length} chars omitted — use content below)]`,
            };
            continue;
          }
          seenToolHashes.set(h, String(block.tool_use_id || `msg_${idx}_${bIdx}`));
        }
        if (capLength && idx < protectFromIdx && block.content.length > maxOldToolChars) {
          changed = true;
          nextContent[bIdx] = {
            ...block,
            content: compactOldToolOutput(block.content, maxOldToolChars),
          };
        }
      } else if (block?.type === "tool_result" && Array.isArray(block?.content)) {
        let blockChanged = false;
        const nextInner = block.content.slice();
        for (let pIdx = block.content.length - 1; pIdx >= 0; pIdx -= 1) {
          const part = block.content[pIdx];
          if (part?.type === "text" && typeof part?.text === "string") {
            if (part.text.length > 600) {
              const h = sha256Hex(part.text.trim());
              const newerId = seenToolHashes.get(h);
              if (newerId) {
                blockChanged = true;
                nextInner[pIdx] = {
                  ...part,
                  text: `[Duplicate tool output identical to newer tool_use_id=${newerId} (${part.text.length} chars omitted — use content below)]`,
                };
                continue;
              }
              seenToolHashes.set(h, String(block.tool_use_id || `msg_${idx}_${bIdx}_${pIdx}`));
            }
            if (capLength && idx < protectFromIdx && part.text.length > maxOldToolChars) {
              blockChanged = true;
              nextInner[pIdx] = {
                ...part,
                text: compactOldToolOutput(part.text, maxOldToolChars),
              };
            }
          }
        }
        if (blockChanged) {
          changed = true;
          nextContent[bIdx] = { ...block, content: nextInner };
        }
      }
    }
    if (changed) {
      out[idx] = { ...msg, content: nextContent };
    }
  }
  return out;
}

function injectContextIntoOpenAISystem(
  systemMessages: any[],
  contextText: string,
): any[] {
  if (!contextText.trim()) return systemMessages;
  if (systemMessages.length === 0) {
    return [{ role: "system", content: contextText }];
  }

  const first = systemMessages[0];
  let updatedFirst: any;
  if (typeof first?.content === "string") {
    updatedFirst = {
      ...first,
      content: `${first.content}\n\n---\n${contextText}`,
    };
  } else if (Array.isArray(first?.content)) {
    updatedFirst = {
      ...first,
      content: [...first.content, { type: "text", text: `\n\n---\n${contextText}` }],
    };
  } else {
    updatedFirst = {
      ...first,
      content: contextText,
    };
  }

  return [updatedFirst, ...systemMessages.slice(1)];
}

function injectContextIntoAnthropicSystem(
  systemField: unknown,
  contextText: string,
): unknown {
  if (!contextText.trim()) return systemField;
  if (typeof systemField === "string") {
    return systemField.trim()
      ? `${systemField}\n\n---\n${contextText}`
      : contextText;
  }
  if (Array.isArray(systemField)) {
    return [...systemField, { type: "text", text: `\n\n---\n${contextText}` }];
  }
  return contextText;
}

const TRIVIAL_RETRY_REQUEST_RE =
  /^(?:try\s+again|retry|continue|lanjut(?:kan)?|go\s+ahead|proceed|ok(?:ay)?|yes|ya|silakan)[.!?]*$/i;

function extractGoalFromSummary(summary?: string): string | null {
  if (!summary) return null;
  for (const line of summary.split(/\r?\n/)) {
    const m = line.trim().match(/^Goal:\s*(.+)$/i);
    if (m && m[1].trim() && !isScaffoldingUserMessage(m[1].trim())) {
      return m[1].trim();
    }
  }
  return null;
}

function findActiveUserRequest(
  normalized: NormalizedMessage[],
  fallbackSummary?: string,
): { index: number; text: string } | null {
  let trivialFallback: { index: number; text: string } | null = null;

  for (let i = normalized.length - 1; i >= 0; i -= 1) {
    if (normalized[i].role !== "user") continue;
    const extracted = extractUserRequestText(normalized[i].contentText);
    if (extracted) {
      if (TRIVIAL_RETRY_REQUEST_RE.test(extracted.trim())) {
        trivialFallback ??= { index: i, text: extracted };
        continue;
      }
      return { index: i, text: extracted };
    }
  }

  for (let i = normalized.length - 1; i >= 0; i -= 1) {
    if (normalized[i].role !== "user") continue;
    const trimmed = normalized[i].contentText.trim();
    if (
      trimmed &&
      !isScaffoldingUserMessage(trimmed) &&
      !isToolResultOnlyUserMessage(trimmed)
    ) {
      if (TRIVIAL_RETRY_REQUEST_RE.test(trimmed)) {
        trivialFallback ??= { index: i, text: trimmed };
        continue;
      }
      return { index: i, text: trimmed };
    }
  }

  const savedGoal = extractGoalFromSummary(fallbackSummary);
  if (savedGoal) {
    return { index: -1, text: savedGoal };
  }

  return trivialFallback;
}

function findLatestUserQuery(normalized: NormalizedMessage[]): string {
  return (
    findActiveUserRequest(normalized)?.text ??
    normalized[normalized.length - 1]?.contentText ??
    ""
  );
}

function buildRetrievalQuery(
  normalized: NormalizedMessage[],
  activeUser: { index: number; text: string } | null,
): string {
  const rawBase = activeUser?.text ?? findLatestUserQuery(normalized);
  const base =
    rawBase.length > 800
      ? `${rawBase.slice(-800)} ${rawBase.slice(0, 600)}`
      : rawBase;
  const baseTerms = extractKeywordsForSearch(base, 12)
    .split(/\s+/)
    .filter(Boolean);
  if (baseTerms.length >= 3) {
    return base;
  }

  const seen = new Set(baseTerms.map((t) => t.toLowerCase()));
  const extra: string[] = [];
  const startIdx = (activeUser?.index ?? normalized.length) - 1;
  let inspected = 0;

  for (let i = startIdx; i >= 0 && inspected < 4 && extra.length < 10; i -= 1) {
    const msg = normalized[i];
    const text = msg.contentText.trim();
    if (!text) continue;
    if (msg.role === "user" && isScaffoldingUserMessage(text)) continue;
    if (msg.role === "assistant" && /^call:/.test(text)) continue;
    if (
      msg.role === "tool" &&
      !/\b(error|failed|exception|enoent|econnrefused|fatal|400|401|403|404|500)\b/i.test(text)
    ) {
      continue;
    }

    inspected += 1;
    const cleaned =
      msg.role === "user" ? extractUserRequestText(text) ?? text : text;
    for (const term of extractKeywordsForSearch(cleaned, 6).split(/\s+/)) {
      if (!term) continue;
      const lower = term.toLowerCase();
      if (seen.has(lower)) continue;
      seen.add(lower);
      extra.push(term);
      if (extra.length >= 10) break;
    }
  }

  return extra.length > 0 ? `${base} ${extra.join(" ")}`.trim() : base;
}

function appendActiveRequestToContext(
  contextText: string,
  activeRequestText: string,
  maxChars = 2200,
): string {
  const clean = truncateHeadTail(activeRequestText.replace(/[ \t]+/g, " "), maxChars);
  if (!clean) return contextText;
  const activeBlock = `[Active User Request]\n${clean}`;
  return contextText.trim() ? `${contextText}\n\n${activeBlock}` : activeBlock;
}

function findActiveTurnStartIndex(messages: any[], format: ToolFormat): number {
  for (let i = messages.length - 1; i >= 0; i -= 1) {
    const msg = messages[i];
    if (!msg || typeof msg !== "object") continue;
    if (String(msg.role) !== "user") continue;
    if (format === "anthropic" && hasAnthropicBlockType(msg, "tool_result")) continue;
    return i;
  }
  return -1;
}

function sliceActiveTurnMessages(messages: any[], format: ToolFormat): any[] {
  const turnStartIdx = findActiveTurnStartIndex(messages, format);
  return turnStartIdx >= 0 ? messages.slice(turnStartIdx + 1) : messages;
}

function forEachToolCallInMessages(
  messages: any[],
  format: ToolFormat,
  visitor: (name: string, rawArgs: unknown) => void,
): void {
  const emit = (rawName: unknown, rawArgs: unknown): void => {
    if (typeof rawName !== "string" || !rawName.trim()) return;
    visitor(rawName.trim(), rawArgs);
  };

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    if (format === "openai-chat" && Array.isArray(msg.tool_calls)) {
      for (const tc of msg.tool_calls) {
        emit(tc?.function?.name ?? tc?.name, tc?.function?.arguments ?? tc?.arguments ?? "");
      }
    } else if (format === "anthropic" && Array.isArray(msg.content)) {
      for (const block of msg.content) {
        if (block?.type === "tool_use") {
          emit(block.name, block.input ?? {});
        }
      }
    } else if (format === "openai-responses" && msg.type === "function_call") {
      emit(msg.name, msg.arguments ?? {});
    }
  }
}

function parseToolArgsObject(rawArgs: unknown): Record<string, any> | null {
  if (rawArgs && typeof rawArgs === "object" && !Array.isArray(rawArgs)) {
    return rawArgs as Record<string, any>;
  }
  if (typeof rawArgs === "string") {
    const trimmed = rawArgs.trim();
    if (trimmed.startsWith("{")) {
      try {
        const parsed = JSON.parse(trimmed);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          return parsed as Record<string, any>;
        }
      } catch {
        return null;
      }
    }
  }
  return null;
}

function extractToolTargetBasename(argsObj: Record<string, any> | null): string | null {
  if (!argsObj) return null;
  const rawPath =
    argsObj.filePath ?? argsObj.path ?? argsObj.file_path ?? argsObj.target_file;
  if (typeof rawPath !== "string" || !rawPath.trim()) return null;
  const parts = rawPath.trim().split(/[\\/]+/).filter(Boolean);
  return parts[parts.length - 1] ?? rawPath.trim();
}

function extractToolLineRange(argsObj: Record<string, any> | null): string {
  if (!argsObj) return "";
  const startLine = argsObj.startLine ?? argsObj.start_line;
  const endLine = argsObj.endLine ?? argsObj.end_line;
  if (startLine !== undefined || endLine !== undefined) {
    return `${startLine ?? "?"}-${endLine ?? "?"}`;
  }
  const offset = argsObj.offset;
  const limit = argsObj.limit;
  if (typeof offset === "number" && Number.isFinite(offset)) {
    const end =
      typeof limit === "number" && Number.isFinite(limit) && limit > 0
        ? offset + limit - 1
        : "?";
    return `${offset}-${end}`;
  }
  return "";
}

function summarizeToolCallLabel(name: string, rawArgs: unknown): string {
  const argsObj = parseToolArgsObject(rawArgs);
  const target = extractToolTargetBasename(argsObj);
  if (target) {
    const rangeStr = extractToolLineRange(argsObj);
    const range = rangeStr ? `:${rangeStr}` : "";
    return `${name}(${target}${range})`;
  }
  if (argsObj && typeof argsObj.command === "string" && argsObj.command.trim()) {
    return `${name}(${truncateChars(argsObj.command.replace(/\s+/g, " "), 55)})`;
  }
  if (argsObj && typeof argsObj.query === "string" && argsObj.query.trim()) {
    return `${name}(${truncateChars(argsObj.query.replace(/\s+/g, " "), 45)})`;
  }
  const normArgs =
    typeof rawArgs === "string"
      ? rawArgs.replace(/\s+/g, " ").trim()
      : JSON.stringify(rawArgs ?? {});
  return `${name}(${truncateChars(normArgs || "{}", 50)})`;
}

function buildEvictedTurnToolsNotice(
  messages: any[],
  cutIdx: number,
  format: ToolFormat,
): string {
  if (cutIdx <= 0) return "";
  const turnStartIdx = findActiveTurnStartIndex(messages, format);
  const sliceStart = turnStartIdx >= 0 ? turnStartIdx + 1 : 0;
  if (cutIdx <= sliceStart) return "";

  const evictedTurnMsgs = messages.slice(sliceStart, cutIdx);
  const counts = new Map<string, number>();
  const order: string[] = [];

  forEachToolCallInMessages(evictedTurnMsgs, format, (name, rawArgs) => {
    const label = summarizeToolCallLabel(name, rawArgs);
    const prev = counts.get(label) ?? 0;
    if (prev === 0) order.push(label);
    counts.set(label, prev + 1);
  });

  if (order.length === 0) return "";

  const recentEntries = order.slice(-14).map((label) => {
    const c = counts.get(label) ?? 1;
    return c > 1 ? `${label} x${c}` : label;
  });
  return `[Turn Executed Tools] Already run earlier in this active turn (before recent window): ${truncateChars(recentEntries.join(", "), 750)}. Do NOT repeat or re-slice already-read files (use grep/search for specific symbols) unless a file was modified.`;
}

function detectToolLoopWarning(messages: any[], format: ToolFormat): string {
  // Scope to current active user turn so normal multi-turn tool chains don't accumulate,
  // while still seeing calls evicted from the compressed recent slice.
  const activeSlice = sliceActiveTurnMessages(messages, format);

  let toolRounds = 0;
  let inResponsesCallRun = false;
  for (const msg of activeSlice) {
    if (!msg || typeof msg !== "object") {
      inResponsesCallRun = false;
      continue;
    }
    if (format === "openai-chat") {
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0) {
        toolRounds += 1;
      }
    } else if (format === "anthropic") {
      if (hasAnthropicBlockType(msg, "tool_use")) {
        toolRounds += 1;
      }
    } else if (format === "openai-responses") {
      if (msg.type === "function_call") {
        if (!inResponsesCallRun) {
          toolRounds += 1;
          inResponsesCallRun = true;
        }
      } else {
        inResponsesCallRun = false;
      }
    }
  }
  if (toolRounds < 2) return "";

  const nameCounts = new Map<string, number>();
  const exactCounts = new Map<string, { name: string; count: number }>();
  const targetCounts = new Map<
    string,
    { name: string; target: string; count: number; ranges: string[] }
  >();

  forEachToolCallInMessages(activeSlice, format, (name, rawArgs) => {
    nameCounts.set(name, (nameCounts.get(name) ?? 0) + 1);
    const normArgs =
      typeof rawArgs === "string"
        ? rawArgs.replace(/\s+/g, " ").trim()
        : JSON.stringify(rawArgs ?? {});
    const key = `${name}\0${normArgs}`;
    const prev = exactCounts.get(key);
    if (prev) {
      prev.count += 1;
    } else {
      exactCounts.set(key, { name, count: 1 });
    }

    const argsObj = parseToolArgsObject(rawArgs);
    const target = extractToolTargetBasename(argsObj);
    if (target) {
      const rangeStr = extractToolLineRange(argsObj);
      const targetKey = `${name}\0${target}`;
      const prevTarget = targetCounts.get(targetKey);
      if (prevTarget) {
        prevTarget.count += 1;
        if (rangeStr && !prevTarget.ranges.includes(rangeStr) && prevTarget.ranges.length < 8) {
          prevTarget.ranges.push(rangeStr);
        }
      } else {
        targetCounts.set(targetKey, {
          name,
          target,
          count: 1,
          ranges: rangeStr ? [rangeStr] : [],
        });
      }
    }
  });

  let topExactName = "";
  let topExactCount = 0;
  for (const entry of exactCounts.values()) {
    if (entry.count > topExactCount) {
      topExactName = entry.name;
      topExactCount = entry.count;
    }
  }
  if (topExactCount >= 3) {
    return `[Loop Guard] You called "${topExactName}" with identical arguments ${topExactCount} times in this turn. Stop repeating the exact same call, check previous outputs, and move forward or answer the user directly.`;
  }

  let topTarget: { name: string; target: string; count: number; ranges: string[] } | null = null;
  for (const entry of targetCounts.values()) {
    if (!topTarget || entry.count > topTarget.count) {
      topTarget = entry;
    }
  }
  if (topTarget && topTarget.count >= 4) {
    const totalForTool = nameCounts.get(topTarget.name) ?? topTarget.count;
    const rangeDetail =
      topTarget.ranges.length > 0 ? ` (ranges already read: ${topTarget.ranges.join(", ")})` : "";
    const guidance = /read|view|open|cat/i.test(topTarget.name)
      ? `Stop re-reading "${topTarget.target}" by line ranges — use grep/text search (e.g. grep_search or codebase search) to locate the exact symbol/line, or apply your edits / answer the user directly.`
      : `Stop repeating calls on "${topTarget.target}" — apply your edits now or answer the user directly.`;
    return `[Loop Guard] You already called "${topTarget.name}" on "${topTarget.target}" ${topTarget.count} times${rangeDetail} (${totalForTool}x ${topTarget.name} total in this turn). ${guidance}`;
  }

  let topTool = "";
  let topCount = 0;
  for (const [name, count] of nameCounts.entries()) {
    if (count > topCount) {
      topTool = name;
      topCount = count;
    }
  }
  if (topCount < 8) return "";

  const repeatedTargets = Array.from(targetCounts.values())
    .filter((t) => t.name === topTool && t.count >= 2)
    .sort((a, b) => b.count - a.count)
    .slice(0, 4)
    .map((t) => `${t.target} (${t.count}x)`);
  const targetNote =
    repeatedTargets.length > 0 ? ` [repeated targets: ${repeatedTargets.join(", ")}]` : "";
  return `[Loop Guard] You called "${topTool}" ${topCount} times in this turn${targetNote}. Batch remaining commands or synthesize what you already observed before running more probes.`;
}

const TOOL_ERROR_RE =
  /\b(CommandNotFoundException|ObjectNotFound|BUILD FAILED|FAILURE:|INSTALL_FAILED_\w+|Exit Code:\s*[1-9]\d*|ERROR:\s*[1-9]\d*|is not recognized as the name of a cmdlet|permission denied|ENOENT|cannot find path|Unresolved reference)\b/i;

function extractTrailingToolTexts(messages: any[], format: ToolFormat): string[] {
  const activeSlice = sliceActiveTurnMessages(messages, format);
  const trailing: string[] = [];
  for (let i = activeSlice.length - 1; i >= 0; i -= 1) {
    const msg = activeSlice[i];
    if (!msg || typeof msg !== "object") break;
    const role = String(msg.role || "");
    if (format === "openai-chat" && role === "tool") {
      trailing.unshift(extractOpenAIMessageText(msg));
    } else if (
      format === "anthropic" &&
      role === "user" &&
      hasAnthropicBlockType(msg, "tool_result")
    ) {
      trailing.unshift(extractAnthropicMessageText(msg));
    } else if (format === "openai-responses" && msg.type === "function_call_output") {
      trailing.unshift(String(msg.output ?? ""));
    } else {
      break;
    }
  }
  return trailing;
}

function detectGroundingWarning(messages: any[], format: ToolFormat): string {
  const trailing = extractTrailingToolTexts(messages, format);
  if (trailing.length === 0) return "";

  let sawEmpty = false;
  let sawError = false;
  for (const raw of trailing) {
    const stripped = raw
      .replace(/^\[tool_call_id=[^\]]*\]\s*/i, "")
      .replace(/^\[tool_result:[^\]]*\]\s*/i, "")
      .replace(/```[\s\S]*?```/g, "")
      .trim();
    if (!stripped || /^\(no output\)$/i.test(stripped)) {
      sawEmpty = true;
    }
    if (TOOL_ERROR_RE.test(stripped) || TOOL_ERROR_RE.test(raw)) {
      sawError = true;
    }
  }

  if (sawError) {
    return '[Grounding Guard] The latest tool/command output reported an error or failure. Do NOT claim the build, install, test, or fix succeeded until a follow-up check outputs explicit verified success.';
  }
  if (sawEmpty) {
    return '[Grounding Guard] The latest tool/command returned "(no output)" or empty stdout. Do NOT assume it succeeded — verify explicit build/install/check output (e.g. dumpsys, exit status, or reading the file) before claiming completion.';
  }
  return "";
}

function buildPassthroughExtraContext(options: {
  repository: MemoryRepository;
  namespace: string;
  sessionId?: string;
  normalized: NormalizedMessage[];
  recentSlice: any[];
  format: ToolFormat;
  hiddenGroupsNotice: string;
  contextTokenBudget: number;
  extraRetrievalKeywords?: string;
}): { extraContext: string; loopWarning: string } {
  const isInternalSummarizer = options.normalized.some(
    (m) =>
      m.role === "user" &&
      /^Your task is to create a comprehensive, detailed summary of the entire conversation\b/i.test(
        m.contentText.trim(),
      ),
  );
  if (isInternalSummarizer) {
    return { extraContext: "", loopWarning: "" };
  }

  const loop = detectToolLoopWarning(options.recentSlice, options.format);
  const grounding = detectGroundingWarning(options.recentSlice, options.format);
  let memText = "";
  if (options.normalized.length > 0) {
    const savedSummary = options.sessionId
      ? options.repository.getSessionState(options.namespace, options.sessionId)?.summary
      : undefined;
    const activeUser = findActiveUserRequest(options.normalized, savedSummary);
    const baseQuery = buildRetrievalQuery(options.normalized, activeUser);
    const query = options.extraRetrievalKeywords
      ? `${baseQuery} ${options.extraRetrievalKeywords}`.trim()
      : baseQuery;
    if (query.trim()) {
      const pack = options.repository.buildContextPack({
        namespace: options.namespace,
        sessionId: options.sessionId,
        query,
        maxTokens: Math.min(options.contextTokenBudget, 900),
        memoryLimit: 5,
        turnLimit: 0,
        taskLimit: 3,
      });
      if (pack.hasSummary || pack.memoriesCount > 0 || pack.hasCheckpoint || pack.tasksCount > 0) {
        memText = pack.text;
      }
    }
  }
  return {
    extraContext: joinContextSections(memText, options.hiddenGroupsNotice, loop, grounding),
    loopWarning: loop,
  };
}

function joinContextSections(...sections: string[]): string {
  return sections.map((s) => s.trim()).filter(Boolean).join("\n\n");
}

function appendTrailingWarningToMessages(
  messages: any[],
  format: ToolFormat,
  warning: string,
): any[] {
  const trimmed = warning.trim();
  if (!trimmed || messages.length === 0) return messages;
  const lastIdx = messages.length - 1;
  const last = messages[lastIdx];
  if (!last || typeof last !== "object") return messages;

  const out = messages.slice();
  if (format === "openai-chat") {
    const role = String(last.role);
    if (role === "tool" || role === "user") {
      if (typeof last.content === "string") {
        out[lastIdx] = { ...last, content: `${last.content}\n\n---\n${trimmed}` };
        return out;
      }
      if (Array.isArray(last.content)) {
        out[lastIdx] = {
          ...last,
          content: [...last.content, { type: "text", text: `\n\n---\n${trimmed}` }],
        };
        return out;
      }
    }
    return messages;
  }

  if (format === "anthropic" && String(last.role) === "user") {
    if (typeof last.content === "string") {
      out[lastIdx] = { ...last, content: `${last.content}\n\n---\n${trimmed}` };
      return out;
    }
    if (Array.isArray(last.content)) {
      const nextContent = last.content.slice();
      for (let i = nextContent.length - 1; i >= 0; i -= 1) {
        const block = nextContent[i];
        if (
          (block?.type === "tool_result" || block?.type === "text") &&
          typeof block?.content === "string"
        ) {
          nextContent[i] = { ...block, content: `${block.content}\n\n---\n${trimmed}` };
          out[lastIdx] = { ...last, content: nextContent };
          return out;
        }
        if (block?.type === "tool_result" && Array.isArray(block?.content)) {
          nextContent[i] = {
            ...block,
            content: [...block.content, { type: "text", text: `\n\n---\n${trimmed}` }],
          };
          out[lastIdx] = { ...last, content: nextContent };
          return out;
        }
        if (block?.type === "text" && typeof block?.text === "string") {
          nextContent[i] = { ...block, text: `${block.text}\n\n---\n${trimmed}` };
          out[lastIdx] = { ...last, content: nextContent };
          return out;
        }
      }
    }
    return messages;
  }

  if (format === "openai-responses") {
    if (last.type === "function_call_output" && typeof last.output === "string") {
      out[lastIdx] = { ...last, output: `${last.output}\n\n---\n${trimmed}` };
      return out;
    }
    if (String(last.role) === "user") {
      if (typeof last.content === "string") {
        out[lastIdx] = { ...last, content: `${last.content}\n\n---\n${trimmed}` };
        return out;
      }
      if (Array.isArray(last.content)) {
        out[lastIdx] = {
          ...last,
          content: [...last.content, { type: "input_text", text: `\n\n---\n${trimmed}` }],
        };
        return out;
      }
    }
  }

  return messages;
}

function buildForwardHeaders(
  reqHeaders: http.IncomingHttpHeaders,
  upstreamApiKey?: string,
  isAnthropic = false,
): Record<string, string> {
  const out: Record<string, string> = {};
  const hopByHop = new Set([
    "host",
    "connection",
    "content-length",
    "accept-encoding",
    "transfer-encoding",
    "keep-alive",
    "proxy-connection",
    "upgrade",
    "expect",
    "x-stateful-namespace",
    "x-stateful-session",
    "x-stateful-upstream",
    "x-stateful-bypass",
    "x-stateful-bypass-tools",
  ]);

  for (const [k, v] of Object.entries(reqHeaders)) {
    const lower = k.toLowerCase();
    if (hopByHop.has(lower) || v === undefined) continue;
    out[k] = Array.isArray(v) ? v.join(", ") : v;
  }

  if (upstreamApiKey) {
    if (isAnthropic && !out["x-api-key"] && !out["authorization"] && !out["Authorization"]) {
      out["x-api-key"] = upstreamApiKey;
    } else if (!out["authorization"] && !out["Authorization"] && !out["x-api-key"]) {
      out["authorization"] = `Bearer ${upstreamApiKey}`;
    }
  }

  return out;
}

const inFlightSummaryRefinements = new Set<string>();
const inFlightEmbeddingBackfills = new Set<string>();
const queryEmbeddingCache = new Map<string, number[]>();
const MAX_EMBEDDING_CACHE = 256;
const VALID_MEMORY_TYPES = new Set<string>(MEMORY_TYPES);

async function fetchEmbeddingVector(options: {
  upstreamBase: string;
  upstreamApiKey?: string;
  embeddingModel?: string;
  text: string;
  headers?: Record<string, string>;
  timeoutMs?: number;
}): Promise<number[] | undefined> {
  const model = options.embeddingModel?.trim();
  const cleanText = options.text.trim();
  if (!model || !cleanText) return undefined;

  const cacheKey = `${model}\0${cleanText}`;
  const cached = queryEmbeddingCache.get(cacheKey);
  if (cached) {
    queryEmbeddingCache.delete(cacheKey);
    queryEmbeddingCache.set(cacheKey, cached);
    return cached;
  }

  const target = buildUpstreamUrl(options.upstreamBase, "/v1/embeddings");
  const reqHeaders: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options.headers?.["authorization"]) {
    reqHeaders["authorization"] = options.headers["authorization"];
  } else if (options.headers?.["Authorization"]) {
    reqHeaders["authorization"] = options.headers["Authorization"];
  } else if (options.headers?.["x-api-key"]) {
    reqHeaders["authorization"] = `Bearer ${options.headers["x-api-key"]}`;
  } else if (options.upstreamApiKey) {
    reqHeaders["authorization"] = `Bearer ${options.upstreamApiKey}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 1500);
  try {
    const res = await fetch(target, {
      method: "POST",
      headers: reqHeaders,
      signal: controller.signal,
      body: JSON.stringify({
        model,
        input: truncateChars(cleanText, 2000),
      }),
    });
    if (!res.ok) return undefined;
    const data = (await res.json()) as any;
    const vec = data?.data?.[0]?.embedding;
    if (!Array.isArray(vec) || vec.length === 0 || typeof vec[0] !== "number") {
      return undefined;
    }
    const cleanVec = vec.filter(
      (v: unknown): v is number => typeof v === "number" && Number.isFinite(v),
    );
    if (cleanVec.length === 0) return undefined;

    if (queryEmbeddingCache.size >= MAX_EMBEDDING_CACHE) {
      const oldestKey = queryEmbeddingCache.keys().next().value;
      if (oldestKey !== undefined) {
        queryEmbeddingCache.delete(oldestKey);
      }
    }
    queryEmbeddingCache.set(cacheKey, cleanVec);
    return cleanVec;
  } catch {
    return undefined;
  } finally {
    clearTimeout(timer);
  }
}

function scheduleMemoryEmbeddingBackfill(options: {
  repository: MemoryRepository;
  upstreamBase: string;
  upstreamApiKey?: string;
  embeddingModel?: string;
  limit?: number;
}): void {
  const model = options.embeddingModel?.trim();
  if (!model) return;
  const lockKey = `${options.upstreamBase}\0${model}`;
  if (inFlightEmbeddingBackfills.has(lockKey)) return;

  const missing = options.repository.listMemoriesMissingEmbedding(options.limit ?? 15);
  if (missing.length === 0) return;

  inFlightEmbeddingBackfills.add(lockKey);
  void (async () => {
    try {
      for (const item of missing) {
        const text =
          item.tags.length > 0
            ? `${item.content}\nTags: ${item.tags.join(", ")}`
            : item.content;
        const vec = await fetchEmbeddingVector({
          upstreamBase: options.upstreamBase,
          upstreamApiKey: options.upstreamApiKey,
          embeddingModel: model,
          text,
          timeoutMs: 8000,
        });
        if (vec) {
          options.repository.setMemoryEmbedding(item.id, vec);
        }
      }
    } catch {
      // Best-effort background embedding backfill
    } finally {
      inFlightEmbeddingBackfills.delete(lockKey);
    }
  })();
}

function parseExtractedMemories(rawText: string): {
  cleanSummary: string;
  extracted: Array<{
    type: MemoryType;
    key?: string;
    content: string;
    tags?: string[];
  }>;
} {
  const match = rawText.match(/<memories>([\s\S]*?)<\/memories>/i);
  if (!match) {
    return { cleanSummary: rawText.trim(), extracted: [] };
  }
  const cleanSummary = rawText.replace(/<memories>[\s\S]*?<\/memories>/gi, "").trim();
  let jsonBody = match[1].trim();
  jsonBody = jsonBody.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  const extracted: Array<{
    type: MemoryType;
    key?: string;
    content: string;
    tags?: string[];
  }> = [];
  try {
    const parsed = JSON.parse(jsonBody);
    if (Array.isArray(parsed)) {
      for (const item of parsed.slice(0, 5)) {
        if (!item || typeof item !== "object") continue;
        const rawType = typeof item.type === "string" ? item.type.trim().toLowerCase() : "fact";
        const type: MemoryType = VALID_MEMORY_TYPES.has(rawType)
          ? (rawType as MemoryType)
          : "fact";
        const content = typeof item.content === "string" ? item.content.trim() : "";
        if (!content || content.length < 6) continue;
        const key =
          typeof item.key === "string" && item.key.trim()
            ? item.key.trim().slice(0, 80)
            : undefined;
        const tags = Array.isArray(item.tags)
          ? item.tags
              .filter((t: unknown): t is string => typeof t === "string" && t.trim().length > 0)
              .slice(0, 6)
          : undefined;
        extracted.push({ type, key, content: truncateChars(content, 500), tags });
      }
    }
  } catch {
    // Ignore invalid JSON from LLM
  }
  return { cleanSummary, extracted };
}

function parseExtractedCheckpoint(rawText: string): {
  cleanSummary: string;
  checkpoint: {
    summary: string;
    nextSteps?: string[];
    activeFiles?: string[];
    blockers?: string[];
  } | null;
} {
  const match = rawText.match(/<checkpoint>([\s\S]*?)<\/checkpoint>/i);
  if (!match) {
    return { cleanSummary: rawText.trim(), checkpoint: null };
  }
  const cleanSummary = rawText.replace(/<checkpoint>[\s\S]*?<\/checkpoint>/gi, "").trim();
  let jsonBody = match[1].trim();
  jsonBody = jsonBody.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "").trim();

  try {
    const parsed = JSON.parse(jsonBody);
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
      const summary = typeof parsed.summary === "string" ? parsed.summary.trim() : "";
      if (summary.length >= 12) {
        const cleanList = (arr: unknown, max: number): string[] | undefined => {
          if (!Array.isArray(arr)) return undefined;
          const items = arr
            .filter((v): v is string => typeof v === "string" && v.trim().length > 0)
            .map((v) => truncateChars(v.trim(), 240))
            .slice(0, max);
          return items.length > 0 ? items : undefined;
        };
        const nextSteps = cleanList(parsed.nextSteps, 6);
        const activeFiles = cleanList(parsed.activeFiles, 10);
        const blockers = cleanList(parsed.blockers, 5);
        if (nextSteps || activeFiles || blockers) {
          return {
            cleanSummary,
            checkpoint: {
              summary: truncateChars(summary, 500),
              nextSteps,
              activeFiles,
              blockers,
            },
          };
        }
      }
    }
  } catch {
    // Ignore invalid JSON from LLM
  }
  return { cleanSummary, checkpoint: null };
}

function extractSummaryResponseText(data: any): string {
  const msgContent = data?.choices?.[0]?.message?.content;
  if (typeof msgContent === "string" && msgContent.trim()) {
    return msgContent.trim();
  }
  if (Array.isArray(msgContent)) {
    const joined = msgContent
      .map((b: any) =>
        typeof b === "string" ? b : typeof b?.text === "string" ? b.text : "",
      )
      .join("")
      .trim();
    if (joined) return joined;
  }
  if (typeof data?.output_text === "string" && data.output_text.trim()) {
    return data.output_text.trim();
  }
  if (Array.isArray(data?.content)) {
    const joined = data.content
      .map((b: any) => (b?.type === "text" && typeof b?.text === "string" ? b.text : ""))
      .join("")
      .trim();
    if (joined) return joined;
  }
  return "";
}

function extractRewriteCandidate(text: string): {
  inner: string;
  apply: (rewritten: string) => string;
} | null {
  const userReqMatch = text.match(/<userRequest>([\s\S]*?)<\/userRequest>/i);
  if (userReqMatch) {
    const inner = userReqMatch[1].trim();
    if (!inner) return null;
    return {
      inner,
      apply: (rewritten: string) =>
        text.replace(
          /<userRequest>[\s\S]*?<\/userRequest>/i,
          `<userRequest>\n${rewritten}\n</userRequest>`,
        ),
    };
  }
  if (isScaffoldingUserMessage(text)) return null;
  const trimmed = text.trim();
  if (!trimmed || trimmed.startsWith("[Active User Request]")) return null;
  return {
    inner: trimmed,
    apply: (rewritten: string) => rewritten,
  };
}

function shouldSkipPromptRewrite(text: string): boolean {
  const trimmed = text.trim();
  if (trimmed.length < 10 || trimmed.length > 4000) return true;
  if (/^[\[{]/.test(trimmed)) return true;
  const fenceMatches = trimmed.match(/```[\s\S]*?```/g);
  if (fenceMatches) {
    const fenceChars = fenceMatches.reduce((sum, b) => sum + b.length, 0);
    if (fenceChars > trimmed.length * 0.65) return true;
  }
  if (trimmed.split(/\r?\n/).length > 15) return true;
  return false;
}

function isValidPromptRewrite(original: string, rewritten: string): boolean {
  const cleanOrig = original.trim();
  const cleanNew = rewritten.trim();
  if (!cleanNew || cleanNew === cleanOrig) return false;
  if (cleanNew.length > cleanOrig.length * 1.8 + 40) return false;
  if (cleanNew.length < cleanOrig.length * 0.35) return false;
  const origTicks = cleanOrig.match(/`[^`\n]+`/g) ?? [];
  for (const tick of origTicks) {
    if (!cleanNew.includes(tick)) return false;
  }
  return true;
}

function buildHelperAuthHeaders(
  headers: Record<string, string>,
  upstreamApiKey?: string,
): Record<string, string> {
  const reqHeaders: Record<string, string> = {
    "content-type": "application/json",
  };
  if (headers["authorization"]) {
    reqHeaders["authorization"] = headers["authorization"];
  } else if (headers["Authorization"]) {
    reqHeaders["authorization"] = headers["Authorization"];
  } else if (headers["x-api-key"]) {
    reqHeaders["authorization"] = `Bearer ${headers["x-api-key"]}`;
  } else if (upstreamApiKey) {
    reqHeaders["authorization"] = `Bearer ${upstreamApiKey}`;
  }
  return reqHeaders;
}

async function rewriteTextWithHelperModel(options: {
  upstreamBase: string;
  upstreamApiKey?: string;
  headers: Record<string, string>;
  summaryModel: string;
  timeoutMs: number;
  text: string;
}): Promise<{ text: string; status: "rewritten" | "unchanged" | "fallback"; reason?: string }> {
  const target = buildUpstreamUrl(options.upstreamBase, "/v1/chat/completions");
  const reqHeaders = buildHelperAuthHeaders(options.headers, options.upstreamApiKey);

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  try {
    const res = await fetch(target, {
      method: "POST",
      headers: reqHeaders,
      signal: controller.signal,
      body: JSON.stringify({
        model: options.summaryModel,
        stream: false,
        temperature: 0,
        max_tokens: Math.min(1800, Math.max(512, Math.ceil(options.text.length * 0.8))),
        messages: [
          {
            role: "system",
            content:
              "Fix spelling typos, spacing, and rough phrasing in the user's prompt so it reads clearly in the same language (Indonesian/English/mixed). Preserve exact meaning, intent, code blocks, backticks, file paths, symbol names, numbers, URLs, flags, and commands verbatim. Output ONLY the corrected prompt text without quotes, commentary, or answering the prompt.",
          },
          { role: "user", content: options.text },
        ],
      }),
    });
    if (!res.ok) return { text: options.text, status: "fallback", reason: `HTTP ${res.status}` };
    const data = (await res.json()) as any;
    const rawOut = extractSummaryResponseText(data);
    if (!rawOut) return { text: options.text, status: "fallback", reason: "empty response" };
    const cleaned = rawOut.trim();
    if (cleaned === options.text.trim()) {
      return { text: options.text, status: "unchanged" };
    }
    if (!isValidPromptRewrite(options.text, cleaned)) {
      return { text: options.text, status: "fallback", reason: "validation rejected" };
    }
    return { text: cleaned, status: "rewritten" };
  } catch (err) {
    const reason =
      err instanceof Error && err.name === "AbortError"
        ? `timeout >${options.timeoutMs}ms`
        : err instanceof Error
          ? truncateChars(err.message, 80)
          : "error";
    return { text: options.text, status: "fallback", reason };
  } finally {
    clearTimeout(timer);
  }
}

async function maybeRewriteLastUserPrompt(options: {
  messages: any[];
  format: ToolFormat;
  enabled: boolean;
  summaryModel?: string;
  namespace?: string;
  sessionId?: string;
  upstreamBase: string;
  upstreamApiKey?: string;
  headers: Record<string, string>;
  timeoutMs: number;
  diagHeaders: Record<string, string>;
}): Promise<{
  messages: any[];
  modified: boolean;
  rewriteStatus: string;
  rewriteNote: string;
}> {
  const { messages, format, enabled, summaryModel, diagHeaders } = options;
  const noop = { messages, modified: false, rewriteStatus: "", rewriteNote: "" };
  if (!enabled || !summaryModel || messages.length === 0) {
    return noop;
  }
  if (options.headers["x-stateful-bypass-rewrite"] === "1") {
    return noop;
  }

  const lastIdx = messages.length - 1;
  const lastMsg = messages[lastIdx];
  if (!lastMsg || typeof lastMsg !== "object" || String(lastMsg.role) !== "user") {
    return noop;
  }
  if (format === "anthropic" && hasAnthropicBlockType(lastMsg, "tool_result")) {
    return noop;
  }

  let candidate: { inner: string; apply: (rewritten: string) => string } | null = null;
  let buildUpdatedMessages: ((rewritten: string) => any[]) | null = null;

  if (typeof lastMsg.content === "string") {
    candidate = extractRewriteCandidate(lastMsg.content);
    if (candidate) {
      const c = candidate;
      buildUpdatedMessages = (rewritten: string) => {
        const next = messages.slice();
        next[lastIdx] = { ...lastMsg, content: c.apply(rewritten) };
        return next;
      };
    }
  } else if (Array.isArray(lastMsg.content)) {
    let targetBlockIdx = -1;
    for (let i = lastMsg.content.length - 1; i >= 0; i -= 1) {
      const b = lastMsg.content[i];
      if (b && typeof b === "object" && b.type === "text" && typeof b.text === "string") {
        targetBlockIdx = i;
        break;
      }
    }
    if (targetBlockIdx !== -1) {
      candidate = extractRewriteCandidate(lastMsg.content[targetBlockIdx].text as string);
      if (candidate) {
        const c = candidate;
        const idx = targetBlockIdx;
        buildUpdatedMessages = (rewritten: string) => {
          const nextContent = lastMsg.content.slice();
          nextContent[idx] = {
            ...lastMsg.content[idx],
            text: c.apply(rewritten),
          };
          const next = messages.slice();
          next[lastIdx] = { ...lastMsg, content: nextContent };
          return next;
        };
      }
    }
  }

  if (!candidate || !buildUpdatedMessages || shouldSkipPromptRewrite(candidate.inner)) {
    return noop;
  }

  const result = await rewriteTextWithHelperModel({
    upstreamBase: options.upstreamBase,
    upstreamApiKey: options.upstreamApiKey,
    headers: options.headers,
    summaryModel,
    timeoutMs: options.timeoutMs,
    text: candidate.inner,
  });

  const tag = `${options.namespace ?? "default"}/${options.sessionId ?? "?"}`;
  if (result.status === "rewritten") {
    diagHeaders["x-stateful-prompt-rewritten"] = "1";
    const beforeShort = truncateChars(candidate.inner.replace(/\s+/g, " "), 140);
    const afterShort = truncateChars(result.text.replace(/\s+/g, " "), 140);
    const note = `${beforeShort} -> ${afterShort}`;
    console.log(`[stateful-rewrite] ${tag} fixed: ${note}`);
    return {
      messages: buildUpdatedMessages(result.text),
      modified: true,
      rewriteStatus: "rewritten",
      rewriteNote: note,
    };
  }
  if (result.status === "fallback") {
    diagHeaders["x-stateful-prompt-rewritten"] = "fallback";
    const reason = result.reason || "fallback";
    console.warn(`[stateful-rewrite] ${tag} fallback (${reason})`);
    return {
      messages,
      modified: false,
      rewriteStatus: "fallback",
      rewriteNote: reason,
    };
  }
  return {
    messages,
    modified: false,
    rewriteStatus: "unchanged",
    rewriteNote: "",
  };
}

function parseHelperSelectedGroups(
  rawOut: string,
  catalog: McpGroupCatalogEntry[],
): string[] | null {
  const validGroups = new Set(catalog.map((c) => c.group.toLowerCase()));
  const stripped = rawOut
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/```\s*$/i, "")
    .trim();
  const arrayMatch = stripped.match(/\[[\s\S]*?\]/);
  const jsonText = arrayMatch ? arrayMatch[0] : stripped;
  let parsed: unknown;
  try {
    parsed = JSON.parse(jsonText);
  } catch {
    return null;
  }
  const arr = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === "object" && Array.isArray((parsed as any).groups)
      ? (parsed as any).groups
      : null;
  if (!arr) return null;

  const picked: string[] = [];
  const seen = new Set<string>();
  for (const item of arr) {
    if (typeof item !== "string") continue;
    const norm = item.trim().toLowerCase();
    if (!validGroups.has(norm) || seen.has(norm)) continue;
    seen.add(norm);
    picked.push(norm);
  }
  return picked;
}

async function selectToolGroupsWithHelperModel(options: {
  messages: any[];
  normalized: NormalizedMessage[];
  format: ToolFormat;
  tools: any[] | undefined;
  dynamicToolsConfig: DynamicToolsConfig;
  activeStickyGroups?: string[];
  enabled: boolean;
  bypassTools: boolean;
  summaryModel?: string;
  namespace?: string;
  sessionId?: string;
  upstreamBase: string;
  upstreamApiKey?: string;
  headers: Record<string, string>;
  timeoutMs: number;
  diagHeaders: Record<string, string>;
}): Promise<{ groups: string[]; decisionRan: boolean; status: string; note: string }> {
  const {
    messages,
    normalized,
    format,
    tools,
    dynamicToolsConfig,
    activeStickyGroups = [],
    enabled,
    bypassTools,
    summaryModel,
    diagHeaders,
  } = options;
  const noop = { groups: [] as string[], decisionRan: false, status: "", note: "" };
  if (
    !enabled ||
    !summaryModel ||
    bypassTools ||
    !dynamicToolsConfig.enabled ||
    !Array.isArray(tools) ||
    tools.length === 0 ||
    messages.length === 0
  ) {
    return noop;
  }

  const lastMsg = messages[messages.length - 1];
  if (!lastMsg || typeof lastMsg !== "object" || String(lastMsg.role) !== "user") {
    return noop;
  }
  if (format === "anthropic" && hasAnthropicBlockType(lastMsg, "tool_result")) {
    return noop;
  }

  const rawText =
    format === "anthropic"
      ? extractAnthropicMessageText(lastMsg)
      : extractOpenAIMessageText(lastMsg);
  const extracted = extractUserRequestText(rawText);
  if (!extracted && isScaffoldingUserMessage(rawText)) {
    return noop;
  }
  const userText = truncateHeadTail((extracted ?? rawText).trim(), 1000);
  if (userText.length < 3) {
    return noop;
  }

  const catalog = buildMcpGroupCatalog(tools, format, dynamicToolsConfig);
  if (catalog.length === 0) {
    return noop;
  }

  const coreTools = listCoreToolNames(tools, format).slice(0, 14);
  const coreHint =
    coreTools.length > 0
      ? `Already available built-in IDE tools (do not pick MCP if these suffice): ${coreTools.join(", ")}\n`
      : "";

  const recentParts: string[] = [];
  for (let i = normalized.length - 2; i >= 0 && recentParts.length < 2; i -= 1) {
    const m = normalized[i];
    const txt = m.contentText.trim();
    if (!txt || (m.role === "user" && isScaffoldingUserMessage(txt))) continue;
    const clean =
      m.role === "user" ? extractUserRequestText(txt) ?? txt : txt;
    recentParts.unshift(`${m.role}: ${truncateChars(clean.replace(/\s+/g, " "), 160)}`);
  }
  const recentHint =
    recentParts.length > 0
      ? `Recent turn context:\n${recentParts.join("\n")}\n`
      : "";

  const activeHint =
    activeStickyGroups.length > 0
      ? `Currently active sticky MCP groups: ${activeStickyGroups.join(", ")}\n`
      : "";

  const target = buildUpstreamUrl(options.upstreamBase, "/v1/chat/completions");
  const reqHeaders = buildHelperAuthHeaders(options.headers, options.upstreamApiKey);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);
  const tag = `${options.namespace ?? "default"}/${options.sessionId ?? "?"}`;

  try {
    const res = await fetch(target, {
      method: "POST",
      headers: reqHeaders,
      signal: controller.signal,
      body: JSON.stringify({
        model: summaryModel,
        stream: false,
        temperature: 0,
        max_tokens: 512,
        messages: [
          {
            role: "system",
            content:
              'You decide whether the main AI needs any EXTRA MCP tool groups beyond the listed built-in IDE tools for this turn.\nRules:\n1. Return [] for conceptual Q&A, comparisons ("secara konsep", "lebih baik mana", "apa bedanya"), explanations, or casual chat that require NO workspace inspection or command execution — even if technologies like Android/OkHttp/SSE/Compose are mentioned.\n2. Return [] if the already-available built-in IDE tools suffice.\n3. Pick ONLY minimal MCP group names genuinely needed for the user\'s request (keep active groups only if follow-up clearly continues needing them).\nOutput strictly a JSON array of exact group names from the catalog (e.g. ["context-mode","sqz"]), or [].',
          },
          {
            role: "user",
            content:
              coreHint +
              recentHint +
              activeHint +
              `User prompt:\n${userText}\n\nOptional external MCP tool groups:\n${catalog.map((c) => c.summary).join("\n")}`,
          },
        ],
      }),
    });
    if (!res.ok) {
      const reason = `HTTP ${res.status}`;
      diagHeaders["x-stateful-tools-ai"] = "fallback";
      console.warn(`[stateful-tools] ${tag} fallback (${reason})`);
      return { groups: [], decisionRan: false, status: "fallback", note: reason };
    }
    const data = (await res.json()) as any;
    const rawOut = extractSummaryResponseText(data);
    if (!rawOut) {
      diagHeaders["x-stateful-tools-ai"] = "fallback";
      console.warn(`[stateful-tools] ${tag} fallback (empty response)`);
      return { groups: [], decisionRan: false, status: "fallback", note: "empty response" };
    }
    const picked = parseHelperSelectedGroups(rawOut, catalog);
    if (picked === null) {
      diagHeaders["x-stateful-tools-ai"] = "fallback";
      console.warn(`[stateful-tools] ${tag} fallback (invalid json)`);
      return { groups: [], decisionRan: false, status: "fallback", note: "invalid json" };
    }
    diagHeaders["x-stateful-tools-ai"] = "ai";
    diagHeaders["x-stateful-tools-ai-groups"] = picked.join(",");
    const note = picked.length > 0 ? picked.join(", ") : "none";
    console.log(`[stateful-tools] ${tag} ai unlocked: ${note}`);
    return { groups: picked, decisionRan: true, status: "ai", note };
  } catch (err) {
    const reason =
      err instanceof Error && err.name === "AbortError"
        ? `timeout >${options.timeoutMs}ms`
        : err instanceof Error
          ? truncateChars(err.message, 80)
          : "error";
    diagHeaders["x-stateful-tools-ai"] = "fallback";
    console.warn(`[stateful-tools] ${tag} fallback (${reason})`);
    return { groups: [], decisionRan: false, status: "fallback", note: reason };
  } finally {
    clearTimeout(timer);
  }
}

async function expandRetrievalQueryWithHelperModel(options: {
  messages: any[];
  normalized: NormalizedMessage[];
  format: ToolFormat;
  enabled: boolean;
  summaryModel?: string;
  namespace: string;
  sessionId: string;
  upstreamBase: string;
  upstreamApiKey?: string;
  headers: Record<string, string>;
  timeoutMs: number;
  diagHeaders: Record<string, string>;
}): Promise<string> {
  if (!options.enabled || !options.summaryModel) return "";
  const lastMsg = options.messages[options.messages.length - 1];
  const isToolLoop =
    options.format === "openai-chat"
      ? String(lastMsg?.role) === "tool"
      : String(lastMsg?.role) === "user" && hasAnthropicBlockType(lastMsg, "tool_result");
  if (isToolLoop) {
    options.diagHeaders["x-stateful-retrieval-ai"] = "skipped";
    return "";
  }

  const latestPrompt = findLatestUserQuery(options.normalized).trim();
  if (!latestPrompt) return "";

  const target = buildUpstreamUrl(options.upstreamBase, "/v1/chat/completions");
  const reqHeaders = buildHelperAuthHeaders(options.headers, options.upstreamApiKey);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs);

  try {
    const res = await fetch(target, {
      method: "POST",
      headers: reqHeaders,
      signal: controller.signal,
      body: JSON.stringify({
        model: options.summaryModel,
        stream: false,
        temperature: 0,
        max_tokens: 64,
        messages: [
          {
            role: "system",
            content:
              "Extract 4 to 8 technical search keywords (English and original terms, file names, symbols, error codes, concepts) to retrieve relevant past turns and memories for the user's request. Output ONLY space-separated keywords, no punctuation or explanation.",
          },
          {
            role: "user",
            content: truncateChars(latestPrompt, 600),
          },
        ],
      }),
    });
    if (!res.ok) {
      options.diagHeaders["x-stateful-retrieval-ai"] = "fallback";
      return "";
    }
    const data = (await res.json()) as any;
    const rawOut = extractSummaryResponseText(data);
    const keywords = extractKeywordsForSearch(rawOut, 10);
    if (!keywords) {
      options.diagHeaders["x-stateful-retrieval-ai"] = "empty";
      return "";
    }
    options.diagHeaders["x-stateful-retrieval-ai"] = "used";
    return keywords;
  } catch {
    options.diagHeaders["x-stateful-retrieval-ai"] = "fallback";
    return "";
  } finally {
    clearTimeout(timer);
  }
}

function scheduleBackgroundSummaryRefinement(options: {
  repository: MemoryRepository;
  upstreamBase: string;
  upstreamApiKey?: string;
  headers: Record<string, string>;
  summaryModel: string;
  autoExtractMemories?: boolean;
  embeddingModel?: string;
  namespace: string;
  sessionId: string;
  currentSummary: string;
  lastCompactedSeq: number;
  evicted: Array<{ seq: number; role: string; contentText: string }>;
  maxSummaryChars: number;
}): void {
  const lockKey = `${options.namespace}\0${options.sessionId}`;
  if (inFlightSummaryRefinements.has(lockKey)) {
    return;
  }

  const formattedEvicted = options.evicted
    .map((t) => formatTurnForSummaryPrompt(t))
    .filter((line): line is string => line !== null);
  if (formattedEvicted.length === 0) {
    return;
  }

  inFlightSummaryRefinements.add(lockKey);

  const promptLines = [
    "Merge the previous session summary and newly evicted turns into a dense factual engineering digest (<= 450 words).",
    "Start the first line with `Goal: <concise active user objective>` and keep it accurate to the latest user request.",
    "Normalize typos and rough phrasing into clear technical prose while preserving exact file paths, line numbers, function/class signatures, concrete parameters (e.g. coordinates, commands, flags, APK/package version codes/names), stack traces/errors, decisions, and current goal. Ignore generic IDE/editor persona boilerplate and omit meta-commentary about missing details.",
    'Strict Evidence Rule: distinguish verified tool outputs from unverified assistant claims. NEVER state that a build, install, test, or fix succeeded if tool output was "(no output)", empty, or showed an error/non-zero exit — label it UNVERIFIED or FAILED even if an assistant message claimed success.',
  ];
  if (options.autoExtractMemories) {
    promptLines.push(
      'If the newly evicted turns contain durable technical facts, architectural decisions, user preferences, concrete version numbers/device configs, or solved errors verified by tool output, optionally append ONE block at the very end: <memories>[{"type":"decision","key":"short-slug","content":"concise fact","tags":["tag"]}]</memories> (max 5 items; valid types: fact, preference, decision, goal, learning, error, instruction). Omit <memories> if nothing durable.',
      'If there is clear active engineering work with concrete files, next steps, or blockers, optionally also append ONE handoff block: <checkpoint>{"summary":"1-2 sentence verified current state","nextSteps":["next step"],"activeFiles":["path"],"blockers":["blocker or UNVERIFIED command"]}</checkpoint>. Record unverified/failed builds/installs as blockers instead of claiming done. Omit <checkpoint> if trivial.',
    );
  }
  promptLines.push(
    "",
    `Previous summary:\n${options.currentSummary || "(none)"}`,
    "",
    "Newly evicted turns:",
    ...formattedEvicted,
  );
  const promptText = promptLines.join("\n");

  const target = buildUpstreamUrl(options.upstreamBase, "/v1/chat/completions");
  const reqHeaders: Record<string, string> = {
    "content-type": "application/json",
  };
  if (options.headers["authorization"]) {
    reqHeaders["authorization"] = options.headers["authorization"];
  } else if (options.headers["Authorization"]) {
    reqHeaders["authorization"] = options.headers["Authorization"];
  } else if (options.headers["x-api-key"]) {
    reqHeaders["authorization"] = `Bearer ${options.headers["x-api-key"]}`;
  }

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 45_000);

  void fetch(target, {
    method: "POST",
    headers: reqHeaders,
    signal: controller.signal,
    body: JSON.stringify({
      model: options.summaryModel,
      stream: false,
      temperature: 0.1,
      max_tokens: 8192,
      messages: [
        {
          role: "system",
          content:
            "You are a concise technical session memory compactor. Output only the final digest directly without step-by-step reasoning.",
        },
        { role: "user", content: promptText },
      ],
    }),
  })
    .then(async (res) => {
      if (!res.ok) {
        let errText = "";
        try {
          errText = await res.text();
        } catch {
          errText = "";
        }
        const msg = `HTTP ${res.status}: ${truncateChars(errText || res.statusText || "error", 200)}`;
        options.repository.recordSummaryRefinementError(
          options.namespace,
          options.sessionId,
          msg,
        );
        console.warn(
          `[stateful-summary] failed for ${options.namespace}/${options.sessionId} (${options.summaryModel}): ${msg}`,
        );
        return;
      }
      const data = (await res.json()) as any;
      const refinedRaw = extractSummaryResponseText(data);
      if (refinedRaw) {
        const parsedCp = options.autoExtractMemories
          ? parseExtractedCheckpoint(refinedRaw)
          : { cleanSummary: refinedRaw.trim(), checkpoint: null };
        const parsedExtract = options.autoExtractMemories
          ? parseExtractedMemories(parsedCp.cleanSummary)
          : { cleanSummary: parsedCp.cleanSummary, extracted: [] };
        const refined = parsedExtract.cleanSummary || options.currentSummary || "";

        if (parsedCp.checkpoint) {
          try {
            const [latestCp] = options.repository.latestCheckpoints(options.namespace, 1);
            if (!latestCp || latestCp.summary !== parsedCp.checkpoint.summary) {
              options.repository.saveCheckpoint({
                namespace: options.namespace,
                summary: parsedCp.checkpoint.summary,
                nextSteps: parsedCp.checkpoint.nextSteps,
                activeFiles: parsedCp.checkpoint.activeFiles,
                blockers: parsedCp.checkpoint.blockers,
              });
            }
          } catch {
            // Ignore auto-checkpoint persistence failure
          }
        }

        if (parsedExtract.extracted.length > 0) {
          let storedCount = 0;
          for (const item of parsedExtract.extracted) {
            try {
              options.repository.remember({
                namespace: options.namespace,
                type: item.type,
                key: item.key,
                content: item.content,
                tags: item.tags,
                confidence: 0.9,
                source: `auto:${options.summaryModel}`,
              });
              storedCount += 1;
            } catch {
              // Ignore individual memory save failure
            }
          }
          if (storedCount > 0) {
            console.log(
              `[stateful-memory] auto-extracted ${storedCount} memories for ${options.namespace}`,
            );
            if (options.embeddingModel) {
              scheduleMemoryEmbeddingBackfill({
                repository: options.repository,
                upstreamBase: options.upstreamBase,
                upstreamApiKey: options.upstreamApiKey,
                embeddingModel: options.embeddingModel,
              });
            }
          }
        }

        if (refined) {
          const latest = options.repository.getSessionState(
            options.namespace,
            options.sessionId,
          );
          if (latest && latest.lastCompactedSeq < options.lastCompactedSeq) {
            // Session rewound (e.g., client trimmed/diverged history) while refinement was in-flight.
            return;
          }
          const targetSeq =
            latest && latest.lastCompactedSeq > options.lastCompactedSeq
              ? latest.lastCompactedSeq
              : options.lastCompactedSeq;

          let finalSummary = truncateChars(refined, options.maxSummaryChars);
          if (!/^Goal:/im.test(finalSummary)) {
            const preservedGoal = extractGoalFromSummary(options.currentSummary);
            if (preservedGoal) {
              finalSummary = truncateChars(
                `Goal: ${preservedGoal}\n${finalSummary}`,
                options.maxSummaryChars,
              );
            }
          }
          if (targetSeq > options.lastCompactedSeq) {
            const deltaTurns = options.repository.getTurns(
              options.namespace,
              options.sessionId,
              {
                fromSeq: options.lastCompactedSeq + 1,
                toSeqExclusive: targetSeq + 1,
              },
            );
            if (deltaTurns.length > 0) {
              finalSummary = compactEvictedTurns(
                refined,
                deltaTurns,
                options.maxSummaryChars,
              );
            }
          }

          options.repository.upsertSessionSummary({
            namespace: options.namespace,
            sessionId: options.sessionId,
            summary: finalSummary,
            lastCompactedSeq: targetSeq,
            summarySource: `llm:${options.summaryModel}`,
            summaryRefinedAt: new Date().toISOString(),
            summaryError: null,
          });
          console.log(
            `[stateful-summary] refined ${options.namespace}/${options.sessionId} via ${options.summaryModel} (seq <= ${targetSeq})`,
          );
        }
      } else {
        const finishReason = data?.choices?.[0]?.finish_reason ?? "unknown";
        const msg = `Summary model returned empty content (finish_reason=${String(finishReason)})`;
        options.repository.recordSummaryRefinementError(
          options.namespace,
          options.sessionId,
          msg,
        );
        console.warn(
          `[stateful-summary] failed for ${options.namespace}/${options.sessionId} (${options.summaryModel}): ${msg}`,
        );
      }
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      options.repository.recordSummaryRefinementError(
        options.namespace,
        options.sessionId,
        msg,
      );
      console.warn(
        `[stateful-summary] failed for ${options.namespace}/${options.sessionId} (${options.summaryModel}): ${msg}`,
      );
    })
    .finally(() => {
      clearTimeout(timer);
      inFlightSummaryRefinements.delete(lockKey);
    });
}

async function forwardAndPipeResponse(
  upstreamRes: Response,
  res: ServerResponse,
  extraHeaders: Record<string, string>,
): Promise<void> {
  const responseHeaders: Record<string, string> = {};
  upstreamRes.headers.forEach((value, key) => {
    const lower = key.toLowerCase();
    if (
      lower === "transfer-encoding" ||
      lower === "connection" ||
      lower === "content-encoding" ||
      lower === "content-length"
    ) {
      return;
    }
    responseHeaders[key] = value;
  });

  for (const [k, v] of Object.entries(extraHeaders)) {
    responseHeaders[k] = v;
  }

  res.writeHead(upstreamRes.status, responseHeaders);

  if (!upstreamRes.body) {
    res.end();
    return;
  }

  const reader = upstreamRes.body.getReader();
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value) {
        res.write(Buffer.from(value));
      }
    }
  } finally {
    res.end();
  }
}

function formatUpstreamErrorDetail(err: unknown): string {
  if (!(err instanceof Error)) return String(err || "unknown error");
  const cause = (err as any)?.cause;
  if (!cause) return err.message;
  if (cause instanceof Error) {
    const code = (cause as any)?.code ? `${(cause as any).code}: ` : "";
    return `${err.message} (${code}${cause.message})`;
  }
  if (typeof cause === "object") {
    const code = (cause as any)?.code ? `${(cause as any).code}: ` : "";
    const msg = (cause as any)?.message ?? JSON.stringify(cause);
    return `${err.message} (${code}${msg})`;
  }
  return `${err.message} (${String(cause)})`;
}

function isRetryablePreHeaderError(err: unknown, aborted: boolean): boolean {
  if (aborted || !(err instanceof Error) || err.name === "AbortError") return false;
  const text = formatUpstreamErrorDetail(err);
  return /fetch failed|ECONNRESET|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|other side closed|socket hang up/i.test(
    text,
  );
}

function buildToolContextText(normalized: NormalizedMessage[]): string {
  const parts: string[] = [];
  for (let i = normalized.length - 1; i >= 0 && parts.length < 2; i -= 1) {
    const m = normalized[i];
    if (m.role !== "user") continue;
    const text = m.contentText.trim();
    if (!text || isScaffoldingUserMessage(text)) continue;
    const extracted = extractUserRequestText(text) ?? text;
    parts.unshift(truncateHeadTail(extracted, 400));
  }
  return parts.join("\n");
}

function applyDynamicTools(options: {
  repository: MemoryRepository;
  namespace: string;
  sessionId: string;
  existingState?: SessionStateRecord;
  payload: any;
  format: ToolFormat;
  forwardedMessages: any[];
  normalized: NormalizedMessage[];
  bypassTools: boolean;
  dynamicToolsConfig: DynamicToolsConfig;
  llmSelectedGroups?: string[];
  llmToolsDecisionRan?: boolean;
  diagHeaders: Record<string, string>;
}): {
  toolsOriginalTokens: number;
  toolsSentTokens: number;
  toolsOriginalCount: number;
  toolsSentCount: number;
  toolsSavedTokens: number;
  hiddenGroupsNotice: string;
  modified: boolean;
} {
  const { payload, format, bypassTools, dynamicToolsConfig, diagHeaders } = options;
  if (
    bypassTools ||
    !dynamicToolsConfig.enabled ||
    !Array.isArray(payload.tools) ||
    payload.tools.length === 0
  ) {
    return {
      toolsOriginalTokens: 0,
      toolsSentTokens: 0,
      toolsOriginalCount: 0,
      toolsSentCount: 0,
      toolsSavedTokens: 0,
      hiddenGroupsNotice: "",
      modified: false,
    };
  }

  const state =
    options.existingState ??
    options.repository.getSessionState(options.namespace, options.sessionId);
  const activeUser = findActiveUserRequest(options.normalized);
  const query = buildRetrievalQuery(options.normalized, activeUser);
  const activeKeywordsCount = extractKeywordsForSearch(activeUser?.text ?? "", 12)
    .split(/\s+/)
    .filter(Boolean).length;
  const contextText =
    activeKeywordsCount < 3 ? buildToolContextText(options.normalized) : "";
  const usedToolNames = extractUsedToolNamesFromMessages(
    options.forwardedMessages,
    format,
  );
  const forcedToolName = extractForcedToolName(payload.tool_choice, format);

  const result = pruneToolsForRequest({
    tools: payload.tools,
    format,
    query,
    contextText,
    usedToolNames,
    forcedToolName,
    stickyToolNames: state?.activeTools ?? [],
    stickyLastUsed: state?.toolLastUsed ?? {},
    currentRequestSeq: (state?.requestsTotal ?? 0) + 1,
    llmSelectedGroups: options.llmSelectedGroups,
    llmToolsDecisionRan: options.llmToolsDecisionRan,
    config: dynamicToolsConfig,
  });

  diagHeaders["x-stateful-tools-original"] = String(result.originalCount);
  diagHeaders["x-stateful-tools-sent"] = String(result.sentCount);
  diagHeaders["x-stateful-tools-saved-tokens-est"] = String(result.savedTokensEst);

  if (result.pruned) {
    payload.tools = result.tools;
    options.repository.upsertSessionActiveTools(
      options.namespace,
      options.sessionId,
      result.nextStickyToolNames,
      result.nextStickyLastUsed,
    );
  }

  return {
    toolsOriginalTokens: result.originalTokensEst,
    toolsSentTokens: result.sentTokensEst,
    toolsOriginalCount: result.originalCount,
    toolsSentCount: result.sentCount,
    toolsSavedTokens: result.savedTokensEst,
    hiddenGroupsNotice: result.hiddenGroupsNotice,
    modified: result.pruned,
  };
}

async function prepareTurnAssistance(options: {
  repository: MemoryRepository;
  namespace: string;
  sessionId: string;
  existingState?: SessionStateRecord;
  payload: any;
  format: ToolFormat;
  forwardedMessages: any[];
  normalized: NormalizedMessage[];
  bypassTools: boolean;
  dynamicToolsConfig: DynamicToolsConfig;
  llmDynamicTools: boolean;
  llmRetrieval: boolean;
  rewriteUserPrompt: boolean;
  summaryModel?: string;
  upstreamBase: string;
  upstreamApiKey?: string;
  headers: Record<string, string>;
  timeoutMs: number;
  diagHeaders: Record<string, string>;
}) {
  const existingState =
    options.existingState ??
    options.repository.getSessionState(options.namespace, options.sessionId);
  const activeStickyGroups = Array.from(
    new Set(
      (existingState?.activeTools ?? [])
        .map((t) => detectToolGroup(t).group)
        .filter((g) => g && g !== "core"),
    ),
  );

  const [rw, toolSel, retrievalKeywords] = await Promise.all([
    maybeRewriteLastUserPrompt({
      messages: options.forwardedMessages,
      format: options.format,
      enabled: options.rewriteUserPrompt,
      summaryModel: options.summaryModel,
      namespace: options.namespace,
      sessionId: options.sessionId,
      upstreamBase: options.upstreamBase,
      upstreamApiKey: options.upstreamApiKey,
      headers: options.headers,
      timeoutMs: options.timeoutMs,
      diagHeaders: options.diagHeaders,
    }),
    selectToolGroupsWithHelperModel({
      messages: options.forwardedMessages,
      normalized: options.normalized,
      format: options.format,
      tools: options.payload.tools,
      dynamicToolsConfig: options.dynamicToolsConfig,
      activeStickyGroups,
      enabled: options.llmDynamicTools,
      bypassTools: options.bypassTools,
      summaryModel: options.summaryModel,
      namespace: options.namespace,
      sessionId: options.sessionId,
      upstreamBase: options.upstreamBase,
      upstreamApiKey: options.upstreamApiKey,
      headers: options.headers,
      timeoutMs: options.timeoutMs,
      diagHeaders: options.diagHeaders,
    }),
    expandRetrievalQueryWithHelperModel({
      messages: options.forwardedMessages,
      normalized: options.normalized,
      format: options.format,
      enabled: options.llmRetrieval && Boolean(options.summaryModel),
      summaryModel: options.summaryModel,
      namespace: options.namespace,
      sessionId: options.sessionId,
      upstreamBase: options.upstreamBase,
      upstreamApiKey: options.upstreamApiKey,
      headers: options.headers,
      timeoutMs: options.timeoutMs,
      diagHeaders: options.diagHeaders,
    }),
  ]);

  const toolRes = applyDynamicTools({
    repository: options.repository,
    namespace: options.namespace,
    sessionId: options.sessionId,
    existingState,
    payload: options.payload,
    format: options.format,
    forwardedMessages: options.forwardedMessages,
    normalized: options.normalized,
    bypassTools: options.bypassTools,
    dynamicToolsConfig: options.dynamicToolsConfig,
    llmSelectedGroups: toolSel.groups,
    llmToolsDecisionRan: toolSel.decisionRan,
    diagHeaders: options.diagHeaders,
  });

  return {
    rw,
    toolRes,
    retrievalKeywords,
    toolSelectStatus: toolSel.status,
    toolSelectNote: toolSel.note,
  };
}

export function createStatefulProxyServer(
  repository: MemoryRepository,
  config: StatefulProxyConfig,
): StatefulProxyHandle {
  const savedSettings = repository.getProxySettings();
  const defaultNamespace = config.defaultNamespace ?? "default";
  let recentMessages =
    savedSettings.recentMessages ?? config.recentMessages ?? DEFAULT_RECENT_MESSAGES;
  const recentTokenBudget = config.recentTokenBudget ?? DEFAULT_RECENT_TOKEN_BUDGET;
  const passThroughTokenBudget =
    config.passThroughTokenBudget ?? DEFAULT_PASSTHROUGH_TOKEN_BUDGET;
  let contextTokenBudget =
    savedSettings.contextTokenBudget ??
    config.contextTokenBudget ??
    DEFAULT_CONTEXT_TOKEN_BUDGET;
  const maxSummaryChars = config.maxSummaryChars ?? DEFAULT_MAX_SUMMARY_CHARS;
  const maxOldToolChars = config.maxOldToolChars ?? DEFAULT_MAX_OLD_TOOL_CHARS;
  let summaryModel: string | undefined =
    savedSettings.summaryModel === undefined
      ? config.summaryModel
      : savedSettings.summaryModel || undefined;
  let autoExtractMemories: boolean =
    savedSettings.autoExtractMemories ?? config.autoExtractMemories ?? true;
  let rewriteUserPrompt: boolean =
    savedSettings.rewriteUserPrompt ?? config.rewriteUserPrompt ?? false;
  let llmDynamicTools: boolean =
    savedSettings.llmDynamicTools ?? config.llmDynamicTools ?? true;
  const promptRewriteTimeoutMs =
    config.promptRewriteTimeoutMs ?? DEFAULT_PROMPT_REWRITE_TIMEOUT_MS;
  let embeddingModel: string | undefined =
    savedSettings.embeddingModel === undefined
      ? config.embeddingModel
      : savedSettings.embeddingModel || undefined;
  const enabled = config.enabled ?? true;
  const llmRetrieval = config.llmRetrieval ?? false;
  const timeoutMs = config.requestTimeoutMs ?? DEFAULT_TIMEOUT_MS;
  const dynamicToolsConfig: DynamicToolsConfig = {
    enabled: savedSettings.dynamicTools ?? config.dynamicTools ?? true,
    maxTools: savedSettings.maxTools ?? config.maxTools ?? DEFAULT_MAX_TOOLS,
    minToolsToFilter: config.minToolsToFilter ?? DEFAULT_MIN_TOOLS_TO_FILTER,
    minToolsTokenThreshold:
      config.minToolsTokenThreshold ?? DEFAULT_MIN_TOOLS_TOKENS,
    toolTtlRequests: config.toolTtlRequests ?? DEFAULT_TOOL_TTL_REQUESTS,
    alwaysKeepPatterns: config.alwaysKeepTools ?? DEFAULT_ALWAYS_KEEP_TOOLS,
  };

  const maxSessionsPerNamespace = config.maxSessionsPerNamespace ?? 50;
  const maxSessionAgeDays = config.maxSessionAgeDays ?? 30;
  const maintenanceIntervalMs = config.autoMaintenanceIntervalMs ?? 6 * 60 * 60 * 1000;

  const runAutoMaintenance = (): void => {
    try {
      const mRes = repository.runRetentionMaintenance({
        maxSessionsPerNamespace,
        maxSessionAgeDays,
        trimCompactedRawJson: true,
        vacuumIfNeeded: true,
      });
      if (mRes.trimmedRawJsonRows > 0 || mRes.prunedSessions > 0 || mRes.vacuumed) {
        console.log(
          `[stateful-maintenance] trimmed_raw=${mRes.trimmedRawJsonRows} pruned_sessions=${mRes.prunedSessions} vacuumed=${mRes.vacuumed} db_bytes=${mRes.dbSizeBytes}`,
        );
      }
      if (embeddingModel) {
        scheduleMemoryEmbeddingBackfill({
          repository,
          upstreamBase: config.upstream,
          upstreamApiKey: config.upstreamApiKey,
          embeddingModel,
        });
      }
    } catch {
      // Best-effort background maintenance
    }
  };
  runAutoMaintenance();
  const maintenanceTimer =
    maintenanceIntervalMs > 0
      ? setInterval(runAutoMaintenance, maintenanceIntervalMs)
      : null;
  maintenanceTimer?.unref();

  const getPublicConfig = () => ({
    recentMessages,
    recentTokenBudget,
    passThroughTokenBudget,
    contextTokenBudget,
    summaryModel: summaryModel ?? null,
    autoExtractMemories,
    rewriteUserPrompt,
    embeddingModel: embeddingModel ?? null,
    dynamicTools: dynamicToolsConfig.enabled,
    llmDynamicTools,
    maxTools: dynamicToolsConfig.maxTools,
    minToolsToFilter: dynamicToolsConfig.minToolsToFilter,
    maxSessionsPerNamespace,
    maxSessionAgeDays,
  });

  const server = http.createServer(async (req: IncomingMessage, res: ServerResponse) => {
    try {
      const method = (req.method || "GET").toUpperCase();
      const route = parseProxyRoute(req.url || "/", req.headers, defaultNamespace);

      if (method === "GET" && route.upstreamPath === "/health") {
        const body = JSON.stringify({
          ok: true,
          service: "stateful-context-proxy",
          upstream: config.upstream,
          enabled,
          config: getPublicConfig(),
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(body);
        return;
      }

      if (method === "GET" && (route.upstreamPath === "/" || route.upstreamPath === "/ui")) {
        res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
        res.end(renderDashboardHtml());
        return;
      }

      if (method === "GET" && route.upstreamPath === "/stateful/stats") {
        const parsed = new URL(req.url || "/", "http://localhost");
        const ns = parsed.searchParams.get("namespace") || undefined;
        const body = JSON.stringify({
          stats: repository.getStats(ns),
          sessions: repository.listSessionStates(ns, 30),
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(body);
        return;
      }

      if (method === "GET" && route.upstreamPath === "/stateful/overview") {
        const parsed = new URL(req.url || "/", "http://localhost");
        const ns = parsed.searchParams.get("namespace") || undefined;
        const q = parsed.searchParams.get("q") || "";
        const stats = repository.getStats(ns);
        const sessions = repository.listSessionStates(ns, 50);
        const targetNs = ns ?? "all";
        const body = JSON.stringify({
          ok: true,
          upstream: config.upstream,
          enabled,
          config: getPublicConfig(),
          dbInfo: repository.getDatabaseMetrics(),
          stats,
          sessions,
          recentLogs: repository.listRecentRequestLogs(ns, 60),
          activeNamespace: targetNs,
          memories: repository.recall(ns, q, 100),
          tasks: repository.listTasks(ns, { status: "all", limit: 50 }),
          checkpoints: repository.latestCheckpoints(ns, 10),
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(body);
        return;
      }

      if (method === "GET" && route.upstreamPath === "/stateful/turns") {
        const parsed = new URL(req.url || "/", "http://localhost");
        const ns = parsed.searchParams.get("namespace") || undefined;
        const q = parsed.searchParams.get("q") || "";
        const sessionId = parsed.searchParams.get("sessionId") || undefined;
        const rawLimit = Number.parseInt(parsed.searchParams.get("limit") || "15", 10);
        const limit = Number.isFinite(rawLimit) ? Math.max(1, Math.min(rawLimit, 30)) : 15;
        const turns = repository.searchTurns(ns, q, { sessionId, limit });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            namespace: ns ?? "all",
            count: turns.length,
            turns,
          }),
        );
        return;
      }

      if (method === "GET" && route.upstreamPath === "/stateful/models") {
        const target = buildUpstreamUrl(config.upstream, "/v1/models");
        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), 10_000);
        try {
          const headers: Record<string, string> = {};
          if (config.upstreamApiKey) {
            headers["authorization"] = `Bearer ${config.upstreamApiKey}`;
          }
          const upstreamRes = await fetch(target, { headers, signal: controller.signal });
          if (!upstreamRes.ok) {
            res.writeHead(200, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                ok: false,
                upstream: config.upstream,
                models: [],
                error: `Upstream /v1/models returned HTTP ${upstreamRes.status}`,
              }),
            );
            return;
          }
          const json = (await upstreamRes.json()) as any;
          const rawList: any[] = Array.isArray(json?.data)
            ? json.data
            : Array.isArray(json?.models)
              ? json.models
              : Array.isArray(json)
                ? json
                : [];
          const modelSet = new Set<string>();
          for (const item of rawList) {
            const id = typeof item === "string" ? item : item?.id ?? item?.name;
            if (typeof id === "string" && id.trim()) {
              modelSet.add(id.trim());
            }
          }
          const models = Array.from(modelSet).sort((a, b) => a.localeCompare(b));
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              ok: true,
              upstream: config.upstream,
              models,
            }),
          );
        } catch (err) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(
            JSON.stringify({
              ok: false,
              upstream: config.upstream,
              models: [],
              error: err instanceof Error ? err.message : String(err),
            }),
          );
        } finally {
          clearTimeout(timer);
        }
        return;
      }

      if (method === "POST" && route.upstreamPath === "/stateful/config") {
        const bodyBuf = await readBodyBuffer(req, 64 * 1024);
        let parsed: any = null;
        try {
          parsed = JSON.parse(bodyBuf.toString("utf8"));
        } catch {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Invalid JSON body" }));
          return;
        }
        if (!parsed || typeof parsed !== "object") {
          res.writeHead(400, { "content-type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: "Body must be a JSON object" }));
          return;
        }

        const patch: Record<string, any> = {};
        if ("summaryModel" in parsed) {
          patch.summaryModel =
            typeof parsed.summaryModel === "string" && parsed.summaryModel.trim()
              ? parsed.summaryModel.trim()
              : null;
        }
        if (typeof parsed.dynamicTools === "boolean") {
          patch.dynamicTools = parsed.dynamicTools;
        }
        if (typeof parsed.llmDynamicTools === "boolean") {
          patch.llmDynamicTools = parsed.llmDynamicTools;
        }
        if (typeof parsed.maxTools === "number" && Number.isFinite(parsed.maxTools)) {
          patch.maxTools = Math.max(4, Math.min(128, Math.round(parsed.maxTools)));
        }
        if (typeof parsed.recentMessages === "number" && Number.isFinite(parsed.recentMessages)) {
          patch.recentMessages = Math.max(2, Math.min(40, Math.round(parsed.recentMessages)));
        }
        if (
          typeof parsed.contextTokenBudget === "number" &&
          Number.isFinite(parsed.contextTokenBudget)
        ) {
          patch.contextTokenBudget = Math.max(
            300,
            Math.min(8000, Math.round(parsed.contextTokenBudget)),
          );
        }
        if (typeof parsed.autoExtractMemories === "boolean") {
          patch.autoExtractMemories = parsed.autoExtractMemories;
        }
        if (typeof parsed.rewriteUserPrompt === "boolean") {
          patch.rewriteUserPrompt = parsed.rewriteUserPrompt;
        }
        if ("embeddingModel" in parsed) {
          patch.embeddingModel =
            typeof parsed.embeddingModel === "string" && parsed.embeddingModel.trim()
              ? parsed.embeddingModel.trim()
              : null;
        }

        const saved = repository.saveProxySettings(patch);
        if (saved.summaryModel !== undefined) {
          summaryModel = saved.summaryModel || undefined;
        }
        if (saved.dynamicTools !== undefined) {
          dynamicToolsConfig.enabled = saved.dynamicTools;
        }
        if (saved.llmDynamicTools !== undefined) {
          llmDynamicTools = saved.llmDynamicTools;
        }
        if (saved.maxTools !== undefined) {
          dynamicToolsConfig.maxTools = saved.maxTools;
        }
        if (saved.recentMessages !== undefined) {
          recentMessages = saved.recentMessages;
        }
        if (saved.contextTokenBudget !== undefined) {
          contextTokenBudget = saved.contextTokenBudget;
        }
        if (saved.autoExtractMemories !== undefined) {
          autoExtractMemories = saved.autoExtractMemories;
        }
        if (saved.rewriteUserPrompt !== undefined) {
          rewriteUserPrompt = saved.rewriteUserPrompt;
        }
        if (saved.embeddingModel !== undefined) {
          embeddingModel = saved.embeddingModel || undefined;
          if (embeddingModel) {
            scheduleMemoryEmbeddingBackfill({
              repository,
              upstreamBase: config.upstream,
              upstreamApiKey: config.upstreamApiKey,
              embeddingModel,
            });
          }
        }

        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, config: getPublicConfig() }));
        return;
      }

      if (method === "POST" && route.upstreamPath === "/stateful/maintenance") {
        const result = repository.runRetentionMaintenance({
          maxSessionsPerNamespace,
          maxSessionAgeDays,
          trimCompactedRawJson: true,
          forceVacuum: true,
        });
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ ok: true, result }));
        return;
      }

      if (route.upstreamPath === "/mcp") {
        let parsedBody: unknown;
        if (method === "POST") {
          const bodyBuf = await readBodyBuffer(req, 2 * 1024 * 1024);
          try {
            parsedBody = bodyBuf.length > 0 ? JSON.parse(bodyBuf.toString("utf8")) : undefined;
          } catch {
            res.writeHead(400, { "content-type": "application/json" });
            res.end(
              JSON.stringify({
                jsonrpc: "2.0",
                error: { code: -32700, message: "Parse error: Invalid JSON" },
                id: null,
              }),
            );
            return;
          }
        }
        const mcpServer = createStatefulServer(repository);
        const transport = new StreamableHTTPServerTransport({
          sessionIdGenerator: undefined,
        });
        res.on("close", () => {
          void transport.close();
          void mcpServer.close();
        });
        await mcpServer.connect(transport);
        await transport.handleRequest(req, res, parsedBody);
        return;
      }

      const upstreamBase =
        firstHeaderValue(req.headers["x-stateful-upstream"])?.trim() || config.upstream;
      const targetUrl = buildUpstreamUrl(upstreamBase, route.upstreamPath, route.search);
      const bypass =
        !enabled || firstHeaderValue(req.headers["x-stateful-bypass"]) === "1";
      const bypassTools =
        bypass || firstHeaderValue(req.headers["x-stateful-bypass-tools"]) === "1";

      const isBodyMethod = method !== "GET" && method !== "HEAD";
      const rawBody = isBodyMethod ? await readBodyBuffer(req) : undefined;

      const isOpenAIChat =
        method === "POST" && /^(\/v1)?\/chat\/completions$/i.test(route.upstreamPath);
      const isAnthropicMessages =
        method === "POST" && /^(\/v1)?\/messages$/i.test(route.upstreamPath);
      const isOpenAIResponses =
        method === "POST" && /^(\/v1)?\/responses$/i.test(route.upstreamPath);

      const forwardHeaders = buildForwardHeaders(
        req.headers,
        config.upstreamApiKey,
        isAnthropicMessages,
      );

      let outboundBody: Buffer | undefined = rawBody;
      const diagHeaders: Record<string, string> = {
        "x-stateful-namespace": route.namespace,
        "x-stateful-mode": bypass ? "bypass" : "passthrough",
      };

      if (!bypass && rawBody && rawBody.length > 0 && (isOpenAIChat || isAnthropicMessages || isOpenAIResponses)) {
        let payload: any;
        try {
          payload = JSON.parse(rawBody.toString("utf8"));
        } catch {
          payload = null;
        }

        if (payload && typeof payload === "object") {
          if (isOpenAIChat && Array.isArray(payload.messages)) {
            const systemMsgs: any[] = [];
            const nonSystemMsgs: any[] = [];
            for (const msg of payload.messages) {
              const r = String(msg?.role || "");
              if (r === "system" || r === "developer") {
                systemMsgs.push(msg);
              } else {
                nonSystemMsgs.push(msg);
              }
            }

            const normalized = normalizeOpenAIMessages(nonSystemMsgs);
            const bootstrapCount = countLeadingBootstrapMessages(normalized);
            const sessionId = deriveSessionId(
              route.namespace,
              normalized,
              route.sessionId,
              extractOpenAISystemText(systemMsgs),
            );
            diagHeaders["x-stateful-session"] = sessionId;

            repository.syncSessionTurns({
              namespace: route.namespace,
              sessionId,
              messages: normalized,
            });

            const originalTokens = normalized.reduce((sum, m) => sum + m.tokenEst, 0);
            diagHeaders["x-stateful-original-messages"] = String(nonSystemMsgs.length);
            diagHeaders["x-stateful-original-tokens-est"] = String(originalTokens);

            if (
              nonSystemMsgs.length <= recentMessages + bootstrapCount ||
              originalTokens <= passThroughTokenBudget
            ) {
              const {
                rw,
                toolRes,
                retrievalKeywords,
                toolSelectStatus,
                toolSelectNote,
              } = await prepareTurnAssistance({
                repository,
                namespace: route.namespace,
                sessionId,
                payload,
                format: "openai-chat",
                forwardedMessages: nonSystemMsgs,
                normalized,
                bypassTools,
                dynamicToolsConfig,
                llmDynamicTools,
                llmRetrieval,
                rewriteUserPrompt,
                summaryModel,
                upstreamBase,
                upstreamApiKey: config.upstreamApiKey,
                headers: forwardHeaders,
                timeoutMs: promptRewriteTimeoutMs,
                diagHeaders,
              });
              const cappedMessages =
                nonSystemMsgs.length > 2
                  ? capOldOpenAIToolOutputs(rw.messages, maxOldToolChars, {
                      capLength: originalTokens > passThroughTokenBudget,
                    })
                  : rw.messages;
              const cappedModified = cappedMessages.some((m, idx) => m !== rw.messages[idx]);
              const { extraContext, loopWarning } = buildPassthroughExtraContext({
                repository,
                namespace: route.namespace,
                sessionId,
                normalized,
                recentSlice: cappedMessages,
                format: "openai-chat",
                hiddenGroupsNotice: toolRes.hiddenGroupsNotice,
                contextTokenBudget,
                extraRetrievalKeywords: retrievalKeywords,
              });
              const finalMessages = appendTrailingWarningToMessages(
                cappedMessages,
                "openai-chat",
                loopWarning,
              );
              const trailingModified = finalMessages.some((m, idx) => m !== cappedMessages[idx]);
              let extraNoticeTokens = 0;
              if (
                extraContext ||
                toolRes.modified ||
                rw.modified ||
                cappedModified ||
                trailingModified
              ) {
                const nextSystem = extraContext
                  ? injectContextIntoOpenAISystem(systemMsgs, extraContext)
                  : systemMsgs;
                if (extraContext) {
                  extraNoticeTokens = estimateTokens(extraContext);
                }
                outboundBody = Buffer.from(
                  JSON.stringify({
                    ...payload,
                    messages: [...nextSystem, ...finalMessages],
                  }),
                  "utf8",
                );
              }
              const sentMsgTokens =
                cappedModified || trailingModified
                  ? finalMessages.reduce(
                      (sum, msg) => sum + estimateTokens(extractOpenAIMessageText(msg)),
                      0,
                    )
                  : originalTokens;
              const totalOriginal = originalTokens + toolRes.toolsOriginalTokens;
              const totalSent = sentMsgTokens + toolRes.toolsSentTokens + extraNoticeTokens;
              const saved = Math.max(0, totalOriginal - totalSent);
              diagHeaders["x-stateful-mode"] = "passthrough-short";
              diagHeaders["x-stateful-original-tokens-est"] = String(totalOriginal);
              diagHeaders["x-stateful-sent-messages"] = String(nonSystemMsgs.length);
              diagHeaders["x-stateful-sent-tokens-est"] = String(totalSent);
              diagHeaders["x-stateful-saved-tokens-est"] = String(saved);
              repository.recordProxyUsage({
                namespace: route.namespace,
                sessionId,
                originalTokens: totalOriginal,
                sentTokens: totalSent,
                toolsOriginal: toolRes.toolsOriginalCount,
                toolsSent: toolRes.toolsSentCount,
                toolsSavedTokens: toolRes.toolsSavedTokens,
                endpoint: route.upstreamPath,
                mode: "passthrough-short",
                model: typeof payload.model === "string" ? payload.model : "",
                promptRewriteStatus: rw.rewriteStatus,
                promptRewriteNote: rw.rewriteNote,
                toolSelectStatus,
                toolSelectNote,
              });
            } else {
              const cutIdx = findSafeOpenAICutIndex(
                nonSystemMsgs,
                normalized,
                recentMessages,
                recentTokenBudget,
              );

              if (cutIdx <= bootstrapCount) {
                const { rw, toolRes, toolSelectStatus, toolSelectNote } = await prepareTurnAssistance({
                  repository,
                  namespace: route.namespace,
                  sessionId,
                  payload,
                  format: "openai-chat",
                  forwardedMessages: nonSystemMsgs,
                  normalized,
                  bypassTools,
                  dynamicToolsConfig,
                  llmDynamicTools,
                  llmRetrieval,
                  rewriteUserPrompt,
                  summaryModel,
                  upstreamBase,
                  upstreamApiKey: config.upstreamApiKey,
                  headers: forwardHeaders,
                  timeoutMs: promptRewriteTimeoutMs,
                  diagHeaders,
                });
                const cappedMessages =
                  nonSystemMsgs.length > 4
                    ? capOldOpenAIToolOutputs(rw.messages, maxOldToolChars)
                    : rw.messages;
                const cappedModified = cappedMessages.some((m, idx) => m !== rw.messages[idx]);
                const { extraContext, loopWarning } = buildPassthroughExtraContext({
                  repository,
                  namespace: route.namespace,
                  sessionId,
                  normalized,
                  recentSlice: nonSystemMsgs,
                  format: "openai-chat",
                  hiddenGroupsNotice: toolRes.hiddenGroupsNotice,
                  contextTokenBudget,
                });
                const finalMessages = appendTrailingWarningToMessages(
                  cappedMessages,
                  "openai-chat",
                  loopWarning,
                );
                const trailingModified = finalMessages.some((m, idx) => m !== cappedMessages[idx]);
                let extraNoticeTokens = 0;
                if (
                  extraContext ||
                  toolRes.modified ||
                  rw.modified ||
                  cappedModified ||
                  trailingModified
                ) {
                  const nextSystem = extraContext
                    ? injectContextIntoOpenAISystem(systemMsgs, extraContext)
                    : systemMsgs;
                  if (extraContext) {
                    extraNoticeTokens = estimateTokens(extraContext);
                  }
                  outboundBody = Buffer.from(
                    JSON.stringify({
                      ...payload,
                      messages: [...nextSystem, ...finalMessages],
                    }),
                    "utf8",
                  );
                }
                const sentMsgTokens =
                  cappedModified || trailingModified
                    ? finalMessages.reduce(
                        (sum, msg) => sum + estimateTokens(extractOpenAIMessageText(msg)),
                        0,
                      )
                    : originalTokens;
                const totalOriginal = originalTokens + toolRes.toolsOriginalTokens;
                const totalSent = sentMsgTokens + toolRes.toolsSentTokens + extraNoticeTokens;
                const saved = Math.max(0, totalOriginal - totalSent);
                diagHeaders["x-stateful-mode"] = "passthrough-boundary";
                diagHeaders["x-stateful-original-tokens-est"] = String(totalOriginal);
                diagHeaders["x-stateful-sent-messages"] = String(nonSystemMsgs.length);
                diagHeaders["x-stateful-sent-tokens-est"] = String(totalSent);
                diagHeaders["x-stateful-saved-tokens-est"] = String(saved);
                repository.recordProxyUsage({
                  namespace: route.namespace,
                  sessionId,
                  originalTokens: totalOriginal,
                  sentTokens: totalSent,
                  toolsOriginal: toolRes.toolsOriginalCount,
                  toolsSent: toolRes.toolsSentCount,
                  toolsSavedTokens: toolRes.toolsSavedTokens,
                  endpoint: route.upstreamPath,
                  mode: "passthrough-boundary",
                  model: typeof payload.model === "string" ? payload.model : "",
                  promptRewriteStatus: rw.rewriteStatus,
                  promptRewriteNote: rw.rewriteNote,
                  toolSelectStatus,
                  toolSelectNote,
                });
              } else {
                let state = repository.getSessionState(route.namespace, sessionId);
                const lastCompactedSeq = state?.lastCompactedSeq ?? -1;
                if (cutIdx - 1 > lastCompactedSeq) {
                  const newlyEvicted: Array<{
                    seq: number;
                    role: string;
                    contentText: string;
                  }> = [];
                  for (let seq = lastCompactedSeq + 1; seq < cutIdx; seq += 1) {
                    newlyEvicted.push({
                      seq,
                      role: normalized[seq].role,
                      contentText: normalized[seq].contentText,
                    });
                  }
                  const updatedSummary = compactEvictedTurns(
                    state?.summary ?? "",
                    newlyEvicted,
                    maxSummaryChars,
                  );
                  state = repository.upsertSessionSummary({
                    namespace: route.namespace,
                    sessionId,
                    summary: updatedSummary,
                    lastCompactedSeq: cutIdx - 1,
                    summarySource: state?.summarySource?.startsWith("llm:")
                      ? state.summarySource
                      : "heuristic",
                  });
                  if (summaryModel) {
                    scheduleBackgroundSummaryRefinement({
                      repository,
                      upstreamBase,
                      upstreamApiKey: config.upstreamApiKey,
                      headers: forwardHeaders,
                      summaryModel: summaryModel,
                      autoExtractMemories,
                      embeddingModel,
                      namespace: route.namespace,
                      sessionId,
                      currentSummary: state?.summary ?? "",
                      lastCompactedSeq: cutIdx - 1,
                      evicted: newlyEvicted,
                      maxSummaryChars,
                    });
                  }
                }

                const activeUser = findActiveUserRequest(normalized, state?.summary);
                const recentSlice = capOldOpenAIToolOutputs(
                  nonSystemMsgs.slice(cutIdx),
                  maxOldToolChars,
                );
                const activeEvicted = activeUser !== null && activeUser.index < cutIdx;
                const pinnedUserMsg =
                  activeEvicted &&
                  recentSlice.length > 0 &&
                  String(recentSlice[0]?.role) !== "user"
                    ? {
                        role: "user",
                        content: `[Active User Request]\n${truncateHeadTail(activeUser.text, 2200)}`,
                      }
                    : null;
                const forwardedRecent = pinnedUserMsg
                  ? [pinnedUserMsg, ...recentSlice]
                  : recentSlice;

                const {
                  rw,
                  toolRes,
                  retrievalKeywords,
                  toolSelectStatus,
                  toolSelectNote,
                } = await prepareTurnAssistance({
                  repository,
                  namespace: route.namespace,
                  sessionId,
                  existingState: state,
                  payload,
                  format: "openai-chat",
                  forwardedMessages: forwardedRecent,
                  normalized,
                  bypassTools,
                  dynamicToolsConfig,
                  llmDynamicTools,
                  llmRetrieval,
                  rewriteUserPrompt,
                  summaryModel,
                  upstreamBase,
                  upstreamApiKey: config.upstreamApiKey,
                  headers: forwardHeaders,
                  timeoutMs: promptRewriteTimeoutMs,
                  diagHeaders,
                });

                const baseQuery = buildRetrievalQuery(normalized, activeUser);
                const query = retrievalKeywords
                  ? `${baseQuery} ${retrievalKeywords}`.trim()
                  : baseQuery;
                const queryEmbedding = embeddingModel
                  ? await fetchEmbeddingVector({
                      upstreamBase,
                      upstreamApiKey: config.upstreamApiKey,
                      embeddingModel,
                      text: query,
                      headers: forwardHeaders,
                    })
                  : undefined;
                const pack = repository.buildContextPack({
                  namespace: route.namespace,
                  sessionId,
                  query,
                  queryEmbedding,
                  maxTokens: contextTokenBudget,
                  excludeTurnSeqFrom: cutIdx,
                });
                const contextText = activeEvicted
                  ? appendActiveRequestToContext(pack.text, activeUser.text)
                  : pack.text;
                const evictedToolsNotice = buildEvictedTurnToolsNotice(
                  nonSystemMsgs,
                  cutIdx,
                  "openai-chat",
                );
                const loopWarning = detectToolLoopWarning(nonSystemMsgs, "openai-chat");
                const groundingWarning = detectGroundingWarning(recentSlice, "openai-chat");
                const finalContextText = joinContextSections(
                  contextText,
                  toolRes.hiddenGroupsNotice,
                  evictedToolsNotice,
                  loopWarning,
                  groundingWarning,
                );
                const pinnedBootstrapMsgs =
                  bootstrapCount > 0 ? nonSystemMsgs.slice(0, bootstrapCount) : [];
                if (bootstrapCount > 0) {
                  diagHeaders["x-stateful-bootstrap-pinned"] = String(bootstrapCount);
                }
                const nextSystem = injectContextIntoOpenAISystem(
                  systemMsgs,
                  finalContextText,
                );
                const finalMessages = appendTrailingWarningToMessages(
                  rw.messages,
                  "openai-chat",
                  loopWarning,
                );
                const rewrittenPayload = {
                  ...payload,
                  messages: [...nextSystem, ...pinnedBootstrapMsgs, ...finalMessages],
                };
                outboundBody = Buffer.from(JSON.stringify(rewrittenPayload), "utf8");

                const recentTokens = forwardedRecent.reduce(
                  (sum, msg) => sum + estimateTokens(extractOpenAIMessageText(msg)),
                  0,
                );
                const totalOriginal = originalTokens + toolRes.toolsOriginalTokens;
                const sentTokens =
                  sumBootstrapTokens(normalized, bootstrapCount) +
                  estimateTokens(finalContextText) +
                  recentTokens +
                  toolRes.toolsSentTokens;
                const savedTokens = Math.max(0, totalOriginal - sentTokens);

                diagHeaders["x-stateful-mode"] = "compacted";
                diagHeaders["x-stateful-original-tokens-est"] = String(totalOriginal);
                diagHeaders["x-stateful-sent-messages"] = String(
                  pinnedBootstrapMsgs.length + forwardedRecent.length,
                );
                diagHeaders["x-stateful-sent-tokens-est"] = String(sentTokens);
                diagHeaders["x-stateful-saved-tokens-est"] = String(savedTokens);

                repository.recordProxyUsage({
                  namespace: route.namespace,
                  sessionId,
                  originalTokens: totalOriginal,
                  sentTokens,
                  toolsOriginal: toolRes.toolsOriginalCount,
                  toolsSent: toolRes.toolsSentCount,
                  toolsSavedTokens: toolRes.toolsSavedTokens,
                  endpoint: route.upstreamPath,
                  mode: "compacted",
                  model: typeof payload.model === "string" ? payload.model : "",
                  promptRewriteStatus: rw.rewriteStatus,
                  promptRewriteNote: rw.rewriteNote,
                  toolSelectStatus,
                  toolSelectNote,
                });
              }
            }
          } else if (isAnthropicMessages && Array.isArray(payload.messages)) {
            const nonSystemMsgs = payload.messages;
            const normalized = normalizeAnthropicMessages(nonSystemMsgs);
            const bootstrapCount = countLeadingBootstrapMessages(normalized);
            const sessionId = deriveSessionId(
              route.namespace,
              normalized,
              route.sessionId,
              extractAnthropicSystemText(payload.system),
            );
            diagHeaders["x-stateful-session"] = sessionId;

            repository.syncSessionTurns({
              namespace: route.namespace,
              sessionId,
              messages: normalized,
            });

            const originalTokens = normalized.reduce((sum, m) => sum + m.tokenEst, 0);
            diagHeaders["x-stateful-original-messages"] = String(nonSystemMsgs.length);
            diagHeaders["x-stateful-original-tokens-est"] = String(originalTokens);

            if (
              nonSystemMsgs.length <= recentMessages + bootstrapCount ||
              originalTokens <= passThroughTokenBudget
            ) {
              const {
                rw,
                toolRes,
                retrievalKeywords,
                toolSelectStatus,
                toolSelectNote,
              } = await prepareTurnAssistance({
                repository,
                namespace: route.namespace,
                sessionId,
                payload,
                format: "anthropic",
                forwardedMessages: nonSystemMsgs,
                normalized,
                bypassTools,
                dynamicToolsConfig,
                llmDynamicTools,
                llmRetrieval,
                rewriteUserPrompt,
                summaryModel,
                upstreamBase,
                upstreamApiKey: config.upstreamApiKey,
                headers: forwardHeaders,
                timeoutMs: promptRewriteTimeoutMs,
                diagHeaders,
              });
              const cappedMessages =
                nonSystemMsgs.length > 2
                  ? capOldAnthropicToolOutputs(rw.messages, maxOldToolChars, {
                      capLength: originalTokens > passThroughTokenBudget,
                    })
                  : rw.messages;
              const cappedModified = cappedMessages.some((m, idx) => m !== rw.messages[idx]);
              const { extraContext, loopWarning } = buildPassthroughExtraContext({
                repository,
                namespace: route.namespace,
                sessionId,
                normalized,
                recentSlice: cappedMessages,
                format: "anthropic",
                hiddenGroupsNotice: toolRes.hiddenGroupsNotice,
                contextTokenBudget,
                extraRetrievalKeywords: retrievalKeywords,
              });
              const finalMessages = appendTrailingWarningToMessages(
                cappedMessages,
                "anthropic",
                loopWarning,
              );
              const trailingModified = finalMessages.some((m, idx) => m !== cappedMessages[idx]);
              let extraNoticeTokens = 0;
              if (
                extraContext ||
                toolRes.modified ||
                rw.modified ||
                cappedModified ||
                trailingModified
              ) {
                if (extraContext) {
                  extraNoticeTokens = estimateTokens(extraContext);
                }
                outboundBody = Buffer.from(
                  JSON.stringify({
                    ...payload,
                    ...(extraContext
                      ? {
                          system: injectContextIntoAnthropicSystem(
                            payload.system,
                            extraContext,
                          ),
                        }
                      : {}),
                    messages: finalMessages,
                  }),
                  "utf8",
                );
              }
              const sentMsgTokens =
                cappedModified || trailingModified
                  ? finalMessages.reduce(
                      (sum, msg) => sum + estimateTokens(extractAnthropicMessageText(msg)),
                      0,
                    )
                  : originalTokens;
              const totalOriginal = originalTokens + toolRes.toolsOriginalTokens;
              const totalSent = sentMsgTokens + toolRes.toolsSentTokens + extraNoticeTokens;
              const saved = Math.max(0, totalOriginal - totalSent);
              diagHeaders["x-stateful-mode"] = "passthrough-short";
              diagHeaders["x-stateful-original-tokens-est"] = String(totalOriginal);
              diagHeaders["x-stateful-sent-messages"] = String(nonSystemMsgs.length);
              diagHeaders["x-stateful-sent-tokens-est"] = String(totalSent);
              diagHeaders["x-stateful-saved-tokens-est"] = String(saved);
              repository.recordProxyUsage({
                namespace: route.namespace,
                sessionId,
                originalTokens: totalOriginal,
                sentTokens: totalSent,
                toolsOriginal: toolRes.toolsOriginalCount,
                toolsSent: toolRes.toolsSentCount,
                toolsSavedTokens: toolRes.toolsSavedTokens,
                endpoint: route.upstreamPath,
                mode: "passthrough-short",
                model: typeof payload.model === "string" ? payload.model : "",
                promptRewriteStatus: rw.rewriteStatus,
                promptRewriteNote: rw.rewriteNote,
                toolSelectStatus,
                toolSelectNote,
              });
            } else {
              const cutIdx = findSafeAnthropicCutIndex(
                nonSystemMsgs,
                normalized,
                recentMessages,
                recentTokenBudget,
              );

              if (cutIdx <= bootstrapCount) {
                const { rw, toolRes, toolSelectStatus, toolSelectNote } = await prepareTurnAssistance({
                  repository,
                  namespace: route.namespace,
                  sessionId,
                  payload,
                  format: "anthropic",
                  forwardedMessages: nonSystemMsgs,
                  normalized,
                  bypassTools,
                  dynamicToolsConfig,
                  llmDynamicTools,
                  llmRetrieval,
                  rewriteUserPrompt,
                  summaryModel,
                  upstreamBase,
                  upstreamApiKey: config.upstreamApiKey,
                  headers: forwardHeaders,
                  timeoutMs: promptRewriteTimeoutMs,
                  diagHeaders,
                });
                const cappedMessages =
                  nonSystemMsgs.length > 4
                    ? capOldAnthropicToolOutputs(rw.messages, maxOldToolChars)
                    : rw.messages;
                const cappedModified = cappedMessages.some((m, idx) => m !== rw.messages[idx]);
                const { extraContext, loopWarning } = buildPassthroughExtraContext({
                  repository,
                  namespace: route.namespace,
                  sessionId,
                  normalized,
                  recentSlice: nonSystemMsgs,
                  format: "anthropic",
                  hiddenGroupsNotice: toolRes.hiddenGroupsNotice,
                  contextTokenBudget,
                });
                const finalMessages = appendTrailingWarningToMessages(
                  cappedMessages,
                  "anthropic",
                  loopWarning,
                );
                const trailingModified = finalMessages.some((m, idx) => m !== cappedMessages[idx]);
                let extraNoticeTokens = 0;
                if (
                  extraContext ||
                  toolRes.modified ||
                  rw.modified ||
                  cappedModified ||
                  trailingModified
                ) {
                  if (extraContext) {
                    extraNoticeTokens = estimateTokens(extraContext);
                  }
                  outboundBody = Buffer.from(
                    JSON.stringify({
                      ...payload,
                      ...(extraContext
                        ? {
                            system: injectContextIntoAnthropicSystem(
                              payload.system,
                              extraContext,
                            ),
                          }
                        : {}),
                      messages: finalMessages,
                    }),
                    "utf8",
                  );
                }
                const sentMsgTokens =
                  cappedModified || trailingModified
                    ? finalMessages.reduce(
                        (sum, msg) => sum + estimateTokens(extractAnthropicMessageText(msg)),
                        0,
                      )
                    : originalTokens;
                const totalOriginal = originalTokens + toolRes.toolsOriginalTokens;
                const totalSent = sentMsgTokens + toolRes.toolsSentTokens + extraNoticeTokens;
                const saved = Math.max(0, totalOriginal - totalSent);
                diagHeaders["x-stateful-mode"] = "passthrough-boundary";
                diagHeaders["x-stateful-original-tokens-est"] = String(totalOriginal);
                diagHeaders["x-stateful-sent-messages"] = String(nonSystemMsgs.length);
                diagHeaders["x-stateful-sent-tokens-est"] = String(totalSent);
                diagHeaders["x-stateful-saved-tokens-est"] = String(saved);
                repository.recordProxyUsage({
                  namespace: route.namespace,
                  sessionId,
                  originalTokens: totalOriginal,
                  sentTokens: totalSent,
                  toolsOriginal: toolRes.toolsOriginalCount,
                  toolsSent: toolRes.toolsSentCount,
                  toolsSavedTokens: toolRes.toolsSavedTokens,
                  endpoint: route.upstreamPath,
                  mode: "passthrough-boundary",
                  model: typeof payload.model === "string" ? payload.model : "",
                  promptRewriteStatus: rw.rewriteStatus,
                  promptRewriteNote: rw.rewriteNote,
                  toolSelectStatus,
                  toolSelectNote,
                });
              } else {
                let state = repository.getSessionState(route.namespace, sessionId);
                const lastCompactedSeq = state?.lastCompactedSeq ?? -1;
                if (cutIdx - 1 > lastCompactedSeq) {
                  const newlyEvicted: Array<{
                    seq: number;
                    role: string;
                    contentText: string;
                  }> = [];
                  for (let seq = lastCompactedSeq + 1; seq < cutIdx; seq += 1) {
                    newlyEvicted.push({
                      seq,
                      role: normalized[seq].role,
                      contentText: normalized[seq].contentText,
                    });
                  }
                  const updatedSummary = compactEvictedTurns(
                    state?.summary ?? "",
                    newlyEvicted,
                    maxSummaryChars,
                  );
                  state = repository.upsertSessionSummary({
                    namespace: route.namespace,
                    sessionId,
                    summary: updatedSummary,
                    lastCompactedSeq: cutIdx - 1,
                    summarySource: state?.summarySource?.startsWith("llm:")
                      ? state.summarySource
                      : "heuristic",
                  });
                  if (summaryModel) {
                    scheduleBackgroundSummaryRefinement({
                      repository,
                      upstreamBase,
                      upstreamApiKey: config.upstreamApiKey,
                      headers: forwardHeaders,
                      summaryModel: summaryModel,
                      autoExtractMemories,
                      embeddingModel,
                      namespace: route.namespace,
                      sessionId,
                      currentSummary: state?.summary ?? "",
                      lastCompactedSeq: cutIdx - 1,
                      evicted: newlyEvicted,
                      maxSummaryChars,
                    });
                  }
                }

                const activeUser = findActiveUserRequest(normalized, state?.summary);
                const recentSlice = capOldAnthropicToolOutputs(
                  nonSystemMsgs.slice(cutIdx),
                  maxOldToolChars,
                );
                const activeEvicted = activeUser !== null && activeUser.index < cutIdx;
                const {
                  rw,
                  toolRes,
                  retrievalKeywords,
                  toolSelectStatus,
                  toolSelectNote,
                } = await prepareTurnAssistance({
                  repository,
                  namespace: route.namespace,
                  sessionId,
                  existingState: state,
                  payload,
                  format: "anthropic",
                  forwardedMessages: recentSlice,
                  normalized,
                  bypassTools,
                  dynamicToolsConfig,
                  llmDynamicTools,
                  llmRetrieval,
                  rewriteUserPrompt,
                  summaryModel,
                  upstreamBase,
                  upstreamApiKey: config.upstreamApiKey,
                  headers: forwardHeaders,
                  timeoutMs: promptRewriteTimeoutMs,
                  diagHeaders,
                });

                const baseQuery = buildRetrievalQuery(normalized, activeUser);
                const query = retrievalKeywords
                  ? `${baseQuery} ${retrievalKeywords}`.trim()
                  : baseQuery;
                const queryEmbedding = embeddingModel
                  ? await fetchEmbeddingVector({
                      upstreamBase,
                      upstreamApiKey: config.upstreamApiKey,
                      embeddingModel,
                      text: query,
                      headers: forwardHeaders,
                    })
                  : undefined;
                const pack = repository.buildContextPack({
                  namespace: route.namespace,
                  sessionId,
                  query,
                  queryEmbedding,
                  maxTokens: contextTokenBudget,
                  excludeTurnSeqFrom: cutIdx,
                });
                const contextText = activeEvicted
                  ? appendActiveRequestToContext(pack.text, activeUser.text)
                  : pack.text;
                const evictedToolsNotice = buildEvictedTurnToolsNotice(
                  nonSystemMsgs,
                  cutIdx,
                  "anthropic",
                );
                const loopWarning = detectToolLoopWarning(nonSystemMsgs, "anthropic");
                const groundingWarning = detectGroundingWarning(recentSlice, "anthropic");
                const finalContextText = joinContextSections(
                  contextText,
                  toolRes.hiddenGroupsNotice,
                  evictedToolsNotice,
                  loopWarning,
                  groundingWarning,
                );
                const pinnedBootstrapMsgs =
                  bootstrapCount > 0 ? nonSystemMsgs.slice(0, bootstrapCount) : [];
                if (bootstrapCount > 0) {
                  diagHeaders["x-stateful-bootstrap-pinned"] = String(bootstrapCount);
                }
                const finalMessages = appendTrailingWarningToMessages(
                  rw.messages,
                  "anthropic",
                  loopWarning,
                );
                const rewrittenPayload = {
                  ...payload,
                  system: injectContextIntoAnthropicSystem(payload.system, finalContextText),
                  messages: [...pinnedBootstrapMsgs, ...finalMessages],
                };
                outboundBody = Buffer.from(JSON.stringify(rewrittenPayload), "utf8");

                const recentTokens = recentSlice.reduce(
                  (sum, msg) => sum + estimateTokens(extractAnthropicMessageText(msg)),
                  0,
                );
                const totalOriginal = originalTokens + toolRes.toolsOriginalTokens;
                const sentTokens =
                  sumBootstrapTokens(normalized, bootstrapCount) +
                  estimateTokens(finalContextText) +
                  recentTokens +
                  toolRes.toolsSentTokens;
                const savedTokens = Math.max(0, totalOriginal - sentTokens);

                diagHeaders["x-stateful-mode"] = "compacted";
                diagHeaders["x-stateful-original-tokens-est"] = String(totalOriginal);
                diagHeaders["x-stateful-sent-messages"] = String(
                  pinnedBootstrapMsgs.length + recentSlice.length,
                );
                diagHeaders["x-stateful-sent-tokens-est"] = String(sentTokens);
                diagHeaders["x-stateful-saved-tokens-est"] = String(savedTokens);

                repository.recordProxyUsage({
                  namespace: route.namespace,
                  sessionId,
                  originalTokens: totalOriginal,
                  sentTokens,
                  toolsOriginal: toolRes.toolsOriginalCount,
                  toolsSent: toolRes.toolsSentCount,
                  toolsSavedTokens: toolRes.toolsSavedTokens,
                  endpoint: route.upstreamPath,
                  mode: "compacted",
                  model: typeof payload.model === "string" ? payload.model : "",
                  promptRewriteStatus: rw.rewriteStatus,
                  promptRewriteNote: rw.rewriteNote,
                  toolSelectStatus,
                  toolSelectNote,
                });
              }
            }
          } else if (isOpenAIResponses && Array.isArray(payload.input)) {
            const msgItems = payload.input.filter(
              (item: any) =>
                item &&
                typeof item === "object" &&
                typeof item.role === "string" &&
                (item.role === "user" || item.role === "assistant"),
            );
            if (msgItems.length === payload.input.length && msgItems.length > 0) {
              const normalized = normalizeOpenAIMessages(msgItems);
              const bootstrapCount = countLeadingBootstrapMessages(normalized);
              const sessionId = deriveSessionId(
                route.namespace,
                normalized,
                route.sessionId,
                typeof payload.instructions === "string" ? payload.instructions : "",
              );
              diagHeaders["x-stateful-session"] = sessionId;
              repository.syncSessionTurns({
                namespace: route.namespace,
                sessionId,
                messages: normalized,
              });

              const originalTokens = normalized.reduce((sum, m) => sum + m.tokenEst, 0);
              const cutIdx =
                msgItems.length > recentMessages + bootstrapCount &&
                originalTokens > passThroughTokenBudget
                  ? Math.max(0, msgItems.length - recentMessages)
                  : 0;
              if (cutIdx > bootstrapCount) {
                let state = repository.getSessionState(route.namespace, sessionId);
                const lastCompactedSeq = state?.lastCompactedSeq ?? -1;
                if (cutIdx - 1 > lastCompactedSeq) {
                  const newlyEvicted = [];
                  for (let seq = lastCompactedSeq + 1; seq < cutIdx; seq += 1) {
                    newlyEvicted.push({
                      seq,
                      role: normalized[seq].role,
                      contentText: normalized[seq].contentText,
                    });
                  }
                  const updatedSummary = compactEvictedTurns(
                    state?.summary ?? "",
                    newlyEvicted,
                    maxSummaryChars,
                  );
                  state = repository.upsertSessionSummary({
                    namespace: route.namespace,
                    sessionId,
                    summary: updatedSummary,
                    lastCompactedSeq: cutIdx - 1,
                    summarySource: state?.summarySource?.startsWith("llm:")
                      ? state.summarySource
                      : "heuristic",
                  });
                  if (summaryModel) {
                    scheduleBackgroundSummaryRefinement({
                      repository,
                      upstreamBase,
                      upstreamApiKey: config.upstreamApiKey,
                      headers: forwardHeaders,
                      summaryModel: summaryModel,
                      autoExtractMemories,
                      embeddingModel,
                      namespace: route.namespace,
                      sessionId,
                      currentSummary: state?.summary ?? "",
                      lastCompactedSeq: cutIdx - 1,
                      evicted: newlyEvicted,
                      maxSummaryChars,
                    });
                  }
                }
                const activeUser = findActiveUserRequest(normalized, state?.summary);
                const query = buildRetrievalQuery(normalized, activeUser);
                const queryEmbedding = embeddingModel
                  ? await fetchEmbeddingVector({
                      upstreamBase,
                      upstreamApiKey: config.upstreamApiKey,
                      embeddingModel,
                      text: query,
                      headers: forwardHeaders,
                    })
                  : undefined;
                const pack = repository.buildContextPack({
                  namespace: route.namespace,
                  sessionId,
                  query,
                  queryEmbedding,
                  maxTokens: contextTokenBudget,
                  excludeTurnSeqFrom: cutIdx,
                });
                const recentSlice = msgItems.slice(cutIdx);
                const activeEvicted = activeUser !== null && activeUser.index < cutIdx;
                const contextText = activeEvicted
                  ? appendActiveRequestToContext(pack.text, activeUser.text)
                  : pack.text;
                const pinnedUserMsg =
                  activeEvicted &&
                  recentSlice.length > 0 &&
                  String(recentSlice[0]?.role) !== "user"
                    ? {
                        role: "user",
                        content: `[Active User Request]\n${truncateHeadTail(activeUser.text, 2200)}`,
                      }
                    : null;
                const forwardedRecent = pinnedUserMsg
                  ? [pinnedUserMsg, ...recentSlice]
                  : recentSlice;
                const { rw, toolRes, toolSelectStatus, toolSelectNote } = await prepareTurnAssistance({
                  repository,
                  namespace: route.namespace,
                  sessionId,
                  existingState: state,
                  payload,
                  format: "openai-responses",
                  forwardedMessages: forwardedRecent,
                  normalized,
                  bypassTools,
                  dynamicToolsConfig,
                  llmDynamicTools,
                  llmRetrieval,
                  rewriteUserPrompt,
                  summaryModel,
                  upstreamBase,
                  upstreamApiKey: config.upstreamApiKey,
                  headers: forwardHeaders,
                  timeoutMs: promptRewriteTimeoutMs,
                  diagHeaders,
                });
                const evictedToolsNotice = buildEvictedTurnToolsNotice(
                  msgItems,
                  cutIdx,
                  "openai-responses",
                );
                const loopWarning = detectToolLoopWarning(msgItems, "openai-responses");
                const groundingWarning = detectGroundingWarning(recentSlice, "openai-responses");
                const finalContextText = joinContextSections(
                  contextText,
                  toolRes.hiddenGroupsNotice,
                  evictedToolsNotice,
                  loopWarning,
                  groundingWarning,
                );
                const pinnedBootstrapMsgs =
                  bootstrapCount > 0 ? msgItems.slice(0, bootstrapCount) : [];
                if (bootstrapCount > 0) {
                  diagHeaders["x-stateful-bootstrap-pinned"] = String(bootstrapCount);
                }
                const finalMessages = appendTrailingWarningToMessages(
                  rw.messages,
                  "openai-responses",
                  loopWarning,
                );
                const nextInstructions = payload.instructions
                  ? `${String(payload.instructions)}\n\n---\n${finalContextText}`
                  : finalContextText;
                outboundBody = Buffer.from(
                  JSON.stringify({
                    ...payload,
                    instructions: nextInstructions,
                    input: [...pinnedBootstrapMsgs, ...finalMessages],
                  }),
                  "utf8",
                );
                const recentTokens =
                  normalized
                    .slice(cutIdx)
                    .reduce((sum, m) => sum + m.tokenEst, 0) +
                  (pinnedUserMsg ? estimateTokens(pinnedUserMsg.content) : 0);
                const totalOriginal = originalTokens + toolRes.toolsOriginalTokens;
                const sentTokens =
                  sumBootstrapTokens(normalized, bootstrapCount) +
                  estimateTokens(finalContextText) +
                  recentTokens +
                  toolRes.toolsSentTokens;
                diagHeaders["x-stateful-mode"] = "compacted";
                diagHeaders["x-stateful-original-tokens-est"] = String(totalOriginal);
                diagHeaders["x-stateful-sent-tokens-est"] = String(sentTokens);
                diagHeaders["x-stateful-saved-tokens-est"] = String(
                  Math.max(0, totalOriginal - sentTokens),
                );
                repository.recordProxyUsage({
                  namespace: route.namespace,
                  sessionId,
                  originalTokens: totalOriginal,
                  sentTokens,
                  toolsOriginal: toolRes.toolsOriginalCount,
                  toolsSent: toolRes.toolsSentCount,
                  toolsSavedTokens: toolRes.toolsSavedTokens,
                  endpoint: route.upstreamPath,
                  mode: "compacted",
                  model: typeof payload.model === "string" ? payload.model : "",
                  promptRewriteStatus: rw.rewriteStatus,
                  promptRewriteNote: rw.rewriteNote,
                  toolSelectStatus,
                  toolSelectNote,
                });
              } else {
                const { rw, toolRes, toolSelectStatus, toolSelectNote } = await prepareTurnAssistance({
                  repository,
                  namespace: route.namespace,
                  sessionId,
                  payload,
                  format: "openai-responses",
                  forwardedMessages: msgItems,
                  normalized,
                  bypassTools,
                  dynamicToolsConfig,
                  llmDynamicTools,
                  llmRetrieval,
                  rewriteUserPrompt,
                  summaryModel,
                  upstreamBase,
                  upstreamApiKey: config.upstreamApiKey,
                  headers: forwardHeaders,
                  timeoutMs: promptRewriteTimeoutMs,
                  diagHeaders,
                });
                const { extraContext, loopWarning } = buildPassthroughExtraContext({
                  repository,
                  namespace: route.namespace,
                  sessionId,
                  normalized,
                  recentSlice: msgItems,
                  format: "openai-responses",
                  hiddenGroupsNotice: toolRes.hiddenGroupsNotice,
                  contextTokenBudget,
                });
                const finalMessages = appendTrailingWarningToMessages(
                  rw.messages,
                  "openai-responses",
                  loopWarning,
                );
                const trailingModified = finalMessages.some((m, idx) => m !== rw.messages[idx]);
                let extraNoticeTokens = 0;
                if (extraContext || toolRes.modified || rw.modified || trailingModified) {
                  let nextInstructions = payload.instructions;
                  if (extraContext) {
                    extraNoticeTokens = estimateTokens(extraContext);
                    nextInstructions = payload.instructions
                      ? `${String(payload.instructions)}\n\n---\n${extraContext}`
                      : extraContext;
                  }
                  outboundBody = Buffer.from(
                    JSON.stringify({
                      ...payload,
                      ...(extraContext ? { instructions: nextInstructions } : {}),
                      input: finalMessages,
                    }),
                    "utf8",
                  );
                }
                const totalOriginal = originalTokens + toolRes.toolsOriginalTokens;
                const totalSent = originalTokens + toolRes.toolsSentTokens + extraNoticeTokens;
                diagHeaders["x-stateful-mode"] = "passthrough-short";
                diagHeaders["x-stateful-original-tokens-est"] = String(totalOriginal);
                diagHeaders["x-stateful-sent-tokens-est"] = String(totalSent);
                diagHeaders["x-stateful-saved-tokens-est"] = String(
                  Math.max(0, totalOriginal - totalSent),
                );
                repository.recordProxyUsage({
                  namespace: route.namespace,
                  sessionId,
                  originalTokens: totalOriginal,
                  sentTokens: totalSent,
                  toolsOriginal: toolRes.toolsOriginalCount,
                  toolsSent: toolRes.toolsSentCount,
                  toolsSavedTokens: toolRes.toolsSavedTokens,
                  endpoint: route.upstreamPath,
                  mode: "passthrough-short",
                  model: typeof payload.model === "string" ? payload.model : "",
                  promptRewriteStatus: rw.rewriteStatus,
                  promptRewriteNote: rw.rewriteNote,
                  toolSelectStatus,
                  toolSelectNote,
                });
              }
            }
          }
        }
      }

      const controller = new AbortController();
      let clientAborted = false;
      const timer = setTimeout(() => controller.abort(), timeoutMs);
      res.on("close", () => {
        if (!res.writableEnded) {
          clientAborted = true;
          controller.abort();
        }
      });

      const startedAt = Date.now();
      const fetchUpstream = (): Promise<Response> =>
        fetch(targetUrl, {
          method,
          headers: forwardHeaders,
          body: outboundBody ? new Uint8Array(outboundBody) : undefined,
          signal: controller.signal,
        });

      try {
        let upstreamRes: Response;
        try {
          upstreamRes = await fetchUpstream();
        } catch (firstErr) {
          if (!isRetryablePreHeaderError(firstErr, clientAborted || controller.signal.aborted)) {
            throw firstErr;
          }
          console.warn(
            `[stateful-proxy] upstream retry ${method} ${targetUrl} after ${Date.now() - startedAt}ms: ${formatUpstreamErrorDetail(firstErr)}`,
          );
          await new Promise((r) => setTimeout(r, 150));
          upstreamRes = await fetchUpstream();
        }
        await forwardAndPipeResponse(upstreamRes, res, diagHeaders);
      } finally {
        clearTimeout(timer);
      }
    } catch (error) {
      const detail = formatUpstreamErrorDetail(error);
      console.error(`[stateful-proxy] 502 ${req.method ?? "GET"} ${req.url ?? "/"}: ${detail}`);
      if (!res.headersSent) {
        res.writeHead(502, { "content-type": "application/json" });
        res.end(
          JSON.stringify({
            error: {
              message: `Stateful Context Proxy error: ${detail}`,
              type: "proxy_error",
            },
          }),
        );
      } else if (!res.writableEnded) {
        res.end();
      }
    }
  });

  return {
    server,
    close: () =>
      new Promise<void>((resolve, reject) => {
        if (maintenanceTimer) clearInterval(maintenanceTimer);
        server.close((err) => (err ? reject(err) : resolve()));
      }),
  };
}
