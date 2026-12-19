import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

const repoRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), "..");
const launcher = path.join(repoRoot, "bin", "codex-usage-server");
const testDataDir = path.join(os.tmpdir(), `agy-token-usage-verify-${Date.now()}`);
fs.mkdirSync(testDataDir, { recursive: true });

// 1. Static bundle hygiene checks
const appHtmlDisk = fs.readFileSync(path.join(repoRoot, "dist", "app.html"), "utf8");
assert.ok(appHtmlDisk.includes("skeleton-shell"), "app.html must include shimmer skeleton");
assert.ok(appHtmlDisk.includes("top-progress"), "app.html must include animated top progress bar");
assert.ok(appHtmlDisk.includes("loading-banner"), "app.html must include visible cold-load status pill");
assert.ok(appHtmlDisk.includes("prefers-color-scheme: dark"), "app.html must prevent dark-mode white flash");
assert.ok(appHtmlDisk.includes("detailsOpen:!0"), "app.html must expand model & conversation details by default");
assert.ok(appHtmlDisk.includes("/*__INITIAL_DATA_SCRIPT__*/"), "app.html must keep snapshot injection marker");
assert.ok(appHtmlDisk.includes('<script type="module">'), "app.html must defer MCP bridge as ESM module");

// 2. Live stdio MCP protocol verification (stripped GUI PATH)
const transport = new StdioClientTransport({
  command: "/bin/bash",
  args: [launcher, `--data_dir=${testDataDir}`],
  env: { HOME: os.homedir(), PATH: "/usr/bin:/bin" },
  stderr: "pipe",
});
let stderrBuf = "";
transport.stderr?.on("data", (c) => (stderrBuf += c.toString()));
const client = new Client({ name: "verify-client", version: "1.1.0" }, {});

