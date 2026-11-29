export function renderDashboardHtml(): string {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>Stateful Context Proxy — Dashboard</title>
  <style>
    :root {
      --bg: #f5f5f7;
      --surface: #ffffff;
      --surface-2: #f9fafb;
      --surface-3: #eff1f4;
      --surface-hover: #e7eaef;
      --border: #dfe2e8;
      --border-strong: #c2c8d3;
      --text: #111827;
      --text-dim: #374151;
      --muted: #525866;
      --accent: #059669;
      --accent-strong: #047857;
      --accent-soft: #ecfdf5;
      --accent-border: #6ee7b7;
      --green: #15803d;
      --green-soft: #f0fdf4;
      --green-border: #bbf7d0;
      --amber: #b45309;
      --amber-soft: #fffbeb;
      --amber-border: #fde68a;
      --red: #b91c1c;
      --red-soft: #fef2f2;
      --red-border: #fecaca;
      --violet: #6d28d9;
      --violet-soft: #f5f3ff;
      --violet-border: #ddd6fe;
      --track: #e6e8ee;
      --bar-muted: #94a3b8;
      --mono: "JetBrains Mono", "Cascadia Code", "Fira Code", ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;
      --sans: "Inter", "IBM Plex Sans", system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      --radius: 10px;
      --radius-sm: 7px;
      --header-h: 68px;
      --shadow-card: 0 1px 2px rgba(17, 24, 39, 0.04);
      --shadow-elev: 0 10px 26px rgba(17, 24, 39, 0.12);
    }

    * { box-sizing: border-box; }
    html {
      height: 100%;
      scroll-padding-top: calc(var(--header-h) + 16px);
      color-scheme: light;
    }
    body {
      min-height: 100%;
      margin: 0;
      font-family: var(--sans);
      background:
        radial-gradient(1200px 420px at 8% -10%, rgba(16, 185, 129, 0.06), transparent 60%),
        radial-gradient(900px 360px at 92% -12%, rgba(245, 158, 11, 0.04), transparent 55%),
        var(--bg);
      color: var(--text);
      line-height: 1.5;
      font-size: 13.5px;
      -webkit-font-smoothing: antialiased;
    }

    .tabular { font-variant-numeric: tabular-nums; }
    .mono { font-family: var(--mono); font-size: 12px; font-variant-numeric: tabular-nums; }
    .hint { font-size: 12px; color: var(--muted); }
    .nowrap { white-space: nowrap; }
    .hidden { display: none !important; }

    :focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }

    ::-webkit-scrollbar { width: 8px; height: 8px; }
    ::-webkit-scrollbar-track { background: transparent; }
    ::-webkit-scrollbar-thumb {
      background: #cfd5df;
      border-radius: 999px;
    }
    ::-webkit-scrollbar-thumb:hover { background: #aeb6c4; }

    @media (prefers-reduced-motion: reduce) {
      *, *::before, *::after {
        animation-duration: 0.01ms !important;
        animation-iteration-count: 1 !important;
        transition-duration: 0.01ms !important;
      }
    }

    /* Full-width Sticky Command Header */
    .topbar {
      position: sticky;
      top: 0;
      z-index: 30;
      background: rgba(255, 255, 255, 0.88);
      backdrop-filter: blur(12px);
      border-bottom: 1px solid var(--border);
    }
    .topbar-inner {
      width: 100%;
      max-width: none;
      padding: 12px 24px;
      display: flex;
      flex-wrap: wrap;
      gap: 12px;
      align-items: center;
      justify-content: space-between;
    }
    .brand-wrap {
      display: flex;
      align-items: center;
      gap: 12px;
      min-width: 0;
    }
    .brand-icon {
      width: 38px;
      height: 38px;
      border-radius: 10px;
      background: linear-gradient(145deg, #ecfdf5, #d1fae5);
      border: 1px solid var(--accent-border);
      display: grid;
      place-items: center;
      color: var(--accent-strong);
      flex-shrink: 0;
    }
    .brand-title-row {
      display: flex;
      align-items: center;
      gap: 10px;
      flex-wrap: wrap;
    }
    .brand-title-row h1 {
      margin: 0;
      font-size: 16px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: var(--text);
    }
    .submeta {
      font-size: 12px;
      color: var(--muted);
      font-family: var(--mono);
      margin-top: 2px;
      word-break: break-all;
    }
    .badge {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      padding: 2px 9px;
      border-radius: 999px;
      font-size: 11.5px;
      font-weight: 600;
      border: 1px solid transparent;
    }
    .badge.ok {
      background: var(--green-soft);
      color: var(--green);
      border-color: var(--green-border);
    }
    .badge.off {
      background: var(--red-soft);
      color: var(--red);
      border-color: var(--red-border);
    }
    .dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
    }
    .badge.ok .dot {
      box-shadow: 0 0 0 3px rgba(21, 128, 61, 0.16);
    }
    .controls {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 8px;
    }

    /* Full-width Workspace Container */
    .wrap {
      width: 100%;
      max-width: none;
      margin: 0;
      padding: 16px 24px 36px;
    }

    /* Shared Interactive Controls */
    select, input[type="text"], input[type="number"], button {
      background: var(--surface);
      color: var(--text);
      border: 1px solid var(--border);
      border-radius: var(--radius-sm);
      padding: 7px 11px;
      font-size: 13px;
      font-family: inherit;
      transition: border-color 0.14s ease, background 0.14s ease, color 0.14s ease;
    }
    select:focus, input[type="text"]:focus, input[type="number"]:focus {
      outline: 2px solid var(--accent);
      outline-offset: 0;
      border-color: var(--accent);
    }
    button {
      cursor: pointer;
      font-weight: 550;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      gap: 6px;
      white-space: nowrap;
      min-height: 32px;
    }
    button:hover:not(:disabled) {
      border-color: var(--border-strong);
      background: var(--surface-3);
    }
    button.primary {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-strong);
      font-weight: 600;
    }
    button.primary:hover:not(:disabled) {
      background: #d1fae5;
      border-color: var(--accent);
      color: #065f46;
    }
    button.ghost {
      background: transparent;
      border-color: transparent;
      color: var(--muted);
      padding: 4px 8px;
      min-height: 26px;
    }
    button.ghost:hover:not(:disabled) {
      background: var(--surface-3);
      border-color: var(--border);
      color: var(--text);
    }
    button.sm {
      padding: 4px 10px;
      font-size: 12px;
      border-radius: 6px;
      min-height: 28px;
    }
    button:disabled {
      opacity: 0.45;
      cursor: not-allowed;
    }

    label.toggle {
      display: inline-flex;
      align-items: center;
      gap: 7px;
      font-size: 12.5px;
      color: var(--text-dim);
      cursor: pointer;
      user-select: none;
      padding: 6px 10px;
      border-radius: var(--radius-sm);
      border: 1px solid var(--border);
      background: var(--surface);
      min-height: 32px;
    }
    label.toggle:hover { color: var(--text); border-color: var(--border-strong); background: var(--surface-2); }
    label.toggle input { accent-color: var(--accent); cursor: pointer; margin: 0; }

    /* KPI Bento Grid + Inline Telemetry Bar */
    .kpis {
      display: grid;
      grid-template-columns: repeat(4, minmax(0, 1fr));
      gap: 12px;
      margin-bottom: 12px;
    }
    @media (max-width: 1120px) {
      .kpis { grid-template-columns: repeat(2, minmax(0, 1fr)); }
    }
    @media (max-width: 600px) {
      .kpis { grid-template-columns: 1fr; }
      .topbar-inner, .wrap { padding-left: 14px; padding-right: 14px; }
    }
    .card {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px 16px;
      display: flex;
      flex-direction: column;
      justify-content: space-between;
      gap: 8px;
      min-width: 0;
      box-shadow: var(--shadow-card);
    }
    .card-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
    }
    .card-label-wrap {
      display: inline-flex;
      align-items: center;
      gap: 6px;
      color: var(--muted);
    }
    .card .label {
      font-size: 11.5px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.055em;
      font-weight: 650;
    }
    .card .val-row {
      display: flex;
      align-items: baseline;
      justify-content: space-between;
      gap: 8px;
      flex-wrap: wrap;
    }
    .card .val {
      font-size: 25px;
      font-weight: 700;
      letter-spacing: -0.025em;
      line-height: 1.15;
      color: var(--text);
      font-variant-numeric: tabular-nums;
    }
    .card .detail {
      font-size: 12px;
      color: var(--muted);
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      align-items: center;
      min-height: 24px;
    }
    .card .detail .pill { margin: 0; }
    .progress-track {
      height: 6px;
      width: 100%;
      border-radius: 999px;
      background: var(--track);
      overflow: hidden;
      display: flex;
    }
    .progress-fill {
      height: 100%;
      background: linear-gradient(90deg, #10b981, #059669);
      border-radius: 999px;
      transition: width 0.25s ease;
    }
    .seg-bar {
      height: 6px;
      width: 100%;
      border-radius: 999px;
      background: var(--track);
      overflow: hidden;
      display: flex;
      gap: 2px;
    }
    .seg-part { height: 100%; border-radius: 999px; }

    /* Telemetry Strip */
    .telemetry-strip {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 10px 16px;
      margin-bottom: 14px;
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 16px;
      box-shadow: var(--shadow-card);
    }
    .telemetry-meta {
      display: flex;
      align-items: center;
      gap: 14px;
      flex-wrap: wrap;
      flex-shrink: 0;
    }
    .telemetry-title {
      font-size: 11.5px;
      text-transform: uppercase;
      letter-spacing: 0.055em;
      font-weight: 650;
      color: var(--muted);
      display: inline-flex;
      align-items: center;
      gap: 6px;
    }
    .legend-row {
      display: flex;
      align-items: center;
      gap: 10px;
      font-size: 11.5px;
      color: var(--text-dim);
      flex-wrap: wrap;
    }
    .legend-item {
      display: inline-flex;
      align-items: center;
      gap: 5px;
    }
    .swatch {
      width: 8px;
      height: 8px;
      border-radius: 2px;
      display: inline-block;
    }
    .telemetry-chart-wrap {
      flex: 1 1 320px;
      min-width: 0;
      display: flex;
      align-items: center;
      gap: 12px;
    }
    .telemetry-svg-box {
      flex: 1 1 auto;
      min-width: 120px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 7px;
      padding: 4px 8px 3px;
      display: flex;
      align-items: flex-end;
    }
    .telemetry-svg {
      width: 100%;
      height: 30px;
      display: block;
    }
    .telemetry-caption {
      flex-shrink: 0;
      font-family: var(--mono);
      font-size: 11.5px;
      font-variant-numeric: tabular-nums;
      color: var(--text-dim);
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: 6px;
      padding: 4px 9px;
      white-space: nowrap;
    }

    /* Section Tabs */
    .tabs {
      display: flex;
      gap: 5px;
      margin-bottom: 12px;
      flex-wrap: wrap;
      background: var(--surface-3);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 4px;
    }
    .tab {
      padding: 7px 13px;
      border-radius: 7px;
      background: transparent;
      border: 1px solid transparent;
      color: var(--muted);
      cursor: pointer;
      font-weight: 550;
      font-size: 13px;
      display: inline-flex;
      align-items: center;
      gap: 7px;
      min-height: 34px;
    }
    .tab:hover {
      color: var(--text);
      background: rgba(255, 255, 255, 0.55);
      border-color: transparent;
    }
    .tab.active {
      background: var(--surface);
      border-color: var(--border);
      color: var(--accent-strong);
      font-weight: 600;
      box-shadow: 0 1px 2px rgba(17, 24, 39, 0.06);
    }
    .tab-count {
      font-size: 11px;
      font-family: var(--mono);
      padding: 1px 6px;
      border-radius: 999px;
      background: #e2e5ec;
      color: var(--text-dim);
    }
    .tab.active .tab-count {
      background: var(--accent-soft);
      color: var(--accent-strong);
    }
    .kbd {
      font-family: var(--mono);
      font-size: 10.5px;
      padding: 1px 5px;
      border-radius: 4px;
      border: 1px solid var(--border);
      color: var(--muted);
      background: var(--surface-2);
    }
    @media (max-width: 720px) { .kbd { display: none; } }

    /* Main Panel */
    .panel {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
      box-shadow: var(--shadow-card);
    }

    .toolbar {
      display: flex;
      gap: 8px;
      margin-bottom: 12px;
      flex-wrap: wrap;
      align-items: center;
    }
    .toolbar .grow {
      flex: 1;
      min-width: 220px;
    }
    .filter-chips {
      display: flex;
      flex-wrap: wrap;
      gap: 6px;
      margin-bottom: 12px;
      align-items: center;
    }
    .chip {
      padding: 4px 10px;
      border-radius: 999px;
      font-size: 12px;
      font-weight: 550;
      background: var(--surface-2);
      border: 1px solid var(--border);
      color: var(--text-dim);
      cursor: pointer;
      min-height: 28px;
    }
    .chip:hover { color: var(--text); border-color: var(--border-strong); background: var(--surface-3); }
    .chip.active {
      background: var(--accent-soft);
      border-color: var(--accent-border);
      color: var(--accent-strong);
    }
    .chip-dot {
      width: 6px;
      height: 6px;
      border-radius: 50%;
      background: currentColor;
      opacity: 0.85;
    }

    /* Pills */
    .pill {
      display: inline-flex;
      align-items: center;
      gap: 4px;
      padding: 2px 7px;
      border-radius: 6px;
      font-size: 11px;
      font-family: var(--mono);
      background: var(--surface-3);
      border: 1px solid var(--border);
      color: var(--text-dim);
      margin: 1px 3px 1px 0;
      line-height: 1.35;
    }
    .pill.green { background: var(--green-soft); border-color: var(--green-border); color: var(--green); }
    .pill.amber { background: var(--amber-soft); border-color: var(--amber-border); color: var(--amber); }
    .pill.blue { background: var(--accent-soft); border-color: var(--accent-border); color: var(--accent-strong); }
    .pill.red { background: var(--red-soft); border-color: var(--red-border); color: var(--red); }
    .pill.purple { background: var(--violet-soft); border-color: var(--violet-border); color: var(--violet); }

    /* Master-Detail for Sessions */
    .master-detail {
      display: grid;
      grid-template-columns: minmax(340px, 34%) minmax(0, 1fr);
      gap: 14px;
      align-items: start;
    }
    @media (max-width: 980px) {
      .master-detail { grid-template-columns: 1fr; }
    }
    .session-list {
      display: flex;
      flex-direction: column;
      gap: 8px;
      max-height: calc(100vh - 340px);
      min-height: 340px;
      overflow: auto;
      padding: 2px 6px 2px 2px;
    }
    .session-item {
      flex: 0 0 auto;
      width: 100%;
      height: auto;
      min-height: 0;
      text-align: left;
      border: 1px solid var(--border);
      background: var(--surface);
      border-radius: 10px;
      padding: 11px 13px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      align-items: stretch;
      justify-content: flex-start;
      gap: 6px;
      white-space: normal;
      font-weight: 400;
      box-shadow: var(--shadow-card);
      transition: border-color 0.14s ease, background 0.14s ease, box-shadow 0.14s ease;
    }
    .session-item:hover {
      border-color: var(--border-strong);
      background: var(--surface-2);
    }
    .session-item.selected {
      border-color: var(--accent);
      background: var(--accent-soft);
      box-shadow: inset 3px 0 0 var(--accent);
    }
    .session-item-top {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      width: 100%;
    }
    .session-id {
      font-family: var(--mono);
      font-size: 12px;
      font-weight: 650;
      color: var(--text);
      overflow: hidden;
      text-overflow: ellipsis;
      white-space: nowrap;
      min-width: 0;
    }
    .session-preview {
      font-size: 12.5px;
      color: var(--text-dim);
      display: -webkit-box;
      -webkit-line-clamp: 2;
      -webkit-box-orient: vertical;
      overflow: hidden;
      line-height: 1.45;
      width: 100%;
    }
    .session-preview.empty-preview {
      color: var(--muted);
      font-style: italic;
    }
    .session-meta-row {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      color: var(--muted);
      width: 100%;
    }
    .mini-ratio {
      height: 4px;
      width: 100%;
      border-radius: 999px;
      background: var(--track);
      overflow: hidden;
      flex-shrink: 0;
    }
    .mini-ratio-fill {
      height: 100%;
      background: var(--accent);
      border-radius: 999px;
    }

    .inspector {
      border: 1px solid var(--border);
      background: var(--surface-2);
      border-radius: var(--radius);
      padding: 16px;
      position: sticky;
      top: calc(var(--header-h) + 14px);
    }
    .inspector-head {
      display: flex;
      flex-wrap: wrap;
      align-items: flex-start;
      justify-content: space-between;
      gap: 10px;
      padding-bottom: 12px;
      border-bottom: 1px solid var(--border);
      margin-bottom: 12px;
    }
    .inspector-title {
      font-family: var(--mono);
      font-size: 13.5px;
      font-weight: 700;
      color: var(--text);
      word-break: break-all;
    }
    .inspector-stats {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(135px, 1fr));
      gap: 8px;
      margin-bottom: 12px;
    }
    .mini-stat {
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 9px 11px;
    }
    .mini-stat .k {
      font-size: 11px;
      color: var(--muted);
      text-transform: uppercase;
      letter-spacing: 0.045em;
    }
    .mini-stat .v {
      font-size: 13.5px;
      font-weight: 650;
      margin-top: 2px;
      color: var(--text);
      font-family: var(--mono);
    }
    .section-hdr {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 8px;
      margin: 12px 0 6px;
      font-size: 11.5px;
      font-weight: 650;
      text-transform: uppercase;
      letter-spacing: 0.05em;
      color: var(--muted);
    }

    /* Tables */
    .table-wrap {
      border: 1px solid var(--border);
      border-radius: 10px;
      overflow: auto;
      max-height: 540px;
      background: var(--surface);
    }
    .table-wrap.tall { max-height: calc(100vh - 330px); min-height: 360px; }
    table {
      width: 100%;
      border-collapse: separate;
      border-spacing: 0;
      font-size: 12.5px;
    }
    th, td {
      text-align: left;
      padding: 9px 11px;
      border-bottom: 1px solid var(--border);
      vertical-align: top;
    }
    th {
      color: var(--muted);
      font-weight: 650;
      font-size: 11px;
      text-transform: uppercase;
      letter-spacing: 0.05em;
    }
    .table-wrap thead th {
      position: sticky;
      top: 0;
      z-index: 2;
      background: var(--surface-2);
    }
    .table-wrap tbody tr:last-child td { border-bottom: none; }
    tr.clickable { cursor: pointer; }
    tr.clickable:hover td { background: var(--surface-2); }
    tr.selected td { background: var(--accent-soft); }
    .measure { max-width: 68ch; line-height: 1.5; }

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
      gap: 6px;
    }

    pre {
      margin: 0;
      white-space: pre-wrap;
      word-break: break-word;
      font-family: var(--mono);
      font-size: 12px;
      line-height: 1.55;
      color: #1f2937;
      background: var(--surface);
      padding: 12px;
      border-radius: 8px;
      border: 1px solid var(--border);
      max-height: 380px;
      overflow: auto;
    }

    .empty {
      color: var(--muted);
      padding: 28px 12px;
      text-align: center;
      font-size: 13px;
    }

    /* Tasks & Checkpoints Split */
    .split {
      display: grid;
      grid-template-columns: minmax(340px, 42%) minmax(0, 1fr);
      gap: 14px;
      align-items: start;
    }
    @media (max-width: 960px) {
      .split { grid-template-columns: 1fr; }
    }
    .pane-box {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 14px;
      display: flex;
      flex-direction: column;
      gap: 10px;
      min-width: 0;
    }
    .cp-scroll {
      max-height: calc(100vh - 350px);
      min-height: 320px;
      overflow: auto;
      padding: 2px 6px 2px 2px;
      display: flex;
      flex-direction: column;
      gap: 8px;
    }
    .cp-card {
      flex: 0 0 auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 9px;
      overflow: hidden;
      box-shadow: var(--shadow-card);
    }
    .cp-card.expanded {
      border-color: var(--accent);
    }
    .cp-head {
      flex: 0 0 auto;
      width: 100%;
      height: auto;
      min-height: 0;
      text-align: left;
      background: transparent;
      border: none;
      border-radius: 0;
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 10px;
      padding: 10px 12px;
      cursor: pointer;
      white-space: normal;
      font-weight: 400;
    }
    .cp-head:hover {
      background: var(--surface-2);
    }
    .cp-head-main {
      min-width: 0;
      flex: 1;
      display: flex;
      flex-direction: column;
      gap: 4px;
    }
    .cp-head-meta {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      gap: 6px;
      font-size: 11.5px;
      color: var(--muted);
    }
    .cp-summary-line {
      font-size: 13px;
      font-weight: 550;
      color: var(--text);
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
    }
    .cp-card.expanded .cp-summary-line {
      white-space: normal;
      overflow: visible;
    }
    .cp-body {
      padding: 10px 12px 12px;
      border-top: 1px solid var(--border);
      background: var(--surface-2);
    }
    .cp-next {
      margin: 8px 0 0;
      padding-left: 18px;
      color: var(--text-dim);
      font-size: 12.5px;
    }
    .cp-next li { margin: 3px 0; }
    .turn-expand-row td {
      background: var(--surface-2);
      padding: 10px 14px;
    }

    /* Settings */
    .settings-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(380px, 1fr));
      gap: 14px;
      margin-bottom: 14px;
    }
    .settings-card {
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      padding: 16px;
      display: flex;
      flex-direction: column;
      gap: 12px;
    }
    .settings-card h4 {
      margin: 0;
      font-size: 13.5px;
      font-weight: 650;
      color: var(--text);
      padding-bottom: 8px;
      border-bottom: 1px solid var(--border);
    }
    .switch-row {
      display: flex;
      align-items: center;
      justify-content: space-between;
      gap: 14px;
      padding: 10px 12px;
      border-radius: var(--radius-sm);
      background: var(--surface);
      border: 1px solid var(--border);
    }
    .switch-text {
      display: flex;
      flex-direction: column;
      gap: 2px;
      min-width: 0;
    }
    .switch-title {
      font-size: 13px;
      font-weight: 600;
      color: var(--text);
    }
    .switch-desc {
      font-size: 11.5px;
      color: var(--muted);
    }
    .switch {
      position: relative;
      display: inline-block;
      width: 38px;
      height: 22px;
      flex-shrink: 0;
      cursor: pointer;
    }
    .switch input {
      opacity: 0;
      width: 0;
      height: 0;
      position: absolute;
    }
    .slider {
      position: absolute;
      inset: 0;
      background: #cbd5e1;
      border-radius: 999px;
      transition: background 0.18s ease;
    }
    .slider::before {
      content: "";
      position: absolute;
      width: 16px;
      height: 16px;
      left: 3px;
      top: 3px;
      border-radius: 50%;
      background: #ffffff;
      transition: transform 0.18s ease;
      box-shadow: 0 1px 3px rgba(0, 0, 0, 0.25);
    }
    .switch input:checked + .slider { background: var(--accent); }
    .switch input:checked + .slider::before { transform: translateX(16px); }
    .switch input:focus-visible + .slider { outline: 2px solid var(--accent); outline-offset: 2px; }

    .field {
      display: flex;
      flex-direction: column;
      gap: 5px;
    }
    .field label {
      font-size: 12px;
      color: var(--text-dim);
      font-weight: 600;
    }
    .field-row {
      display: flex;
      gap: 8px;
      align-items: center;
      flex-wrap: wrap;
    }
    .field-row select, .field-row input { flex: 1; min-width: 0; }
    .num-grid {
      display: grid;
      grid-template-columns: repeat(3, minmax(0, 1fr));
      gap: 10px;
    }
    @media (max-width: 600px) {
      .num-grid, .settings-grid { grid-template-columns: 1fr; }
    }
    .save-bar {
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: space-between;
      gap: 12px;
      padding: 12px 16px;
      background: var(--surface-2);
      border: 1px solid var(--border);
      border-radius: var(--radius);
      margin-bottom: 14px;
      transition: border-color 0.2s ease, background 0.2s ease;
    }
    .save-bar.is-dirty {
      border-color: var(--amber-border);
      background: var(--amber-soft);
    }
    .db-metrics-grid {
      display: grid;
      grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
      gap: 10px;
    }

    .alert-err {
      margin-top: 8px;
      padding: 8px 10px;
      border-radius: 8px;
      background: var(--red-soft);
      border: 1px solid var(--red-border);
      color: var(--red);
      font-family: var(--mono);
      font-size: 12px;
    }

    /* Toast */
    .toast-wrap {
      position: fixed;
      right: 18px;
      bottom: 18px;
      display: flex;
      flex-direction: column;
      gap: 8px;
      z-index: 50;
      pointer-events: none;
    }
    .toast {
      background: var(--surface);
      color: var(--text);
      border: 1px solid var(--border-strong);
      border-radius: 10px;
      padding: 9px 14px;
      font-size: 12.5px;
      font-weight: 550;
      box-shadow: var(--shadow-elev);
      pointer-events: auto;
    }
    .toast.ok { border-color: var(--green-border); background: var(--green-soft); color: var(--green); }
    .toast.err { border-color: var(--red-border); background: var(--red-soft); color: var(--red); }
  </style>
