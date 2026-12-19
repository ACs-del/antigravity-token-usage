import { execFile } from "node:child_process";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { calcCacheSavingsUsd, calcCostUsd, getModelRate } from "./pricing.js";

const SKIP_DIRS = new Set([
  "scratch",
  "node_modules",
  ".user_uploaded",
  ".git",
  "steps",
  "messages",
  "swarm",
  "browser_sandbox",
]);

const IDENTITY_TTL_MS = 10 * 60 * 1000;
const QUOTA_TTL_MS = 15 * 60 * 1000;
const SNAPSHOT_STALE_MS = 30_000;

let memoryIdentity = null; // { at, defaultProfile, candidates }
let identityInFlight = null;

let memoryQuota = null; // { at, data }
let quotaInFlight = null;
let quotaDelayTimer = null;

let memoryUiPrefs = null; // { theme, timeZone }
let memoryTranscriptCache = null; // { version: 1, files: {...} }
let memorySnapshot = null; // { at, data }
let dashboardRefreshInFlight = null;

function ensureDirSync(dir) {
  fs.mkdirSync(dir, { recursive: true });
}

function writeJsonAtomicSync(filePath, data) {
  ensureDirSync(path.dirname(filePath));
  const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpPath, JSON.stringify(data), "utf8");
  fs.renameSync(tmpPath, filePath);
}

async function writeJsonAtomicAsync(filePath, data) {
  try {
    await fsp.mkdir(path.dirname(filePath), { recursive: true });
    const tmpPath = `${filePath}.tmp.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}`;
    await fsp.writeFile(tmpPath, JSON.stringify(data), "utf8");
    await fsp.rename(tmpPath, filePath);
  } catch {
    // non-fatal background cache persistence
  }
}

function readJsonSyncSafe(filePath) {
  try {
    if (fs.existsSync(filePath)) {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    }
  } catch {
    // ignore corrupt/missing cache
  }
  return null;
}

function runExecFileAsync(cmd, args, opts = {}) {
  return new Promise((resolve) => {
    execFile(
      cmd,
      args,
      { encoding: "utf8", timeout: 1500, ...opts },
      (err, stdout) => {
        if (err || !stdout) resolve("");
        else resolve(String(stdout).trim());
      }
    );
  });
}

