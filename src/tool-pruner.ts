import { computeFuzzySimilarity, estimateTokens } from "./compactor.js";

export type ToolFormat = "openai-chat" | "anthropic" | "openai-responses";

export interface DynamicToolsConfig {
  enabled: boolean;
  maxTools: number;
  minToolsToFilter: number;
  minToolsTokenThreshold: number;
  toolTtlRequests: number;
  alwaysKeepPatterns: string[];
}

export interface PruneToolsInput {
  tools: any[];
  format: ToolFormat;
  query: string;
  contextText: string;
  usedToolNames: Set<string>;
  forcedToolName: string | null;
  stickyToolNames: string[];
  stickyLastUsed?: Record<string, number>;
  currentRequestSeq?: number;
  config: DynamicToolsConfig;
}

export interface PruneToolsResult {
  tools: any[];
  pruned: boolean;
  originalCount: number;
  sentCount: number;
  originalTokensEst: number;
  sentTokensEst: number;
  savedTokensEst: number;
  nextStickyToolNames: string[];
  nextStickyLastUsed: Record<string, number>;
  hiddenGroupsNotice: string;
}

interface ToolMetadata {
  index: number;
  name: string;
  description: string;
  paramKeys: string[];
  isMcp: boolean;
  group: string;
  shortName: string;
  searchText: string;
}

// Domain-specific rules come first so generic verbs do not crowd out 12-term keyword caps.
const BILINGUAL_INTENT_RULES: Array<{ pattern: RegExp; expansion: string }> = [
  {
    pattern: /\b(browser|web|halaman|klik|localhost|screenshot|console|network|dom)\b/i,
    expansion: "chrome devtools page navigate click",
  },
  {
    pattern: /\b(graf|graph|arsitektur|caller|callee|simbol|dependensi|cypher)\b/i,
    expansion: "graph architecture trace symbol outline",
  },
  {
    pattern: /\b(memori|memory|ingat|checkpoint|turn_search|context_pack)\b/i,
    expansion: "memory remember recall checkpoint task",
  },
  {
    pattern: /\b(cad|3d|mesh|fem|freecad|geometri|viewport)\b/i,
    expansion: "freecad object part fem view",
  },
  {
    pattern: /\b(dokumentasi|library|sdk|docs|context7)\b/i,
    expansion: "context7 library docs query",
  },
  {
    pattern: /\b(sandbox|terminal|shell|command|compile|pytest|npm)\b/i,
    expansion: "execute command shell terminal run",
  },
  {
    pattern: /\b(berkas|direktori|folder|grep|patch)\b/i,
    expansion: "read edit file grep directory",
  },
];

export function extractForcedToolName(
  toolChoice: unknown,
  format: ToolFormat,
): string | null {
  if (!toolChoice || typeof toolChoice !== "object") return null;
  const choice = toolChoice as Record<string, any>;
  if (format === "openai-chat") {
    if (choice.type === "function" && typeof choice.function?.name === "string") {
      return choice.function.name;
    }
    return null;
  }
  if (format === "openai-responses") {
    if (choice.type === "function") {
      const name = choice.name ?? choice.function?.name;
      return typeof name === "string" ? name : null;
    }
    return null;
  }
  if (format === "anthropic") {
    if (choice.type === "tool" && typeof choice.name === "string") {
      return choice.name;
    }
    return null;
  }
  return null;
}

export function extractUsedToolNamesFromMessages(
  messages: any[],
  format: ToolFormat,
): Set<string> {
  const names = new Set<string>();
  if (!Array.isArray(messages)) return names;

  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    if (format === "openai-chat") {
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const name = tc?.function?.name ?? tc?.name;
          if (typeof name === "string" && name.trim()) {
            names.add(name.trim());
          }
        }
      }
    } else if (format === "anthropic") {
      if (Array.isArray(msg.content)) {
        for (const block of msg.content) {
          if (block?.type === "tool_use" && typeof block.name === "string" && block.name.trim()) {
            names.add(block.name.trim());
          }
        }
      }
    } else if (format === "openai-responses") {
      if (msg.type === "function_call" && typeof msg.name === "string" && msg.name.trim()) {
        names.add(msg.name.trim());
      }
      if (Array.isArray(msg.tool_calls)) {
        for (const tc of msg.tool_calls) {
          const name = tc?.function?.name ?? tc?.name;
          if (typeof name === "string" && name.trim()) {
            names.add(name.trim());
          }
        }
      }
    }
  }

  return names;
}

