import { createHash } from "node:crypto";

const STOPWORDS = new Set([
  // English
  "a", "an", "and", "are", "as", "at", "be", "but", "by", "can", "could",
  "did", "do", "does", "for", "from", "had", "has", "have", "he", "her",
  "here", "his", "how", "i", "if", "in", "into", "is", "it", "its", "just",
  "me", "my", "no", "not", "now", "of", "on", "or", "our", "out", "please",
  "she", "so", "some", "that", "the", "their", "them", "then", "there",
  "these", "they", "this", "to", "up", "us", "was", "we", "were", "what",
  "when", "where", "which", "who", "will", "with", "would", "you", "your",
  // Indonesian
  "ada", "adalah", "agar", "akan", "aku", "atau", "bagaimana", "bisa", "buat",
  "dan", "dari", "dengan", "di", "dia", "gimana", "ini", "itu", "jadi", "jika",
  "juga", "kalau", "kami", "kamu", "karena", "ke", "kita", "lagi", "lalu",
  "masih", "mau", "nya", "oleh", "pada", "saat", "saja", "sama", "saya",
  "sebagai", "sudah", "tapi", "tentang", "tetapi", "tidak", "tolong", "untuk",
  "yang",
]);

export function estimateTokens(text: string): number {
  if (!text) return 0;
  return Math.max(1, Math.ceil(text.length / 3.8));
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex");
}

export function truncateChars(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 16) return clean.slice(0, maxChars);
  return `${clean.slice(0, maxChars - 14).trimEnd()} [...truncated]`;
}

export function truncateHeadTail(
  text: string,
  maxChars: number,
  headRatio = 0.35,
): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 64) return truncateChars(clean, maxChars);
  const marker = "\n... [middle truncated] ...\n";
  const budget = maxChars - marker.length;
  const headChars = Math.max(24, Math.floor(budget * headRatio));
  const tailChars = Math.max(24, budget - headChars);
  return `${clean.slice(0, headChars).trimEnd()}${marker}${clean.slice(clean.length - tailChars).trimStart()}`;
}

function splitIdentifierParts(token: string): string[] {
  const parts: string[] = [];
  const pieces = token
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .split(/[/_.\-:]+/);
  for (const p of pieces) {
    const clean = p.trim();
    if (clean.length >= 2) parts.push(clean);
  }
  return parts;
}

export function extractKeywordsForSearch(text: string, maxTerms = 12): string {
  const cleaned = text
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/[^\p{L}\p{N}_./-]+/gu, " ")
    .trim();

  if (!cleaned) return "";

  const tokens = cleaned.split(/\s+/);
  const scored: string[] = [];
  const seen = new Set<string>();

  const pushTerm = (candidate: string): boolean => {
    const token = candidate.replace(/^[./-]+|[./-]+$/g, "");
    if (token.length < 2) return false;
    const lowered = token.toLowerCase();
    if (STOPWORDS.has(lowered)) return false;
    if (/^\d{1,2}$/.test(token)) return false;
    if (seen.has(lowered)) return false;
    seen.add(lowered);
    scored.push(token);
    return scored.length >= maxTerms;
  };

  for (const raw of tokens) {
    const token = raw.replace(/^[./-]+|[./-]+$/g, "");
    if (token.length < 2) continue;
    if (pushTerm(token)) break;
    if (/[/_.-]|[a-z][A-Z]/.test(token)) {
      let full = false;
      for (const part of splitIdentifierParts(token)) {
        if (pushTerm(part)) {
          full = true;
          break;
        }
      }
      if (full) break;
    }
  }

  return scored.join(" ");
}

function buildCharTrigrams(text: string): Set<string> {
  const norm = text
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  const grams = new Set<string>();
  if (norm.length < 3) {
    if (norm) grams.add(norm);
    return grams;
  }
  const limit = Math.min(norm.length - 2, 1200);
  for (let i = 0; i < limit; i += 1) {
    grams.add(norm.slice(i, i + 3));
  }
  return grams;
}

