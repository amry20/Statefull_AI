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
  llmSelectedGroups?: string[];
  llmToolsDecisionRan?: boolean;
  config: DynamicToolsConfig;
}

export interface McpGroupCatalogEntry {
  group: string;
  count: number;
  samples: string[];
  summary: string;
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
    expansion: "chrome-devtools page navigate click",
  },
  {
    pattern: /\b(graf|graph|arsitektur|caller|callee|simbol|dependensi|cypher)\b/i,
    expansion: "codebase-memory graph architecture trace symbol",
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
    pattern: /\b(dokumentasi|library|sdk|docs|context7|microsoft)\b/i,
    expansion: "context7 library docs query microsoft",
  },
  {
    pattern: /\b(sandbox|terminal|shell|command|compile|pytest|npm|gradle|adb|install|build|jalankan|eksekusi|run)\b/i,
    expansion: "context-mode execute command shell terminal",
  },
  {
    pattern: /\b(sqz|berkas|direktori|folder|grep|patch)\b/i,
    expansion: "sqz grep read search",
  },
  {
    pattern: /\b(notebook|jupyter|ipynb|cell)\b/i,
    expansion: "ide-notebook jupyter notebook",
  },
  {
    pattern: /\b(webpage|website|url|fetch|http|https|browsing)\b/i,
    expansion: "ide-web fetch webpage browser",
  },
  {
    pattern: /\b(git|commit|diff|branch|pull\s*request|changed\s*files)\b/i,
    expansion: "ide-git git diff changed",
  },
  {
    pattern: /\b(test|unit\s*test|pytest|jest|vitest|coverage|test\s*failure)\b/i,
    expansion: "ide-test test failure",
  },
  {
    pattern: /\b(extension|ekstensi|workspace|vscode\s*api)\b/i,
    expansion: "ide-vscode extension workspace",
  },
];