export function detectToolGroup(toolName: string): {
  isMcp: boolean;
  group: string;
  shortName: string;
} {
  const mcpUnderscore = toolName.match(/^mcp_([^_]+(?:-[^_]+)*)_(.+)$/i);
  if (mcpUnderscore) {
    return {
      isMcp: true,
      group: mcpUnderscore[1].toLowerCase(),
      shortName: mcpUnderscore[2],
    };
  }

  const doubleUnderscore = toolName.match(/^([a-z0-9-]+)__(.+)$/i);
  if (doubleUnderscore) {
    return {
      isMcp: true,
      group: doubleUnderscore[1].toLowerCase(),
      shortName: doubleUnderscore[2],
    };
  }

  return {
    isMcp: false,
    group: "core",
    shortName: toolName,
  };
}

export function expandBilingualIntentQuery(text: string): string {
  const additions: string[] = [];
  for (const rule of BILINGUAL_INTENT_RULES) {
    if (rule.pattern.test(text)) {
      additions.push(rule.expansion);
    }
  }
  return additions.length > 0 ? `${additions.join(" ")} ${text}` : text;
}

function extractToolMetadata(
  tool: any,
  index: number,
  format: ToolFormat,
): ToolMetadata {
  let name = "";
  let description = "";
  let schema: any = null;

  if (format === "openai-chat") {
    const fn = tool?.function ?? tool;
    name = typeof fn?.name === "string" ? fn.name : "";
    description = typeof fn?.description === "string" ? fn.description : "";
    schema = fn?.parameters;
  } else if (format === "anthropic") {
    name = typeof tool?.name === "string" ? tool.name : "";
    description = typeof tool?.description === "string" ? tool.description : "";
    schema = tool?.input_schema;
  } else {
    name =
      typeof tool?.name === "string"
        ? tool.name
        : typeof tool?.function?.name === "string"
          ? tool.function.name
          : "";
    description =
      typeof tool?.description === "string"
        ? tool.description
        : typeof tool?.function?.description === "string"
          ? tool.function.description
          : "";
    schema = tool?.parameters ?? tool?.function?.parameters;
  }

  const paramKeys =
    schema && typeof schema === "object" && schema.properties && typeof schema.properties === "object"
      ? Object.keys(schema.properties)
      : [];

  const { isMcp, group, shortName } = detectToolGroup(name);
  const searchText = `${name} ${group} ${shortName} ${description} ${paramKeys.join(" ")}`;

  return {
    index,
    name,
    description,
    paramKeys,
    isMcp,
    group,
    shortName,
    searchText,
  };
}

function matchesAlwaysKeep(name: string, patterns: string[]): boolean {
  if (patterns.length === 0) return false;
  const lowered = name.toLowerCase();
  for (const raw of patterns) {
    const pat = raw.trim().toLowerCase();
    if (!pat) continue;
    if (lowered === pat || lowered.startsWith(pat)) return true;
  }
  return false;
}