export function computeFuzzySimilarity(query: string, candidate: string): number {
  const queryKeywords = extractKeywordsForSearch(query, 12)
    .toLowerCase()
    .split(/\s+/)
    .filter((w) => w.length >= 2);
  if (queryKeywords.length === 0) return 0;

  const candLower = candidate.toLowerCase();
  if (!candLower.trim()) return 0;

  let tokenHits = 0;
  for (const kw of queryKeywords) {
    if (candLower.includes(kw)) {
      tokenHits += 1;
    } else if (kw.length >= 5) {
      const stem = kw.slice(0, Math.max(4, kw.length - 2));
      if (candLower.includes(stem)) {
        tokenHits += 0.7;
      }
    }
  }
  const tokenScore = tokenHits / queryKeywords.length;

  const qGrams = buildCharTrigrams(queryKeywords.join(" "));
  const cGrams = buildCharTrigrams(candLower);
  let gramHits = 0;
  for (const g of qGrams) {
    if (cGrams.has(g)) gramHits += 1;
  }
  const trigramContainment = qGrams.size > 0 ? gramHits / qGrams.size : 0;

  return tokenScore * 0.65 + trigramContainment * 0.35;
}

export function extractQueryFocusedSnippet(
  text: string,
  query: string,
  maxChars = 560,
): string {
  const clean = text.replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;

  const keywords = extractKeywordsForSearch(query, 10)
    .toLowerCase()
    .split(/\s+/)
    .filter((k) => k.length >= 3);

  if (keywords.length > 0) {
    const lowered = clean.toLowerCase();
    let bestIdx = -1;
    for (const kw of keywords) {
      const idx = lowered.indexOf(kw);
      if (idx !== -1 && (bestIdx === -1 || idx < bestIdx)) {
        bestIdx = idx;
      }
    }

    if (bestIdx > 100) {
      const start = Math.max(0, bestIdx - 110);
      const windowBudget = Math.max(80, maxChars - 18);
      const slice = clean.slice(start, start + windowBudget).trim();
      const prefix = start > 0 ? "..." : "";
      const suffix = start + windowBudget < clean.length ? " [...truncated]" : "";
      return `${prefix}${slice}${suffix}`;
    }
  }

  return truncateChars(clean, maxChars);
}

