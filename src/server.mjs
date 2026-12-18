import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListResourcesRequestSchema,
  ListToolsRequestSchema,
  ReadResourceRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import {
  fetchLiveQuota,
  formatZhTokens,
  getInstantDashboardData,
  getSnapshotFast,
  getUiPrefs,
  refreshDashboardAsync,
  saveShowcase,
  saveUiPrefs,
  updateProfile,
  warmupInBackground,
} from "./stats.mjs";

const APP_URI = "ui://antigravity-token-usage/app.html";
const APP_MIME = "text/html;profile=mcp-app";
const RESOURCE_META = {
  ui: {
    prefersBorder: false,
  },
  "com.google.antigravity/ui": {
    scrollable: false,
  },
};

let cachedTemplate = { mtimeMs: -1, text: "" };

function parseDataDir(argv) {
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg.startsWith("--data_dir=")) {
      const val = arg.slice("--data_dir=".length).trim();
      if (val) return val;
    } else if (arg === "--data_dir" && argv[i + 1]) {
      return argv[i + 1].trim();
    }
  }
  return path.join(os.homedir(), ".gemini", "antigravity", "plugin-data", "antigravity-token-usage");
}

function resolveAppHtmlPath() {
  if (process.env.ANTIGRAVITY_TOKEN_USAGE_APP_HTML) {
    return process.env.ANTIGRAVITY_TOKEN_USAGE_APP_HTML;
  }
  const baseDir =
    typeof __dirname === "string" ? __dirname : path.dirname(process.argv[1] || process.cwd());
  return path.join(baseDir, "app.html");
}

function readTemplateCached() {
  const htmlPath = resolveAppHtmlPath();
  const stat = fs.statSync(htmlPath);
  if (cachedTemplate.mtimeMs === stat.mtimeMs && cachedTemplate.text) {
    return cachedTemplate.text;
  }
  const text = fs.readFileSync(htmlPath, "utf8");
  cachedTemplate = { mtimeMs: stat.mtimeMs, text };
  return text;
}

function safeInlineJson(obj) {
  return JSON.stringify(obj)
    .replace(/</g, "\\u003c")
    .replace(/>/g, "\\u003e")
    .replace(/&/g, "\\u0026")
    .replace(/\u2028/g, "\\u2028")
    .replace(/\u2029/g, "\\u2029");
}

function renderHtmlWithSnapshot(dataDir) {
  let html = readTemplateCached();
  const prefs = getUiPrefs(dataDir);
  if (prefs.theme === "dark" || prefs.theme === "light") {
    html = html.replace(
      '<html lang="zh-CN">',
      () => `<html lang="zh-CN" data-theme="${prefs.theme}">`
    );
  }
  const snap = getSnapshotFast(dataDir);
  const initialScript = snap?.data
    ? `window.__INITIAL_DATA__=${safeInlineJson(snap.data)};`
    : "window.__INITIAL_DATA__=null;";
  html = html.replace("/*__INITIAL_DATA_SCRIPT__*/", () => initialScript);

  // Trigger non-blocking background refresh only if snapshot is missing or >30s old
  if (!snap || Date.now() - (snap.at || 0) > 30_000) {
    void refreshDashboardAsync({ dataDir });
  }
  return html;
}

function buildTextSummary(data) {
  const { kpis, meta, models } = data;
  const topModel = models[0];
  const lines = [
    `Antigravity Token 用量概览（${meta.year}，时区 ${meta.timeZone}）：`,
    `- 累计 Token 数：${kpis.totalTokensFormatted}（精确 ${kpis.totalTokens.toLocaleString("zh-CN")}；输入 ${formatZhTokens(kpis.totalInputTokens)} / 缓存命中 ${formatZhTokens(kpis.totalCacheReadTokens)} / 输出 ${formatZhTokens(kpis.totalOutputTokens)}）`,
    `- 单日 Token 峰值：${kpis.peakDayTokensFormatted}${kpis.peakDayDate ? `（${kpis.peakDayDate}）` : ""}`,
    `- 最长任务用时：${kpis.longestTaskFormatted}${kpis.longestTaskTitle ? `（${kpis.longestTaskTitle}）` : ""}`,
    `- 最长连续天数：${kpis.longestStreakDays} 天｜当前连续天数：${kpis.currentStreakDays} 天`,
    `- 统计范围：${kpis.totalConversations} 个会话，${kpis.totalCalls.toLocaleString("zh-CN")} 次模型调用，活跃 ${kpis.activeDaysCount} 天`,
  ];
  if (topModel) {
    lines.push(`- 主力模型：${topModel.name}（${topModel.tokensFormatted}，占比 ${topModel.sharePct}%）`);
  }
  return lines.join("\n");
}

const dataDir = parseDataDir(process.argv.slice(2));

const server = new Server(
  {
    name: "antigravity-token-usage",
    version: "1.1.0",
  },
  {
    capabilities: {
      tools: {},
      resources: {},
    },
  }
);

server.setRequestHandler(ListResourcesRequestSchema, async () => {
  return {
    resources: [
      {
        uri: APP_URI,
        name: "Token 用量主页",
        description: "Codex-style Antigravity Token Usage Profile & Activity Heatmap App",
        mimeType: APP_MIME,
        _meta: RESOURCE_META,
      },
    ],
  };
});

server.setRequestHandler(ReadResourceRequestSchema, async (request) => {
  if (request.params.uri !== APP_URI) {
    throw new Error(`Unknown resource URI: ${request.params.uri}`);
  }
  const html = renderHtmlWithSnapshot(dataDir);
  return {
    contents: [
      {
        uri: APP_URI,
        mimeType: APP_MIME,
        text: html,
        _meta: RESOURCE_META,
      },
    ],
  };
});

