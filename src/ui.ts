export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Stateful Context Proxy — Dashboard</title>
  <style>
    :root {
      --bg: #0b0f17;
      --panel: #121824;
      --panel-2: #182132;
      --border: #263248;
      --text: #e6edf7;
      --muted: #8ea0bd;
      --accent: #4f8cff;
      --accent-soft: rgba(79, 140, 255, 0.14);
      --green: #2ecc71;
      --green-soft: rgba(46, 204, 113, 0.14);
      --amber: #f5b041;
      --amber-soft: rgba(245, 176, 65, 0.14);
      --red: #ff5c5c;
      --mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: var(--sans);
      background: var(--bg);
      color: var(--text);
      line-height: 1.45;
      font-size: 14px;
    }
    .wrap {
      max-width: 1320px;
      margin: 0 auto;
      padding: 20px;
    }
    header {
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
      justify-content: space-between;
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px 18px;
      margin-bottom: 16px;
    }
    .brand {
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .brand h1 {
      margin: 0;
      font-size: 17px;
      font-weight: 650;
      letter-spacing: -0.01em;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 3px 9px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 600;
    }
    .badge.ok { background: var(--green-soft); color: var(--green); }
    .badge.off { background: rgba(255, 92, 92, 0.15); color: var(--red); }
    .dot {
      width: 7px;
      height: 7px;
      border-radius: 50%;
      background: currentColor;
    }
    .submeta {
      font-size: 12px;
      color: var(--muted);
      font-family: var(--mono);
      margin-top: 2px;
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 10px;
    }
    select, input[type="text"], input[type="number"], button {
      background: var(--panel-2);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 7px 11px;
      font-size: 13px;
      font-family: inherit;
    }
    .form-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(260px, 1fr));
      gap: 14px;
      margin-bottom: 16px;
    }
    .field {
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .field label {
      font-size: 12px;
      color: var(--muted);
      font-weight: 600;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .field-row {
      display: flex;
      gap: 8px;
      align-items: center;
    }
    .field-row select, .field-row input { flex: 1; min-width: 0; }
    .hint { font-size: 12px; color: var(--muted); }
    button {
      cursor: pointer;
      font-weight: 500;
    }
    button:hover { border-color: var(--accent); }
    button.primary {
      background: var(--accent-soft);
      border-color: rgba(79, 140, 255, 0.45);
      color: #cfe0ff;
    }
    label.toggle {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      font-size: 12px;
      color: var(--muted);
      cursor: pointer;
    }
    .kpis {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(240px, 1fr));
      gap: 12px;
      margin-bottom: 16px;
    }
    .card {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 14px 16px;
    }
    .card .label {
      font-size: 12px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.04em;
      margin-bottom: 6px;
    }
    .card .val {
      font-size: 24px;
      font-weight: 700;
      letter-spacing: -0.02em;
    }
    .card .detail {
      margin-top: 6px;
      font-size: 12px;
      color: var(--muted);
      font-family: var(--mono);
    }
    .tabs {
      display: flex;
      gap: 6px;
      margin-bottom: 12px;
      flex-wrap: wrap;
    }
    .tab {
      padding: 8px 14px;
      border-radius: 8px;
      background: var(--panel);
      border: 1px solid var(--border);
      color: var(--muted);
      cursor: pointer;
      font-weight: 500;
    }
    .tab.active {
      background: var(--accent-soft);
      border-color: var(--accent);
      color: var(--text);
    }
    .panel {
      background: var(--panel);
      border: 1px solid var(--border);
      border-radius: 12px;
      padding: 16px;
    }
    .hidden { display: none; }
    .toolbar {
      display: flex;
      gap: 8px;
      margin-bottom: 12px;
      flex-wrap: wrap;
    }
    .toolbar input[type="text"] {
      flex: 1;
      min-width: 220px;
    }
    .table-wrap {
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: auto;
      max-height: 360px;
      background: rgba(11, 15, 23, 0.35);
    }
    .table-wrap.tall {
      max-height: 460px;
    }
    table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 13px;
    }
    th, td {
      text-align: left;
      padding: 7px 10px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }
    th {
      color: var(--muted);
      font-weight: 600;
      font-size: 12px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .table-wrap thead th {
      position: sticky;
      top: 0;
      z-index: 2;
      background: var(--panel-2);
    }
    .table-wrap tbody tr:last-child td {
      border-bottom: none;
    }
    .nowrap { white-space: nowrap; }
    .pager {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      margin-top: 10px;
      font-size: 12px;
      color: var(--muted);
    }
    .pager-controls {
      display: flex;
      align-items: center;
      gap: 8px;
    }
    .pager button {
      padding: 4px 10px;
      font-size: 12px;
    }
    .pager button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
      border-color: var(--border);
    }
    tr.clickable { cursor: pointer; }
    tr.clickable:hover { background: var(--panel-2); }
    tr.selected { background: var(--accent-soft); }
    .mono { font-family: var(--mono); font-size: 12px; }
    .pill {
      display: inline-block;
      padding: 2px 7px;
      border-radius: 6px;
      font-size: 11px;
      font-family: var(--mono);
      background: var(--panel-2);
      border: 1px solid var(--border);
      color: var(--text);
      margin: 2px 4px 2px 0;
    }
    .pill.green { background: var(--green-soft); border-color: rgba(46, 204, 113, 0.35); color: var(--green); }
    .pill.amber { background: var(--amber-soft); border-color: rgba(245, 176, 65, 0.35); color: var(--amber); }
    .detail-box {
      margin-top: 14px;
      padding: 14px;
      border-radius: 10px;
      background: var(--panel-2);
      border: 1px solid var(--border);
    }
    pre {
      margin: 8px 0 0;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: var(--mono);
      font-size: 12px;
      color: #d7e2f3;
      background: #0d121c;
      padding: 10px;
      border-radius: 8px;
      border: 1px solid var(--border);
      max-height: 300px;
      overflow: auto;
    }
    .empty {
      color: var(--muted);
      padding: 18px 4px;
      text-align: center;
      font-size: 13px;
    }
    .split {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(360px, 1fr));
      gap: 14px;
    }
    h3 { margin: 0 0 10px; font-size: 14px; color: var(--muted); text-transform: uppercase; letter-spacing: 0.04em; }
  </style>