function escapeRegex(input: string): string {
  return input.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function hasExplicitTokenMention(haystackLower: string, token: string): boolean {
  if (!token) return false;
  const pattern = new RegExp(`(?:^|[^a-z0-9_-])${escapeRegex(token.toLowerCase())}(?:$|[^a-z0-9_-])`);
  return pattern.test(haystackLower);
}

export function pruneToolsForRequest(input: PruneToolsInput): PruneToolsResult {
  const {
    tools,
    format,
    query,
    contextText,
    usedToolNames,
    forcedToolName,
    stickyToolNames,
    stickyLastUsed = {},
    currentRequestSeq = 1,
    config,
  } = input;

  if (!config.enabled || !Array.isArray(tools) || tools.length === 0) {
    const origTokens = Array.isArray(tools) && tools.length > 0 ? estimateTokens(JSON.stringify(tools)) : 0;
    return {
      tools: tools ?? [],
      pruned: false,
      originalCount: tools?.length ?? 0,
      sentCount: tools?.length ?? 0,
      originalTokensEst: origTokens,
      sentTokensEst: origTokens,
      savedTokensEst: 0,
      nextStickyToolNames: stickyToolNames,
      nextStickyLastUsed: stickyLastUsed,
      hiddenGroupsNotice: "",
    };
  }

  const originalTokensEst = estimateTokens(JSON.stringify(tools));
  if (
    tools.length <= config.minToolsToFilter &&
    originalTokensEst <= config.minToolsTokenThreshold
  ) {
    return {
      tools,
      pruned: false,
      originalCount: tools.length,
      sentCount: tools.length,
      originalTokensEst,
      sentTokensEst: originalTokensEst,
      savedTokensEst: 0,
      nextStickyToolNames: stickyToolNames,
      nextStickyLastUsed: stickyLastUsed,
      hiddenGroupsNotice: "",
    };
  }

  const ttlLimit = Math.max(1, config.toolTtlRequests ?? 8);
  const metas = tools.map((tool, idx) => extractToolMetadata(tool, idx, format));
  const queryLower = query.toLowerCase();
  const combinedHaystack = contextText.trim() ? `${query}\n${contextText}` : query;
  const stickySet = new Set(stickyToolNames);
  const keptIndices = new Set<number>();
  const freshActiveTools = new Set<string>();

  // Layer 1 (Mandatory Safety Set, explicit mentions checked ONLY against active query)
  // + Layer 4 (TTL-bounded Sticky)
  for (const meta of metas) {
    if (!meta.name) {
      keptIndices.add(meta.index);
      continue;
    }
    const isCore = !meta.isMcp;
    const isPatternKept = matchesAlwaysKeep(meta.name, config.alwaysKeepPatterns);
    const isUsed = usedToolNames.has(meta.name);
    const isForced = forcedToolName === meta.name;
    const isExplicitlyMentioned =
      hasExplicitTokenMention(queryLower, meta.name) ||
      (meta.shortName.length >= 6 && hasExplicitTokenMention(queryLower, meta.shortName));

    if (isUsed || isForced || isExplicitlyMentioned) {
      freshActiveTools.add(meta.name);
    }

    let isAliveSticky = false;
    if (stickySet.has(meta.name)) {
      const lastSeq = stickyLastUsed[meta.name];
      if (lastSeq === undefined || currentRequestSeq - lastSeq < ttlLimit) {
        isAliveSticky = true;
      }
    }

    if (isCore || isPatternKept || isUsed || isForced || isExplicitlyMentioned || isAliveSticky) {
      keptIndices.add(meta.index);
    }
  }

  // Layer 2 & 3 (Bilingual Intent Expansion + Parameter-Key Scoring + MCP Group Co-Activation)
  const expandedCombined = expandBilingualIntentQuery(combinedHaystack);
  const expandedQueryOnly = expandBilingualIntentQuery(query);
  const baseScores = new Map<number, number>();
  const coActivatedGroups = new Set<string>();
  const explicitGroupMentions = new Set<string>();

  for (const meta of metas) {
    if (!meta.isMcp) continue;
    const rawScore = computeFuzzySimilarity(query, meta.searchText);
    const queryExpScore = computeFuzzySimilarity(expandedQueryOnly, meta.searchText);
    const ctxExpScore = computeFuzzySimilarity(expandedCombined, meta.searchText) * 0.85;
    let score = Math.max(rawScore, queryExpScore, ctxExpScore);

    const groupInQuery =
      meta.group.length >= 3 && hasExplicitTokenMention(queryLower, meta.group);
    if (groupInQuery) {
      score += 0.45;
      coActivatedGroups.add(meta.group);
      explicitGroupMentions.add(meta.group);
    }
    if (usedToolNames.has(meta.name) || score >= 0.38) {
      coActivatedGroups.add(meta.group);
    }
    if (score >= 0.28) {
      freshActiveTools.add(meta.name);
    }
    baseScores.set(meta.index, score);
  }

  const candidates: Array<{ index: number; score: number; group: string; name: string }> = [];
  for (const meta of metas) {
    if (!meta.isMcp || keptIndices.has(meta.index)) continue;
    let score = baseScores.get(meta.index) ?? 0;
    if (coActivatedGroups.has(meta.group)) {
      score += 0.20;
    }
    if (score >= 0.28 || explicitGroupMentions.has(meta.group)) {
      candidates.push({ index: meta.index, score, group: meta.group, name: meta.name });
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  const stickyCap = Math.max(config.maxTools, 16);

  // Layer 5 Auto-Unlock: an explicitly mentioned MCP group in the active query
  // can unlock up to 6 of its highest-scoring tools.
  if (explicitGroupMentions.size > 0) {
    const unlockedPerGroup = new Map<string, number>();
    for (const cand of candidates) {
      if (keptIndices.size >= Math.max(stickyCap, keptIndices.size + 6)) break;
      if (!explicitGroupMentions.has(cand.group)) continue;
      const usedCount = unlockedPerGroup.get(cand.group) ?? 0;
      if (usedCount >= 6) continue;
      keptIndices.add(cand.index);
      freshActiveTools.add(cand.name);
      unlockedPerGroup.set(cand.group, usedCount + 1);
    }
  }

  const effectiveMax = Math.max(config.maxTools, keptIndices.size);
  for (const cand of candidates) {
    if (keptIndices.size >= effectiveMax) break;
    if (keptIndices.has(cand.index)) continue;
    keptIndices.add(cand.index);
    freshActiveTools.add(cand.name);
  }

  const selectedTools = tools.filter((_, idx) => keptIndices.has(idx));
  const pruned = selectedTools.length < tools.length;

  // Rebuild active sticky list from ONLY currently kept MCP tools (decayed tools are dropped)
  const nextStickyList: string[] = [];
  const nextStickyLastUsed: Record<string, number> = {};
  const keptMcpMetas = metas.filter((m) => m.isMcp && keptIndices.has(m.index) && m.name);

  for (const meta of keptMcpMetas) {
    if (nextStickyList.length >= Math.max(stickyCap, keptMcpMetas.length)) break;
    nextStickyList.push(meta.name);
    if (freshActiveTools.has(meta.name)) {
      nextStickyLastUsed[meta.name] = currentRequestSeq;
    } else {
      nextStickyLastUsed[meta.name] = stickyLastUsed[meta.name] ?? currentRequestSeq;
    }
  }

  // Layer 5 (Hidden Tool Groups Notice)
  const hiddenCounts = new Map<string, number>();
  for (const meta of metas) {
    if (keptIndices.has(meta.index)) continue;
    hiddenCounts.set(meta.group, (hiddenCounts.get(meta.group) ?? 0) + 1);
  }
  let hiddenGroupsNotice = "";
  if (hiddenCounts.size > 0) {
    const groupSummary = Array.from(hiddenCounts.entries())
      .map(([group, count]) => `${group}(${count})`)
      .join(", ");
    hiddenGroupsNotice = `[Hidden Tool Groups Available (mention group/tool name to activate)]: ${groupSummary}`;
  }

  const sentTokensEst = pruned ? estimateTokens(JSON.stringify(selectedTools)) : originalTokensEst;
  const savedTokensEst = Math.max(0, originalTokensEst - sentTokensEst);

  return {
    tools: selectedTools,
    pruned,
    originalCount: tools.length,
    sentCount: selectedTools.length,
    originalTokensEst,
    sentTokensEst,
    savedTokensEst,
    nextStickyToolNames: nextStickyList,
    nextStickyLastUsed,
    hiddenGroupsNotice,
  };
}