const IDE_DYNAMIC_GROUP_RULES: Array<{ group: string; pattern: RegExp }> = [
  {
    group: "ide-notebook",
    pattern: /^(?:copilot_)?(?:.*notebook.*|create_new_jupyter.*)$/i,
  },
  {
    group: "ide-web",
    pattern: /^(?:fetch_webpage|open_browser_page|open_simple_browser|web_search|search_web|browser_.+)$/i,
  },
  {
    group: "ide-git",
    pattern: /^(?:git_diff|git_status|git_log|git_commit|get_changed_files|create_pull_request|github_.+)$/i,
  },
  {
    group: "ide-test",
    pattern: /^(?:run_tests|get_test_failures|test_failure|debug_test.*)$/i,
  },
  {
    group: "ide-vscode",
    pattern: /^(?:install_extension|run_vscode_command|create_new_workspace|get_vscode_api)$/i,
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

  for (const rule of IDE_DYNAMIC_GROUP_RULES) {
    if (rule.pattern.test(toolName)) {
      return {
        isMcp: true,
        group: rule.group,
        shortName: toolName,
      };
    }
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

function matchesAlwaysKeep(
  name: string,
  shortName: string,
  patterns: string[],
  group = "",
): boolean {
  if (patterns.length === 0) return false;
  const loweredName = name.toLowerCase();
  const loweredShort = shortName.toLowerCase();
  const loweredGroup = group.toLowerCase();
  for (const raw of patterns) {
    const pat = raw.trim().toLowerCase();
    if (!pat) continue;
    if (
      loweredName === pat ||
      loweredName.startsWith(pat) ||
      loweredShort === pat ||
      loweredShort.startsWith(pat) ||
      (loweredGroup &&
        loweredGroup !== "core" &&
        (loweredGroup === pat ||
          loweredGroup.startsWith(pat) ||
          (loweredGroup.length >= 6 && pat.startsWith(loweredGroup))))
    ) {
      return true;
    }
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

export function listCoreToolNames(tools: any[], format: ToolFormat): string[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  const names: string[] = [];
  for (let i = 0; i < tools.length; i += 1) {
    const meta = extractToolMetadata(tools[i], i, format);
    if (!meta.isMcp && meta.name) {
      names.push(meta.name);
    }
  }
  return names;
}

export function buildMcpGroupCatalog(
  tools: any[],
  format: ToolFormat,
  config?: Pick<DynamicToolsConfig, "enabled" | "minToolsToFilter" | "minToolsTokenThreshold">,
): McpGroupCatalogEntry[] {
  if (!Array.isArray(tools) || tools.length === 0) return [];
  if (config) {
    if (!config.enabled) return [];
    const origTokens = estimateTokens(JSON.stringify(tools));
    if (tools.length <= config.minToolsToFilter && origTokens <= config.minToolsTokenThreshold) {
      return [];
    }
  }

  const byGroup = new Map<string, ToolMetadata[]>();
  for (let i = 0; i < tools.length; i += 1) {
    const meta = extractToolMetadata(tools[i], i, format);
    if (!meta.isMcp || !meta.group) continue;
    const list = byGroup.get(meta.group);
    if (list) list.push(meta);
    else byGroup.set(meta.group, [meta]);
  }

  const out: McpGroupCatalogEntry[] = [];
  for (const [group, items] of byGroup.entries()) {
    const samples = items
      .map((m) => m.shortName || m.name)
      .filter(Boolean)
      .slice(0, 5);
    const descs = items
      .map((m) => m.description.replace(/\s+/g, " ").trim())
      .filter(Boolean)
      .slice(0, 2)
      .map((d) => (d.length > 65 ? `${d.slice(0, 62)}...` : d));
    const descPart = descs.length > 0 ? ` — ${descs.join("; ")}` : "";
    out.push({
      group,
      count: items.length,
      samples,
      summary: `- ${group} (${items.length}): ${samples.join(", ")}${descPart}`,
    });
  }
  return out;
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
    llmSelectedGroups = [],
    llmToolsDecisionRan = false,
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

  const ttlLimit = Math.max(1, config.toolTtlRequests ?? 6);
  const speculativeTtl = Math.min(2, ttlLimit);
  const metas = tools.map((tool, idx) => extractToolMetadata(tool, idx, format));
  const queryLower = query.toLowerCase();
  const combinedHaystack = contextText.trim() ? `${query}\n${contextText}` : query;
  const stickySet = new Set(stickyToolNames);
  const llmGroupSet = new Set(
    llmSelectedGroups.map((g) => g.trim().toLowerCase()).filter(Boolean),
  );
  const keptIndices = new Set<number>();
  const confirmedActiveTools = new Set<string>();
  const speculativeActiveTools = new Set<string>();

  // Layer 1 (Mandatory Safety Set, explicit mentions checked ONLY against active query)
  // + Layer 4 (TTL-bounded Sticky, or topic-pruned when helper AI re-evaluated groups)
  for (const meta of metas) {
    if (!meta.name) {
      keptIndices.add(meta.index);
      continue;
    }
    const isCore = !meta.isMcp;
    const isPatternKept = matchesAlwaysKeep(
      meta.name,
      meta.shortName,
      config.alwaysKeepPatterns,
      meta.group,
    );
    const isUsedInHistory = usedToolNames.has(meta.name);
    const isUsed = llmToolsDecisionRan
      ? isUsedInHistory && llmGroupSet.has(meta.group)
      : isUsedInHistory;
    const isForced = forcedToolName === meta.name;
    const isExplicitlyMentioned =
      hasExplicitTokenMention(queryLower, meta.name) ||
      (meta.shortName.length >= 6 && hasExplicitTokenMention(queryLower, meta.shortName));

    if (isUsed || isForced || isExplicitlyMentioned) {
      confirmedActiveTools.add(meta.name);
    }

    let isAliveSticky = false;
    if (stickySet.has(meta.name)) {
      const lastSeq = stickyLastUsed[meta.name];
      const allowedByTopic = !llmToolsDecisionRan || llmGroupSet.has(meta.group);
      if (allowedByTopic && (lastSeq === undefined || currentRequestSeq - lastSeq < ttlLimit)) {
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
  const expandedQueryLower = expandedQueryOnly.toLowerCase();
  const baseScores = new Map<number, number>();
  const shortMentionedIndices = new Set<number>();
  const coActivatedGroups = new Set<string>();
  const explicitGroupMentions = new Set<string>();

  for (const meta of metas) {
    if (!meta.isMcp) continue;
    const rawScore = computeFuzzySimilarity(query, meta.searchText);
    const queryExpScore = computeFuzzySimilarity(expandedQueryOnly, meta.searchText);
    const ctxExpScore = computeFuzzySimilarity(expandedCombined, meta.searchText) * 0.85;
    let score = Math.max(rawScore, queryExpScore, ctxExpScore);

    const shortMentioned =
      meta.shortName.length >= 3 && hasExplicitTokenMention(queryLower, meta.shortName);
    if (shortMentioned) {
      shortMentionedIndices.add(meta.index);
    }

    const groupInQuery =
      meta.group.length >= 3 &&
      (hasExplicitTokenMention(queryLower, meta.group) ||
        hasExplicitTokenMention(expandedQueryLower, meta.group));
    const groupSelectedByLlm = llmGroupSet.has(meta.group);
    if (groupInQuery || groupSelectedByLlm) {
      score += 0.45;
      if (/\b(read|grep|list|search|execute|batch|index|trace|schema|invoke|navigate|click|screenshot|query|docs|remember|recall|checkpoint)\b/i.test(meta.shortName)) {
        score += 0.04;
      }
      coActivatedGroups.add(meta.group);
      explicitGroupMentions.add(meta.group);
    }
    const allowUsedCoActivation = !llmToolsDecisionRan || llmGroupSet.has(meta.group);
    if ((allowUsedCoActivation && usedToolNames.has(meta.name)) || score >= 0.38) {
      coActivatedGroups.add(meta.group);
    }
    if (score >= 0.28) {
      speculativeActiveTools.add(meta.name);
    }
    baseScores.set(meta.index, score);
  }

  const candidates: Array<{ index: number; score: number; shortMentioned: boolean; group: string; name: string }> = [];
  for (const meta of metas) {
    if (!meta.isMcp || keptIndices.has(meta.index)) continue;
    let score = baseScores.get(meta.index) ?? 0;
    if (coActivatedGroups.has(meta.group)) {
      score += 0.20;
    }
    if (score >= 0.28 || explicitGroupMentions.has(meta.group)) {
      candidates.push({
        index: meta.index,
        score,
        shortMentioned: shortMentionedIndices.has(meta.index),
        group: meta.group,
        name: meta.name,
      });
    }
  }

  candidates.sort((a, b) => {
    if (b.score !== a.score) return b.score - a.score;
    return a.index - b.index;
  });

  const stickyCap = Math.max(config.maxTools, 16);
  const perGroupAutoCap = 6;
  const unlockedPerGroup = new Map<string, number>();

  // Layer 5 Auto-Unlock: an explicitly mentioned or helper-AI-selected MCP group
  // in the active query can unlock up to 6 of its highest-priority tools.
  if (explicitGroupMentions.size > 0) {
    for (const cand of candidates) {
      if (keptIndices.size >= Math.max(stickyCap, keptIndices.size + perGroupAutoCap)) break;
      if (!explicitGroupMentions.has(cand.group)) continue;
      const usedCount = unlockedPerGroup.get(cand.group) ?? 0;
      if (usedCount >= perGroupAutoCap) continue;
      keptIndices.add(cand.index);
      speculativeActiveTools.add(cand.name);
      unlockedPerGroup.set(cand.group, usedCount + 1);
    }
  }

  const effectiveMax = Math.max(config.maxTools, keptIndices.size);
  for (const cand of candidates) {
    if (keptIndices.size >= effectiveMax) break;
    if (keptIndices.has(cand.index)) continue;
    const usedCount = unlockedPerGroup.get(cand.group) ?? 0;
    if (usedCount >= perGroupAutoCap && !cand.shortMentioned) {
      continue;
    }
    keptIndices.add(cand.index);
    speculativeActiveTools.add(cand.name);
    unlockedPerGroup.set(cand.group, usedCount + 1);
  }

  const selectedTools = tools.filter((_, idx) => keptIndices.has(idx));
  const pruned = selectedTools.length < tools.length;

  // Rebuild active sticky list from ONLY currently kept MCP tools (decayed tools are dropped).
  // Confirmed (called/forced/explicit) tools get full ttlLimit; speculative group-unlocked tools
  // only get speculativeTtl (2 requests) unless actually called.
  const nextStickyList: string[] = [];
  const nextStickyLastUsed: Record<string, number> = {};
  const keptMcpMetas = metas.filter((m) => m.isMcp && keptIndices.has(m.index) && m.name);
  const speculativeLastUsed = currentRequestSeq - (ttlLimit - speculativeTtl);

  for (const meta of keptMcpMetas) {
    if (nextStickyList.length >= Math.max(stickyCap, keptMcpMetas.length)) break;
    nextStickyList.push(meta.name);
    if (confirmedActiveTools.has(meta.name)) {
      nextStickyLastUsed[meta.name] = currentRequestSeq;
    } else if (speculativeActiveTools.has(meta.name)) {
      nextStickyLastUsed[meta.name] = stickyLastUsed[meta.name] ?? speculativeLastUsed;
    } else {
      nextStickyLastUsed[meta.name] = stickyLastUsed[meta.name] ?? speculativeLastUsed;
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