</head>
<body>
  <header class="topbar">
    <div class="topbar-inner">
      <div class="brand-wrap">
        <div class="brand-icon" aria-hidden="true">
          <svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
            <ellipse cx="12" cy="5" rx="9" ry="3"></ellipse>
            <path d="M3 5v14c0 1.66 4.03 3 9 3s9-1.34 9-3V5"></path>
            <path d="M3 12c0 1.66 4.03 3 9 3s9-1.34 9-3"></path>
          </svg>
        </div>
        <div>
          <div class="brand-title-row">
            <h1>Stateful Context Proxy</h1>
            <span id="statusBadge" class="badge off" aria-live="polite"><span class="dot"></span>Connecting</span>
          </div>
          <div id="upstreamMeta" class="submeta">Loading configuration...</div>
        </div>
      </div>
      <div class="controls">
        <select id="nsSelect" aria-label="Filter by namespace" title="Filter by namespace">
          <option value="">All namespaces</option>
        </select>
        <label class="toggle" title="Pause or resume 5s background polling">
          <input type="checkbox" id="autoRefresh" checked />
          Auto 5s
        </label>
        <button id="refreshBtn" class="primary" type="button" title="Refresh now (shortcut: r)">
          <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <path d="M21 12a9 9 0 1 1-2.64-6.36"></path>
            <polyline points="21 3 21 9 15 9"></polyline>
          </svg>
          Refresh
        </button>
      </div>
    </div>
  </header>

  <main class="wrap">
    <section class="kpis" aria-label="Key telemetry metrics">
      <div class="card">
        <div class="card-top">
          <span class="card-label-wrap">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="22 7 13.5 15.5 8.5 10.5 2 17"></polyline>
              <polyline points="16 7 22 7 22 13"></polyline>
            </svg>
            <span class="label">Tokens Saved</span>
          </span>
          <span id="kpiSavedPct" class="pill green tabular">0%</span>
        </div>
        <div class="val-row">
          <div class="val" id="kpiSaved">0</div>
        </div>
        <div class="progress-track" aria-hidden="true"><div id="kpiSavedBar" class="progress-fill" style="width:0%"></div></div>
        <div class="detail" id="kpiSavedDetail">-</div>
      </div>

      <div class="card">
        <div class="card-top">
          <span class="card-label-wrap">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polyline points="22 12 18 12 15 21 9 3 6 12 2 12"></polyline>
            </svg>
            <span class="label">Requests &amp; Sessions</span>
          </span>
          <span id="kpiCompactRatioPill" class="pill">-</span>
        </div>
        <div class="val-row">
          <div class="val" id="kpiReqs">0</div>
        </div>
        <div class="seg-bar" id="kpiReqSplitBar" aria-hidden="true"></div>
        <div class="detail" id="kpiReqsDetail">-</div>
      </div>

      <div class="card">
        <div class="card-top">
          <span class="card-label-wrap">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <rect x="3" y="4" width="18" height="16" rx="2"></rect>
              <line x1="3" y1="10" x2="21" y2="10"></line>
            </svg>
            <span class="label">Stored State</span>
          </span>
          <span id="kpiDbSizePill" class="pill tabular">0 B</span>
        </div>
        <div class="val-row">
          <div class="val" id="kpiStored">0 turns</div>
        </div>
        <div class="seg-bar" id="kpiDbBar" aria-hidden="true"></div>
        <div class="detail" id="kpiStoredDetail">-</div>
      </div>

      <div class="card">
        <div class="card-top">
          <span class="card-label-wrap">
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
              <polygon points="13 2 3 14 12 14 11 22 21 10 12 10 13 2"></polygon>
            </svg>
            <span class="label">Active Engine</span>
          </span>
          <span id="kpiBudgetPill" class="pill">-</span>
        </div>
        <div class="val-row">
          <div class="val" id="kpiConfig" style="font-size:18px;">Dynamic Tools</div>
        </div>
        <div class="seg-bar" id="kpiEngineBar" aria-hidden="true"></div>
        <div class="detail" id="kpiConfigDetail">-</div>
      </div>
    </section>

    <section class="telemetry-strip" aria-label="Recent token reduction telemetry">
      <div class="telemetry-meta">
        <span class="telemetry-title">
          <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
            <path d="M3 3v18h18"></path>
            <rect x="7" y="10" width="3" height="7"></rect>
            <rect x="12" y="6" width="3" height="11"></rect>
            <rect x="17" y="13" width="3" height="4"></rect>
          </svg>
          Recent Requests Flow
        </span>
        <div class="legend-row">
          <span class="legend-item"><span class="swatch" style="background:var(--bar-muted);"></span>Sent</span>
          <span class="legend-item"><span class="swatch" style="background:var(--accent);"></span>Saved</span>
        </div>
      </div>
      <div class="telemetry-chart-wrap">
        <div class="telemetry-svg-box">
          <svg id="recentFlowSvg" class="telemetry-svg" viewBox="0 0 540 30" preserveAspectRatio="none" role="img" aria-label="Recent proxy requests token comparison"></svg>
        </div>
        <div id="recentFlowCaption" class="telemetry-caption">0 requests</div>
      </div>
    </section>

    <nav class="tabs" role="tablist" aria-label="Dashboard sections">
      <button class="tab active" role="tab" aria-selected="true" data-tab="sessions" type="button">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><rect x="3" y="4" width="18" height="14" rx="2"></rect><path d="M7 20h10"></path></svg>
        Sessions <span class="tab-count" id="cnt-sessions">0</span> <span class="kbd">1</span>
      </button>
      <button class="tab" role="tab" aria-selected="false" data-tab="logs" type="button">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><path d="M4 6h16M4 12h16M4 18h10"></path></svg>
        Request Logs <span class="tab-count" id="cnt-logs">0</span> <span class="kbd">2</span>
      </button>
      <button class="tab" role="tab" aria-selected="false" data-tab="memories" type="button">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><circle cx="12" cy="12" r="9"></circle><path d="M12 8v4l2.5 2.5"></path></svg>
        Memories <span class="tab-count" id="cnt-memories">0</span> <span class="kbd">3</span>
      </button>
      <button class="tab" role="tab" aria-selected="false" data-tab="tasks" type="button">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><polyline points="9 11 12 14 22 4"></polyline><path d="M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"></path></svg>
        Tasks &amp; Checkpoints <span class="tab-count" id="cnt-tasks">0</span> <span class="kbd">4</span>
      </button>
      <button class="tab" role="tab" aria-selected="false" data-tab="turns" type="button">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><circle cx="11" cy="11" r="7"></circle><line x1="21" y1="21" x2="16.65" y2="16.65"></line></svg>
        Turn Search <span class="kbd">5</span>
      </button>
      <button class="tab" role="tab" aria-selected="false" data-tab="settings" type="button">
        <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" aria-hidden="true"><circle cx="12" cy="12" r="3"></circle><path d="M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09a1.65 1.65 0 0 0-1-1.51 1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09a1.65 1.65 0 0 0 1.51-1 1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33h.09a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82v.09a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1z"></path></svg>
        Settings <span class="kbd">6</span>
      </button>
    </nav>

    <section id="tab-sessions" class="panel" role="tabpanel">
      <div class="toolbar">
        <input id="sessionQuery" class="grow" type="text" placeholder="Search session ID, namespace, sticky tool, or summary... (shortcut: /)" />
        <label class="toggle">
          <input type="checkbox" id="sessionOnlySaved" />
          Saved &gt; 0 only
        </label>
        <select id="sessionPageSize" aria-label="Sessions per page" title="Rows per page">
          <option value="10" selected>10 / page</option>
          <option value="25">25 / page</option>
          <option value="50">50 / page</option>
          <option value="0">All</option>
        </select>
      </div>
      <div class="master-detail">
        <div>
          <div id="sessionsList" class="session-list"></div>
          <div id="sessionsPager" class="pager hidden"></div>
        </div>
        <div id="sessionDetail" class="inspector">
          <div class="empty">Select a session to inspect sticky tools and rolling summary.</div>
        </div>
      </div>
    </section>

    <section id="tab-logs" class="panel hidden" role="tabpanel">
      <div class="toolbar">
        <input id="logQuery" class="grow" type="text" placeholder="Filter by session ID, model, endpoint, or tool/rewrite note..." />
        <select id="logModeFilter" aria-label="Filter by proxy mode" title="Filter by proxy mode">
          <option value="">All modes</option>
          <option value="compacted">Compacted</option>
          <option value="passthrough">Passthrough</option>
        </select>
        <label class="toggle">
          <input type="checkbox" id="logOnlyEvents" />
          AI / TypoFix / Fallback only
        </label>
        <span id="logsSummaryPill" class="pill tabular">0 rows</span>
      </div>
      <div id="logsList" class="table-wrap tall"></div>
    </section>

    <section id="tab-memories" class="panel hidden" role="tabpanel">
      <div class="toolbar">
        <input id="memQuery" class="grow" type="text" placeholder="Search memories (FTS5 / fuzzy)..." />
        <button id="memSearchBtn" class="primary" type="button">Search</button>
        <button id="memClearBtn" type="button">Clear</button>
      </div>
      <div id="memTypeChips" class="filter-chips"></div>
      <div id="memoriesList" class="table-wrap tall"></div>
    </section>

    <section id="tab-tasks" class="panel hidden" role="tabpanel">
      <div class="split">
        <div class="pane-box">
          <div class="section-hdr" style="margin:0;">
            <span>Tasks</span>
            <div id="taskStatusChips" class="filter-chips" style="margin:0;"></div>
          </div>
          <div id="tasksList" class="table-wrap tall"></div>
        </div>
        <div class="pane-box">
          <div class="section-hdr" style="margin:0;">
            <span>Latest Checkpoints</span>
            <div class="field-row">
              <span id="cpCountPill" class="pill tabular">0</span>
              <button id="cpToggleAllBtn" class="sm" type="button">Expand all</button>
            </div>
          </div>
          <div class="toolbar" style="margin-bottom:0;">
            <input id="cpQuery" class="grow" type="text" placeholder="Filter checkpoints by summary, file, or next step..." />
          </div>
          <div id="checkpointsList" class="cp-scroll"></div>
        </div>
      </div>
    </section>

    <section id="tab-turns" class="panel hidden" role="tabpanel">
      <div class="toolbar">
        <input id="turnQuery" class="grow" type="text" placeholder="Search stored proxy turns (leave empty for recent)..." />
        <input id="turnSessionFilter" type="text" placeholder="Session ID (optional)" style="min-width:210px;" />
        <button id="turnSearchBtn" class="primary" type="button">Search Turns</button>
        <button id="turnClearBtn" type="button">Clear</button>
      </div>
      <div class="hint" style="margin-bottom:10px;">Click or press Enter on any turn row to expand or collapse full message text.</div>
      <div id="turnsList" class="table-wrap tall"></div>
    </section>

    <section id="tab-settings" class="panel hidden" role="tabpanel">
      <div class="settings-grid">
        <div class="settings-card">
          <h4>AI Helper &amp; Models</h4>
          <div class="field">
            <label for="cfgSummaryModelSelect">Summary &amp; Helper Model (9router)</label>
            <div class="field-row">
              <select id="cfgSummaryModelSelect">
                <option value="">Heuristic only (disabled)</option>
              </select>
              <button id="reloadModelsBtn" type="button">Reload</button>
            </div>
            <span id="modelsStatus" class="hint">Loading upstream models...</span>
          </div>
          <div class="field">
            <label for="cfgSummaryModelCustom">Selected / Custom Model ID</label>
            <input id="cfgSummaryModelCustom" type="text" placeholder="Leave empty for heuristic, or enter model ID..." />
            <span class="hint">Runs background summary refinement, memory extraction, and optional smart tools.</span>
          </div>
          <div class="field">
            <label for="cfgEmbeddingModel">Embedding Model (Semantic Recall)</label>
            <input id="cfgEmbeddingModel" type="text" placeholder="Optional, e.g. text-embedding-3-small (empty = FTS5 only)" />
            <span class="hint">Calls upstream /v1/embeddings when set; falls back cleanly to FTS5.</span>
          </div>
          <label class="switch-row">
            <span class="switch-text">
              <span class="switch-title">Auto-Extract Memories &amp; Checkpoints</span>
              <span class="switch-desc">Persist facts, decisions, and checkpoints after compaction.</span>
            </span>
            <span class="switch">
              <input type="checkbox" id="cfgAutoExtractMemories" checked />
              <span class="slider"></span>
            </span>
          </label>
          <label class="switch-row">
            <span class="switch-text">
              <span class="switch-title">Auto-Fix Prompt Typos (real-time)</span>
              <span class="switch-desc">Corrects clear typos on user turns before forwarding; fails open on timeout.</span>
            </span>
            <span class="switch">
              <input type="checkbox" id="cfgRewriteUserPrompt" />
              <span class="slider"></span>
            </span>
          </label>
        </div>

        <div class="settings-card">
          <h4>Context Budget &amp; Dynamic Tools</h4>
          <label class="switch-row">
            <span class="switch-text">
              <span class="switch-title">Enable Dynamic Tools</span>
              <span class="switch-desc">Prunes unused MCP tool schemas to save context tokens.</span>
            </span>
            <span class="switch">
              <input type="checkbox" id="cfgDynamicTools" checked />
              <span class="slider"></span>
            </span>
          </label>
          <label class="switch-row">
            <span class="switch-text">
              <span class="switch-title">Smart AI Tool Picker</span>
              <span class="switch-desc">Uses Summary Model on user turns to unlock relevant MCP groups.</span>
            </span>
            <span class="switch">
              <input type="checkbox" id="cfgLlmDynamicTools" checked />
              <span class="slider"></span>
            </span>
          </label>
          <div class="num-grid">
            <div class="field">
              <label for="cfgMaxTools">Max Tools</label>
              <input id="cfgMaxTools" type="number" min="4" max="128" value="32" />
              <span class="hint">Default: 32</span>
            </div>
            <div class="field">
              <label for="cfgRecentMessages">Recent Messages</label>
              <input id="cfgRecentMessages" type="number" min="2" max="40" value="8" />
              <span class="hint">Default: 8 raw msgs</span>
            </div>
            <div class="field">
              <label for="cfgContextBudget">Context Budget (t)</label>
              <input id="cfgContextBudget" type="number" min="300" max="8000" step="100" value="1800" />
              <span class="hint">Default: 1800 tokens</span>
            </div>
          </div>
        </div>
      </div>

      <div id="saveBar" class="save-bar">
        <div class="field-row">
          <button id="saveConfigBtn" class="primary" type="button">Save Settings</button>
          <span id="dirtyBadge" class="pill amber hidden">Unsaved changes</span>
          <span id="saveStatus" class="hint"></span>
        </div>
        <span class="hint">Changes persist to SQLite and apply immediately to incoming requests.</span>
      </div>

      <div class="settings-card">
        <div class="section-hdr" style="margin:0;">
          <span>Database Retention &amp; Compaction</span>
          <button id="compactDbBtn" type="button">Compact &amp; Prune DB Now</button>
        </div>
        <div id="dbMetricsGrid" class="db-metrics-grid"></div>
        <div id="dbMetricsText" class="hint">Loading DB metrics...</div>
        <div id="compactStatus" class="hint"></div>
      </div>
    </section>
  </main>

  <div id="toastWrap" class="toast-wrap" aria-live="polite"></div>

  <script>
    const VALID_TABS = ["sessions", "logs", "memories", "tasks", "turns", "settings"];
    const state = {
      overview: null,
      selectedSessionKey: null,
      lastRenderedDetailSig: "",
      activeTab: "sessions",
      models: [],
      configHydrated: false,
      configDirty: false,
      sessionQuery: "",
      sessionOnlySaved: false,
      sessionPageSize: 10,
      sessionPage: 1,
      logQuery: "",
      logMode: "",
      logOnlyEvents: false,
      memTypeFilter: "",
      taskStatusFilter: "",
      cpQuery: "",
      cpExpandedKeys: null,
      expandedTurnKey: null,
      lastLoadedAt: null,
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

    function fmtCompact(n) {
      const v = Number(n || 0);
      if (v >= 1e9) return (v / 1e9).toFixed(2) + "B";
      if (v >= 1e6) return (v / 1e6).toFixed(2) + "M";
      if (v >= 1e4) return (v / 1e3).toFixed(1) + "k";
      return fmtNum(v);
    }

    function fmtPct(saved, orig) {
      if (!orig || orig <= 0) return "0%";
      return ((saved / orig) * 100).toFixed(1) + "%";
    }

    function fmtTime(iso) {
      if (!iso) return "-";
      return String(iso).replace("T", " ").replace(/\\.\\d+Z$/, "Z");
    }

    function fmtRelTime(iso) {
      if (!iso) return "-";
      const ts = Date.parse(iso);
      if (!Number.isFinite(ts)) return fmtTime(iso);
      const diffSec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
      if (diffSec < 10) return "just now";
      if (diffSec < 60) return diffSec + "s ago";
      const diffMin = Math.floor(diffSec / 60);
      if (diffMin < 60) return diffMin + "m ago";
      const diffHr = Math.floor(diffMin / 60);
      if (diffHr < 24) return diffHr + "h ago";
      const diffDay = Math.floor(diffHr / 24);
      if (diffDay < 30) return diffDay + "d ago";
      return fmtTime(iso).slice(0, 10);
    }

    function fmtBytes(bytes) {
      const b = Number(bytes || 0);
      if (b < 1024) return b + " B";
      if (b < 1024 * 1024) return (b / 1024).toFixed(1) + " KB";
      return (b / (1024 * 1024)).toFixed(2) + " MB";
    }

    function shortId(id, keep) {
      const s = String(id || "");
      const n = keep || 20;
      if (s.length <= n) return s;
      return s.slice(0, Math.ceil(n * 0.55)) + "…" + s.slice(-Math.floor(n * 0.35));
    }

    function showToast(msg, kind) {
      const wrap = document.getElementById("toastWrap");
      const el = document.createElement("div");
      el.className = "toast " + (kind || "");
      el.textContent = msg;
      wrap.appendChild(el);
      setTimeout(() => { el.remove(); }, 2600);
    }

    async function copyText(text, label) {
      try {
        if (navigator.clipboard && navigator.clipboard.writeText) {
          await navigator.clipboard.writeText(text);
        } else {
          const ta = document.createElement("textarea");
          ta.value = text;
          document.body.appendChild(ta);
          ta.select();
          document.execCommand("copy");
          ta.remove();
        }
        showToast((label || "Text") + " copied", "ok");
      } catch {
        showToast("Copy failed", "err");
      }
    }

    function currentNs() {
      return document.getElementById("nsSelect").value || "";
    }

    function switchTab(target, skipHash) {
      if (!VALID_TABS.includes(target)) target = "sessions";
      state.activeTab = target;
      document.querySelectorAll(".tab").forEach((b) => {
        const isActive = b.getAttribute("data-tab") === target;
        b.classList.toggle("active", isActive);
        b.setAttribute("aria-selected", isActive ? "true" : "false");
      });
      VALID_TABS.forEach((id) => {
        document.getElementById("tab-" + id).classList.toggle("hidden", id !== target);
      });
      if (!skipHash && location.hash !== "#" + target) {
        history.replaceState(null, "", "#" + target);
      }
      if (target === "turns") void loadTurns();
      if (target === "settings" && state.models.length === 0) void loadModels();
    }

    function jumpToSessionTurns(sessionId) {
      document.getElementById("turnSessionFilter").value = sessionId || "";
      document.getElementById("turnQuery").value = "";
      switchTab("turns");
    }

    function jumpToLogsFilter(query) {
      document.getElementById("logQuery").value = query || "";
      state.logQuery = query || "";
      switchTab("logs");
      if (state.overview) renderRequestLogs(state.overview.recentLogs || []);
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
        state.lastLoadedAt = new Date();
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
      const sess = document.getElementById("turnSessionFilter").value.trim();
      const params = new URLSearchParams({ limit: "30" });
      if (ns) params.set("namespace", ns);
      if (q) params.set("q", q);
      if (sess) params.set("sessionId", sess);
      try {
        const res = await fetch("/stateful/turns?" + params.toString());
        const data = await res.json();
        renderTurns(data.turns || []);
      } catch (err) {
        document.getElementById("turnsList").innerHTML =
          '<div class="empty">Error loading turns: ' + esc(err && err.message ? err.message : err) + "</div>";
      }
    }

    function renderTelemetrySparkline(logs) {
      const svg = document.getElementById("recentFlowSvg");
      const cap = document.getElementById("recentFlowCaption");
      if (!svg || !cap) return;

      const slice = (logs || []).slice(0, 36).reverse();
      if (slice.length === 0) {
        svg.innerHTML = '<line x1="0" y1="29" x2="540" y2="29" stroke="#dfe2e8" stroke-width="1" />';
        cap.textContent = "No requests yet";
        return;
      }

      let maxTok = 1;
      let sumOrig = 0;
      let sumSaved = 0;
      for (const l of slice) {
        const orig = Number(l.originalTokens || 0);
        const sent = Number(l.sentTokens || 0);
        const top = Math.max(orig, sent);
        if (top > maxTok) maxTok = top;
        sumOrig += orig;
        sumSaved += Number(l.savedTokens || 0);
      }

      const W = 540;
      const H = 30;
      const n = slice.length;
      const slot = W / n;
      const barW = Math.max(4, Math.min(11, slot - 3));
      const sqrtMax = Math.sqrt(maxTok);
      let bars = '<line x1="0" y1="' + (H - 0.5) + '" x2="' + W + '" y2="' + (H - 0.5) + '" stroke="#dfe2e8" stroke-width="1" />';
      for (let i = 0; i < n; i++) {
        const l = slice[i];
        const orig = Number(l.originalTokens || 0);
        const sent = Number(l.sentTokens || 0);
        const saved = Number(l.savedTokens || 0);
        const total = Math.max(orig, sent, 1);
        const scaled = Math.sqrt(total) / sqrtMax;
        const totalH = Math.max(5, Math.round(scaled * (H - 3)));
        const sentH = Math.max(3, Math.round((sent / total) * totalH));
        const savedH = Math.max(0, totalH - sentH);
        const x = (i * slot + (slot - barW) / 2).toFixed(1);
        const sentY = H - sentH;
        const savedY = H - totalH;
        const tip = fmtTime(l.createdAt) + " | " + (l.mode || "-") + " | sent " + fmtNum(sent) + " / orig " + fmtNum(orig) + " (-" + fmtNum(saved) + "t)";

        bars += '<g><title>' + esc(tip) + '</title>' +
          (savedH > 0 ? '<rect x="' + x + '" y="' + savedY + '" width="' + barW.toFixed(1) + '" height="' + savedH + '" rx="1.5" fill="#059669" />' : '') +
          '<rect x="' + x + '" y="' + sentY + '" width="' + barW.toFixed(1) + '" height="' + sentH + '" rx="1.5" fill="#94a3b8" />' +
          '</g>';
      }
      svg.innerHTML = bars;
      cap.textContent = slice.length + " reqs · -" + fmtCompact(sumSaved) + "t (" + fmtPct(sumSaved, sumOrig) + ")";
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

      const syncTime = state.lastLoadedAt ? state.lastLoadedAt.toTimeString().slice(0, 8) : "-";
      document.getElementById("upstreamMeta").textContent =
        "upstream " + data.upstream + " · namespace " + data.activeNamespace + " · synced " + syncTime;

      const sel = document.getElementById("nsSelect");
      const prev = sel.value;
      const namespaces = (data.stats && data.stats.namespaces) || [];
      const nsHtml = '<option value="">All namespaces</option>' +
        namespaces.map((n) => '<option value="' + esc(n) + '">' + esc(n) + "</option>").join("");
      if (sel.innerHTML !== nsHtml) sel.innerHTML = nsHtml;
      if (prev && namespaces.includes(prev)) sel.value = prev;

      const sessions = data.sessions || [];
      const memories = data.memories || [];
      const tasks = data.tasks || [];
      const checkpoints = data.checkpoints || [];
      const recentLogs = data.recentLogs || [];
      const nsStats = (data.stats && data.stats.stats) || [];

      document.getElementById("cnt-sessions").textContent = fmtNum(sessions.length);
      document.getElementById("cnt-logs").textContent = fmtNum(recentLogs.length);
      document.getElementById("cnt-memories").textContent = fmtNum(memories.length);
      document.getElementById("cnt-tasks").textContent = fmtNum(tasks.length + checkpoints.length);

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

      const savedRatio = orig > 0 ? Math.min(100, Math.max(0, (saved / orig) * 100)) : 0;
      document.getElementById("kpiSaved").textContent = fmtNum(saved);
      document.getElementById("kpiSavedPct").textContent = "-" + fmtPct(saved, orig);
      document.getElementById("kpiSavedBar").style.width = savedRatio.toFixed(1) + "%";
      document.getElementById("kpiSavedDetail").innerHTML =
        '<span>sent <strong class="tabular">' + fmtCompact(sent) + '</strong> / ' + fmtCompact(orig) + '</span>' +
        '<span class="pill">tools -' + fmtCompact(toolsSaved) + 't</span>';

      const compactedLogs = recentLogs.filter((l) => String(l.mode || "").includes("compacted")).length;
      const logCount = recentLogs.length || 1;
      const compactPct = recentLogs.length > 0 ? Math.round((compactedLogs / logCount) * 100) : 0;
      document.getElementById("kpiReqs").textContent = fmtNum(reqs);
      document.getElementById("kpiCompactRatioPill").textContent = compactPct + "% compacted";
      document.getElementById("kpiReqSplitBar").innerHTML =
        '<div class="seg-part" style="width:' + compactPct + '%;background:var(--accent);"></div>' +
        '<div class="seg-part" style="width:' + (100 - compactPct) + '%;background:var(--bar-muted);"></div>';
      document.getElementById("kpiReqsDetail").innerHTML =
        '<span>' + fmtNum(sessions.length) + ' sessions</span>' +
        '<span class="pill">' + fmtNum(namespaces.length) + ' namespaces</span>';

      const dbInfo = data.dbInfo || {};
      const dbSize = Number(dbInfo.dbSizeBytes || 0) || 1;
      const textBytes = Number(dbInfo.turnsContentBytes || 0);
      const rawBytes = Number(dbInfo.turnsRawBytes || 0);
      const textPct = Math.min(100, Math.round((textBytes / dbSize) * 100));
      const rawPct = Math.min(100 - textPct, Math.round((rawBytes / dbSize) * 100));
      document.getElementById("kpiDbSizePill").textContent = fmtBytes(dbInfo.dbSizeBytes);
      document.getElementById("kpiStored").textContent = fmtNum(turnTotal) + " turns";
      document.getElementById("kpiDbBar").innerHTML =
        '<div class="seg-part" style="width:' + textPct + '%;background:var(--accent);"></div>' +
        '<div class="seg-part" style="width:' + rawPct + '%;background:#d97706;"></div>';
      document.getElementById("kpiStoredDetail").textContent =
        fmtNum(memTotal) + " memories · " + fmtNum(taskTotal) + " tasks · " + fmtNum(cpTotal) + " checkpoints";

      document.getElementById("dbMetricsGrid").innerHTML =
        '<div class="mini-stat"><div class="k">DB File Size</div><div class="v">' + esc(fmtBytes(dbInfo.dbSizeBytes)) + '</div></div>' +
        '<div class="mini-stat"><div class="k">Turns Text</div><div class="v">' + esc(fmtBytes(dbInfo.turnsContentBytes)) + '</div></div>' +
        '<div class="mini-stat"><div class="k">Raw JSON</div><div class="v">' + esc(fmtBytes(dbInfo.turnsRawBytes)) + '</div></div>' +
        '<div class="mini-stat"><div class="k">Freelist Pages</div><div class="v">' + esc(fmtNum(dbInfo.freelistPages)) + '</div></div>';
      document.getElementById("dbMetricsText").textContent =
        "Retention trims compacted raw_json, prunes old sessions/logs, and runs SQLite VACUUM.";

      const cfg = data.config || {};
      document.getElementById("kpiConfig").textContent =
        cfg.dynamicTools ? "DynTools ON (max " + cfg.maxTools + ")" : "DynTools OFF";
      document.getElementById("kpiBudgetPill").textContent = esc(cfg.contextTokenBudget || 1800) + "t budget";
      const engineFlags = [
        Boolean(cfg.dynamicTools),
        Boolean(cfg.summaryModel),
        Boolean(cfg.llmDynamicTools),
        Boolean(cfg.rewriteUserPrompt),
      ];
      document.getElementById("kpiEngineBar").innerHTML = engineFlags
        .map((on) => '<div class="seg-part" style="flex:1;background:' + (on ? "var(--accent)" : "var(--track)") + ';"></div>')
        .join("");
      const enginePills = [
        '<span class="pill">recent ' + esc(cfg.recentMessages) + '</span>',
        cfg.summaryModel
          ? '<span class="pill blue" title="' + esc(cfg.summaryModel) + '">AI: ' + esc(shortId(cfg.summaryModel, 22)) + '</span>'
          : '<span class="pill">heuristic</span>',
      ];
      if (cfg.llmDynamicTools) enginePills.push('<span class="pill green">SmartTools</span>');
      if (cfg.rewriteUserPrompt) enginePills.push('<span class="pill purple">TypoFix</span>');
      if (cfg.embeddingModel) enginePills.push('<span class="pill blue">Emb</span>');
      document.getElementById("kpiConfigDetail").innerHTML = enginePills.join("");

      if (!state.configHydrated && !state.configDirty) {
        hydrateSettingsForm(cfg);
        state.configHydrated = true;
      }

      renderTelemetrySparkline(recentLogs);
      renderSessions(sessions);
      renderMemories(memories);
      renderTasksAndCheckpoints(tasks, checkpoints);
      renderRequestLogs(recentLogs);
    }

    function renderSessions(sessions) {
      const listBox = document.getElementById("sessionsList");
      const pager = document.getElementById("sessionsPager");
      const detail = document.getElementById("sessionDetail");
      if (sessions.length === 0) {
        listBox.innerHTML = '<div class="empty">No recorded sessions yet.</div>';
        pager.classList.add("hidden");
        detail.innerHTML = '<div class="empty">No session selected.</div>';
        state.lastRenderedDetailSig = "";
        return;
      }

      const q = state.sessionQuery.trim().toLowerCase();
      const filtered = sessions.filter((s) => {
        if (state.sessionOnlySaved && Number(s.savedTokensTotal || 0) <= 0) return false;
        if (!q) return true;
        const toolsStr = Array.isArray(s.activeTools) ? s.activeTools.join(" ") : "";
        const hay = (
          String(s.sessionId || "") + " " +
          String(s.namespace || "") + " " +
          String(s.summary || "") + " " +
          toolsStr
        ).toLowerCase();
        return hay.includes(q);
      });

      if (filtered.length === 0) {
        listBox.innerHTML = '<div class="empty">No sessions match the current filter.</div>';
        pager.classList.add("hidden");
        detail.innerHTML = '<div class="empty">Adjust filters to inspect sessions.</div>';
        state.lastRenderedDetailSig = "";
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

      let html = "";
      for (const s of pageRows) {
        const key = s.namespace + "::" + s.sessionId;
        const selected = key === state.selectedSessionKey ? " selected" : "";
        const toolsCount = Array.isArray(s.activeTools) ? s.activeTools.length : 0;
        const src = String(s.summarySource || "heuristic");
        const isLlm = src.startsWith("llm:");
        const sumBadge = s.summaryError
          ? '<span class="pill amber" title="' + esc(s.summaryError) + '">ERR</span>'
          : isLlm
            ? '<span class="pill blue" title="' + esc(src) + '">LLM</span>'
            : '<span class="pill">heuristic</span>';
        const preview = String(s.summary || "").trim().replace(/\\s+/g, " ");
        const savedPct = fmtPct(s.savedTokensTotal, s.originalTokensTotal);
        const ratioWidth = Number(s.originalTokensTotal || 0) > 0
          ? Math.min(100, Math.round((Number(s.savedTokensTotal || 0) / Number(s.originalTokensTotal)) * 100))
          : 0;

        html += '<button type="button" class="session-item' + selected + '" data-skey="' + esc(key) + '" aria-pressed="' + (selected ? 'true' : 'false') + '">' +
          '<div class="session-item-top">' +
            '<span class="session-id" title="' + esc(s.sessionId) + '">' + esc(s.sessionId) + '</span>' +
            '<span class="hint nowrap" title="' + esc(fmtTime(s.updatedAt)) + '">' + esc(fmtRelTime(s.updatedAt)) + '</span>' +
          '</div>' +
          '<div class="session-preview' + (preview ? '' : ' empty-preview') + '">' +
            esc(preview || "No rolling summary yet") +
          '</div>' +
          '<div class="mini-ratio" aria-hidden="true"><div class="mini-ratio-fill" style="width:' + ratioWidth + '%"></div></div>' +
          '<div class="session-meta-row">' +
            '<span class="pill">' + esc(s.namespace) + '</span>' +
            sumBadge +
            '<span class="pill green">-' + esc(fmtCompact(s.savedTokensTotal)) + 't (' + esc(savedPct) + ')</span>' +
            '<span class="tabular">' + esc(fmtNum(s.requestsTotal)) + ' req</span>' +
            '<span class="tabular">' + esc(toolsCount) + ' tools</span>' +
          '</div>' +
        '</button>';
      }

      const prevScroll = listBox.scrollTop;
      listBox.innerHTML = html;
      listBox.scrollTop = prevScroll;

      listBox.querySelectorAll(".session-item[data-skey]").forEach((el) => {
        el.addEventListener("click", () => {
          state.selectedSessionKey = el.getAttribute("data-skey");
          renderSessions(sessions);
        });
      });

      pager.classList.remove("hidden");
      const endIdx = startIdx + pageRows.length;
      const countText = "Showing " + (startIdx + 1) + "-" + endIdx + " of " + filtered.length +
        (filtered.length !== sessions.length ? " (from " + sessions.length + ")" : "");
      pager.innerHTML =
        "<span>" + esc(countText) + "</span>" +
        (totalPages > 1
          ? '<div class="pager-controls">' +
              '<button type="button" class="sm" id="sessPrevBtn"' + (state.sessionPage <= 1 ? " disabled" : "") + ">Prev</button>" +
              '<span class="tabular">' + state.sessionPage + " / " + totalPages + "</span>" +
              '<button type="button" class="sm" id="sessNextBtn"' + (state.sessionPage >= totalPages ? " disabled" : "") + ">Next</button>" +
            "</div>"
          : "");

      const prevBtn = document.getElementById("sessPrevBtn");
      const nextBtn = document.getElementById("sessNextBtn");
      if (prevBtn) {
        prevBtn.addEventListener("click", () => {
          if (state.sessionPage > 1) {
            state.sessionPage -= 1;
            listBox.scrollTop = 0;
            renderSessions(sessions);
          }
        });
      }
      if (nextBtn) {
        nextBtn.addEventListener("click", () => {
          if (state.sessionPage < totalPages) {
            state.sessionPage += 1;
            listBox.scrollTop = 0;
            renderSessions(sessions);
          }
        });
      }

      const active = filtered.find((s) => (s.namespace + "::" + s.sessionId) === state.selectedSessionKey);
      if (!active) {
        detail.innerHTML = '<div class="empty">Select a session to inspect.</div>';
        state.lastRenderedDetailSig = "";
        return;
      }

      const tools = Array.isArray(active.activeTools) ? active.activeTools : [];
      const detailSig = JSON.stringify([
        active.namespace,
        active.sessionId,
        active.updatedAt,
        active.lastCompactedSeq,
        active.requestsTotal,
        active.savedTokensTotal,
        active.summarySource,
        active.summaryError,
        active.summary,
        tools,
      ]);
      if (detailSig === state.lastRenderedDetailSig) return;
      state.lastRenderedDetailSig = detailSig;

      const toolChips = tools.length > 0
        ? tools.map((t) => '<span class="pill">' + esc(t) + "</span>").join("")
        : '<span class="hint">No sticky tools pinned yet.</span>';
      const activeSrc = String(active.summarySource || "heuristic");
      const activeIsLlm = activeSrc.startsWith("llm:");
      const srcPill = activeIsLlm
        ? '<span class="pill blue">' + esc(activeSrc) + "</span>"
        : '<span class="pill">' + esc(activeSrc) + "</span>";
      const errHtml = active.summaryError
        ? '<div class="alert-err">Last Summary Error: ' + esc(active.summaryError) + "</div>"
        : "";
      const summaryText = String(active.summary || "");
      const summaryEstTok = summaryText ? Math.ceil(summaryText.length / 3.8) : 0;

      detail.innerHTML =
        '<div class="inspector-head">' +
          '<div style="min-width:0;flex:1;">' +
            '<div class="inspector-title">' + esc(active.sessionId) + '</div>' +
            '<div class="session-meta-row" style="margin-top:5px;">' +
              '<span class="pill">' + esc(active.namespace) + '</span>' +
              srcPill +
              (active.summaryRefinedAt ? '<span class="hint">Refined ' + esc(fmtRelTime(active.summaryRefinedAt)) + '</span>' : '') +
            '</div>' +
          '</div>' +
          '<div class="field-row">' +
            '<button type="button" class="sm" id="copySessionIdBtn">Copy ID</button>' +
            '<button type="button" class="sm" id="viewSessionLogsBtn">Logs</button>' +
            '<button type="button" class="sm primary" id="viewSessionTurnsBtn">View Turns</button>' +
          '</div>' +
        '</div>' +
        '<div class="inspector-stats">' +
          '<div class="mini-stat"><div class="k">Requests</div><div class="v">' + esc(fmtNum(active.requestsTotal)) + '</div></div>' +
          '<div class="mini-stat"><div class="k">Saved Tokens</div><div class="v" style="color:var(--green);">' + esc(fmtCompact(active.savedTokensTotal)) + ' (' + esc(fmtPct(active.savedTokensTotal, active.originalTokensTotal)) + ')</div></div>' +
          '<div class="mini-stat"><div class="k">Tools Saved</div><div class="v">' + esc(fmtCompact(active.toolsSavedTokensTotal)) + 't</div></div>' +
          '<div class="mini-stat"><div class="k">Compacted Seq</div><div class="v">#' + esc(active.lastCompactedSeq) + '</div></div>' +
        '</div>' +
        errHtml +
        '<div class="section-hdr"><span>Sticky Active Tools (' + tools.length + ')</span></div>' +
        '<div>' + toolChips + '</div>' +
        '<div class="section-hdr"><span>Rolling Summary (~' + fmtNum(summaryEstTok) + 't)</span><button type="button" class="ghost sm" id="copySummaryBtn">Copy</button></div>' +
        '<pre>' + esc(summaryText || "(empty)") + '</pre>';

      document.getElementById("copySessionIdBtn").addEventListener("click", () => {
        void copyText(active.sessionId, "Session ID");
      });
      document.getElementById("copySummaryBtn").addEventListener("click", () => {
        void copyText(summaryText, "Summary");
      });
      document.getElementById("viewSessionLogsBtn").addEventListener("click", () => {
        jumpToLogsFilter(active.sessionId);
      });
      document.getElementById("viewSessionTurnsBtn").addEventListener("click", () => {
        jumpToSessionTurns(active.sessionId);
      });
    }

    function renderMemories(memories) {
      const chipsBox = document.getElementById("memTypeChips");
      const box = document.getElementById("memoriesList");

      const types = Array.from(new Set(memories.map((m) => String(m.type || "fact")))).sort();
      if (state.memTypeFilter && !types.includes(state.memTypeFilter)) {
        state.memTypeFilter = "";
      }
      if (types.length > 0) {
        let chipsHtml = '<button type="button" class="chip' + (state.memTypeFilter === "" ? " active" : "") + '" aria-pressed="' + (state.memTypeFilter === "" ? "true" : "false") + '" data-mtype="">All (' + memories.length + ")</button>";
        for (const tp of types) {
          const cnt = memories.filter((m) => String(m.type || "fact") === tp).length;
          const active = state.memTypeFilter === tp;
          chipsHtml += '<button type="button" class="chip' + (active ? " active" : "") + '" aria-pressed="' + (active ? "true" : "false") + '" data-mtype="' + esc(tp) + '"><span class="chip-dot" aria-hidden="true"></span> ' + esc(tp) + " (" + cnt + ")</button>";
        }
        chipsBox.innerHTML = chipsHtml;
        chipsBox.querySelectorAll(".chip[data-mtype]").forEach((btn) => {
          btn.addEventListener("click", () => {
            state.memTypeFilter = btn.getAttribute("data-mtype") || "";
            renderMemories(memories);
          });
        });
      } else {
        chipsBox.innerHTML = "";
      }

      const filtered = state.memTypeFilter
        ? memories.filter((m) => String(m.type || "fact") === state.memTypeFilter)
        : memories;

      if (filtered.length === 0) {
        const ns = currentNs();
        box.innerHTML = '<div class="empty">' + (ns ? 'No memories found in namespace "' + esc(ns) + '".' : "No memories recorded yet.") + "</div>";
        return;
      }

      const typeTone = (t) => {
        const v = String(t || "").toLowerCase();
        if (v === "decision") return "blue";
        if (v === "preference") return "purple";
        if (v === "warning" || v === "constraint") return "red";
        if (v === "procedure") return "green";
        return "amber";
      };

      let html = "<table><thead><tr><th>Type / Key</th><th>Content</th><th>Tags</th><th>Namespace</th><th>Updated</th></tr></thead><tbody>";
      for (const m of filtered) {
        const tags = (m.tags || []).map((t) => '<span class="pill">' + esc(t) + "</span>").join("");
        html += "<tr>" +
          '<td class="mono nowrap"><span class="pill ' + typeTone(m.type) + '">' + esc(m.type) + "</span>" +
            (m.key ? '<div class="hint" style="margin-top:3px;">' + esc(m.key) + "</div>" : "") + "</td>" +
          '<td><div class="measure">' + esc(m.content) + "</div></td>" +
          "<td>" + (tags || '<span class="hint">-</span>') + "</td>" +
          '<td class="nowrap"><span class="pill">' + esc(m.namespace || "default") + "</span></td>" +
          '<td class="mono nowrap" title="' + esc(fmtTime(m.updatedAt)) + '">' + esc(fmtRelTime(m.updatedAt)) + "</td>" +
          "</tr>";
      }
      html += "</tbody></table>";
      const prevScroll = box.scrollTop;
      box.innerHTML = html;
      box.scrollTop = prevScroll;
    }

    function renderTasksAndCheckpoints(tasks, checkpoints) {
      const chipsBox = document.getElementById("taskStatusChips");
      const tBox = document.getElementById("tasksList");

      const statuses = Array.from(new Set(tasks.map((t) => String(t.status || "open")))).sort();
      if (state.taskStatusFilter && !statuses.includes(state.taskStatusFilter)) {
        state.taskStatusFilter = "";
      }
      if (tasks.length > 0) {
        let ch = '<button type="button" class="chip' + (state.taskStatusFilter === "" ? " active" : "") + '" aria-pressed="' + (state.taskStatusFilter === "" ? "true" : "false") + '" data-tstatus="">All (' + tasks.length + ")</button>";
        for (const st of statuses) {
          const cnt = tasks.filter((t) => String(t.status || "open") === st).length;
          const active = state.taskStatusFilter === st;
          ch += '<button type="button" class="chip' + (active ? " active" : "") + '" aria-pressed="' + (active ? "true" : "false") + '" data-tstatus="' + esc(st) + '">' + esc(st) + " (" + cnt + ")</button>";
        }
        chipsBox.innerHTML = ch;
        chipsBox.querySelectorAll(".chip[data-tstatus]").forEach((btn) => {
          btn.addEventListener("click", () => {
            state.taskStatusFilter = btn.getAttribute("data-tstatus") || "";
            renderTasksAndCheckpoints(tasks, checkpoints);
          });
        });
      } else {
        chipsBox.innerHTML = "";
      }

      const filteredTasks = state.taskStatusFilter
        ? tasks.filter((t) => String(t.status || "open") === state.taskStatusFilter)
        : tasks;

      const statusTone = (st) => {
        const v = String(st || "").toLowerCase();
        if (v === "done" || v === "completed") return "green";
        if (v === "in_progress" || v === "active") return "blue";
        if (v === "blocked" || v === "failed") return "red";
        return "amber";
      };

      if (filteredTasks.length === 0) {
        tBox.innerHTML = '<div class="empty">No tasks.</div>';
      } else {
        const prevScroll = tBox.scrollTop;
        tBox.innerHTML = "<table><thead><tr><th>Status</th><th>P</th><th>Task</th><th>Namespace</th></tr></thead><tbody>" +
          filteredTasks.map((t) =>
            '<tr><td class="nowrap"><span class="pill ' + statusTone(t.status) + '">' + esc(t.status) + '</span></td>' +
            '<td class="mono nowrap">P' + esc(t.priority) + '</td>' +
            '<td><strong>' + esc(t.title) + "</strong>" +
            (t.notes ? '<div class="hint" style="margin-top:2px;">' + esc(t.notes) + "</div>" : "") +
            '</td><td class="nowrap"><span class="pill">' + esc(t.namespace || "default") + "</span></td></tr>"
          ).join("") + "</tbody></table>";
        tBox.scrollTop = prevScroll;
      }

      const cBox = document.getElementById("checkpointsList");
      const toggleBtn = document.getElementById("cpToggleAllBtn");
      const cpCountPill = document.getElementById("cpCountPill");
      const cpQ = state.cpQuery.trim().toLowerCase();
      const filteredCps = (checkpoints || []).filter((cp) => {
        if (!cpQ) return true;
        const hay = (
          String(cp.namespace || "") + " " +
          String(cp.summary || "") + " " +
          (cp.activeFiles || []).join(" ") + " " +
          (cp.nextSteps || []).join(" ")
        ).toLowerCase();
        return hay.includes(cpQ);
      });

      if (cpCountPill) {
        cpCountPill.textContent = filteredCps.length + (filteredCps.length !== checkpoints.length ? "/" + checkpoints.length : "");
      }

      if (filteredCps.length === 0) {
        cBox.innerHTML = '<div class="empty">' + (checkpoints.length === 0 ? "No checkpoints." : "No checkpoints match filter.") + "</div>";
        if (toggleBtn) toggleBtn.textContent = "Expand all";
        return;
      }

      const cpKey = (cp, idx) => String(cp.id || (String(cp.namespace || "default") + "::" + String(cp.createdAt || idx)));
      if (!state.cpExpandedKeys) {
        state.cpExpandedKeys = new Set([cpKey(filteredCps[0], 0)]);
      }

      const allKeys = filteredCps.map((cp, idx) => cpKey(cp, idx));
      const allExpanded = allKeys.every((k) => state.cpExpandedKeys.has(k));
      if (toggleBtn) toggleBtn.textContent = allExpanded ? "Collapse all" : "Expand all";

      const prevCpScroll = cBox.scrollTop;
      cBox.innerHTML = filteredCps.map((cp, idx) => {
        const key = cpKey(cp, idx);
        const isOpen = state.cpExpandedKeys.has(key);
        const filesArr = Array.isArray(cp.activeFiles) ? cp.activeFiles : [];
        const stepsArr = Array.isArray(cp.nextSteps) ? cp.nextSteps : [];
        const next = stepsArr.map((s) => "<li>" + esc(s) + "</li>").join("");
        const files = filesArr.map((f) => '<span class="pill">' + esc(f) + "</span>").join("");
        return '<div class="cp-card' + (isOpen ? " expanded" : "") + '" data-cpkey="' + esc(key) + '">' +
          '<button type="button" class="cp-head" aria-expanded="' + (isOpen ? "true" : "false") + '">' +
            '<div class="cp-head-main">' +
              '<div class="cp-head-meta">' +
                '<span class="pill">' + esc(cp.namespace || "default") + '</span>' +
                '<span class="hint" title="' + esc(fmtTime(cp.createdAt)) + '">' + esc(fmtRelTime(cp.createdAt)) + '</span>' +
                (filesArr.length ? '<span>' + filesArr.length + ' files</span>' : '') +
                (stepsArr.length ? '<span>' + stepsArr.length + ' steps</span>' : '') +
              '</div>' +
              '<div class="cp-summary-line">' + esc(cp.summary) + '</div>' +
            '</div>' +
            '<span class="hint mono" aria-hidden="true">' + (isOpen ? "▾" : "▸") + '</span>' +
          '</button>' +
          (isOpen
            ? '<div class="cp-body">' +
                (files ? '<div>' + files + '</div>' : '') +
                (next ? '<ul class="cp-next">' + next + '</ul>' : '') +
                (!files && !next ? '<div class="hint">No active files or next steps recorded.</div>' : '') +
              '</div>'
            : '') +
        '</div>';
      }).join("");
      cBox.scrollTop = prevCpScroll;

      cBox.querySelectorAll(".cp-head").forEach((head) => {
        head.addEventListener("click", () => {
          const card = head.closest(".cp-card");
          const key = card && card.getAttribute("data-cpkey");
          if (!key) return;
          if (state.cpExpandedKeys.has(key)) {
            state.cpExpandedKeys.delete(key);
          } else {
            state.cpExpandedKeys.add(key);
          }
          renderTasksAndCheckpoints(tasks, checkpoints);
        });
      });
    }

    function renderTurns(turns) {
      const box = document.getElementById("turnsList");
      if (turns.length === 0) {
        box.innerHTML = '<div class="empty">No matching turns found.</div>';
        return;
      }

      const roleTone = (r) => {
        if (r === "user") return "blue";
        if (r === "assistant") return "green";
        if (r === "tool") return "amber";
        return "";
      };

      let html = "<table><thead><tr><th>Seq</th><th>Role</th><th>Namespace / Session</th><th>Tokens</th><th>Content</th></tr></thead><tbody>";
      for (const t of turns) {
        const key = String(t.namespace || "default") + "::" + String(t.sessionId || "") + "::" + String(t.seq);
        const expanded = state.expandedTurnKey === key;
        const rawText = String(t.contentText || "");
        const preview = rawText.replace(/\\s+/g, " ").slice(0, 220) + (rawText.length > 220 ? "…" : "");
        html += '<tr class="clickable' + (expanded ? " selected" : "") + '" tabindex="0" aria-expanded="' + (expanded ? "true" : "false") + '" data-tkey="' + esc(key) + '">' +
          '<td class="mono nowrap">#' + esc(t.seq) + "</td>" +
          '<td class="nowrap"><span class="pill ' + roleTone(t.role) + '">' + esc(t.role) + "</span></td>" +
          '<td class="mono nowrap" title="' + esc(t.sessionId) + '">' + esc(t.namespace || "default") + " / " + esc(shortId(t.sessionId, 20)) + "</td>" +
          '<td class="mono nowrap">' + fmtNum(t.tokenEst) + "</td>" +
          '<td class="mono"><div class="measure">' + esc(preview) + "</div></td>" +
          "</tr>";
        if (expanded) {
          html += '<tr class="turn-expand-row"><td colspan="5"><pre>' + esc(rawText) + "</pre></td></tr>";
        }
      }
      html += "</tbody></table>";
      const prevScroll = box.scrollTop;
      box.innerHTML = html;
      box.scrollTop = prevScroll;

      const toggleRow = (tr) => {
        const k = tr.getAttribute("data-tkey");
        state.expandedTurnKey = state.expandedTurnKey === k ? null : k;
        renderTurns(turns);
      };
      box.querySelectorAll("tr[data-tkey]").forEach((tr) => {
        tr.addEventListener("click", () => toggleRow(tr));
        tr.addEventListener("keydown", (e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            toggleRow(tr);
          }
        });
      });
    }

    function renderRequestLogs(logs) {
      const box = document.getElementById("logsList");
      const summaryPill = document.getElementById("logsSummaryPill");
      if (!logs || logs.length === 0) {
        if (summaryPill) summaryPill.textContent = "0 rows";
        box.innerHTML = '<div class="empty">No recent proxy requests recorded yet.</div>';
        return;
      }

      const q = state.logQuery.trim().toLowerCase();
      const filtered = logs.filter((l) => {
        const mode = String(l.mode || "").toLowerCase();
        if (state.logMode === "compacted" && !mode.includes("compacted")) return false;
        if (state.logMode === "passthrough" && mode.includes("compacted")) return false;
        if (state.logOnlyEvents) {
          const hasEvent = l.toolSelectStatus === "ai" ||
            l.toolSelectStatus === "fallback" ||
            l.promptRewriteStatus === "rewritten" ||
            l.promptRewriteStatus === "fallback";
          if (!hasEvent) return false;
        }
        if (!q) return true;
        const hay = (
          String(l.sessionId || "") + " " +
          String(l.namespace || "") + " " +
          String(l.model || "") + " " +
          String(l.endpoint || "") + " " +
          String(l.toolSelectNote || "") + " " +
          String(l.promptRewriteNote || "")
        ).toLowerCase();
        return hay.includes(q);
      });

      if (summaryPill) {
        let fSaved = 0;
        for (const r of filtered) fSaved += Number(r.savedTokens || 0);
        summaryPill.textContent = filtered.length + " rows · -" + fmtCompact(fSaved) + "t";
      }

      if (filtered.length === 0) {
        box.innerHTML = '<div class="empty">No request logs match the current filter.</div>';
        return;
      }

      let html = "<table><thead><tr>" +
        "<th>Time</th><th>Mode / Endpoint</th><th>Model</th><th>Session</th><th>Tokens (Sent / Orig)</th><th>Tools</th><th>TypoFix</th>" +
        "</tr></thead><tbody>";
      for (const l of filtered) {
        const modeClass = String(l.mode || "").includes("compacted") ? "green" : "";
        let toolsCol = l.toolsOriginal > 0
          ? esc(l.toolsSent + "/" + l.toolsOriginal) + (Number(l.toolsSavedTokens || 0) > 0 ? ' <span class="hint">(-' + fmtNum(l.toolsSavedTokens) + "t)</span>" : "")
          : '<span class="hint">-</span>';
        const tsStatus = String(l.toolSelectStatus || "");
        const tsNote = String(l.toolSelectNote || "");
        if (tsStatus === "ai") {
          toolsCol += '<div><span class="pill blue" title="' + esc(tsNote) + '">ai: ' + esc(tsNote || "none") + "</span></div>";
        } else if (tsStatus === "fallback") {
          toolsCol += '<div><span class="pill amber" title="' + esc(tsNote) + '">ai-fallback</span></div>';
        }
        const rwStatus = String(l.promptRewriteStatus || "");
        const rwNote = String(l.promptRewriteNote || "");
        let rwCol = '<span class="hint">-</span>';
        if (rwStatus === "rewritten") {
          rwCol = '<span class="pill green" title="' + esc(rwNote) + '">fixed</span>' +
            (rwNote ? '<div class="hint" style="margin-top:2px;">' + esc(shortId(rwNote, 28)) + "</div>" : "");
        } else if (rwStatus === "fallback") {
          rwCol = '<span class="pill amber" title="' + esc(rwNote) + '">fallback</span>' +
            (rwNote ? '<div class="hint" style="margin-top:2px;">' + esc(shortId(rwNote, 28)) + "</div>" : "");
        } else if (rwStatus === "unchanged") {
          rwCol = '<span class="pill">ok</span>';
        }

        const savedBadge = Number(l.savedTokens || 0) > 0
          ? ' <span class="pill green">-' + fmtCompact(l.savedTokens) + 't (' + fmtPct(l.savedTokens, l.originalTokens) + ')</span>'
          : "";

        html += "<tr>" +
          '<td class="mono nowrap" title="' + esc(fmtTime(l.createdAt)) + '">' + esc(fmtRelTime(l.createdAt)) + "</td>" +
          '<td class="nowrap"><span class="pill ' + modeClass + '">' + esc(l.mode) + '</span> <span class="mono hint">' + esc(l.endpoint) + "</span></td>" +
          '<td class="mono nowrap">' + esc(l.model || "-") + "</td>" +
          '<td class="mono nowrap"><span class="pill">' + esc(l.namespace) + '</span> <span title="' + esc(l.sessionId) + '">' + esc(shortId(l.sessionId, 18)) + "</span></td>" +
          '<td class="mono nowrap">' + fmtNum(l.sentTokens) + " / " + fmtNum(l.originalTokens) + savedBadge + "</td>" +
          '<td class="mono nowrap">' + toolsCol + "</td>" +
          "<td>" + rwCol + "</td>" +
          "</tr>";
      }
      html += "</tbody></table>";
      const prevScroll = box.scrollTop;
      box.innerHTML = html;
      box.scrollTop = prevScroll;
    }

    function setSettingsDirty(isDirty) {
      state.configDirty = isDirty;
      document.getElementById("dirtyBadge").classList.toggle("hidden", !isDirty);
      const saveBar = document.getElementById("saveBar");
      if (saveBar) saveBar.classList.toggle("is-dirty", isDirty);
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
      setSettingsDirty(false);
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
        recentMessages: Number.parseInt(document.getElementById("cfgRecentMessages").value, 10) || 8,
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
        setSettingsDirty(false);
        saveStatus.textContent = "Saved! Active immediately.";
        showToast("Settings saved", "ok");
        await loadOverview();
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        saveStatus.textContent = "Save failed: " + msg;
        showToast("Save failed: " + msg, "err");
      }
    }

    async function compactDatabaseNow() {
      const statusEl = document.getElementById("compactStatus");
      const btn = document.getElementById("compactDbBtn");
      btn.disabled = true;
      statusEl.textContent = "Running retention & VACUUM...";
      try {
        const res = await fetch("/stateful/maintenance", { method: "POST" });
        const data = await res.json();
        if (!res.ok || !data.ok) {
          throw new Error(data.error || ("HTTP " + res.status));
        }
        const r = data.result || {};
        const msg =
          "Done! Trimmed raw_json=" + (r.trimmedRawJsonRows || 0) +
          ", pruned sessions=" + (r.prunedSessions || 0) +
          ", DB=" + fmtBytes(r.dbSizeBytes);
        statusEl.textContent = msg;
        showToast("DB maintenance completed", "ok");
        await loadOverview();
      } catch (err) {
        const msg = err && err.message ? err.message : String(err);
        statusEl.textContent = "Failed: " + msg;
        showToast("DB maintenance failed", "err");
      } finally {
        btn.disabled = false;
      }
    }

    document.querySelectorAll(".tab").forEach((btn) => {
      btn.addEventListener("click", () => {
        switchTab(btn.getAttribute("data-tab"));
      });
    });

    document.addEventListener("keydown", (e) => {
      const tag = (e.target && e.target.tagName) ? e.target.tagName.toLowerCase() : "";
      if (tag === "input" || tag === "textarea" || tag === "select") return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.key >= "1" && e.key <= "6") {
        const idx = Number.parseInt(e.key, 10) - 1;
        if (VALID_TABS[idx]) switchTab(VALID_TABS[idx]);
      } else if (e.key === "r" || e.key === "R") {
        void loadOverview();
        if (state.activeTab === "turns") void loadTurns();
      } else if (e.key === "/") {
        e.preventDefault();
        const inputMap = {
          sessions: "sessionQuery",
          logs: "logQuery",
          memories: "memQuery",
          tasks: "cpQuery",
          turns: "turnQuery",
        };
        const targetId = inputMap[state.activeTab];
        const el = targetId && document.getElementById(targetId);
        if (el) el.focus();
      }
    });

    [
      "cfgSummaryModelSelect",
      "cfgSummaryModelCustom",
      "cfgEmbeddingModel",
      "cfgAutoExtractMemories",
      "cfgRewriteUserPrompt",
      "cfgDynamicTools",
      "cfgLlmDynamicTools",
      "cfgMaxTools",
      "cfgRecentMessages",
      "cfgContextBudget",
    ].forEach((id) => {
      const el = document.getElementById(id);
      if (!el) return;
      const evt = el.tagName === "INPUT" && (el.type === "text" || el.type === "number") ? "input" : "change";
      el.addEventListener(evt, () => setSettingsDirty(true));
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
      state.lastRenderedDetailSig = "";
      state.sessionPage = 1;
      state.cpExpandedKeys = null;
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

    document.getElementById("logQuery").addEventListener("input", (e) => {
      state.logQuery = e.target.value;
      if (state.overview) renderRequestLogs(state.overview.recentLogs || []);
    });
    document.getElementById("logModeFilter").addEventListener("change", (e) => {
      state.logMode = e.target.value;
      if (state.overview) renderRequestLogs(state.overview.recentLogs || []);
    });
    document.getElementById("logOnlyEvents").addEventListener("change", (e) => {
      state.logOnlyEvents = e.target.checked;
      if (state.overview) renderRequestLogs(state.overview.recentLogs || []);
    });

    document.getElementById("memSearchBtn").addEventListener("click", () => void loadOverview());
    document.getElementById("memClearBtn").addEventListener("click", () => {
      document.getElementById("memQuery").value = "";
      state.memTypeFilter = "";
      void loadOverview();
    });
    document.getElementById("memQuery").addEventListener("keydown", (e) => {
      if (e.key === "Enter") void loadOverview();
    });

    document.getElementById("cpQuery").addEventListener("input", (e) => {
      state.cpQuery = e.target.value;
      if (state.overview) {
        renderTasksAndCheckpoints(state.overview.tasks || [], state.overview.checkpoints || []);
      }
    });
    document.getElementById("cpToggleAllBtn").addEventListener("click", () => {
      if (!state.overview) return;
      const cps = state.overview.checkpoints || [];
      const cpQ = state.cpQuery.trim().toLowerCase();
      const filteredCps = cps.filter((cp) => {
        if (!cpQ) return true;
        const hay = (
          String(cp.namespace || "") + " " +
          String(cp.summary || "") + " " +
          (cp.activeFiles || []).join(" ") + " " +
          (cp.nextSteps || []).join(" ")
        ).toLowerCase();
        return hay.includes(cpQ);
      });
      if (filteredCps.length === 0) return;
      const keys = filteredCps.map((cp, idx) => String(cp.id || (String(cp.namespace || "default") + "::" + String(cp.createdAt || idx))));
      if (!state.cpExpandedKeys) state.cpExpandedKeys = new Set();
      const allOpen = keys.every((k) => state.cpExpandedKeys.has(k));
      if (allOpen) {
        keys.forEach((k) => state.cpExpandedKeys.delete(k));
      } else {
        keys.forEach((k) => state.cpExpandedKeys.add(k));
      }
      renderTasksAndCheckpoints(state.overview.tasks || [], cps);
    });

    document.getElementById("turnSearchBtn").addEventListener("click", () => void loadTurns());
    document.getElementById("turnClearBtn").addEventListener("click", () => {
      document.getElementById("turnQuery").value = "";
      document.getElementById("turnSessionFilter").value = "";
      state.expandedTurnKey = null;
      void loadTurns();
    });
    document.getElementById("turnQuery").addEventListener("keydown", (e) => {
      if (e.key === "Enter") void loadTurns();
    });
    document.getElementById("turnSessionFilter").addEventListener("keydown", (e) => {
      if (e.key === "Enter") void loadTurns();
    });

    setInterval(() => {
      if (!document.hidden && document.getElementById("autoRefresh").checked) {
        void loadOverview();
      }
    }, 5000);

    const initialHash = location.hash.replace(/^#/, "");
    if (VALID_TABS.includes(initialHash)) {
      switchTab(initialHash, true);
    }

    void loadOverview();
    void loadModels();
  </script>
</body>
</html>`;
}