</head>
<body>
  <div class="wrap">
    <header>
      <div>
        <div class="brand">
          <h1>Stateful Context Proxy</h1>
          <span id="statusBadge" class="badge off"><span class="dot"></span>Connecting</span>
        </div>
        <div id="upstreamMeta" class="submeta">Loading configuration...</div>
      </div>
      <div class="controls">
        <select id="nsSelect" title="Namespace filter">
          <option value="">All namespaces</option>
        </select>
        <label class="toggle">
          <input type="checkbox" id="autoRefresh" checked />
          Auto 5s
        </label>
        <button id="refreshBtn" class="primary">Refresh</button>
      </div>
    </header>

    <section class="kpis">
      <div class="card">
        <div class="label">Saved Tokens</div>
        <div class="val" id="kpiSaved">0</div>
        <div class="detail" id="kpiSavedDetail">-</div>
      </div>
      <div class="card">
        <div class="label">Requests & Sessions</div>
        <div class="val" id="kpiReqs">0</div>
        <div class="detail" id="kpiReqsDetail">-</div>
      </div>
      <div class="card">
        <div class="label">Stored State</div>
        <div class="val" id="kpiStored">0 turns</div>
        <div class="detail" id="kpiStoredDetail">-</div>
      </div>
      <div class="card">
        <div class="label">Active Proxy Config</div>
        <div class="val" id="kpiConfig">Dynamic Tools</div>
        <div class="detail" id="kpiConfigDetail">-</div>
      </div>
    </section>

    <div class="tabs">
      <button class="tab active" data-tab="sessions">Sessions</button>
      <button class="tab" data-tab="memories">Memories</button>
      <button class="tab" data-tab="tasks">Tasks & Checkpoints</button>
      <button class="tab" data-tab="turns">Turn Search</button>
      <button class="tab" data-tab="logs">Request Logs</button>
      <button class="tab" data-tab="settings">Settings</button>
    </div>

    <section id="tab-sessions" class="panel">
      <div class="toolbar">
        <input id="sessionQuery" type="text" placeholder="Filter session ID, namespace, or summary..." />
        <label class="toggle">
          <input type="checkbox" id="sessionOnlySaved" />
          Saved &gt; 0 only
        </label>
        <select id="sessionPageSize" title="Rows per page">
          <option value="10" selected>10 / page</option>
          <option value="25">25 / page</option>
          <option value="50">50 / page</option>
          <option value="0">All</option>
        </select>
      </div>
      <div id="sessionsTable" class="table-wrap"></div>
      <div id="sessionsPager" class="pager hidden"></div>
      <div id="sessionDetail" class="detail-box hidden"></div>
    </section>

    <section id="tab-memories" class="panel hidden">
      <div class="toolbar">
        <input id="memQuery" type="text" placeholder="Filter memories (FTS5 / fuzzy)..." />
        <button id="memSearchBtn" class="primary">Search</button>
      </div>
      <div id="memoriesList" class="table-wrap tall"></div>
    </section>

    <section id="tab-tasks" class="panel hidden">
      <div class="split">
        <div>
          <h3>Tasks</h3>
          <div id="tasksList"></div>
        </div>
        <div>
          <h3>Latest Checkpoints</h3>
          <div id="checkpointsList"></div>
        </div>
      </div>
    </section>

    <section id="tab-turns" class="panel hidden">
      <div class="toolbar">
        <input id="turnQuery" type="text" placeholder="Search stored proxy turns (leave empty for recent)..." />
        <button id="turnSearchBtn" class="primary">Search Turns</button>
      </div>
      <div id="turnsList" class="table-wrap tall"></div>
    </section>

    <section id="tab-logs" class="panel hidden">
      <div id="logsList" class="table-wrap tall"></div>
    </section>

    <section id="tab-settings" class="panel hidden">
      <h3>Live Proxy Configuration (persisted in SQLite)</h3>
      <div class="form-grid">
        <div class="field">
          <label for="cfgSummaryModelSelect">Summary Model (9router)</label>
          <div class="field-row">
            <select id="cfgSummaryModelSelect">
              <option value="">Heuristic only (disabled)</option>
            </select>
            <button id="reloadModelsBtn" type="button">Reload</button>
          </div>
          <span id="modelsStatus" class="hint">Loading upstream models...</span>
        </div>
        <div class="field">
          <label for="cfgSummaryModelCustom">Custom / Selected Model ID</label>
          <input id="cfgSummaryModelCustom" type="text" placeholder="Leave empty for heuristic, or e.g. commandcode/..." />
          <span class="hint">Used for background LLM summary refinement without slowing main chat responses.</span>
        </div>
        <div class="field">
          <label for="cfgMaxTools">Max Tools (DynTools)</label>
          <div class="field-row">
            <label class="toggle" style="color: var(--text); font-size: 13px;">
              <input type="checkbox" id="cfgDynamicTools" checked />
              Enable Dynamic Tools
            </label>
            <input id="cfgMaxTools" type="number" min="4" max="128" value="32" />
          </div>
          <div class="field-row" style="margin-top:4px;">
            <label class="toggle" style="color: var(--text); font-size: 13px;">
              <input type="checkbox" id="cfgLlmDynamicTools" checked />
              Smart AI Tool Picker (uses Summary Model on user turns)
            </label>
          </div>
          <span class="hint">Default: 32. AI picker auto-unlocks relevant MCP groups; skips tool-loop turns and falls back cleanly on error.</span>
        </div>
        <div class="field">
          <label for="cfgRecentMessages">Recent Messages & Context Budget</label>
          <div class="field-row">
            <input id="cfgRecentMessages" type="number" min="2" max="40" value="8" title="Recent messages kept raw" />
            <input id="cfgContextBudget" type="number" min="300" max="8000" step="100" value="1800" title="Context token budget" />
          </div>
          <span class="hint">Left: Recent Messages (default 8). Right: Context Token Budget (default 1800).</span>
        </div>
        <div class="field">
          <label for="cfgEmbeddingModel">Embedding Model (Semantic Recall)</label>
          <input id="cfgEmbeddingModel" type="text" placeholder="Optional, e.g. text-embedding-3-small (empty = FTS5 only)" />
          <span class="hint">Uses upstream /v1/embeddings when set; falls back cleanly to FTS5 if unavailable.</span>
        </div>
        <div class="field">
          <label for="cfgAutoExtractMemories">Helper AI Options</label>
          <div class="field-row">
            <label class="toggle" style="color: var(--text); font-size: 13px;">
              <input type="checkbox" id="cfgAutoExtractMemories" checked />
              Auto-Extract Memories &amp; Checkpoints
            </label>
          </div>
          <div class="field-row" style="margin-top:4px;">
            <label class="toggle" style="color: var(--text); font-size: 13px;">
              <input type="checkbox" id="cfgRewriteUserPrompt" />
              Auto-Fix Prompt Typos (real-time)
            </label>
          </div>
          <span class="hint">Requires Summary Model. Prompt fixer falls back to original text on error/timeout.</span>
        </div>
      </div>
      <div class="field-row">
        <button id="saveConfigBtn" class="primary" type="button">Save Settings</button>
        <span id="saveStatus" class="hint"></span>
      </div>
      <div class="detail-box" style="margin-top:16px;">
        <strong>Database Retention & Compaction</strong>
        <div id="dbMetricsText" class="submeta" style="margin-top:4px;">Loading DB metrics...</div>
        <div class="field-row" style="margin-top:10px;">
          <button id="compactDbBtn" type="button">Compact & Prune DB Now</button>
          <span id="compactStatus" class="hint"></span>
        </div>
      </div>
    </section>
  </div>

  <script>
    const state = {
      overview: null,
      selectedSessionKey: null,
      activeTab: "sessions",
      models: [],
      configHydrated: false,
      sessionQuery: "",
      sessionOnlySaved: false,
      sessionPageSize: 10,
      sessionPage: 1,
    };

    function esc(value) {
      return String(value ?? "")
        .replace(/&/g, "&amp;")
        .replace(/</g, "&lt;")
        .replace(/>/g, "&gt;")
        .replace(/"/g, "&quot;")
        .replace(/'/g, "&#39;");
    }

    function fmtNum(n) {
      return Number(n || 0).toLocaleString("en-US");
    }

    function fmtPct(saved, orig) {
      if (!orig || orig <= 0) return "0%";
      return ((saved / orig) * 100).toFixed(1) + "%";
    }

    function fmtTime(iso) {
      if (!iso) return "-";
      return String(iso).replace("T", " ").replace(/\\.\\d+Z$/, "Z");
    }

    function fmtBytes(bytes) {
      const b = Number(bytes || 0);
      if (b < 1024) return b + " B";
      if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
      return (b / (1024 * 1024)).toFixed(2) + " MB";
    }

    function currentNs() {
      return document.getElementById("nsSelect").value || "";
    }

    async function loadOverview() {
      const ns = currentNs();
      const memQ = document.getElementById("memQuery").value.trim();
      const params = new URLSearchParams();
      if (ns) params.set("namespace", ns);
      if (memQ) params.set("q", memQ);

      try {
        const res = await fetch("/stateful/overview?" + params.toString());
        if (!res.ok) throw new Error("HTTP " + res.status);
        const data = await res.json();
        state.overview = data;
        renderAll(data);
      } catch (err) {
        const badge = document.getElementById("statusBadge");
        badge.className = "badge off";
        badge.innerHTML = '<span class="dot"></span>Offline';
        document.getElementById("upstreamMeta").textContent =
          "Failed to reach proxy: " + (err && err.message ? err.message : String(err));
      }
    }

    async function loadTurns() {
      const ns = currentNs();
      const q = document.getElementById("turnQuery").value.trim();
      const params = new URLSearchParams({ limit: "25" });
      if (ns) params.set("namespace", ns);
      if (q) params.set("q", q);
      try {
        const res = await fetch("/stateful/turns?" + params.toString());
        const data = await res.json();
        renderTurns(data.turns || []);
      } catch (err) {
        document.getElementById("turnsList").innerHTML =
          '<div class="empty">Error loading turns: ' + esc(err && err.message ? err.message : err) + "</div>";
      }
    }

    function renderAll(data) {
      const badge = document.getElementById("statusBadge");
      if (data.ok && data.enabled) {
        badge.className = "badge ok";
        badge.innerHTML = '<span class="dot"></span>Online';
      } else {
        badge.className = "badge off";
        badge.innerHTML = '<span class="dot"></span>Disabled';
      }

      document.getElementById("upstreamMeta").textContent =
        "upstream: " + data.upstream + " | active namespace: " + data.activeNamespace;

      // Update namespace dropdown without losing selection
      const sel = document.getElementById("nsSelect");
      const prev = sel.value;
      const namespaces = (data.stats && data.stats.namespaces) || [];
      sel.innerHTML = '<option value="">All namespaces</option>' +
        namespaces.map((n) => '<option value="' + esc(n) + '">' + esc(n) + "</option>").join("");
      if (prev && namespaces.includes(prev)) sel.value = prev;

      // Aggregate KPIs
      const sessions = data.sessions || [];
      const nsStats = (data.stats && data.stats.stats) || [];
      let reqs = 0, orig = 0, sent = 0, saved = 0, toolsSaved = 0;
      for (const s of sessions) {
        reqs += Number(s.requestsTotal || 0);
        orig += Number(s.originalTokensTotal || 0);
        sent += Number(s.sentTokensTotal || 0);
        saved += Number(s.savedTokensTotal || 0);
        toolsSaved += Number(s.toolsSavedTokensTotal || 0);
      }

      let memTotal = 0, taskTotal = 0, cpTotal = 0, turnTotal = 0;
      for (const st of nsStats) {
        memTotal += Number(st.memoriesTotal || 0);
        taskTotal += Number(st.tasksTotal || 0);
        cpTotal += Number(st.checkpointsTotal || 0);
        turnTotal += Number(st.turnsTotal || 0);
      }

      document.getElementById("kpiSaved").textContent = fmtNum(saved);
      document.getElementById("kpiSavedDetail").textContent =
        "sent " + fmtNum(sent) + " / orig " + fmtNum(orig) + " (" + fmtPct(saved, orig) + " | tools " + fmtNum(toolsSaved) + ")";

      document.getElementById("kpiReqs").textContent = fmtNum(reqs);
      document.getElementById("kpiReqsDetail").textContent =
        sessions.length + " sessions across " + namespaces.length + " namespaces";

      const dbInfo = data.dbInfo || {};
      document.getElementById("kpiStored").textContent =
        fmtNum(turnTotal) + " turns (" + fmtBytes(dbInfo.dbSizeBytes) + ")";
      document.getElementById("kpiStoredDetail").textContent =
        memTotal + " memories | " + taskTotal + " tasks | " + cpTotal + " checkpoints";
      document.getElementById("dbMetricsText").textContent =
        "DB size: " + fmtBytes(dbInfo.dbSizeBytes) +
        " | content_text: " + fmtBytes(dbInfo.turnsContentBytes) +
        " | raw_json: " + fmtBytes(dbInfo.turnsRawBytes) +
        " | freelist pages: " + fmtNum(dbInfo.freelistPages);

      const cfg = data.config || {};
      document.getElementById("kpiConfig").textContent =
        cfg.dynamicTools ? "DynTools ON (max " + cfg.maxTools + ")" : "DynTools OFF";
      document.getElementById("kpiConfigDetail").textContent =
        "recent=" + cfg.recentMessages + " | ctx=" + cfg.contextTokenBudget + "t | summary=" + (cfg.summaryModel || "heuristic") + (cfg.llmDynamicTools ? " | smartTools=ON" : "") + (cfg.rewriteUserPrompt ? " | typoFix=ON" : "") + (cfg.embeddingModel ? " | emb=" + cfg.embeddingModel : "");

      if (!state.configHydrated) {
        hydrateSettingsForm(cfg);
        state.configHydrated = true;
      }

      renderSessions(sessions);
      renderMemories(data.memories || []);
      renderTasksAndCheckpoints(data.tasks || [], data.checkpoints || []);
      renderRequestLogs(data.recentLogs || []);
    }

    function renderSessions(sessions) {
      const box = document.getElementById("sessionsTable");
      const pager = document.getElementById("sessionsPager");
      const detail = document.getElementById("sessionDetail");
      if (sessions.length === 0) {
        box.innerHTML = '<div class="empty">No recorded sessions yet.</div>';
        pager.classList.add("hidden");
        detail.classList.add("hidden");
        return;
      }

      const q = state.sessionQuery.trim().toLowerCase();
      const filtered = sessions.filter((s) => {
        if (state.sessionOnlySaved && Number(s.savedTokensTotal || 0) <= 0) return false;
        if (!q) return true;
        const hay = (
          String(s.sessionId || "") + " " +
          String(s.namespace || "") + " " +
          String(s.summary || "")
        ).toLowerCase();
        return hay.includes(q);
      });

      if (filtered.length === 0) {
        box.innerHTML = '<div class="empty">No sessions match the current filter.</div>';
        pager.classList.add("hidden");
        detail.classList.add("hidden");
        return;
      }

      const pageSize = Number(state.sessionPageSize || 0);
      const totalPages = pageSize > 0 ? Math.max(1, Math.ceil(filtered.length / pageSize)) : 1;
      if (state.sessionPage > totalPages) state.sessionPage = totalPages;
      if (state.sessionPage < 1) state.sessionPage = 1;
      const startIdx = pageSize > 0 ? (state.sessionPage - 1) * pageSize : 0;
      const pageRows = pageSize > 0 ? filtered.slice(startIdx, startIdx + pageSize) : filtered;

      const selectedExists = state.selectedSessionKey &&
        filtered.some((s) => (s.namespace + "::" + s.sessionId) === state.selectedSessionKey);
      if (!selectedExists && pageRows[0]) {
        state.selectedSessionKey = pageRows[0].namespace + "::" + pageRows[0].sessionId;
      }

      let html = "<table><thead><tr>" +
        "<th>Session</th><th>Namespace</th><th>Summary</th><th>Requests</th><th>Original</th><th>Sent</th><th>Saved</th><th>Tools</th><th>Updated</th>" +
        "</tr></thead><tbody>";

      for (const s of pageRows) {
        const key = s.namespace + "::" + s.sessionId;
        const selected = key === state.selectedSessionKey ? " selected" : "";
        const toolsCount = Array.isArray(s.activeTools) ? s.activeTools.length : 0;
        const src = String(s.summarySource || "heuristic");
        const isLlm = src.startsWith("llm:");
        const sumBadge = s.summaryError
          ? '<span class="pill amber" title="' + esc(s.summaryError) + '">ERR</span>'
          : isLlm
            ? '<span class="pill green" title="' + esc(src) + '">LLM</span>'
            : '<span class="pill">heuristic</span>';
        const toolsText = toolsCount + " sticky" +
          (Number(s.toolsSavedTokensTotal || 0) > 0
            ? ' <span class="hint">(-' + fmtNum(s.toolsSavedTokensTotal) + "t)</span>"
            : "");
        html += '<tr class="clickable' + selected + '" data-skey="' + esc(key) + '">' +
          '<td class="mono nowrap">' + esc(s.sessionId) + "</td>" +
          '<td class="nowrap"><span class="pill">' + esc(s.namespace) + "</span></td>" +
          '<td class="nowrap">' + sumBadge + "</td>" +
          '<td class="nowrap">' + fmtNum(s.requestsTotal) + "</td>" +
          '<td class="nowrap">' + fmtNum(s.originalTokensTotal) + "</td>" +
          '<td class="nowrap">' + fmtNum(s.sentTokensTotal) + "</td>" +
          '<td class="nowrap"><span class="pill green">' + fmtNum(s.savedTokensTotal) + " (" + fmtPct(s.savedTokensTotal, s.originalTokensTotal) + ")</span></td>" +
          '<td class="nowrap">' + toolsText + "</td>" +
          '<td class="mono nowrap">' + esc(fmtTime(s.updatedAt)) + "</td>" +
          "</tr>";
      }
      html += "</tbody></table>";
      const prevScroll = box.scrollTop;
      box.innerHTML = html;
      box.scrollTop = prevScroll;

      box.querySelectorAll("tr[data-skey]").forEach((tr) => {
        tr.addEventListener("click", () => {
          state.selectedSessionKey = tr.getAttribute("data-skey");
          renderSessions(sessions);
        });
      });

      pager.classList.remove("hidden");
      const endIdx = startIdx + pageRows.length;
      const countText = "Showing " + (startIdx + 1) + "-" + endIdx + " of " + filtered.length +
        (filtered.length !== sessions.length ? " (filtered from " + sessions.length + ")" : "");
      pager.innerHTML =
        "<span>" + esc(countText) + "</span>" +
        (totalPages > 1
          ? '<div class="pager-controls">' +
              '<button type="button" id="sessPrevBtn"' + (state.sessionPage <= 1 ? " disabled" : "") + ">Prev</button>" +
              "<span>Page " + state.sessionPage + " / " + totalPages + "</span>" +
              '<button type="button" id="sessNextBtn"' + (state.sessionPage >= totalPages ? " disabled" : "") + ">Next</button>" +
            "</div>"
          : "");

      const prevBtn = document.getElementById("sessPrevBtn");
      const nextBtn = document.getElementById("sessNextBtn");
      if (prevBtn) {
        prevBtn.addEventListener("click", () => {
          if (state.sessionPage > 1) {
            state.sessionPage -= 1;
            box.scrollTop = 0;
            renderSessions(sessions);
          }
        });
      }
      if (nextBtn) {
        nextBtn.addEventListener("click", () => {
          if (state.sessionPage < totalPages) {
            state.sessionPage += 1;
            box.scrollTop = 0;
            renderSessions(sessions);
          }
        });
      }

      const active = filtered.find((s) => (s.namespace + "::" + s.sessionId) === state.selectedSessionKey);
      if (!active) {
        detail.classList.add("hidden");
        return;
      }
      detail.classList.remove("hidden");
      const tools = Array.isArray(active.activeTools) ? active.activeTools : [];
      const toolChips = tools.length > 0
        ? tools.map((t) => '<span class="pill">' + esc(t) + "</span>").join("")
        : '<span class="submeta">None pinned yet</span>';
      const activeSrc = String(active.summarySource || "heuristic");
      const activeIsLlm = activeSrc.startsWith("llm:");
      const srcPill = activeIsLlm
        ? '<span class="pill green">' + esc(activeSrc) + "</span>"
        : '<span class="pill">' + esc(activeSrc) + "</span>";
      const errHtml = active.summaryError
        ? '<div style="margin-top:6px;color:var(--red);font-family:var(--mono);font-size:12px;">Last Summary Error: ' + esc(active.summaryError) + "</div>"
        : "";
      detail.innerHTML =
        '<div><strong>Session:</strong> <span class="mono">' + esc(active.sessionId) +
        '</span> &nbsp;|&nbsp; <strong>Last Compacted Seq:</strong> <span class="mono">' + esc(active.lastCompactedSeq) +
        '</span> &nbsp;|&nbsp; <strong>Summary Source:</strong> ' + srcPill +
        (active.summaryRefinedAt ? ' &nbsp;|&nbsp; <strong>Refined:</strong> <span class="mono">' + esc(fmtTime(active.summaryRefinedAt)) + "</span>" : "") +
        "</div>" +
        errHtml +
        '<div style="margin-top:8px;"><strong>Sticky Active Tools (' + tools.length + "):</strong><div>" + toolChips + "</div></div>" +
        '<div style="margin-top:10px;"><strong>Rolling Summary:</strong><pre>' + esc(active.summary || "(empty)") + "</pre></div>";
    }

    function renderMemories(memories) {
      const box = document.getElementById("memoriesList");
      if (memories.length === 0) {
        const ns = currentNs();
        box.innerHTML = '<div class="empty">' + (ns ? 'No memories found in namespace "' + esc(ns) + '".' : "No memories recorded yet.") + "</div>";
        return;
      }
      let html = "<table><thead><tr><th>Namespace</th><th>Type / Key</th><th>Content</th><th>Tags</th><th>Updated</th></tr></thead><tbody>";
      for (const m of memories) {
        const tags = (m.tags || []).map((t) => '<span class="pill">' + esc(t) + "</span>").join("");
        html += "<tr>" +
          '<td class="nowrap"><span class="pill">' + esc(m.namespace || "default") + "</span></td>" +
          '<td class="mono"><span class="pill amber">' + esc(m.type) + "</span>" + (m.key ? "<br>" + esc(m.key) : "") + "</td>" +
          "<td>" + esc(m.content) + "</td>" +
          "<td>" + tags + "</td>" +
          '<td class="mono nowrap">' + esc(fmtTime(m.updatedAt)) + "</td>" +
          "</tr>";
      }
      html += "</tbody></table>";
      box.innerHTML = html;
    }

    function renderTasksAndCheckpoints(tasks, checkpoints) {
      const tBox = document.getElementById("tasksList");
      if (tasks.length === 0) {
        tBox.innerHTML = '<div class="empty">No tasks.</div>';
      } else {
        tBox.innerHTML = "<table><thead><tr><th>Namespace</th><th>Status</th><th>P</th><th>Title</th></tr></thead><tbody>" +
          tasks.map((t) =>
            '<tr><td class="nowrap"><span class="pill">' + esc(t.namespace || "default") + '</span></td><td><span class="pill">' + esc(t.status) + "</span></td><td>P" + esc(t.priority) +
            "</td><td><strong>" + esc(t.title) + "</strong>" +
            (t.notes ? '<div class="submeta">' + esc(t.notes) + "</div>" : "") + "</td></tr>"
          ).join("") + "</tbody></table>";
      }

      const cBox = document.getElementById("checkpointsList");
      if (checkpoints.length === 0) {
        cBox.innerHTML = '<div class="empty">No checkpoints.</div>';
      } else {
        cBox.innerHTML = checkpoints.map((cp) => {
          const next = (cp.nextSteps || []).map((s) => "<li>" + esc(s) + "</li>").join("");
          const files = (cp.activeFiles || []).map((f) => '<span class="pill">' + esc(f) + "</span>").join("");
          return '<div class="detail-box" style="margin-top:0;margin-bottom:10px;">' +
            '<div class="submeta"><span class="pill">' + esc(cp.namespace || "default") + "</span> " + esc(fmtTime(cp.createdAt)) + "</div>" +
            '<div style="margin-top:4px;">' + esc(cp.summary) + "</div>" +
            (files ? '<div style="margin-top:6px;">' + files + "</div>" : "") +
            (next ? '<ul style="margin:6px 0 0 18px;padding:0;">' + next + "</ul>" : "") +
            "</div>";
        }).join("");
      }
    }

    function renderTurns(turns) {
      const box = document.getElementById("turnsList");
      if (turns.length === 0) {
        box.innerHTML = '<div class="empty">No matching turns found.</div>';
        return;
      }
      let html = "<table><thead><tr><th>Seq</th><th>Namespace / Session</th><th>Role</th><th>Tokens</th><th>Content</th></tr></thead><tbody>";
      for (const t of turns) {
        html += "<tr>" +
          '<td class="mono nowrap">#' + esc(t.seq) + "</td>" +
          '<td class="mono nowrap">' + esc(t.namespace || "default") + " / " + esc(t.sessionId) + "</td>" +
          '<td class="nowrap"><span class="pill">' + esc(t.role) + "</span></td>" +
          '<td class="nowrap">' + fmtNum(t.tokenEst) + "</td>" +
          '<td class="mono">' + esc(String(t.contentText || "").slice(0, 360)) + "</td>" +
          "</tr>";
      }
      html += "</tbody></table>";
      box.innerHTML = html;
    }

    function renderRequestLogs(logs) {
      const box = document.getElementById("logsList");
      if (!logs || logs.length === 0) {
        box.innerHTML = '<div class="empty">No recent proxy requests recorded yet.</div>';
        return;
      }
      let html = "<table><thead><tr>" +
        "<th>Time</th><th>Mode</th><th>Endpoint</th><th>Model</th><th>Namespace / Session</th><th>Tokens</th><th>Tools</th><th>TypoFix</th>" +
        "</tr></thead><tbody>";
      for (const l of logs) {
        const modeClass = String(l.mode || "").includes("compacted") ? "green" : "";
        let toolsCol = l.toolsOriginal > 0
          ? esc(l.toolsSent + "/" + l.toolsOriginal + " (-" + fmtNum(l.toolsSavedTokens) + "t)")
          : "-";
        const tsStatus = String(l.toolSelectStatus || "");
        const tsNote = String(l.toolSelectNote || "");
        if (tsStatus === "ai") {
          toolsCol += '<div class="submeta"><span class="pill green" title="' + esc(tsNote) + '">ai: ' + esc(tsNote || "none") + "</span></div>";
        } else if (tsStatus === "fallback") {
          toolsCol += '<div class="submeta"><span class="pill amber" title="' + esc(tsNote) + '">ai-fallback</span></div>';
        }
        const rwStatus = String(l.promptRewriteStatus || "");
        const rwNote = String(l.promptRewriteNote || "");
        let rwCol = "-";
        if (rwStatus === "rewritten") {
          rwCol = '<span class="pill green" title="' + esc(rwNote) + '">fixed</span>' +
            (rwNote ? '<div class="submeta">' + esc(rwNote) + "</div>" : "");
        } else if (rwStatus === "fallback") {
          rwCol = '<span class="pill amber" title="' + esc(rwNote) + '">fallback</span>' +
            (rwNote ? '<div class="submeta">' + esc(rwNote) + "</div>" : "");
        } else if (rwStatus === "unchanged") {
          rwCol = '<span class="pill">ok</span>';
        }
        html += "<tr>" +
          '<td class="mono nowrap">' + esc(fmtTime(l.createdAt)) + "</td>" +
          '<td class="nowrap"><span class="pill ' + modeClass + '">' + esc(l.mode) + "</span></td>" +
          '<td class="mono nowrap">' + esc(l.endpoint) + "</td>" +
          '<td class="mono nowrap">' + esc(l.model || "-") + "</td>" +
          '<td class="mono">' + esc(l.namespace) + " / " + esc(l.sessionId) + "</td>" +
          '<td class="nowrap">' + fmtNum(l.sentTokens) + " / " + fmtNum(l.originalTokens) + ' <span class="pill green">-' + fmtNum(l.savedTokens) + "t</span></td>" +
          '<td class="mono nowrap">' + toolsCol + "</td>" +
          "<td>" + rwCol + "</td>" +
          "</tr>";
      }
      html += "</tbody></table>";
      box.innerHTML = html;
    }

    function hydrateSettingsForm(cfg) {
      const modelVal = cfg.summaryModel || "";
      document.getElementById("cfgSummaryModelCustom").value = modelVal;
      syncSelectToModel(modelVal);
      document.getElementById("cfgDynamicTools").checked = cfg.dynamicTools !== false;
      document.getElementById("cfgLlmDynamicTools").checked = cfg.llmDynamicTools !== false;
      document.getElementById("cfgAutoExtractMemories").checked = cfg.autoExtractMemories !== false;
      document.getElementById("cfgRewriteUserPrompt").checked = cfg.rewriteUserPrompt === true;
      document.getElementById("cfgEmbeddingModel").value = cfg.embeddingModel || "";
      if (cfg.maxTools) document.getElementById("cfgMaxTools").value = String(cfg.maxTools);
      if (cfg.recentMessages) document.getElementById("cfgRecentMessages").value = String(cfg.recentMessages);
      if (cfg.contextTokenBudget) document.getElementById("cfgContextBudget").value = String(cfg.contextTokenBudget);
    }

    function syncSelectToModel(modelVal) {
      const sel = document.getElementById("cfgSummaryModelSelect");
      const opts = ['<option value="">Heuristic only (disabled)</option>'];
      const seen = new Set([""]);
      for (const id of state.models) {
        if (seen.has(id)) continue;
        seen.add(id);
        opts.push('<option value="' + esc(id) + '">' + esc(id) + "</option>");
      }
      if (modelVal && !seen.has(modelVal)) {
        opts.push('<option value="' + esc(modelVal) + '">' + esc(modelVal) + " (custom)</option>");
      }
      sel.innerHTML = opts.join("");
      sel.value = modelVal;
    }

    async function loadModels() {
      const statusEl = document.getElementById("modelsStatus");
      statusEl.textContent = "Loading upstream models...";
      try {
        const res = await fetch("/stateful/models");
        const data = await res.json();
        state.models = Array.isArray(data.models) ? data.models : [];
        const currentVal = document.getElementById("cfgSummaryModelCustom").value.trim();
        syncSelectToModel(currentVal);
        statusEl.textContent = data.ok
          ? state.models.length + " models loaded from upstream."
          : "Could not load models: " + (data.error || "upstream error");
      } catch (err) {
        statusEl.textContent = "Error loading models: " + (err && err.message ? err.message : String(err));
      }
    }

    async function saveConfig() {
      const saveStatus = document.getElementById("saveStatus");
      saveStatus.textContent = "Saving...";
      const summaryRaw = document.getElementById("cfgSummaryModelCustom").value.trim();
      const embRaw = document.getElementById("cfgEmbeddingModel").value.trim();
      const payload = {
        summaryModel: summaryRaw || null,
        autoExtractMemories: document.getElementById("cfgAutoExtractMemories").checked,
        rewriteUserPrompt: document.getElementById("cfgRewriteUserPrompt").checked,
        embeddingModel: embRaw || null,
        dynamicTools: document.getElementById("cfgDynamicTools").checked,
        llmDynamicTools: document.getElementById("cfgLlmDynamicTools").checked,
        maxTools: Number.parseInt(document.getElementById("cfgMaxTools").value, 10) || 32,
        recentMessages: Number.parseInt(document.getElementById("cfgRecentMessages").value, 10) || 6,
        contextTokenBudget: Number.parseInt(document.getElementById("cfgContextBudget").value, 10) || 1800,
      };
      try {
        const res = await fetch("/stateful/config", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || ("HTTP " + res.status));
        }
        state.configHydrated = false;
        saveStatus.textContent = "Saved! Active immediately.";
        await loadOverview();
      } catch (err) {
        saveStatus.textContent = "Save failed: " + (err && err.message ? err.message : String(err));
      }
    }

    async function compactDatabaseNow() {
      const statusEl = document.getElementById("compactStatus");
      statusEl.textContent = "Running retention & VACUUM...";
      try {
        const res = await fetch("/stateful/maintenance", { method: "POST" });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || ("HTTP " + res.status));
        }
        const r = data.result || {};
        statusEl.textContent =
          "Done! Trimmed raw_json=" + (r.trimmedRawJsonRows || 0) +
          ", pruned sessions=" + (r.prunedSessions || 0) +
          ", DB=" + fmtBytes(r.dbSizeBytes);
        await loadOverview();
      } catch (err) {
        statusEl.textContent = "Failed: " + (err && err.message ? err.message : String(err));
      }
    }

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-tab");
        state.activeTab = target;
        document.querySelectorAll(".tab").forEach((b) => b.classList.toggle("active", b === btn));
        ["sessions", "memories", "tasks", "turns", "logs", "settings"].forEach((id) => {
          document.getElementById("tab-" + id).classList.toggle("hidden", id !== target);
        });
        if (target === "turns") void loadTurns();
        if (target === "settings" && state.models.length === 0) void loadModels();
      });
    });

    document.getElementById("cfgSummaryModelSelect").addEventListener("change", (e) => {
      document.getElementById("cfgSummaryModelCustom").value = e.target.value;
    });
    document.getElementById("cfgSummaryModelCustom").addEventListener("input", (e) => {
      syncSelectToModel(e.target.value.trim());
    });
    document.getElementById("reloadModelsBtn").addEventListener("click", () => void loadModels());
    document.getElementById("saveConfigBtn").addEventListener("click", () => void saveConfig());
    document.getElementById("compactDbBtn").addEventListener("click", () => void compactDatabaseNow());

    document.getElementById("refreshBtn").addEventListener("click", () => {
      void loadOverview();
      if (state.activeTab === "turns") void loadTurns();
    });
    document.getElementById("nsSelect").addEventListener("change", () => {
      state.selectedSessionKey = null;
      state.sessionPage = 1;
      void loadOverview();
      if (state.activeTab === "turns") void loadTurns();
    });
    document.getElementById("sessionQuery").addEventListener("input", (e) => {
      state.sessionQuery = e.target.value;
      state.sessionPage = 1;
      if (state.overview) renderSessions(state.overview.sessions || []);
    });
    document.getElementById("sessionOnlySaved").addEventListener("change", (e) => {
      state.sessionOnlySaved = e.target.checked;
      state.sessionPage = 1;
      if (state.overview) renderSessions(state.overview.sessions || []);
    });
    document.getElementById("sessionPageSize").addEventListener("change", (e) => {
      state.sessionPageSize = Number.parseInt(e.target.value, 10) || 0;
      state.sessionPage = 1;
      if (state.overview) renderSessions(state.overview.sessions || []);
    });
    document.getElementById("memSearchBtn").addEventListener("click", () => void loadOverview());
    document.getElementById("memQuery").addEventListener("keydown", (e) => {
      if (e.key === "Enter") void loadOverview();
    });
    document.getElementById("turnSearchBtn").addEventListener("click", () => void loadTurns());
    document.getElementById("turnQuery").addEventListener("keydown", (e) => {
      if (e.key === "Enter") void loadTurns();
    });

    setInterval(() => {
      if (document.getElementById("autoRefresh").checked) {
        void loadOverview();
      }
    }, 5000);

    void loadOverview();
    void loadModels();
  </script>
</body>
</html>`;
}