function deriveInitials(name, fallbackUser = "U") {
  const raw = String(name || "").trim();
  const cjk = raw.match(/[\u3400-\u9fff]/g);
  if (cjk && cjk.length > 0) {
    return cjk.length <= 2 ? cjk.join("") : cjk.slice(-2).join("");
  }
  const clean = raw || String(fallbackUser || "U").trim();
  const parts = clean.split(/[\s._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  return clean.slice(0, 2).toUpperCase() || "U";
}

function buildFallbackIdentity() {
  const c = {
    label: "Antigravity Account",
    sourceType: "antigravity",
    displayName: "Antigravity User",
    handle: "@antigravity",
    initials: "AG",
    avatarColor: "#1D88E5",
    avatarDataUrl: "",
  };
  return {
    at: 0,
    defaultProfile: {
      displayName: c.displayName,
      handle: c.handle,
      initials: c.initials,
      avatarColor: c.avatarColor,
      avatarDataUrl: "",
      isPrivate: true,
      source: "auto",
      authMethod: "",
      showcase: [],
    },
    candidates: [],
  };
}

function deriveInitialsFromEmail(email) {
  const local = String(email || "").split("@")[0] || "";
  const parts = local.split(/[._-]+/).filter(Boolean);
  if (parts.length >= 2) {
    return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
  }
  const letters = local.replace(/[^a-zA-Z0-9]/g, "");
  return (letters.slice(0, 2) || "AG").toUpperCase();
}

export async function refreshSystemIdentityAsync(dataDir, force = false) {
  const now = Date.now();
  if (!force && memoryIdentity && memoryIdentity.at > 0 && now - memoryIdentity.at < IDENTITY_TTL_MS) {
    return memoryIdentity;
  }
  if (identityInFlight) return identityInFlight;

  identityInFlight = (async () => {
    const agyBin = findAgyBinary();
    // Official documented CLI command: `agy login --status`
    // Prints: "Signed in as <email> (Google OAuth)."
    const rawStatus = await runExecFileAsync(agyBin, ["login", "--status"], { timeout: 5000 });
    const match = rawStatus.match(/Signed in as\s+([^\s()]+)(?:\s*\(([^)]+)\))?/i);

    const candidates = [];
    let authMethod = "";
    let defaultProfile;

    if (match && match[1]) {
      const email = match[1].trim();
      authMethod = (match[2] || "Google OAuth").trim();
      const displayName = email.includes("@") ? email.split("@")[0] : email;
      const initials = deriveInitialsFromEmail(email);
      const agyCandidate = {
        label: "Antigravity Account",
        sourceType: "antigravity",
        displayName,
        handle: email,
        initials,
        avatarColor: "#EAB81A",
        avatarDataUrl: "",
        authMethod,
      };
      candidates.push(agyCandidate);
      defaultProfile = {
        displayName,
        handle: email,
        initials,
        avatarColor: "#EAB81A",
        avatarDataUrl: "",
        isPrivate: true,
        source: "auto",
        authMethod,
        showcase: [],
      };
    } else {
      const fallback = buildFallbackIdentity();
      defaultProfile = fallback.defaultProfile;
    }

    const resolved = {
      at: Date.now(),
      defaultProfile,
      candidates,
    };
    memoryIdentity = resolved;
    if (dataDir) {
      await writeJsonAtomicAsync(path.join(dataDir, "identity-cache-v2.json"), resolved);
      if (memorySnapshot?.data) {
        memorySnapshot.data.profile = loadProfile(dataDir);
      }
    }
    return resolved;
  })().finally(() => {
    identityInFlight = null;
  });

  return identityInFlight;
}

export function getSystemIdentityFast(dataDir) {
  if (memoryIdentity) {
    if (Date.now() - memoryIdentity.at > IDENTITY_TTL_MS) {
      void refreshSystemIdentityAsync(dataDir);
    }
    return memoryIdentity;
  }
  if (dataDir) {
    const disk = readJsonSyncSafe(path.join(dataDir, "identity-cache-v2.json"));
    if (disk && disk.defaultProfile && Array.isArray(disk.candidates)) {
      memoryIdentity = disk;
      if (!disk.at || Date.now() - disk.at > IDENTITY_TTL_MS) {
        void refreshSystemIdentityAsync(dataDir);
      }
      return memoryIdentity;
    }
  }
  const fallback = buildFallbackIdentity();
  memoryIdentity = fallback;
  void refreshSystemIdentityAsync(dataDir, true);
  return fallback;
}

export function getUiPrefs(dataDir) {
  if (memoryUiPrefs) return memoryUiPrefs;
  if (dataDir) {
    const disk = readJsonSyncSafe(path.join(dataDir, "ui-prefs-v1.json"));
    if (disk && typeof disk === "object") {
      memoryUiPrefs = {
        theme: disk.theme === "dark" || disk.theme === "light" ? disk.theme : "",
        timeZone: typeof disk.timeZone === "string" ? disk.timeZone : "",
        lang: typeof disk.lang === "string" ? disk.lang : "",
        planId: typeof disk.planId === "string" ? disk.planId : "",
        customPlanUsd:
          typeof disk.customPlanUsd === "number" && Number.isFinite(disk.customPlanUsd)
            ? disk.customPlanUsd
            : null,
      };
      return memoryUiPrefs;
    }
  }
  memoryUiPrefs = { theme: "", timeZone: "", lang: "", planId: "", customPlanUsd: null };
  return memoryUiPrefs;
}

export function saveUiPrefs(dataDir, patch = {}) {
  const cur = getUiPrefs(dataDir);
  let changed = false;
  const next = { ...cur };
  if ((patch.theme === "dark" || patch.theme === "light") && patch.theme !== cur.theme) {
    next.theme = patch.theme;
    changed = true;
  }
  if (typeof patch.timeZone === "string" && patch.timeZone && patch.timeZone !== cur.timeZone) {
    next.timeZone = patch.timeZone;
    changed = true;
  }
  if (typeof patch.lang === "string" && patch.lang && patch.lang !== cur.lang) {
    next.lang = patch.lang;
    changed = true;
  }
  if (typeof patch.planId === "string" && patch.planId && patch.planId !== cur.planId) {
    next.planId = patch.planId;
    changed = true;
  }
  if (patch.customPlanUsd !== undefined) {
    const num = Number(patch.customPlanUsd);
    if (Number.isFinite(num) && num >= 0 && num <= 100000 && num !== cur.customPlanUsd) {
      next.customPlanUsd = num;
      changed = true;
    }
  }
  if (changed) {
    memoryUiPrefs = next;
    if (dataDir) {
      void writeJsonAtomicAsync(path.join(dataDir, "ui-prefs-v1.json"), next);
    }
  }
  return next;
}

export function loadProfile(dataDir) {
  const { defaultProfile, candidates } = getSystemIdentityFast(dataDir);
  const profilePath = path.join(dataDir, "profile.json");
  const parsed = readJsonSyncSafe(profilePath);
  if (parsed && typeof parsed === "object") {
    const isUserCustomized = parsed.source === "user";
    const base = isUserCustomized
      ? { ...defaultProfile, ...parsed }
      : {
          ...defaultProfile,
          isPrivate:
            typeof parsed.isPrivate === "boolean"
              ? parsed.isPrivate
              : defaultProfile.isPrivate,
          showcase: Array.isArray(parsed.showcase) ? parsed.showcase : [],
        };
    return {
      ...base,
      avatarDataUrl: typeof base.avatarDataUrl === "string" ? base.avatarDataUrl : "",
      showcase: Array.isArray(base.showcase) ? base.showcase : [],
      source: isUserCustomized ? "user" : "auto",
      candidates,
    };
  }
  return { ...defaultProfile, showcase: [], candidates };
}

function patchMemorySnapshotProfile(dataDir, profile) {
  if (memorySnapshot?.data) {
    memorySnapshot.data.profile = profile;
    if (dataDir) {
      void writeJsonAtomicAsync(path.join(dataDir, "dashboard-snapshot-v4.json"), memorySnapshot);
    }
  }
}

export function updateProfile(dataDir, patch = {}) {
  const { defaultProfile, candidates } = getSystemIdentityFast(dataDir);
  const current = loadProfile(dataDir);

  if (patch.resetToSystem === true) {
    const reset = {
      ...defaultProfile,
      isPrivate: current.isPrivate,
      showcase: current.showcase || [],
      source: "auto",
    };
    writeJsonAtomicSync(path.join(dataDir, "profile.json"), reset);
    const out = { ...reset, candidates };
    patchMemorySnapshotProfile(dataDir, out);
    return out;
  }

  const next = {
    displayName: current.displayName,
    handle: current.handle,
    initials: current.initials,
    avatarColor: current.avatarColor,
    avatarDataUrl: current.avatarDataUrl || "",
    isPrivate: current.isPrivate,
    source: current.source || "auto",
    showcase: current.showcase || [],
  };

  let touchedIdentity = false;
  if (typeof patch.displayName === "string") {
    const v = patch.displayName.trim().slice(0, 40);
    if (v) {
      next.displayName = v;
      touchedIdentity = true;
    }
  }
  if (typeof patch.handle === "string") {
    let v = patch.handle.trim().slice(0, 60);
    if (v && !v.includes("@")) v = `@${v}`;
    if (v) {
      next.handle = v;
      touchedIdentity = true;
    }
  }
  if (typeof patch.initials === "string") {
    const v = patch.initials.trim().slice(0, 3);
    if (v) {
      next.initials = /[\u3400-\u9fff]/.test(v) ? v : v.toUpperCase();
      touchedIdentity = true;
    }
  }
  if (typeof patch.avatarColor === "string" && /^#[0-9a-fA-F]{6}$/.test(patch.avatarColor.trim())) {
    next.avatarColor = patch.avatarColor.trim();
    touchedIdentity = true;
  }
  if (typeof patch.avatarDataUrl === "string") {
    const v = patch.avatarDataUrl.trim();
    if (v === "") {
      next.avatarDataUrl = "";
      touchedIdentity = true;
    } else if (v.startsWith("data:image/") && v.length <= 180_000) {
      next.avatarDataUrl = v;
      touchedIdentity = true;
    }
  }
  if (typeof patch.isPrivate === "boolean") {
    next.isPrivate = patch.isPrivate;
  }
  if (touchedIdentity) {
    next.source = "user";
  }

  writeJsonAtomicSync(path.join(dataDir, "profile.json"), next);
  const out = { ...next, candidates };
  patchMemorySnapshotProfile(dataDir, out);
  return out;
}

export function saveShowcase(dataDir, showcase = []) {
  const { candidates } = getSystemIdentityFast(dataDir);
  const current = loadProfile(dataDir);
  const sanitized = [];
  if (Array.isArray(showcase)) {
    for (const item of showcase.slice(0, 24)) {
      if (!item || typeof item !== "object") continue;
      const title = String(item.title || "").trim().slice(0, 60);
      const url = String(item.url || "").trim().slice(0, 300);
      if (!title || !url) continue;
      const safeUrl = /^https?:\/\//i.test(url) ? url : `https://${url}`;
      sanitized.push({
        id: String(item.id || `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`),
        title,
        url: safeUrl,
        description: String(item.description || "").trim().slice(0, 120),
        badge: String(item.badge || "").trim().slice(0, 24),
      });
    }
  }
  const { candidates: _omit, ...persistable } = current;
  const next = { ...persistable, showcase: sanitized };
  writeJsonAtomicSync(path.join(dataDir, "profile.json"), next);
  const out = { ...next, candidates };
  patchMemorySnapshotProfile(dataDir, out);
  return out;
}

function findAgyBinary() {
  const candidates = [
    path.join(os.homedir(), ".gemini", "bin", "agy"),
    "/opt/homebrew/bin/agy",
    "/usr/local/bin/agy",
  ];
  for (const p of candidates) {
    try {
      fs.accessSync(p, fs.constants.X_OK);
      return p;
    } catch {
      // continue
    }
  }
  return "agy";
}

function scheduleBackgroundQuotaRefresh(dataDir, delayMs = 3000) {
  if (quotaInFlight || quotaDelayTimer) return;
  quotaDelayTimer = setTimeout(() => {
    quotaDelayTimer = null;
    void refreshLiveQuotaAsync(dataDir);
  }, delayMs);
  quotaDelayTimer.unref?.();
}

export function getCachedQuota(dataDir) {
  if (memoryQuota?.data) {
    if (Date.now() - memoryQuota.at > QUOTA_TTL_MS) {
      scheduleBackgroundQuotaRefresh(dataDir, 3000);
    }
    return memoryQuota.data;
  }
  if (dataDir) {
    const disk = readJsonSyncSafe(path.join(dataDir, "quota-cache-v1.json"));
    if (disk && disk.data) {
      memoryQuota = disk;
      if (!disk.at || Date.now() - disk.at > QUOTA_TTL_MS) {
        scheduleBackgroundQuotaRefresh(dataDir, 3000);
      }
      return disk.data;
    }
  }
  scheduleBackgroundQuotaRefresh(dataDir, 3000);
  return { available: false, groups: [] };
}

export async function refreshLiveQuotaAsync(dataDir) {
  if (quotaInFlight) return quotaInFlight;

  const agyBin = findAgyBinary();
  quotaInFlight = new Promise((resolve) => {
    execFile(
      agyBin,
      ["usage", "--json"],
      { encoding: "utf8", timeout: 12000, maxBuffer: 1024 * 1024 },
      (err, stdout) => {
        if (err || !stdout) {
          resolve(memoryQuota?.data || { available: false, groups: [], fetchedAt: new Date().toISOString() });
          return;
        }
        try {
          const parsed = JSON.parse(stdout);
          const rawGroups = parsed?.command?.data?.groups;
          if (!Array.isArray(rawGroups) || rawGroups.length === 0) {
            resolve(memoryQuota?.data || { available: false, groups: [], fetchedAt: new Date().toISOString() });
            return;
          }
          const groups = rawGroups.map((g) => ({
            name: String(g.name || ""),
            buckets: (Array.isArray(g.buckets) ? g.buckets : []).map((b) => {
              const frac = Number(b.remaining_fraction);
              const remainingPct = Number.isFinite(frac)
                ? Math.max(0, Math.min(100, Math.round(frac * 100)))
                : 0;
              const rt = typeof b.reset_time === "string" ? b.reset_time : "";
              const validReset = rt && !rt.startsWith("1970-") ? rt : "";
              return {
                id: String(b.id || ""),
                name: String(b.name || ""),
                window: String(b.window || ""),
                remainingPct,
                resetTime: validReset,
                description: String(b.description || ""),
              };
            }),
          }));
          const result = {
            available: groups.length > 0,
            fetchedAt: new Date().toISOString(),
            groups,
          };
          memoryQuota = { at: Date.now(), data: result };
          if (dataDir) {
            void writeJsonAtomicAsync(path.join(dataDir, "quota-cache-v1.json"), memoryQuota);
            if (memorySnapshot?.data) {
              memorySnapshot.data.quota = result;
              void writeJsonAtomicAsync(path.join(dataDir, "dashboard-snapshot-v4.json"), memorySnapshot);
            }
          }
          resolve(result);
        } catch {
          resolve(memoryQuota?.data || { available: false, groups: [], fetchedAt: new Date().toISOString() });
        }
      }
    );
  }).finally(() => {
    quotaInFlight = null;
  });

  return quotaInFlight;
}

export async function fetchLiveQuota(dataDir, forceRefresh = false) {
  if (!forceRefresh) {
    const cached = getCachedQuota(dataDir);
    if (cached.available && memoryQuota && Date.now() - memoryQuota.at < QUOTA_TTL_MS) {
      return cached;
    }
  }
  return refreshLiveQuotaAsync(dataDir);
}

export function formatZhTokens(n) {
  const num = Number(n) || 0;
  if (num >= 1e8) return `${(num / 1e8).toFixed(1).replace(/\.0$/, "")}亿`;
  if (num >= 1e4) return `${(num / 1e4).toFixed(1).replace(/\.0$/, "")}万`;
  return num.toLocaleString("zh-CN");
}

export function formatDurationZh(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours} 小时 ${mins} 分`;
  if (mins > 0) return `${mins} 分 ${secs} 秒`;
  return `${secs} 秒`;
}

export function formatModelName(rawModel) {
  if (!rawModel || rawModel === "unknown") return "内部调度 / 未标注模型";
  const known = {
    "gemini-4-neon-xhigh": "Gemini 4 Neon (Extra High)",
    "gemini-4-neon-high": "Gemini 4 Neon (High)",
    "gemini-4-neon-medium": "Gemini 4 Neon (Medium)",
    "gemini-4-neon-low": "Gemini 4 Neon (Low)",
    "gemini-4-carbon-xhigh": "Gemini 4 Carbon (Extra High)",
    "gemini-4-carbon-high": "Gemini 4 Carbon (High)",
    "gemini-4-carbon-medium": "Gemini 4 Carbon (Medium)",
    "gemini-4-carbon-low": "Gemini 4 Carbon (Low)",
    "gemini-4-hydrogen-tiered-high": "Gemini 4 Hydrogen (Tiered High)",
    "gemini-4-hydrogen-high": "Gemini 4 Hydrogen (High)",
    "gemini-4-hydrogen-medium": "Gemini 4 Hydrogen (Medium)",
    "gemini-4-hydrogen-low": "Gemini 4 Hydrogen (Low)",
  };
  if (known[rawModel]) return known[rawModel];
  return rawModel
    .split(/[-_]+/)
    .map((part) => {
      if (part === "xhigh") return "(Extra High)";
      if (part === "gpt") return "GPT";
      if (/^\d/.test(part)) return part;
      return part.charAt(0).toUpperCase() + part.slice(1);
    })
    .join(" ");
}

async function discoverBrainRootsAsync() {
  const geminiRoot = path.join(os.homedir(), ".gemini");
  const roots = [];
  const primary = path.join(geminiRoot, "antigravity", "brain");
  if (fs.existsSync(primary)) {
    roots.push({ dir: primary, isBackup: false });
  }
  try {
    const entries = await fsp.readdir(geminiRoot, { withFileTypes: true });
    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name === "antigravity") continue;
      const brainDir = path.join(geminiRoot, entry.name, "brain");
      if (fs.existsSync(brainDir)) {
        roots.push({ dir: brainDir, isBackup: entry.name.includes("backup") });
      }
    }
  } catch {
    // ignore
  }
  roots.sort((a, b) => Number(a.isBackup) - Number(b.isBackup));
  return roots;
}

async function discoverTranscriptFilesAsync() {
  const roots = await discoverBrainRootsAsync();
  const seenRel = new Set();
  const results = [];

  async function walk(brainRoot, currentDir, depth) {
    if (depth > 5) return;
    if (currentDir !== brainRoot) {
      const directTranscript = path.join(currentDir, ".system_generated", "logs", "transcript.jsonl");
      try {
        const st = await fsp.stat(directTranscript);
        if (st.isFile()) {
          const rel = path.relative(brainRoot, directTranscript);
          if (!seenRel.has(rel)) {
            seenRel.add(rel);
            const convId = path.relative(brainRoot, currentDir).replace(/[\\/]+/g, "/");
            results.push({ filePath: directTranscript, relKey: rel, convId, stat: st });
          }
          return;
        }
      } catch {
        // not a leaf conversation dir
      }
    }

    let entries;
    try {
      entries = await fsp.readdir(currentDir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      if (SKIP_DIRS.has(entry.name) || entry.name.startsWith(".")) continue;
      await walk(brainRoot, path.join(currentDir, entry.name), depth + 1);
    }
  }

  for (const root of roots) {
    await walk(root.dir, root.dir, 0);
  }
  return results;
}

function extractTitle(rawContent, convId) {
  if (typeof rawContent !== "string" || !rawContent) return `会话 ${convId.slice(0, 8)}`;
  let text = rawContent;
  const reqMatch = text.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/i);
  if (reqMatch && reqMatch[1]) {
    text = reqMatch[1];
  } else {
    const metaIdx = text.indexOf("<ADDITIONAL_METADATA>");
    if (metaIdx !== -1) text = text.slice(0, metaIdx);
  }
  const lines = text
    .split(/\r?\n/)
    .map((l) => l.replace(/^[#>*\-\s`]+/, "").trim())
    .filter((l) => l.length > 0 && !l.startsWith("<"));
  const first = lines[0] || "";
  if (!first) return `会话 ${convId.slice(0, 8)}`;
  return first.length > 60 ? `${first.slice(0, 59)}…` : first;
}

