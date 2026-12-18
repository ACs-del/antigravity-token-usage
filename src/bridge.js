import {
  App,
  applyDocumentTheme,
  applyHostStyleVariables,
} from "@modelcontextprotocol/ext-apps";

const app = new App({ name: "Codex Token Usage", version: "1.1.0" }, {});

function syncHostContext(ctx) {
  if (!ctx) return;
  if (ctx.theme) {
    applyDocumentTheme(ctx.theme);
    document.documentElement.dataset.theme = ctx.theme;
    window.__CODEX_UI__?.applyTheme?.(ctx.theme);
  }
  if (ctx.styles?.variables) {
    applyHostStyleVariables(ctx.styles.variables);
  }
}

// Register all handlers BEFORE app.connect() so no notification is missed.
app.ontoolinput = () => {};

app.ontoolresult = (result) => {
  if (result?.structuredContent?.kpis) {
    window.__CODEX_UI__?.receiveData?.(result.structuredContent, { fromToolResult: true });
  }
};

app.onhostcontextchanged = (ctx) => {
  syncHostContext(ctx);
};

async function connectBridge() {
  try {
    await app.connect();
    const ctx = app.getHostContext();
    syncHostContext(ctx);
    window.__CODEX_UI__?.attachBridge?.({
      callServerTool: (req) => app.callServerTool(req),
      openLink: (req) => app.openLink(req),
      getHostCapabilities: () => app.getHostCapabilities(),
      hostContext: ctx || {},
    });
  } catch (err) {
    console.error("[codex-usage] MCP App bridge connect failed:", err);
  }
}

connectBridge();