server.setRequestHandler(ListToolsRequestSchema, async () => {
  return {
    tools: [
      {
        name: "open_token_usage",
        title: "Token 用量",
        description:
          "打开 Codex 风格的 Antigravity Token 使用量个人主页与每日活动热力图（展示累计 Token、用量峰值、最长任务用时、连续天数、精选作品与模型消耗明细）。",
        inputSchema: {
          type: "object",
          properties: {
            year: {
              type: "number",
              description: "可选，查询年份（默认当前年份）",
            },
            metric: {
              type: "string",
              enum: ["total", "uncached", "output"],
              description:
                "可选，统计口径：total（含缓存，默认）、uncached（仅新增输入+输出）、output（仅输出）",
            },
            timeZone: {
              type: "string",
              description: "可选，IANA 时区（如 Asia/Shanghai）",
            },
          },
        },
        _meta: {
          ui: {
            resourceUri: APP_URI,
            visibility: ["model", "app"],
          },
          "com.google.antigravity/ui": {
            entrypoints: [
              { type: "global", title: "Token 用量" },
              { type: "aux_pane", title: "Token 用量", hideFloatingComposer: true },
            ],
          },
        },
      },
      {
        name: "app_get_stats",
        title: "Refresh Token Stats",
        description: "App-only tool to refresh local Antigravity token usage data and sync UI theme prefs.",
        inputSchema: {
          type: "object",
          properties: {
            year: { type: "number" },
            timeZone: { type: "string" },
            theme: { type: "string", enum: ["light", "dark"] },
            metric: { type: "string", enum: ["total", "uncached", "output"] },
            forceRefresh: { type: "boolean" },
            revalidate: { type: "boolean" },
          },
        },
        _meta: {
          ui: {
            visibility: ["app"],
          },
        },
      },
      {
        name: "app_get_quota",
        title: "Fetch Live Account Quota",
        description: "App-only tool to fetch live Antigravity quota for the currently signed-in account.",
        inputSchema: {
          type: "object",
          properties: {
            forceRefresh: { type: "boolean" },
          },
        },
        _meta: {
          ui: {
            visibility: ["app"],
          },
        },
      },
      {
        name: "app_update_profile",
        title: "Update Usage Profile",
        description: "App-only tool to persist display name, handle, avatar photo/initials, and privacy preference.",
        inputSchema: {
          type: "object",
          properties: {
            displayName: { type: "string" },
            handle: { type: "string" },
            initials: { type: "string" },
            avatarColor: { type: "string" },
            avatarDataUrl: { type: "string" },
            isPrivate: { type: "boolean" },
            resetToSystem: { type: "boolean" },
          },
        },
        _meta: {
          ui: {
            visibility: ["app"],
          },
        },
      },
      {
        name: "app_save_showcase",
        title: "Save Featured Showcase",
        description: "App-only tool to save featured websites/projects on the profile page.",
        inputSchema: {
          type: "object",
          properties: {
            showcase: {
              type: "array",
              items: {
                type: "object",
                properties: {
                  id: { type: "string" },
                  title: { type: "string" },
                  url: { type: "string" },
                  description: { type: "string" },
                  badge: { type: "string" },
                },
                required: ["title", "url"],
              },
            },
          },
          required: ["showcase"],
        },
        _meta: {
          ui: {
            visibility: ["app"],
          },
        },
      },
    ],
  };
});

server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args = {} } = request.params;

  if (name === "open_token_usage") {
    const data = await getInstantDashboardData({
      dataDir,
      year: typeof args.year === "number" ? args.year : undefined,
      timeZone: typeof args.timeZone === "string" ? args.timeZone : undefined,
      metric: typeof args.metric === "string" ? args.metric : "total",
      forceRefresh: false,
    });
    return {
      content: [{ type: "text", text: buildTextSummary(data) }],
      structuredContent: data,
    };
  }

  if (name === "app_get_stats") {
    if (args.theme || args.timeZone) {
      saveUiPrefs(dataDir, {
        theme: args.theme === "dark" || args.theme === "light" ? args.theme : undefined,
        timeZone: typeof args.timeZone === "string" ? args.timeZone : undefined,
      });
    }
    const opts = {
      dataDir,
      year: typeof args.year === "number" ? args.year : undefined,
      timeZone: typeof args.timeZone === "string" ? args.timeZone : undefined,
      metric: typeof args.metric === "string" ? args.metric : "total",
      forceRefresh: Boolean(args.forceRefresh),
    };
    const data =
      args.revalidate || args.forceRefresh
        ? await refreshDashboardAsync(opts)
        : await getInstantDashboardData(opts);
    return {
      content: [{ type: "text", text: buildTextSummary(data) }],
      structuredContent: data,
    };
  }

  if (name === "app_get_quota") {
    const quota = await fetchLiveQuota(dataDir, Boolean(args.forceRefresh));
    return {
      content: [{ type: "text", text: "Quota loaded." }],
      structuredContent: quota,
    };
  }

  if (name === "app_update_profile") {
    const profile = updateProfile(dataDir, args);
    return {
      content: [{ type: "text", text: "Profile updated." }],
      structuredContent: { profile },
    };
  }

  if (name === "app_save_showcase") {
    const profile = saveShowcase(dataDir, args.showcase);
    return {
      content: [{ type: "text", text: "Showcase updated." }],
      structuredContent: { profile },
    };
  }

  throw new Error(`Unknown tool: ${name}`);
});

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  try {
    readTemplateCached();
  } catch {
    // will load on demand
  }
  warmupInBackground(dataDir);
}

main().catch((err) => {
  console.error("[antigravity-token-usage] Fatal error:", err);
  process.exit(1);
});