function parseTranscriptText(content, convId, stat) {
  const lines = content.split("\n");
  let title = "";
  const timestamps = [];
  const models = {};
  const hourlyUtc = {};

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line || line.length < 10) continue;
    const hasTokens = line.includes("_tokens");
    const hasCreated = line.includes("created_at");
    const maybeUser = !title && line.includes("USER_INPUT");
    if (!hasTokens && !hasCreated && !maybeUser) continue;

    let d;
    try {
      d = JSON.parse(line);
    } catch {
      continue;
    }

    if (!title && d.type === "USER_INPUT" && d.content) {
      title = extractTitle(d.content, convId);
    }

    const tsStr = typeof d.created_at === "string" ? d.created_at : "";
    if (tsStr) {
      const ms = Date.parse(tsStr);
      if (!Number.isNaN(ms)) timestamps.push(Math.floor(ms / 1000));
    }

    if (
      d.input_tokens !== undefined ||
      d.output_tokens !== undefined ||
      d.cache_read_tokens !== undefined
    ) {
      const inp = Number(d.input_tokens) || 0;
      const cache = Number(d.cache_read_tokens) || 0;
      const out = Number(d.output_tokens) || 0;
      const model = typeof d.model === "string" && d.model ? d.model : "unknown";

      if (!models[model]) models[model] = [0, 0, 0, 0];
      models[model][0] += inp;
      models[model][1] += cache;
      models[model][2] += out;
      models[model][3] += 1;

      if (tsStr.length >= 13) {
        const hourKey = tsStr.slice(0, 13);
        if (!hourlyUtc[hourKey]) hourlyUtc[hourKey] = [0, 0, 0, 0];
        hourlyUtc[hourKey][0] += inp;
        hourlyUtc[hourKey][1] += cache;
        hourlyUtc[hourKey][2] += out;
        hourlyUtc[hourKey][3] += 1;
      }
    }
  }

  let activeDurationSec = 0;
  let firstEpoch = 0;
  let lastEpoch = 0;
  if (timestamps.length > 0) {
    timestamps.sort((a, b) => a - b);
    firstEpoch = timestamps[0];
    lastEpoch = timestamps[timestamps.length - 1];
    for (let i = 1; i < timestamps.length; i++) {
      const diff = timestamps[i] - timestamps[i - 1];
      if (diff > 0 && diff <= 1800) activeDurationSec += diff;
    }
  }

  return {
    mtimeMs: stat.mtimeMs,
    size: stat.size,
    convId,
    title: title || `会话 ${convId.slice(0, 8)}`,
    firstEpoch,
    lastEpoch,
    activeDurationSec,
    models,
    hourlyUtc,
  };
}

