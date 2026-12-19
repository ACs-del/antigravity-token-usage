# Antigravity Token Usage (`antigravity-token-usage`)

> A local-first, Codex-style **Token Usage Profile & Activity Heatmap** plugin ([MCP App](https://modelcontextprotocol.io/)) for **Google Antigravity**.

![Antigravity Token Usage Preview](assets/preview.png)

[![License: MIT](https://img.shields.io/badge/License-MIT-blue.svg)](LICENSE)
[![Antigravity Plugin](https://img.shields.io/badge/Antigravity-MCP%20App-0B5394.svg)](https://antigravity.google)
[![Local-First](https://img.shields.io/badge/Privacy-100%25%20Local-10B981.svg)](#privacy--data-sources)

---

## Features / 功能特性

- **Multi-Language Selector (English Default)** — Defaults to **English**, with an instant custom dropdown switcher in the top bar for **English**, **简体中文**, **繁體中文**, **日本語**, **한국어**, and **Español** (no page reload; preference persists locally in `ui-prefs-v1.json`).
- **Codex-Style Profile & 5-KPI Summary** — Total Tokens, Peak Day, Longest Active Task Duration (capped at 30-min idle gaps), Longest Streak, and Current Streak with exact input / cache-read / output breakdown tooltips.
- **53-Week Circular Dot Heatmap** — Interactive **Daily** dot matrix (`1月`–`12月`), **Weekly** column bars, and **Cumulative** area curve, with metric switching (`Total w/ Cache` / `Uncached Input + Output` / `Output Only`).
- **Live Account Quota Sync** — Asynchronously reads your signed-in Antigravity quota via `agy usage --json` (cached 15 min, non-blocking) and renders a compact single-row live bar (`Gemini` & `Claude/GPT` 5h / weekly remaining `%` with reset countdown tooltips).
- **Model Breakdown & Top Conversations** — Expanded by default so you immediately see per-model share, call counts, cache hit rates, and your Top 10 highest-token conversations.
- **Official API Pricing → USD Valuation & Plan Verdict** — Calculates exact API-equivalent USD value across **all-time**, **last 30 days**, and **prompt-cache savings** using official Dec 2026 per-1M rates (Gemini 4 Carbon `$4/$0.20/$20`, Neon `$3/$0.15/$15`, Hydrogen & Helium `$1.50/$0.075/$7.50`, Claude Opus 5.5 `$4/$0.20/$20`, Claude Sonnet 5.5 `$2/$0.10/$10`). Includes a custom subscription plan selector (**Free `$0`**, **Google AI Plus `$4.99`**, **Google AI Pro `$19.99`**, **Google AI Ultra 5x `$99.99`**, **Ultra 20x `$199.99`**, or **Custom**) with ROI multiple and savings verdict.
- **Antigravity Account Sync (`agy login --status`)** — Reads your signed-in Antigravity Google OAuth account email automatically via the official CLI command `agy login --status` (no longer falls back to your local OS username or Git config). Supports uploading an image avatar or pasting (`⌘V`) directly into the Edit dialog, persisted locally as a compressed `192×192` circular avatar.
- **Featured Showcase & Search** — Recreates the Codex empty-state showcase card with modal site creation/removal (`app.openLink` external launch), plus instant search across models and recent/top conversations.
- **HD PNG Share Cards** — Generates a crisp `1400×820` Retina PNG card (avatar + 5 KPIs + 53-week dot matrix) and one-click text report copy.
- **Fast Snapshot + Zero-Blank-Screen Loading** — Pre-injects saved `data-theme` and compact tuple snapshots (`~26 KB`) directly into `resources/read`, splits the fast synchronous UI (`~42 KB`) from the deferred MCP bridge (`~159 KB` after stripping unused `zod/v3` compat & 40+ locales), and ships a high-contrast shimmer skeleton + animated top progress bar.
- **Three Entrypoints** — Left sidebar **full-page view** (`global`), right **auxiliary side pane** (`aux_pane`), and inline chat invocation via the bundled `token-usage` skill.

---

## Install / 安装方式

### Option 1: One-command install via Antigravity CLI

```bash
agy plugin install https://github.com/ACs-del/antigravity-token-usage
```

> Pre-built zero-dependency runtime artifacts (`dist/server.cjs` and `dist/app.html`) are included in the repository — no `npm install` or build step required after installing.

### Option 2: Manual clone

```bash
git clone https://github.com/ACs-del/antigravity-token-usage.git \
  ~/.gemini/config/plugins/antigravity-token-usage
chmod +x ~/.gemini/config/plugins/antigravity-token-usage/bin/codex-usage-server
```

Then refresh or restart **Antigravity App**, and open **Token 用量** from:

1. **Left Sidebar** → **Token 用量** (full-page Codex-style profile)
2. **Right Auxiliary Pane** → **`+` → Token 用量**
3. **Chat** → ask `"打开我的 Token 用量主页"`

---

## Privacy & Data Sources / 隐私与数据说明

- **100% Local**: Reads only your local Antigravity conversation logs under `~/.gemini/*/brain/**/.system_generated/logs/transcript.jsonl` and stores caches/profile preferences under Antigravity's per-plugin `${PLUGIN_DATA}` directory. No telemetry, no analytics, and no external network requests inside the UI (default strict CSP `default-src 'none'`, zero CDN assets).
- **Host Isolation Respect**: Account email is synced from the official `agy login --status` CLI command (Google OAuth). Because `agy` exposes the email only and not the Google profile photo URL, you can optionally upload or paste (`⌘V`) your avatar image locally.

---

## Architecture / 架构说明

```text
antigravity-token-usage/
├── plugin.json               # Plugin manifest (global & aux_pane MCP App)
├── mcp_config.json           # Stdio MCP server config (${PLUGIN_ROOT} / ${PLUGIN_DATA})
├── bin/codex-usage-server    # Zero-subshell Node resolver (Homebrew / PATH / Volta / fnm / nvm)
├── dist/
│   ├── server.cjs            # Bundled zero-dependency MCP stdio server (~257 KB)
│   └── app.html              # Single-file self-contained MCP App UI (~232 KB)
├── src/
│   ├── server.mjs            # MCP tools, resources, HTML snapshot & theme pre-injection
│   ├── stats.mjs             # Incremental transcript scanner, SWR cache, identity & agy quota
│   ├── ui.js                 # Stage-1 synchronous zero-dependency renderer (~42 KB)
│   ├── bridge.js             # Stage-2 deferred @modelcontextprotocol/ext-apps bridge
│   ├── styles.css            # Light/dark theme tokens, Codex dot matrix, shimmer & progress bar
│   └── template.html         # Instant shimmer skeleton shell
├── skills/token-usage/       # Bundled Antigravity skill for natural-language invocation
├── scripts/verify-mcp.mjs    # Automated stdio MCP protocol & hygiene verification
└── build.mjs                 # esbuild bundler (strips unused server zod/v3 & extra locales)
```

---

## Development / 本地开发与验证

```bash
npm install
npm run build
npm test
```

- Requires **Node.js ≥ 20** (for building and running `dist/server.cjs`).
- After rebuilding in a live Antigravity installation, refresh the MCP server via **Settings → MCP Servers** or:

```bash
curl -sf -H "Content-Type: application/json" \
  -H "x-codeium-csrf-token: ${ANTIGRAVITY_CSRF_TOKEN}" \
  -d '{"serverName": "antigravity-token-usage_dashboard"}' \
  "http://${ANTIGRAVITY_LS_ADDRESS:-localhost:5387}/exa.language_server_pb.LanguageServerService/RefreshMcpServers"
```

---

## License

[MIT](LICENSE) © 2026 [ACs-del](https://github.com/ACs-del)