try {
  await client.connect(transport);
  const caps = client.getServerCapabilities();
  assert.ok(caps?.tools && caps?.resources, "Server must advertise tools and resources");

  const toolsRes = await client.listTools();
  const openTool = toolsRes.tools.find((t) => t.name === "open_token_usage");
  assert.ok(openTool, "open_token_usage must exist");
  assert.equal(openTool._meta?.ui?.resourceUri, "ui://antigravity-token-usage/app.html");
  const entrypoints = openTool._meta?.["com.google.antigravity/ui"]?.entrypoints || [];
  assert.ok(entrypoints.some((e) => e.type === "global"));
  assert.ok(entrypoints.some((e) => e.type === "aux_pane"));

  for (const appOnly of ["app_get_stats", "app_get_quota", "app_update_profile", "app_save_showcase"]) {
    const t = toolsRes.tools.find((x) => x.name === appOnly);
    assert.ok(t, `${appOnly} must exist`);
    assert.deepEqual(t._meta?.ui?.visibility, ["app"]);
  }

  const call1 = await client.callTool({
    name: "app_get_stats",
    arguments: { revalidate: true, theme: "dark", timeZone: "UTC", lang: "en", planId: "pro" },
  });
  const sc = call1.structuredContent;
  assert.ok(sc?.kpis && typeof sc.kpis.totalTokens === "number", "Must return structuredContent.kpis");
  assert.ok(typeof sc.kpis.totalUsd === "number" && sc.kpis.totalUsd >= 0, "Must compute totalUsd");
  assert.ok(typeof sc.kpis.last30dUsd === "number" && sc.kpis.last30dUsd >= 0, "Must compute last30dUsd");
  assert.ok(typeof sc.kpis.cacheSavedUsd === "number" && sc.kpis.cacheSavedUsd >= 0, "Must compute cacheSavedUsd");
  assert.ok(typeof sc.profile?.displayName === "string" && sc.profile.displayName.length > 0);
  assert.ok(typeof sc.profile?.handle === "string" && sc.profile.handle.length > 0);

  const tWarmTool = performance.now();
  const call2 = await client.callTool({ name: "open_token_usage", arguments: {} });
  const warmToolMs = Number((performance.now() - tWarmTool).toFixed(2));
  assert.ok(warmToolMs < 20, `Warm open_token_usage took ${warmToolMs}ms`);
  assert.ok(Buffer.byteLength(JSON.stringify(call2), "utf8") < 120_000);

  const resRead = await client.readResource({ uri: "ui://antigravity-token-usage/app.html" });
  const item = resRead.contents[0];
  assert.equal(item.mimeType, "text/html;profile=mcp-app");
  assert.ok(item.text.includes('data-theme="dark"'));
  assert.ok(item.text.includes('<html lang="en"'), "Default HTML lang must be English");
  assert.ok(item.text.includes('window.__INITIAL_LANG__="en"'));
  assert.ok(item.text.includes('window.__INITIAL_PLAN__='), "Must pre-inject initial plan");
  assert.ok(!/<script[^>]+src=/i.test(item.text) && !/<link[^>]+href=/i.test(item.text));

  // Verify language & plan preference persistence
  await client.callTool({ name: "app_get_stats", arguments: { lang: "zh-CN", planId: "ultra5", revalidate: false } });
  const resZh = await client.readResource({ uri: "ui://antigravity-token-usage/app.html" });
  assert.ok(resZh.contents[0].text.includes('window.__INITIAL_LANG__="zh-CN"'), "Selected language must persist in resources/read");
  assert.ok(resZh.contents[0].text.includes('"planId":"ultra5"'), "Selected plan must persist in resources/read");
  assert.ok(resZh.contents[0].text.includes('<html lang="zh-CN"'));
  await client.callTool({ name: "app_get_stats", arguments: { lang: "en", planId: "pro", revalidate: false } });

  const tinyPng =
    "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
  const upd = await client.callTool({
    name: "app_update_profile",
    arguments: { displayName: "Demo User", handle: "demo@example.com", avatarDataUrl: tinyPng },
  });
  assert.equal(upd.structuredContent.profile.avatarDataUrl, tinyPng);

  const rst = await client.callTool({ name: "app_update_profile", arguments: { resetToSystem: true } });
  assert.equal(rst.structuredContent.profile.source, "auto");

  const scSave = await client.callTool({
    name: "app_save_showcase",
    arguments: { showcase: [{ title: "My App", url: "https://example.com", badge: "OSS" }] },
  });
  assert.equal(scSave.structuredContent.profile.showcase.length, 1);

  console.log(
    JSON.stringify(
      {
        status: "PASSED",
        warmToolMs,
        totalConversations: sc.kpis.totalConversations,
        totalUsd: sc.kpis.totalUsd,
        last30dUsd: sc.kpis.last30dUsd,
        cacheSavedUsd: sc.kpis.cacheSavedUsd,
        detectedAccount: sc.profile.handle,
        authMethod: sc.profile.authMethod,
        payloadBytes: Buffer.byteLength(JSON.stringify(call2), "utf8"),
        htmlBytes: Buffer.byteLength(item.text, "utf8"),
      },
      null,
      2
    )
  );
} finally {
  await client.close();
  fs.rmSync(testDataDir, { recursive: true, force: true });
  if (stderrBuf.trim()) console.error("Server stderr:", stderrBuf);
}

// 3. Cold spawn smoke check
const reqs = [
  JSON.stringify({
    jsonrpc: "2.0",
    id: 1,
    method: "initialize",
    params: { protocolVersion: "2024-11-05", capabilities: {}, clientInfo: { name: "smoke", version: "1.0" } },
  }),
  JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" }),
  JSON.stringify({ jsonrpc: "2.0", id: 2, method: "resources/list", params: {} }),
].join("\n") + "\n";

const smoke = spawnSync("/bin/bash", [launcher, `--data_dir=${testDataDir}`], {
  input: reqs,
  encoding: "utf8",
  timeout: 10000,
  env: { HOME: os.homedir(), PATH: "/usr/bin:/bin" },
});
fs.rmSync(testDataDir, { recursive: true, force: true });
assert.equal(smoke.status, 0, `Cold smoke check failed: ${smoke.stderr}`);