function loadTranscriptCacheFast(dataDir) {
  if (memoryTranscriptCache) return memoryTranscriptCache;
  if (dataDir) {
    const raw = readJsonSyncSafe(path.join(dataDir, "transcript-cache-v1.json"));
    if (raw && raw.version === 1 && raw.files && typeof raw.files === "object") {
      memoryTranscriptCache = raw;
      return memoryTranscriptCache;
    }
  }
  memoryTranscriptCache = { version: 1, files: {} };
  return memoryTranscriptCache;
}

async function syncTranscriptCacheAsync(dataDir, forceRefresh = false) {
  const base = forceRefresh ? { version: 1, files: {} } : loadTranscriptCacheFast(dataDir);
  const discovered = await discoverTranscriptFilesAsync();
  const nextFiles = {};
  let dirty = forceRefresh;
  let parsedCount = 0;

  for (let i = 0; i < discovered.length; i++) {
    const item = discovered[i];
    const existing = base.files[item.filePath];
    if (existing && existing.mtimeMs === item.stat.mtimeMs && existing.size === item.stat.size) {
      nextFiles[item.filePath] = existing;
    } else {
      try {
        const text = await fsp.readFile(item.filePath, "utf8");
        nextFiles[item.filePath] = parseTranscriptText(text, item.convId, item.stat);
        dirty = true;
        parsedCount++;
      } catch {
        // skip unreadable file
      }
    }
    // Yield to the event loop periodically so stdio RPCs stay instant
    if (i > 0 && i % 25 === 0) {
      await new Promise((r) => setImmediate(r));
    }
  }

  if (Object.keys(nextFiles).length !== Object.keys(base.files).length) {
    dirty = true;
  }

  memoryTranscriptCache = { version: 1, files: nextFiles };
  if (dirty && dataDir) {
    void writeJsonAtomicAsync(path.join(dataDir, "transcript-cache-v1.json"), memoryTranscriptCache);
  }
  return { entries: Object.values(nextFiles), parsedCount };
}

