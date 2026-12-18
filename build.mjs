import fs from "node:fs";
import path from "node:path";
import esbuild from "esbuild";

const ROOT = path.dirname(new URL(import.meta.url).pathname);
const DIST = path.join(ROOT, "dist");

fs.mkdirSync(DIST, { recursive: true });

// Browser-only shim for unused server-side zod/v3 compat helpers and 40+ zod error locales
// (cuts ~146 KB from app.html while keeping real @modelcontextprotocol/ext-apps + zod/v4 + en locale).
const stripServerZodCompatPlugin = {
  name: "strip-server-zod-compat",
  setup(build) {
    build.onResolve({ filter: /server\/zod-compat\.js$/ }, () => ({
      path: "zod-compat-shim",
      namespace: "shim",
    }));
    build.onResolve({ filter: /server\/zod-json-schema-compat\.js$/ }, () => ({
      path: "zod-json-schema-compat-shim",
      namespace: "shim",
    }));
    build.onResolve({ filter: /locales\/index\.js$/ }, (args) => {
      if (args.resolveDir && args.resolveDir.includes("zod")) {
        return { path: "zod-locales-en-shim", namespace: "shim" };
      }
      return undefined;
    });
    build.onLoad({ filter: /^zod-locales-en-shim$/, namespace: "shim" }, () => ({
      contents: `export { default as en } from "./en.js";`,
      resolveDir: path.join(ROOT, "node_modules", "zod", "v4", "locales"),
      loader: "js",
    }));
    build.onLoad({ filter: /^zod-compat-shim$/, namespace: "shim" }, () => ({
      contents: `
        export function safeParse(schema, data) {
          if (schema && typeof schema.safeParse === "function") return schema.safeParse(data);
          return { success: true, data };
        }
        export function parse(schema, data) {
          if (schema && typeof schema.parse === "function") return schema.parse(data);
          return data;
        }
      `,
      loader: "js",
    }));
    build.onLoad({ filter: /^zod-json-schema-compat-shim$/, namespace: "shim" }, () => ({
      contents: `
        export function getMethodLiteral(schema) {
          const shape = schema?.shape ?? schema?._zod?.def?.shape;
          const m = shape?.method;
          const val = m?.value ?? m?._zod?.def?.values?.[0] ?? m?._def?.value;
          if (typeof val !== "string") {
            throw new Error("Schema method literal must be a string");
          }
          return val;
        }
        export function parseWithCompat(schema, data) {
          if (schema && typeof schema.safeParse === "function") {
            const res = schema.safeParse(data);
            if (!res.success) throw res.error;
            return res.data;
          }
          return data;
        }
      `,
      loader: "js",
    }));
  },
};

// 1. Bundle MCP stdio server -> dist/server.cjs (zero runtime node_modules needed)
await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "server.mjs")],
  bundle: true,
  platform: "node",
  target: "node20",
  format: "cjs",
  outfile: path.join(DIST, "server.cjs"),
  minify: true,
  logLevel: "info",
});

// 2. Bundle Stage-1 zero-dependency synchronous UI renderer (IIFE)
const uiBundle = await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "ui.js")],
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "iife",
  write: false,
  minify: true,
  logLevel: "info",
});

// 3. Bundle Stage-2 deferred MCP Apps bridge (@modelcontextprotocol/ext-apps)
const bridgeBundle = await esbuild.build({
  entryPoints: [path.join(ROOT, "src", "bridge.js")],
  bundle: true,
  platform: "browser",
  target: "es2022",
  format: "esm",
  write: false,
  minify: true,
  plugins: [stripServerZodCompatPlugin],
  logLevel: "info",
});

const uiJs = uiBundle.outputFiles[0].text.replace(/<\/script>/gi, "<\\/script>");
const bridgeJs = bridgeBundle.outputFiles[0].text.replace(/<\/script>/gi, "<\\/script>");
const cssCode = fs.readFileSync(path.join(ROOT, "src", "styles.css"), "utf8");
const template = fs.readFileSync(path.join(ROOT, "src", "template.html"), "utf8");

// Preserve /*__INITIAL_DATA_SCRIPT__*/ for server.cjs to inject per-open snapshot
const finalHtml = template
  .replace("/*__INLINE_CSS__*/", () => cssCode)
  .replace("/*__INLINE_UI_JS__*/", () => uiJs)
  .replace("/*__INLINE_BRIDGE_JS__*/", () => bridgeJs);

const htmlOut = path.join(DIST, "app.html");
fs.writeFileSync(htmlOut, finalHtml, "utf8");

const serverStat = fs.statSync(path.join(DIST, "server.cjs"));
const htmlStat = fs.statSync(htmlOut);
console.log(
  `Built server.cjs (${(serverStat.size / 1024).toFixed(1)} KB), fast UI (${(uiJs.length / 1024).toFixed(1)} KB), bridge (${(bridgeJs.length / 1024).toFixed(1)} KB), total app.html (${(htmlStat.size / 1024).toFixed(1)} KB)`
);