function extractFilePaths(text: string, maxFiles = 10): string[] {
  const matches = text.match(
    /(?:^|[\s"'`(])((?:[a-zA-Z0-9_.-]+[\\/])+[a-zA-Z0-9_.-]+\.[a-zA-Z0-9]{1,8}|\.env|package\.json|tsconfig\.json|README\.md|memory\.md)/g,
  );
  if (!matches) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of matches) {
    const clean = raw.replace(/^[\s"'`(]+/, "").replace(/\\/g, "/");
    if (clean.length > 100 || /^https?:\/\//i.test(clean)) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= maxFiles) break;
  }
  return out;
}

export function extractUserRequestText(text: string): string | null {
  const match = text.match(/<userRequest>([\s\S]*?)<\/userRequest>/i);
  if (!match) return null;
  const inner = match[1].trim();
  return inner.length > 0 ? inner : null;
}

export function isToolResultOnlyUserMessage(text: string): boolean {
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  if (lines.length === 0) return false;
  return lines.every((l) => /^\[tool_result:[^\]]*\]/i.test(l));
}

export function isBootstrapInstructionMessage(text: string): boolean {
  if (extractUserRequestText(text) !== null) return false;
  if (isToolResultOnlyUserMessage(text)) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    /^You are (?:an expert AI programming assistant|a (?:highly sophisticated|helpful|coding|software)\s+(?:AI\s+)?(?:assistant|agent))\b/i.test(
      trimmed,
    ) ||
    /<(?:instructions|modeInstructions|custom_instructions|user_instructions|system_instruction|rules|copilot-instructions)\b/i.test(
      trimmed,
    ) ||
    /^<(?:environment_info|workspace_info)\b/i.test(trimmed) ||
    /^(?:#\s*AGENTS\.md\b|<!--\s*AGENTS\b)/im.test(trimmed)
  );
}

export function countLeadingBootstrapMessages(
  messages: Array<{ role: string; contentText: string }>,
): number {
  let count = 0;
  for (const msg of messages) {
    if (msg.role !== "user") break;
    if (!isBootstrapInstructionMessage(msg.contentText)) break;
    count += 1;
  }
  return count;
}

export function isConversationSummaryMessage(text: string): boolean {
  if (extractUserRequestText(text) !== null) return false;
  const trimmed = text.trim();
  if (!trimmed) return false;
  return (
    /<conversation-summary>[\s\S]*?<\/conversation-summary>/i.test(trimmed) ||
    /^The following is a compressed version of the preceeding history in the current conversation\b/i.test(
      trimmed,
    ) ||
    /^Your task is to create a comprehensive, detailed summary of the entire conversation\b/i.test(
      trimmed,
    ) ||
    /^Summarize the conversation history so far\b/i.test(trimmed)
  );
}

export function isScaffoldingUserMessage(text: string): boolean {
  if (extractUserRequestText(text) !== null) return false;
  const trimmed = text.trim();
  if (!trimmed) return true;
  return (
    isBootstrapInstructionMessage(trimmed) ||
    isConversationSummaryMessage(trimmed) ||
    /^<(?:context|editorContext|reminderInstructions)\b/i.test(trimmed)
  );
}

const ERROR_ANCHOR_RE =
  /\b(FATAL EXCEPTION|AndroidRuntime|Shutting down VM|Caused by:|Traceback|panic:|AssertionError|Segmentation fault|OutOfMemoryError|BUILD FAILED|FAILURE:|Exception:|Error:|ERROR|FAILED)\b/;

/**
 * Compacts oversized tool outputs while preserving head context, high-signal
 * error/stack-trace blocks in the middle, and tail lines.
 */
export function compactOldToolOutput(text: string, maxChars: number): string {
  const clean = text.trim();
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 120) return truncateHeadTail(clean, maxChars, 0.35);

  const lines = clean.split(/\r?\n/);
  if (lines.length < 4) {
    return truncateHeadTail(clean, maxChars, 0.35);
  }

  let anchorIdx = -1;
  for (let i = 0; i < lines.length; i += 1) {
    if (ERROR_ANCHOR_RE.test(lines[i])) {
      anchorIdx = i;
      break;
    }
  }
  if (anchorIdx === -1) {
    if (maxChars > 240) {
      const prefix = "\n... [earlier tool output compacted by proxy (";
      const suffix =
        " chars omitted) — already read earlier; use grep/search to find symbols instead of re-reading] ...\n";
      const approxMarkerLen = prefix.length + String(clean.length).length + suffix.length;
      if (maxChars > approxMarkerLen + 80) {
        const budget = maxChars - approxMarkerLen;
        const headChars = Math.max(24, Math.floor(budget * 0.35));
        const tailChars = Math.max(24, budget - headChars);
        const head = clean.slice(0, headChars).trimEnd();
        const tail = clean.slice(clean.length - tailChars).trimStart();
        const omittedChars = Math.max(1, clean.length - headChars - tailChars);
        const joined = `${head}${prefix}${omittedChars}${suffix}${tail}`;
        if (joined.length <= maxChars) {
          return joined;
        }
      }
    }
    return truncateHeadTail(clean, maxChars, 0.35);
  }

  const selected = new Set<number>();
  const headBudget = Math.floor(maxChars * 0.18);
  const errorBudget = Math.floor(maxChars * 0.55);
  const tailBudget = Math.max(80, Math.floor(maxChars * 0.2));

  let headUsed = 0;
  for (let i = 0; i < lines.length; i += 1) {
    const cost = lines[i].length + 1;
    if (selected.size > 0 && headUsed + cost > headBudget) break;
    if (cost > headBudget && selected.size === 0) break;
    selected.add(i);
    headUsed += cost;
  }

  let errUsed = 0;
  const errStart = Math.max(0, anchorIdx - 1);
  for (let i = errStart; i < lines.length; i += 1) {
    if (selected.has(i)) continue;
    const cost = lines[i].length + 1;
    if (errUsed > 0 && errUsed + cost > errorBudget) break;
    if (cost > errorBudget && errUsed === 0) break;
    selected.add(i);
    errUsed += cost;
  }

  let tailUsed = 0;
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    if (selected.has(i)) continue;
    const cost = lines[i].length + 1;
    if (tailUsed > 0 && tailUsed + cost > tailBudget) break;
    if (cost > tailBudget && tailUsed === 0) break;
    selected.add(i);
    tailUsed += cost;
  }

  if (selected.size === 0) {
    return truncateHeadTail(clean, maxChars, 0.35);
  }

  const sorted = Array.from(selected).sort((a, b) => a - b);
  const out: string[] = [];
  let prev = -1;
  for (const idx of sorted) {
    if (prev !== -1 && idx > prev + 1) {
      let omittedChars = 0;
      for (let g = prev + 1; g < idx; g += 1) {
        omittedChars += lines[g].length + 1;
      }
      out.push(`... [omitted ${omittedChars} chars] ...`);
    }
    out.push(lines[idx]);
    prev = idx;
  }
  if (prev < lines.length - 1) {
    let omittedChars = 0;
    for (let g = prev + 1; g < lines.length; g += 1) {
      omittedChars += lines[g].length + 1;
    }
    out.push(`... [omitted ${omittedChars} chars] ...`);
  }

  const joined = out.join("\n");
  return joined.length <= maxChars ? joined : truncateHeadTail(joined, maxChars, 0.35);
}

/**
 * Formats an evicted turn for LLM summary refinement: skips VS Code scaffolding
 * turns, unwraps `<userRequest>` blocks, and uses head-tail / error-aware compaction
 * so boilerplate prefixes never hide the actual request, stack traces, or details.
 */
export function formatTurnForSummaryPrompt(turn: {
  seq: number;
  role: string;
  contentText: string;
}): string | null {
  const raw = turn.contentText ?? "";
  if (turn.role === "user") {
    const hasImage = /\[image\]/i.test(raw);
    const userReq = extractUserRequestText(raw);
    if (userReq) {
      const cleanReq = truncateHeadTail(userReq.replace(/\s+/g, " "), 800);
      const imgSuffix = hasImage && !/\[image\]/i.test(cleanReq) ? " [attached image]" : "";
      return `[#${turn.seq} user] ${cleanReq}${imgSuffix}`;
    }
    if (isScaffoldingUserMessage(raw)) {
      return null;
    }
    const cleanUser = raw.replace(/\s+/g, " ").trim();
    if (!cleanUser) return null;
    return `[#${turn.seq} user] ${truncateHeadTail(cleanUser, 800)}`;
  }

  if (turn.role === "tool") {
    const trimmed = raw.trim();
    if (!trimmed) return null;
    return `[#${turn.seq} tool] ${compactOldToolOutput(trimmed, 750)}`;
  }

  const normalized = raw.replace(/\s+/g, " ").trim();
  if (!normalized) return null;
  const maxChars = turn.role === "assistant" ? 800 : 500;
  return `[#${turn.seq} ${turn.role}] ${truncateHeadTail(normalized, maxChars)}`;
}

function isBoilerplateGoalLine(goalLine: string): boolean {
  const body = goalLine.replace(/^Goal:\s*/i, "").trim();
  return isScaffoldingUserMessage(body);
}

function summarizeSingleTurn(role: string, contentText: string): string | null {
  const normalized = contentText.replace(/\s+/g, " ").trim();
  if (!normalized) return null;

  if (role === "tool") {
    const hasError = /\b(error|failed|exception|enoent|econnrefused|fatal|400|401|403|404|500)\b/i.test(
      normalized,
    );
    if (!hasError && normalized.length > 220) {
      return `tool: ${truncateChars(normalized, 120)}`;
    }
    return `tool: ${truncateChars(normalized, 180)}`;
  }

  if (role === "user") {
    const userReq = extractUserRequestText(contentText);
    if (userReq) {
      return `user: ${truncateChars(userReq.replace(/\s+/g, " "), 220)}`;
    }
    if (isScaffoldingUserMessage(normalized)) {
      return null;
    }
    return `user: ${truncateChars(normalized, 200)}`;
  }

  if (role === "assistant") {
    return `assistant: ${truncateChars(normalized, 220)}`;
  }

  return `${role}: ${truncateChars(normalized, 160)}`;
}

export function compactEvictedTurns(
  existingSummary: string,
  evictedTurns: Array<{ seq: number; role: string; contentText: string }>,
  maxChars = 2800,
): string {
  if (evictedTurns.length === 0) return existingSummary;

  let goalLine = "";
  const fileSet = new Set<string>();
  const filesOrder: string[] = [];
  const narrativeLines: string[] = [];
  const progressLines: string[] = [];

  const addFiles = (paths: string[]): void => {
    for (const p of paths) {
      const key = p.toLowerCase();
      if (fileSet.has(key)) continue;
      fileSet.add(key);
      filesOrder.push(p);
    }
  };

  if (existingSummary.trim()) {
    const lines = existingSummary.split(/\r?\n/);
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      if (trimmed.startsWith("Goal:") && !goalLine) {
        if (!isBoilerplateGoalLine(trimmed)) {
          goalLine = trimmed;
        }
      } else if (trimmed.startsWith("Files:")) {
        const body = trimmed.replace(/^Files:\s*/i, "");
        addFiles(
          body
            .split(",")
            .map((s) => s.trim())
            .filter(Boolean),
        );
      } else if (/^-\s*\[#\d+\]/.test(trimmed)) {
        progressLines.push(trimmed);
      } else if (!trimmed.startsWith("Progress:")) {
        narrativeLines.push(trimmed.replace(/^-\s+/, ""));
      }
    }
  }

  for (const turn of evictedTurns) {
    if (turn.role === "user") {
      const userReq = extractUserRequestText(turn.contentText);
      if (userReq) {
        goalLine = `Goal: ${truncateChars(userReq.replace(/\s+/g, " "), 240)}`;
      } else if (!goalLine && !isScaffoldingUserMessage(turn.contentText)) {
        const cleanUser = turn.contentText.replace(/\s+/g, " ").trim();
        if (cleanUser) {
          goalLine = `Goal: ${truncateChars(cleanUser, 240)}`;
        }
      }
    }
    if (!(turn.role === "user" && isScaffoldingUserMessage(turn.contentText))) {
      addFiles(extractFilePaths(turn.contentText, 6));
    }
    const line = summarizeSingleTurn(turn.role, turn.contentText);
    if (!line) continue;
    const formatted = `- [#${turn.seq}] ${line}`;
    if (progressLines[progressLines.length - 1] !== formatted) {
      progressLines.push(formatted);
    }
  }

  // Enforce maxChars by keeping Goal + Files + LLM narrative + newest progress lines.
  const headerParts: string[] = [];
  if (goalLine) headerParts.push(goalLine);
  if (filesOrder.length > 0) {
    headerParts.push(`Files: ${filesOrder.slice(-10).join(", ")}`);
  }
  if (narrativeLines.length > 0) {
    const narrativeBudget = Math.max(240, Math.floor(maxChars * 0.6));
    headerParts.push(truncateChars(narrativeLines.join("\n"), narrativeBudget));
  }
  headerParts.push("Progress:");
  const header = headerParts.join("\n");
  const kept: string[] = [];
  let used = header.length;

  for (let i = progressLines.length - 1; i >= 0; i -= 1) {
    const line = progressLines[i];
    const needed = line.length + 1;
    if (used + needed > maxChars) {
      if (kept.length === 0 && maxChars - used > 90) {
        kept.unshift(truncateChars(line, Math.max(80, maxChars - used - 2)));
      }
      break;
    }
    kept.unshift(line);
    used += needed;
  }

  return kept.length > 0 ? `${header}\n${kept.join("\n")}`.trim() : header.trim();
}