function resolveTimeZone(requested) {
  const candidates = [
    requested,
    Intl.DateTimeFormat().resolvedOptions().timeZone,
    "Asia/Shanghai",
    "UTC",
  ];
  for (const tz of candidates) {
    if (!tz || typeof tz !== "string") continue;
    try {
      new Intl.DateTimeFormat("en-CA", { timeZone: tz }).format(new Date());
      return tz;
    } catch {
      // try next
    }
  }
  return "UTC";
}

function pickMetricValue(inp, cache, out, metric) {
  if (metric === "uncached") return inp + out;
  if (metric === "output") return out;
  return inp + cache + out;
}

function addDaysYmd(ymd, deltaDays) {
  const [y, m, d] = ymd.split("-").map(Number);
  const dt = new Date(Date.UTC(y, m - 1, d + deltaDays));
  const yy = dt.getUTCFullYear();
  const mm = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const dd = String(dt.getUTCDate()).padStart(2, "0");
  return `${yy}-${mm}-${dd}`;
}

function diffDaysYmd(a, b) {
  const [ay, am, ad] = a.split("-").map(Number);
  const [by, bm, bd] = b.split("-").map(Number);
  return Math.round((Date.UTC(by, bm - 1, bd) - Date.UTC(ay, am - 1, ad)) / 86400000);
}

function computeLevels(values) {
  const nonZero = values.filter((v) => v > 0).sort((a, b) => a - b);
  if (nonZero.length === 0) return () => 0;
  const maxVal = nonZero[nonZero.length - 1];
  if (nonZero.length < 4) {
    return (v) => {
      if (v <= 0) return 0;
      const ratio = v / maxVal;
      if (ratio >= 0.75) return 4;
      if (ratio >= 0.45) return 3;
      if (ratio >= 0.2) return 2;
      return 1;
    };
  }
  const q1 = nonZero[Math.floor(nonZero.length * 0.25)];
  const q2 = nonZero[Math.floor(nonZero.length * 0.5)];
  const q3 = nonZero[Math.floor(nonZero.length * 0.78)];
  return (v) => {
    if (v <= 0) return 0;
    if (v > q3) return 4;
    if (v > q2) return 3;
    if (v > q1) return 2;
    return 1;
  };
}

function aggregateFromEntries({ entries, parsedCount, dataDir, year, timeZone, metric = "total", t0 }) {
  const safeMetric = ["total", "uncached", "output"].includes(metric) ? metric : "total";
  const savedPrefs = getUiPrefs(dataDir);
  const tz = resolveTimeZone(timeZone || savedPrefs.timeZone);
  const dateFmt = new Intl.DateTimeFormat("en-CA", {
    timeZone: tz,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const todayLocal = dateFmt.format(new Date());
  const currentLocalYear = Number(todayLocal.slice(0, 4));
  const yesterdayLocal = addDaysYmd(todayLocal, -1);

  const profile = loadProfile(dataDir);
  const quota = getCachedQuota(dataDir);

  const utcHourToLocalDate = new Map();
  const toLocalDateFromUtcHour = (hourKey) => {
    let local = utcHourToLocalDate.get(hourKey);
    if (!local) {
      const ms = Date.parse(`${hourKey}:00:00Z`);
      local = Number.isNaN(ms) ? hourKey.slice(0, 10) : dateFmt.format(new Date(ms));
      utcHourToLocalDate.set(hourKey, local);
    }
    return local;
  };

  let totalInputTokens = 0;
  let totalCacheReadTokens = 0;
  let totalOutputTokens = 0;
  let totalCalls = 0;
  let totalConversations = 0;

  let longestTaskSec = 0;
  let longestTaskTitle = "";
  let longestTaskDate = "";

  const dailyAll = new Map();
  const modelAgg = new Map();
  const yearSet = new Set([currentLocalYear]);
  const convSummaries = [];
  const last30Cutoff = addDaysYmd(todayLocal, -29);
  const thisMonthPrefix = todayLocal.slice(0, 7);

  let totalUsd = 0;
  let last30dUsd = 0;
  let thisMonthUsd = 0;
  let cacheSavedUsd = 0;
  let unlabeledUsd = 0;

  for (const entry of entries) {
    let convInp = 0;
    let convCache = 0;
    let convOut = 0;
    let convCalls = 0;
    let primaryModel = "unknown";
    let primaryModelTok = -1;

    for (const [m, arr] of Object.entries(entry.models || {})) {
      const [inp, cache, out, calls] = arr;
      convInp += inp;
      convCache += cache;
      convOut += out;
      convCalls += calls;
      const mVal = pickMetricValue(inp, cache, out, safeMetric);
      if (mVal > primaryModelTok) {
        primaryModelTok = mVal;
        primaryModel = m;
      }

      const mCost = calcCostUsd(inp, cache, out, m);
      const mSaved = calcCacheSavingsUsd(cache, m);
      totalUsd += mCost;
      cacheSavedUsd += mSaved;
      if (!m || m === "unknown") unlabeledUsd += mCost;

      let ma = modelAgg.get(m);
      if (!ma) {
        ma = { inp: 0, cache: 0, out: 0, calls: 0, usd: 0 };
        modelAgg.set(m, ma);
      }
      ma.inp += inp;
      ma.cache += cache;
      ma.out += out;
      ma.calls += calls;
      ma.usd += mCost;
    }

    if (convCalls > 0) {
      totalConversations++;
      totalInputTokens += convInp;
      totalCacheReadTokens += convCache;
      totalOutputTokens += convOut;
      totalCalls += convCalls;
    }

    const convDate =
      entry.lastEpoch > 0 ? dateFmt.format(new Date(entry.lastEpoch * 1000)) : todayLocal;

    if (entry.activeDurationSec > longestTaskSec) {
      longestTaskSec = entry.activeDurationSec;
      longestTaskTitle = entry.title;
      longestTaskDate = convDate;
    }

    // Approximate per-hour USD using the conversation's primary model rate (for accurate 30d/month totals)
    const convPrimaryCostRatio =
      convInp + convCache + convOut > 0
        ? Object.entries(entry.models || {}).reduce(
            (sum, [m, [inp, cache, out]]) => sum + calcCostUsd(inp, cache, out, m),
            0
          )
        : 0;
    const convPrimaryAllTok = convInp + convCache + convOut;

    for (const [hourKey, arr] of Object.entries(entry.hourlyUtc || {})) {
      const localDate = toLocalDateFromUtcHour(hourKey);
      const yNum = Number(localDate.slice(0, 4));
      if (yNum >= 2020 && yNum <= 2100) yearSet.add(yNum);
      let dAgg = dailyAll.get(localDate);
      if (!dAgg) {
        dAgg = { inp: 0, cache: 0, out: 0, calls: 0 };
        dailyAll.set(localDate, dAgg);
      }
      dAgg.inp += arr[0];
      dAgg.cache += arr[1];
      dAgg.out += arr[2];
      dAgg.calls += arr[3];

      const hCost =
        convPrimaryAllTok > 0
          ? calcCostUsd(arr[0], arr[1], arr[2], primaryModel)
          : convPrimaryCostRatio;
      if (localDate >= last30Cutoff) last30dUsd += hCost;
      if (localDate.startsWith(thisMonthPrefix)) thisMonthUsd += hCost;
    }

    if (convCalls > 0) {
      convSummaries.push({
        id: entry.convId,
        title: entry.title,
        date: convDate,
        lastEpoch: entry.lastEpoch || 0,
        durationSec: entry.activeDurationSec || 0,
        durationFormatted: formatDurationZh(entry.activeDurationSec || 0),
        tokens: pickMetricValue(convInp, convCache, convOut, safeMetric),
        calls: convCalls,
        primaryModelName: formatModelName(primaryModel),
      });
    }
  }

  const totalTokens = pickMetricValue(totalInputTokens, totalCacheReadTokens, totalOutputTokens, safeMetric);

  const activeDates = [];
  let peakDayTokens = 0;
  let peakDayDate = "";
  for (const [dateStr, agg] of dailyAll.entries()) {
    const val = pickMetricValue(agg.inp, agg.cache, agg.out, safeMetric);
    if (val > 0) {
      activeDates.push(dateStr);
      if (val > peakDayTokens) {
        peakDayTokens = val;
        peakDayDate = dateStr;
      }
    }
  }
  activeDates.sort();

  let longestStreakDays = 0;
  let run = 0;
  for (let i = 0; i < activeDates.length; i++) {
    if (i === 0 || diffDaysYmd(activeDates[i - 1], activeDates[i]) === 1) run++;
    else run = 1;
    if (run > longestStreakDays) longestStreakDays = run;
  }

  const activeSet = new Set(activeDates);
  let currentStreakDays = 0;
  let cursor = activeSet.has(todayLocal)
    ? todayLocal
    : activeSet.has(yesterdayLocal)
      ? yesterdayLocal
      : null;
  while (cursor && activeSet.has(cursor)) {
    currentStreakDays++;
    cursor = addDaysYmd(cursor, -1);
  }

  const availableYears = Array.from(yearSet).sort((a, b) => b - a);
  const selectedYear =
    typeof year === "number" && Number.isInteger(year) && year >= 2020 && year <= 2100
      ? year
      : currentLocalYear;

  const jan1 = new Date(Date.UTC(selectedYear, 0, 1));
  const dec31 = new Date(Date.UTC(selectedYear, 11, 31));
  const startOffset = jan1.getUTCDay();
  const endPad = 6 - dec31.getUTCDay();
  const gridStartYmd = addDaysYmd(`${selectedYear}-01-01`, -startOffset);
  const totalGridDays = diffDaysYmd(gridStartYmd, `${selectedYear}-12-31`) + 1 + endPad;
  const numWeeks = Math.ceil(totalGridDays / 7);

  const yearValues = [];
  const rawCells = [];
  for (let i = 0; i < numWeeks * 7; i++) {
    const dateStr = addDaysYmd(gridStartYmd, i);
    const inYear = dateStr.startsWith(`${selectedYear}-`);
    const agg = dailyAll.get(dateStr);
    const inp = agg ? agg.inp : 0;
    const cache = agg ? agg.cache : 0;
    const out = agg ? agg.out : 0;
    const calls = agg ? agg.calls : 0;
    const val = inYear ? pickMetricValue(inp, cache, out, safeMetric) : 0;
    if (inYear && val > 0) yearValues.push(val);
    rawCells.push({ date: dateStr, inYear, val, inp, cache, out, calls });
  }

  const levelOf = computeLevels(yearValues);
  // Compact day cells encoded as tuples to cut JSON size by ~70%
  // [date, inYear(1|0), tokens, level, inputTokens?, cacheReadTokens?, outputTokens?, calls?]
  const days = rawCells.map((c) => {
    if (!c.inYear) return [c.date, 0, 0, -1];
    if (c.val <= 0) return [c.date, 1, 0, 0];
    return [c.date, 1, c.val, levelOf(c.val), c.inp, c.cache, c.out, c.calls];
  });

  const monthLabels = [];
  for (let m = 1; m <= 12; m++) {
    const firstOfMonth = `${selectedYear}-${String(m).padStart(2, "0")}-01`;
    const colIndex = Math.floor(diffDaysYmd(gridStartYmd, firstOfMonth) / 7);
    monthLabels.push({ month: m, label: `${m}月`, weekIndex: colIndex });
  }

  const weeks = [];
  const cumulative = [];
  let runningCum = 0;
  for (let w = 0; w < numWeeks; w++) {
    let wTok = 0;
    let wCalls = 0;
    let startDate = "";
    let endDate = "";
    for (let d = 0; d < 7; d++) {
      const cell = days[w * 7 + d];
      if (!cell || cell[1] !== 1) continue;
      if (!startDate) startDate = cell[0];
      endDate = cell[0];
      wTok += cell[2] || 0;
      wCalls += cell[7] || 0;
    }
    runningCum += wTok;
    weeks.push([w, startDate || days[w * 7][0], endDate || days[w * 7 + 6][0], wTok, wCalls]);
    cumulative.push([w, endDate || days[w * 7 + 6][0], runningCum, wTok]);
  }

  const models = Array.from(modelAgg.entries())
    .map(([id, m]) => {
      const val = pickMetricValue(m.inp, m.cache, m.out, safeMetric);
      const totalIn = m.inp + m.cache;
      const cacheHitPct = totalIn > 0 ? Math.round((m.cache / totalIn) * 1000) / 10 : 0;
      const sharePct = totalTokens > 0 ? Math.round((val / totalTokens) * 1000) / 10 : 0;
      const rate = getModelRate(id);
      return {
        id,
        name: formatModelName(id),
        tokens: val,
        tokensFormatted: formatZhTokens(val),
        calls: m.calls,
        sharePct,
        cacheHitPct,
        usd: Math.round(m.usd * 100) / 100,
        rate: [rate.in, rate.cache, rate.out],
      };
    })
    .filter((m) => m.tokens > 0 || m.calls > 0)
    .sort((a, b) => b.tokens - a.tokens);

  const byTokens = [...convSummaries].sort((a, b) => b.tokens - a.tokens);
  const byRecent = [...convSummaries].sort((a, b) => b.lastEpoch - a.lastEpoch);
  const slimConv = (c) => ({
    id: c.id,
    t: c.title,
    d: c.date,
    s: c.durationSec,
    k: c.tokens,
    c: c.calls,
    m: c.primaryModelName,
  });
  const topConversations = byTokens.slice(0, 10).map(slimConv);
  const searchPoolMap = new Map();
  for (const c of [...byTokens.slice(0, 22), ...byRecent.slice(0, 18)]) {
    if (!searchPoolMap.has(c.id)) {
      searchPoolMap.set(c.id, slimConv(c));
    }
    if (searchPoolMap.size >= 36) break;
  }

  return {
    meta: {
      year: selectedYear,
      availableYears,
      timeZone: tz,
      todayLocal,
      metric: safeMetric,
      scanMs: Date.now() - t0,
      parsedCount,
      generatedAt: new Date().toISOString(),
    },
    profile,
    quota,
    kpis: {
      totalTokens,
      totalTokensFormatted: formatZhTokens(totalTokens),
      totalInputTokens,
      totalCacheReadTokens,
      totalOutputTokens,
      totalCalls,
      totalConversations,
      activeDaysCount: activeDates.length,
      peakDayTokens,
      peakDayTokensFormatted: formatZhTokens(peakDayTokens),
      peakDayDate,
      longestTaskSec,
      longestTaskFormatted: formatDurationZh(longestTaskSec),
      longestTaskTitle,
      longestTaskDate,
      longestStreakDays,
      currentStreakDays,
      totalUsd: Math.round(totalUsd * 100) / 100,
      last30dUsd: Math.round(last30dUsd * 100) / 100,
      thisMonthUsd: Math.round(thisMonthUsd * 100) / 100,
      cacheSavedUsd: Math.round(cacheSavedUsd * 100) / 100,
      unlabeledUsd: Math.round(unlabeledUsd * 100) / 100,
    },
    activity: {
      numWeeks,
      monthLabels,
      days,
      weeks,
      cumulative,
      yearTotalTokens: runningCum,
    },
    models,
    topConversations,
    searchConversations: Array.from(searchPoolMap.values()),
  };
}

export function getSnapshotFast(dataDir) {
  if (
    memorySnapshot?.data?.activity?.days &&
    Array.isArray(memorySnapshot.data.activity.days[0]) &&
    memorySnapshot.data.kpis?.totalUsd !== undefined
  ) {
    memorySnapshot.data.profile = loadProfile(dataDir);
    if (memoryQuota?.data) memorySnapshot.data.quota = memoryQuota.data;
    return memorySnapshot;
  }
  if (dataDir) {
    const disk = readJsonSyncSafe(path.join(dataDir, "dashboard-snapshot-v4.json"));
    if (
      disk &&
      disk.data &&
      disk.data.kpis &&
      disk.data.kpis.totalUsd !== undefined &&
      Array.isArray(disk.data.activity?.days?.[0])
    ) {
      memorySnapshot = disk;
      memorySnapshot.data.profile = loadProfile(dataDir);
      const q = getCachedQuota(dataDir);
      if (q.available) memorySnapshot.data.quota = q;
      return memorySnapshot;
    }
  }
  return null;
}

export async function refreshDashboardAsync({
  dataDir,
  year,
  timeZone,
  metric = "total",
  forceRefresh = false,
} = {}) {
  const isDefaultQuery = !year && metric === "total" && !timeZone;
  if (isDefaultQuery && !forceRefresh && dashboardRefreshInFlight) {
    return dashboardRefreshInFlight;
  }

  const run = (async () => {
    const t0 = Date.now();
    await refreshSystemIdentityAsync(dataDir, false);
    const { entries, parsedCount } = await syncTranscriptCacheAsync(dataDir, forceRefresh);
    const data = aggregateFromEntries({
      entries,
      parsedCount,
      dataDir,
      year,
      timeZone,
      metric,
      t0,
    });
    if (metric === "total" && (!year || year === Number(data.meta.todayLocal.slice(0, 4)))) {
      memorySnapshot = { at: Date.now(), data };
      if (dataDir) {
        void writeJsonAtomicAsync(path.join(dataDir, "dashboard-snapshot-v4.json"), memorySnapshot);
      }
    }
    return data;
  })();

  if (isDefaultQuery && !forceRefresh) {
    dashboardRefreshInFlight = run.finally(() => {
      dashboardRefreshInFlight = null;
    });
    return dashboardRefreshInFlight;
  }
  return run;
}

export async function getInstantDashboardData({
  dataDir,
  year,
  timeZone,
  metric = "total",
  forceRefresh = false,
} = {}) {
  if (forceRefresh) {
    return refreshDashboardAsync({ dataDir, year, timeZone, metric, forceRefresh: true });
  }

  const snap = getSnapshotFast(dataDir);
  if (snap?.data) {
    const matchesYear = !year || snap.data.meta?.year === year;
    const matchesMetric = snap.data.meta?.metric === metric;
    const matchesTz = !timeZone || snap.data.meta?.timeZone === timeZone;
    if (matchesYear && matchesMetric && matchesTz) {
      if (Date.now() - (snap.at || 0) > SNAPSHOT_STALE_MS) {
        void refreshDashboardAsync({ dataDir });
      }
      return snap.data;
    }
  }

  // Fast path from already-loaded transcript cache if present (zero disk scan)
  const tc = loadTranscriptCacheFast(dataDir);
  const cachedEntries = Object.values(tc.files || {});
  if (cachedEntries.length > 0) {
    const data = aggregateFromEntries({
      entries: cachedEntries,
      parsedCount: 0,
      dataDir,
      year,
      timeZone,
      metric,
      t0: Date.now(),
    });
    if (metric === "total" && (!year || year === Number(data.meta.todayLocal.slice(0, 4)))) {
      memorySnapshot = { at: Date.now(), data };
    }
    void refreshDashboardAsync({ dataDir });
    return data;
  }

  // First run ever with empty cache
  return refreshDashboardAsync({ dataDir, year, timeZone, metric, forceRefresh: false });
}

export function warmupInBackground(dataDir) {
  setImmediate(() => {
    getUiPrefs(dataDir);
    getSystemIdentityFast(dataDir);
    getCachedQuota(dataDir);
    const snap = getSnapshotFast(dataDir);
    if (!snap || Date.now() - (snap.at || 0) > SNAPSHOT_STALE_MS) {
      void refreshDashboardAsync({ dataDir });
    }
  });
}
