const AVATAR_PRESETS = [
  "#EAB81A",
  "#1D88E5",
  "#10B981",
  "#F97316",
  "#8B5CF6",
  "#EC4899",
  "#334155",
];

const METRIC_LABELS = {
  total: "全部 Token（含缓存）",
  uncached: "新增输入 + 输出",
  output: "仅输出 Token",
};

const METRIC_ORDER = ["total", "uncached", "output"];

const state = {
  data: null,
  quota: null,
  quotaFetched: false,
  tab: "daily", // "daily" | "weekly" | "cumulative"
  detailsOpen: true,
  loading: false,
  searchQuery: "",
  searchFocused: false,
  hostTimeZone: "",
  currentTheme:
    document.documentElement.dataset.theme ||
    (window.matchMedia?.("(prefers-color-scheme: dark)").matches ? "dark" : "light"),
  didRevalidate: false,
};

let mcpBridge = null;
let resolveBridgeReady = null;
const bridgeReady = new Promise((resolve) => {
  resolveBridgeReady = resolve;
});

async function getBridge() {
  if (mcpBridge) return mcpBridge;
  return bridgeReady;
}

const $root = document.getElementById("app");
const $tooltip = document.getElementById("tooltip");
const $modalRoot = document.getElementById("modal-root");
const $toast = document.getElementById("toast");

let toastTimer = null;

function showToast(msg) {
  $toast.textContent = msg;
  $toast.classList.add("visible");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    $toast.classList.remove("visible");
  }, 2400);
}

function esc(str) {
  return String(str ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function fmtZh(n) {
  const num = Number(n) || 0;
  if (num >= 1e8) return `${(num / 1e8).toFixed(1).replace(/\.0$/, "")}亿`;
  if (num >= 1e4) return `${(num / 1e4).toFixed(1).replace(/\.0$/, "")}万`;
  return num.toLocaleString("zh-CN");
}

function fmtExact(n) {
  return (Number(n) || 0).toLocaleString("zh-CN");
}

function fmtDateZh(ymd) {
  if (!ymd || ymd.length < 10) return ymd || "";
  const [y, m, d] = ymd.split("-");
  return `${y}年${Number(m)}月${Number(d)}日`;
}

function showTooltip(event, title, lines) {
  const html = [
    `<div class="tooltip-title">${esc(title)}</div>`,
    ...lines.map((line) => `<div class="tooltip-line">${esc(line)}</div>`),
  ].join("");
  $tooltip.innerHTML = html;
  $tooltip.classList.add("visible");
  positionTooltip(event);
}

function positionTooltip(event) {
  const pad = 12;
  const rect = $tooltip.getBoundingClientRect();
  let x = event.clientX + 14;
  let y = event.clientY - rect.height - 12;
  if (x + rect.width > window.innerWidth - pad) {
    x = Math.max(pad, event.clientX - rect.width - 14);
  }
  if (y < pad) {
    y = event.clientY + 16;
  }
  $tooltip.style.left = `${x}px`;
  $tooltip.style.top = `${y}px`;
}

function hideTooltip() {
  $tooltip.classList.remove("visible");
}

function dataFingerprint(d) {
  if (!d || !d.kpis) return "";
  const p = d.profile || {};
  const q = d.quota || {};
  return [
    d.meta?.year,
    d.meta?.metric,
    d.meta?.timeZone,
    d.kpis.totalTokens,
    d.kpis.totalCalls,
    d.kpis.totalConversations,
    p.displayName,
    p.handle,
    p.initials,
    p.avatarColor,
    p.avatarDataUrl ? p.avatarDataUrl.length : 0,
    p.isPrivate,
    (p.showcase || []).length,
    q.available ? q.fetchedAt || "1" : "0",
  ].join("|");
}

function fmtDurationZh(sec) {
  const total = Math.max(0, Math.round(Number(sec) || 0));
  const hours = Math.floor(total / 3600);
  const mins = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) return `${hours} 小时 ${mins} 分`;
  if (mins > 0) return `${mins} 分 ${secs} 秒`;
  return `${secs} 秒`;
}

const $topProgress = document.getElementById("top-progress");
const $topProgressFill = document.getElementById("top-progress-fill");
let progressHideTimer = null;

function setProgressLoading(active) {
  if (!$topProgress || !$topProgressFill) return;
  clearTimeout(progressHideTimer);
  if (active) {
    $topProgress.classList.add("active", "auto");
    $topProgressFill.style.width = "";
  } else {
    $topProgress.classList.remove("auto");
    $topProgressFill.style.width = "100%";
    progressHideTimer = setTimeout(() => {
      $topProgress.classList.remove("active");
      $topProgressFill.style.width = "0%";
    }, 240);
  }
}

function normalizeConv(c) {
  if (!c) return c;
  if (c.title !== undefined) return c;
  return {
    id: c.id,
    title: c.t || "",
    date: c.d || "",
    durationSec: c.s || 0,
    durationFormatted: fmtDurationZh(c.s || 0),
    tokens: c.k || 0,
    calls: c.c || 0,
    primaryModelName: c.m || "",
  };
}

function normalizeDashboardData(raw) {
  if (!raw || !raw.activity) return raw;
  const act = raw.activity;
  const days = Array.isArray(act.days)
    ? act.days.map((d) =>
        Array.isArray(d)
          ? {
              date: d[0],
              inYear: d[1] === 1,
              tokens: d[2] || 0,
              level: d[3],
              inputTokens: d[4] || 0,
              cacheReadTokens: d[5] || 0,
              outputTokens: d[6] || 0,
              calls: d[7] || 0,
            }
          : d
      )
    : [];
  const weeks = Array.isArray(act.weeks)
    ? act.weeks.map((w) =>
        Array.isArray(w)
          ? { weekIndex: w[0], startDate: w[1], endDate: w[2], tokens: w[3] || 0, calls: w[4] || 0 }
          : w
      )
    : [];
  const cumulative = Array.isArray(act.cumulative)
    ? act.cumulative.map((c) =>
        Array.isArray(c)
          ? { weekIndex: c[0], date: c[1], total: c[2] || 0, delta: c[3] || 0 }
          : c
      )
    : [];
  return {
    ...raw,
    activity: { ...act, days, weeks, cumulative },
    topConversations: (raw.topConversations || []).map(normalizeConv),
    searchConversations: (raw.searchConversations || []).map(normalizeConv),
  };
}

function receiveData(rawData, { forceRender = false } = {}) {
  if (!rawData || !rawData.kpis) return;
  const nextData = normalizeDashboardData(rawData);
  const prevFp = dataFingerprint(state.data);
  const nextFp = dataFingerprint(nextData);
  const hadData = Boolean(state.data);
  state.data = nextData;
  if (nextData.quota && nextData.quota.available) {
    state.quota = nextData.quota;
    state.quotaFetched = true;
  }
  state.loading = false;
  setProgressLoading(false);
  if (!hadData || forceRender || prevFp !== nextFp) {
    render();
  }
}

async function fetchLiveQuota(forceRefresh = false) {
  try {
    const bridge = await getBridge();
    const res = await bridge.callServerTool({
      name: "app_get_quota",
      arguments: { forceRefresh },
    });
    if (res?.structuredContent) {
      const prevTs = state.quota?.fetchedAt;
      state.quota = res.structuredContent;
      state.quotaFetched = true;
      if (state.data) {
        state.data.quota = res.structuredContent;
        if (forceRefresh || prevTs !== res.structuredContent.fetchedAt) {
          render();
        }
      }
    }
  } catch {
    state.quotaFetched = true;
  }
}

async function fetchStats({
  year,
  metric,
  forceRefresh = false,
  revalidate = false,
  silent = false,
  timeZone,
  theme,
} = {}) {
  if (!silent) {
    state.loading = true;
    setProgressLoading(true);
    updateRefreshButton();
  }
  try {
    const bridge = await getBridge();
    const res = await bridge.callServerTool({
      name: "app_get_stats",
      arguments: {
        year: year ?? state.data?.meta?.year,
        metric: metric ?? state.data?.meta?.metric ?? "total",
        timeZone: timeZone ?? (state.hostTimeZone || state.data?.meta?.timeZone),
        theme: theme ?? (state.currentTheme === "dark" || state.currentTheme === "light" ? state.currentTheme : undefined),
        forceRefresh,
        revalidate,
      },
    });
    if (res?.structuredContent) {
      receiveData(res.structuredContent, { forceRender: !silent });
      if (forceRefresh) {
        fetchLiveQuota(true);
        showToast(`已刷新（耗时 ${state.data.meta.scanMs}ms）`);
      } else if (!state.quotaFetched && !state.quota?.available) {
        fetchLiveQuota(false);
      }
    }
  } catch (err) {
    if (!silent) showToast("刷新统计失败，请稍后重试");
    console.error("[antigravity-token-usage] fetchStats error:", err);
  } finally {
    if (!silent) {
      state.loading = false;
      setProgressLoading(false);
      updateRefreshButton();
    }
  }
}

function updateRefreshButton() {
  const btn = document.getElementById("btn-refresh");
  if (!btn) return;
  btn.classList.toggle("spinning", state.loading);
}

async function saveProfilePatch(patch) {
  try {
    const bridge = await getBridge();
    const res = await bridge.callServerTool({
      name: "app_update_profile",
      arguments: patch,
    });
    if (res?.structuredContent?.profile && state.data) {
      state.data.profile = res.structuredContent.profile;
      render();
      showToast("个人资料已保存");
    }
  } catch (err) {
    showToast("保存失败");
    console.error("[antigravity-token-usage] updateProfile error:", err);
  }
}

async function saveShowcaseList(showcase) {
  try {
    const bridge = await getBridge();
    const res = await bridge.callServerTool({
      name: "app_save_showcase",
      arguments: { showcase },
    });
    if (res?.structuredContent?.profile && state.data) {
      state.data.profile = res.structuredContent.profile;
      render();
      showToast("精选作品已更新");
    }
  } catch (err) {
    showToast("保存作品失败");
    console.error("[antigravity-token-usage] saveShowcase error:", err);
  }
}

async function openExternalUrl(url) {
  const bridge = await getBridge();
  const caps = bridge.getHostCapabilities?.();
  if (caps?.openLinks) {
    try {
      await bridge.openLink({ url });
      return;
    } catch {
      // fall through
    }
  }
  try {
    await navigator.clipboard.writeText(url);
    showToast("已复制链接到剪贴板");
  } catch {
    showToast(url);
  }
}

function renderShowcaseEmptySvg() {
  const dark = state.currentTheme === "dark";
  const cardBg = dark ? "#22252d" : "#ffffff";
  const sideCardBg = dark ? "#1d2028" : "#fdfdfd";
  const stroke = dark ? "#323642" : "#eceef2";
  const textCol = dark ? "#64748b" : "#9ca3af";
  return `
    <svg class="showcase-illus" viewBox="0 0 180 86" fill="none" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">
      <g transform="rotate(-7 42 46)">
        <rect x="16" y="18" width="54" height="50" rx="8" fill="${sideCardBg}" stroke="${stroke}" stroke-width="1"/>
      </g>
      <g transform="rotate(7 138 46)">
        <rect x="110" y="18" width="54" height="50" rx="8" fill="${sideCardBg}" stroke="${stroke}" stroke-width="1"/>
      </g>
      <rect x="52" y="10" width="76" height="62" rx="10" fill="${cardBg}" stroke="${stroke}" stroke-width="1.2"/>
      <circle cx="90" cy="34" r="10.5" fill="#1D9BF0"/>
      <ellipse cx="90" cy="34" rx="4.8" ry="10.5" stroke="#FFFFFF" stroke-width="1.25" fill="none"/>
      <line x1="79.5" y1="34" x2="100.5" y2="34" stroke="#FFFFFF" stroke-width="1.25"/>
      <line x1="81.2" y1="29.5" x2="98.8" y2="29.5" stroke="#FFFFFF" stroke-width="1"/>
      <line x1="81.2" y1="38.5" x2="98.8" y2="38.5" stroke="#FFFFFF" stroke-width="1"/>
      <text x="90" y="57" text-anchor="middle" fill="${textCol}" font-size="8.5" font-weight="600" letter-spacing="0.8">WWW</text>
    </svg>
  `;
}

function renderDailyActivity(activity) {
  const { numWeeks, monthLabels, days } = activity;
  const dotsHtml = days
    .map((day, idx) => {
      if (!day.inYear) {
        return `<div class="heat-dot out-of-year"></div>`;
      }
      return `<div class="heat-dot" data-day-idx="${idx}" data-level="${day.level}"></div>`;
    })
    .join("");

  const monthsHtml = monthLabels
    .map((m) => {
      const pct = ((m.weekIndex / numWeeks) * 100).toFixed(2);
      return `<span class="month-tick" style="left:${pct}%">${esc(m.label)}</span>`;
    })
    .join("");

  return `
    <div class="heatmap-wrap">
      <div class="heatmap-grid" style="--weeks:${numWeeks}">
        ${dotsHtml}
      </div>
      <div class="month-axis">${monthsHtml}</div>
    </div>
  `;
}

function renderWeeklyActivity(activity) {
  const { numWeeks, monthLabels, weeks } = activity;
  const maxWeek = Math.max(1, ...weeks.map((w) => w.tokens));
  const barsHtml = weeks
    .map((w, idx) => {
      const pct = w.tokens > 0 ? Math.max(8, Math.round((w.tokens / maxWeek) * 100)) : 4;
      return `
        <div class="week-bar-col" data-week-idx="${idx}">
          <div class="week-bar ${w.tokens > 0 ? "active" : ""}" style="height:${pct}%"></div>
        </div>
      `;
    })
    .join("");

  const monthsHtml = monthLabels
    .map((m) => {
      const pct = ((m.weekIndex / numWeeks) * 100).toFixed(2);
      return `<span class="month-tick" style="left:${pct}%">${esc(m.label)}</span>`;
    })
    .join("");

  return `
    <div class="chart-box">
      <div class="weekly-bars" style="--weeks:${numWeeks}">${barsHtml}</div>
      <div class="month-axis">${monthsHtml}</div>
    </div>
  `;
}

function renderCumulativeActivity(activity) {
  const { numWeeks, monthLabels, cumulative } = activity;
  const W = 720;
  const H = 114;
  const padTop = 10;
  const padBottom = 6;
  const maxVal = Math.max(1, cumulative[cumulative.length - 1]?.total || 1);
  const pts = cumulative.map((c, idx) => {
    const x = cumulative.length > 1 ? (idx / (cumulative.length - 1)) * W : W / 2;
    const y = padTop + (1 - c.total / maxVal) * (H - padTop - padBottom);
    return { x, y, ...c };
  });

  const linePath = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(" ");
  const areaPath = `${linePath} L${W},${H - padBottom} L0,${H - padBottom} Z`;

  const hitTargets = pts
    .map((p, idx) => {
      const sliceW = W / Math.max(1, pts.length);
      return `<rect x="${(p.x - sliceW / 2).toFixed(1)}" y="0" width="${sliceW.toFixed(1)}" height="${H}" fill="transparent" data-cum-idx="${idx}" style="cursor:pointer"/>`;
    })
    .join("");

  const monthsHtml = monthLabels
    .map((m) => {
      const pct = ((m.weekIndex / numWeeks) * 100).toFixed(2);
      return `<span class="month-tick" style="left:${pct}%">${esc(m.label)}</span>`;
    })
    .join("");

  return `
    <div class="chart-box">
      <svg class="cum-svg" viewBox="0 0 ${W} ${H}" preserveAspectRatio="none">
        <defs>
          <linearGradient id="cumFill" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stop-color="var(--dot-3)" stop-opacity="0.28"/>
            <stop offset="100%" stop-color="var(--dot-3)" stop-opacity="0.01"/>
          </linearGradient>
        </defs>
        <path d="${areaPath}" fill="url(#cumFill)"/>
        <path d="${linePath}" fill="none" stroke="var(--dot-3)" stroke-width="2.2" stroke-linejoin="round" stroke-linecap="round"/>
        ${hitTargets}
      </svg>
      <div class="month-axis">${monthsHtml}</div>
    </div>
  `;
}

function renderSearchPopover() {
  if (!state.searchFocused || !state.data) return "";
  const q = state.searchQuery.trim().toLowerCase();
  const models = (state.data.models || []).filter(
    (m) => !q || m.name.toLowerCase().includes(q) || m.id.toLowerCase().includes(q)
  );
  const convs = (state.data.searchConversations || []).filter(
    (c) =>
      !q ||
      c.title.toLowerCase().includes(q) ||
      c.primaryModelName.toLowerCase().includes(q) ||
      c.date.includes(q)
  );

  if (models.length === 0 && convs.length === 0) {
    return `<div class="search-popover"><div class="search-empty">没有匹配 “${esc(state.searchQuery)}” 的会话或模型</div></div>`;
  }

  let html = `<div class="search-popover">`;
  if (models.length > 0) {
    html += `<div class="search-group-label">模型 (${models.length})</div>`;
    for (const m of models.slice(0, 4)) {
      html += `
        <button class="search-item" data-jump-details="1" type="button">
          <div class="search-item-main">
            <div class="search-item-title">${esc(m.name)}</div>
            <div class="search-item-sub">${fmtExact(m.calls)} 次调用 · 缓存命中 ${m.cacheHitPct}% · 占比 ${m.sharePct}%</div>
          </div>
          <div class="search-item-val">${esc(m.tokensFormatted)}</div>
        </button>
      `;
    }
  }
  if (convs.length > 0) {
    html += `<div class="search-group-label">会话 (${convs.length})</div>`;
    for (const c of convs.slice(0, 7)) {
      html += `
        <button class="search-item" data-jump-details="1" type="button">
          <div class="search-item-main">
            <div class="search-item-title">${esc(c.title)}</div>
            <div class="search-item-sub">${esc(c.date)} · ${esc(c.durationFormatted)} · ${esc(c.primaryModelName)}</div>
          </div>
          <div class="search-item-val">${esc(fmtZh(c.tokens))}</div>
        </button>
      `;
    }
  }
  html += `</div>`;
  return html;
}

function renderShowcaseSection(profile) {
  const items = profile.showcase || [];
  if (items.length === 0) {
    return `
      <div class="section">
        <div class="section-header">
          <div class="section-title">精选作品</div>
        </div>
        <div class="showcase-empty">
          ${renderShowcaseEmptySvg()}
          <div class="showcase-empty-text">在你的个人资料中展示站点</div>
          <button class="pill-btn" id="btn-create-site" type="button">创建站点</button>
        </div>
      </div>
    `;
  }

  const cardsHtml = items
    .map((item) => {
      let host = item.url;
      try {
        host = new URL(item.url).hostname.replace(/^www\./, "");
      } catch {
        // ignore
      }
      return `
        <div class="showcase-card" data-open-url="${esc(item.url)}">
          <div class="showcase-card-top">
            <div class="showcase-card-title-row">
              <div class="showcase-globe">
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
                  <circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/>
                  <path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/>
                </svg>
              </div>
              <div class="showcase-card-title">${esc(item.title)}</div>
            </div>
            ${item.badge ? `<span class="showcase-badge">${esc(item.badge)}</span>` : ""}
          </div>
          ${item.description ? `<div class="showcase-card-desc">${esc(item.description)}</div>` : ""}
          <div class="showcase-card-foot">
            <span>${esc(host)} ↗</span>
            <button class="showcase-remove" data-remove-site="${esc(item.id)}" type="button">移除</button>
          </div>
        </div>
      `;
    })
    .join("");

  return `
    <div class="section">
      <div class="section-header">
        <div class="section-title">精选作品</div>
        <button class="mini-pill" id="btn-create-site" type="button">+ 添加站点</button>
      </div>
      <div class="showcase-grid">${cardsHtml}</div>
    </div>
  `;
}

function renderDetailsDrawer(data) {
  if (!state.detailsOpen) return "";
  const modelsHtml = (data.models || [])
    .slice(0, 10)
    .map((m) => {
      const widthPct = Math.max(2, Math.min(100, m.sharePct));
      return `
        <div class="model-row">
          <div class="model-row-top">
            <span class="model-name" title="${esc(m.id)}">${esc(m.name)}</span>
            <span class="model-nums">
              <strong>${esc(m.tokensFormatted)}</strong> (${m.sharePct}%) · ${fmtExact(m.calls)} 次 · 缓存 ${m.cacheHitPct}%
            </span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${widthPct}%"></div></div>
        </div>
      `;
    })
    .join("");

  const convsHtml = (data.topConversations || [])
    .slice(0, 10)
    .map((c) => {
      return `
        <div class="conv-row">
          <div class="conv-main">
            <div class="conv-title">${esc(c.title)}</div>
            <div class="conv-sub">${esc(c.date)} · 用时 ${esc(c.durationFormatted)} · ${fmtExact(c.calls)} 次调用 · ${esc(c.primaryModelName)}</div>
          </div>
          <div class="conv-tok">${esc(fmtZh(c.tokens))}</div>
        </div>
      `;
    })
    .join("");

  return `
    <div class="details-panel" id="details-panel">
      <div class="detail-card">
        <div class="detail-card-title">
          <span>模型消耗分布</span>
          <span class="details-meta">输入 ${esc(fmtZh(data.kpis.totalInputTokens))} · 缓存读取 ${esc(fmtZh(data.kpis.totalCacheReadTokens))} · 输出 ${esc(fmtZh(data.kpis.totalOutputTokens))}</span>
        </div>
        <div class="model-list">${modelsHtml || '<div class="search-empty">暂无模型记录</div>'}</div>
      </div>
      <div class="detail-card">
        <div class="detail-card-title">
          <span>高消耗会话 Top 10</span>
          <span class="details-meta">共 ${fmtExact(data.kpis.totalConversations)} 个会话</span>
        </div>
        <div class="conv-list">${convsHtml || '<div class="search-empty">暂无会话记录</div>'}</div>
      </div>
    </div>
  `;
}

function renderQuotaStrip() {
  if (!state.quota?.available || !Array.isArray(state.quota.groups) || state.quota.groups.length === 0) {
    return "";
  }
  const pills = [];
  for (const g of state.quota.groups) {
    const shortGroup = g.name.toLowerCase().includes("gemini")
      ? "Gemini"
      : g.name.toLowerCase().includes("claude")
        ? "Claude/GPT"
        : g.name;
    for (const b of g.buckets || []) {
      const winLabel = b.window === "5h" ? "5h" : b.window === "weekly" ? "周" : b.window;
      const pct = b.remainingPct;
      const isLow = pct <= 20;
      const idx = pills.length;
      pills.push({
        idx,
        shortGroup,
        winLabel,
        pct,
        isLow,
        groupName: g.name,
        bucketName: b.name,
        resetTime: b.resetTime,
        description: b.description,
      });
    }
  }
  if (pills.length === 0) return "";
  state._quotaPills = pills;

  const itemsHtml = pills
    .map(
      (p) => `
      <div class="quota-item" data-quota-idx="${p.idx}">
        <span>${esc(p.shortGroup)} ${esc(p.winLabel)}</span>
        <div class="quota-mini-bar"><div class="quota-mini-fill ${p.isLow ? "low" : ""}" style="width:${p.pct}%"></div></div>
        <strong>${p.pct}%</strong>
      </div>
    `
    )
    .join("");

  return `
    <div class="quota-strip" aria-label="当前登录账号实时配额">
      <div class="quota-label">
        <span class="quota-dot-live"></span>
        <span>实时配额</span>
      </div>
      <div class="quota-items">${itemsHtml}</div>
    </div>
  `;
}

function renderAvatarContent(profile) {
  if (profile.avatarDataUrl) {
    return `<img class="avatar-img" src="${esc(profile.avatarDataUrl)}" alt="${esc(profile.displayName)}" />`;
  }
  return esc(profile.initials || "U");
}

function isCjkInitials(initials) {
  return /[\u3400-\u9fff]/.test(String(initials || "")) || String(initials || "").length >= 3;
}

function render() {
  if (!state.data) return;
  const { meta, profile, kpis, activity } = state.data;

  const activityContent =
    state.tab === "weekly"
      ? renderWeeklyActivity(activity)
      : state.tab === "cumulative"
        ? renderCumulativeActivity(activity)
        : renderDailyActivity(activity);

  const yearOptions = (meta.availableYears || [meta.year])
    .map((y) => `<option value="${y}" ${y === meta.year ? "selected" : ""}>${y} 年</option>`)
    .join("");

  $root.innerHTML = `
    <header class="topbar" id="topbar">
      <div class="search-wrap">
        <svg class="search-icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
          <circle cx="11" cy="11" r="7"/><line x1="21" y1="21" x2="16.65" y2="16.65"/>
        </svg>
        <input
          id="search-input"
          class="search-input"
          type="text"
          placeholder="搜索会话或模型"
          value="${esc(state.searchQuery)}"
          autocomplete="off"
        />
        <div id="search-popover-slot">${renderSearchPopover()}</div>
      </div>

      <div class="topbar-actions">
        <button class="action-btn ${state.loading ? "spinning" : ""}" id="btn-refresh" type="button" title="重新扫描本地会话日志">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2">
            <path d="M21 12a9 9 0 1 1-2.64-6.36"/><polyline points="21 3 21 9 15 9"/>
          </svg>
          <span class="btn-text">刷新</span>
        </button>
        <button class="action-btn" id="btn-edit-profile" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
            <path d="M12 20h9"/><path d="M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4 12.5-12.5z"/>
          </svg>
          <span class="btn-text">编辑</span>
        </button>
        <button class="action-btn muted-btn" id="btn-privacy" type="button" title="所有统计数据仅在本机解析，不上传云端">
          ${
            profile.isPrivate
              ? `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><rect x="3" y="11" width="18" height="11" rx="2"/><path d="M7 11V7a5 5 0 0 1 10 0v4"/></svg><span class="btn-text">私有</span>`
              : `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9"><circle cx="12" cy="12" r="10"/><line x1="2" y1="12" x2="22" y2="12"/><path d="M12 2a15.3 15.3 0 0 1 4 10 15.3 15.3 0 0 1-4 10 15.3 15.3 0 0 1-4-10 15.3 15.3 0 0 1 4-10z"/></svg><span class="btn-text">公开</span>`
          }
        </button>
        <button class="action-btn" id="btn-share" type="button">
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9">
            <path d="M4 12v8a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-8"/><polyline points="16 6 12 2 8 6"/><line x1="12" y1="2" x2="12" y2="15"/>
          </svg>
          <span class="btn-text">分享</span>
        </button>
      </div>
    </header>

    <main class="page-shell">
      <section class="hero">
        <div class="avatar-circle ${!profile.avatarDataUrl && isCjkInitials(profile.initials) ? "avatar-cjk" : ""}" id="hero-avatar" style="background:${esc(profile.avatarColor)}" title="点击编辑昵称或上传头像">
          ${renderAvatarContent(profile)}
        </div>
        <h1 class="hero-name">${esc(profile.displayName)}</h1>
        <div class="hero-handle">${esc(profile.handle)}</div>
      </section>

      <section class="stats-card" aria-label="核心 Token 指标">
        <div class="stat-cell" data-kpi="total">
          <div class="stat-value">${esc(kpis.totalTokensFormatted)}</div>
          <div class="stat-label">累计 Token 数</div>
        </div>
        <div class="stat-cell" data-kpi="peak">
          <div class="stat-value">${esc(kpis.peakDayTokensFormatted)}</div>
          <div class="stat-label">Token 用量峰值</div>
        </div>
        <div class="stat-cell" data-kpi="duration">
          <div class="stat-value">${esc(kpis.longestTaskFormatted)}</div>
          <div class="stat-label">最长任务用时</div>
        </div>
        <div class="stat-cell" data-kpi="longestStreak">
          <div class="stat-value">${kpis.longestStreakDays} 天</div>
          <div class="stat-label">最长连续天数</div>
        </div>
        <div class="stat-cell" data-kpi="currentStreak">
          <div class="stat-value">${kpis.currentStreakDays} 天</div>
          <div class="stat-label">当前连续天数</div>
        </div>
      </section>

      ${renderQuotaStrip()}

      ${renderShowcaseSection(profile)}

      <section class="section">
        <div class="section-header">
          <div class="section-title-group">
            <div class="section-title">Token 活动</div>
            <button class="mini-pill" id="btn-metric-cycle" type="button" title="切换统计口径">
              ${esc(METRIC_LABELS[meta.metric] || METRIC_LABELS.total)}
            </button>
            ${
              (meta.availableYears || []).length > 1
                ? `<select id="year-select" class="mini-pill" aria-label="选择年份">${yearOptions}</select>`
                : `<span class="mini-pill">${meta.year} 年</span>`
            }
          </div>
          <div class="activity-tabs" role="tablist">
            <button class="activity-tab ${state.tab === "daily" ? "active" : ""}" data-tab="daily" type="button">每天</button>
            <button class="activity-tab ${state.tab === "weekly" ? "active" : ""}" data-tab="weekly" type="button">每周</button>
            <button class="activity-tab ${state.tab === "cumulative" ? "active" : ""}" data-tab="cumulative" type="button">累计总量</button>
          </div>
        </div>
        ${activityContent}
      </section>

      <div class="details-toggle-wrap">
        <button class="details-toggle" id="btn-toggle-details" type="button">
          ${state.detailsOpen ? "收起模型分布与高消耗会话明细 ▴" : "查看模型分布与高消耗会话明细 ▾"}
        </button>
        <div class="details-meta">
          ${fmtExact(kpis.totalConversations)} 个会话 · ${fmtExact(kpis.totalCalls)} 次调用 · 活跃 ${kpis.activeDaysCount} 天
        </div>
      </div>

      ${renderDetailsDrawer(state.data)}
    </main>
  `;

  bindEvents();
}

function bindEvents() {
  const data = state.data;
  if (!data) return;

  // Search box
  const searchInput = document.getElementById("search-input");
  const popoverSlot = document.getElementById("search-popover-slot");
  if (searchInput) {
    searchInput.addEventListener("focus", () => {
      state.searchFocused = true;
      popoverSlot.innerHTML = renderSearchPopover();
      bindSearchItemClicks();
    });
    searchInput.addEventListener("input", (e) => {
      state.searchQuery = e.target.value;
      state.searchFocused = true;
      popoverSlot.innerHTML = renderSearchPopover();
      bindSearchItemClicks();
    });
    searchInput.addEventListener("blur", () => {
      setTimeout(() => {
        state.searchFocused = false;
        const slot = document.getElementById("search-popover-slot");
        if (slot) slot.innerHTML = "";
      }, 180);
    });
  }

  function bindSearchItemClicks() {
    document.querySelectorAll("[data-jump-details]").forEach((btn) => {
      btn.addEventListener("mousedown", (e) => {
        e.preventDefault();
        state.detailsOpen = true;
        state.searchFocused = false;
        render();
        setTimeout(() => {
          document.getElementById("details-panel")?.scrollIntoView({ behavior: "smooth" });
        }, 40);
      });
    });
  }

  // Topbar actions
  document.getElementById("btn-refresh")?.addEventListener("click", () => {
    fetchStats({ forceRefresh: true });
  });
  document.getElementById("btn-edit-profile")?.addEventListener("click", openEditProfileModal);
  document.getElementById("hero-avatar")?.addEventListener("click", openEditProfileModal);
  document.getElementById("btn-privacy")?.addEventListener("click", () => {
    saveProfilePatch({ isPrivate: !data.profile.isPrivate });
  });
  document.getElementById("btn-share")?.addEventListener("click", openShareModal);
  document.getElementById("btn-create-site")?.addEventListener("click", openAddSiteModal);

  // Showcase card clicks & remove
  document.querySelectorAll(".showcase-card").forEach((card) => {
    card.addEventListener("click", (e) => {
      if (e.target.closest(".showcase-remove")) return;
      const url = card.getAttribute("data-open-url");
      if (url) openExternalUrl(url);
    });
  });
  document.querySelectorAll("[data-remove-site]").forEach((btn) => {
    btn.addEventListener("click", (e) => {
      e.stopPropagation();
      const id = btn.getAttribute("data-remove-site");
      const next = (data.profile.showcase || []).filter((item) => item.id !== id);
      saveShowcaseList(next);
    });
  });

  // Activity tabs
  document.querySelectorAll(".activity-tab").forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      state.tab = tabBtn.getAttribute("data-tab") || "daily";
      hideTooltip();
      render();
    });
  });

  // Metric cycle pill
  document.getElementById("btn-metric-cycle")?.addEventListener("click", () => {
    const idx = METRIC_ORDER.indexOf(data.meta.metric);
    const nextMetric = METRIC_ORDER[(idx + 1) % METRIC_ORDER.length];
    fetchStats({ metric: nextMetric });
  });

  // Year select
  document.getElementById("year-select")?.addEventListener("change", (e) => {
    const y = Number(e.target.value);
    if (y) fetchStats({ year: y });
  });

  // Expand details drawer
  document.getElementById("btn-toggle-details")?.addEventListener("click", () => {
    state.detailsOpen = !state.detailsOpen;
    render();
  });

  // KPI tooltips
  document.querySelectorAll("[data-kpi]").forEach((cell) => {
    const kind = cell.getAttribute("data-kpi");
    cell.addEventListener("mouseenter", (e) => {
      const k = data.kpis;
      if (kind === "total") {
        showTooltip(e, `累计 ${fmtExact(k.totalTokens)} Tokens`, [
          `新增输入：${fmtZh(k.totalInputTokens)} (${fmtExact(k.totalInputTokens)})`,
          `缓存读取：${fmtZh(k.totalCacheReadTokens)} (${fmtExact(k.totalCacheReadTokens)})`,
          `模型输出：${fmtZh(k.totalOutputTokens)} (${fmtExact(k.totalOutputTokens)})`,
        ]);
      } else if (kind === "peak") {
        showTooltip(e, `单日峰值 ${fmtExact(k.peakDayTokens)} Tokens`, [
          k.peakDayDate ? `日期：${fmtDateZh(k.peakDayDate)}` : "暂无活跃记录",
        ]);
      } else if (kind === "duration") {
        showTooltip(e, `最长任务活跃用时：${k.longestTaskFormatted}`, [
          k.longestTaskTitle ? `任务：${k.longestTaskTitle}` : "按单会话连续活跃间隔（≤30分钟）累计",
          k.longestTaskDate ? `日期：${fmtDateZh(k.longestTaskDate)}` : "",
        ].filter(Boolean));
      } else if (kind === "longestStreak") {
        showTooltip(e, `最长连续活跃 ${k.longestStreakDays} 天`, [
          `历史累计活跃天数：${k.activeDaysCount} 天`,
        ]);
      } else if (kind === "currentStreak") {
        showTooltip(e, `当前连续活跃 ${k.currentStreakDays} 天`, [
          `按本地时区 ${data.meta.timeZone} 统计`,
        ]);
      }
    });
    cell.addEventListener("mousemove", positionTooltip);
    cell.addEventListener("mouseleave", hideTooltip);
  });

  // Quota item tooltips
  document.querySelectorAll("[data-quota-idx]").forEach((el) => {
    const idx = Number(el.getAttribute("data-quota-idx"));
    const p = (state._quotaPills || [])[idx];
    if (!p) return;
    el.addEventListener("mouseenter", (e) => {
      const lines = [`剩余额度：${p.pct}%`];
      if (p.description) lines.push(p.description);
      if (p.resetTime) {
        try {
          const dt = new Date(p.resetTime);
          lines.push(`重置时间：${dt.toLocaleString("zh-CN", { timeZone: data.meta.timeZone })}`);
        } catch {
          // ignore
        }
      }
      showTooltip(e, `${p.groupName} · ${p.bucketName}`, lines);
    });
    el.addEventListener("mousemove", positionTooltip);
    el.addEventListener("mouseleave", hideTooltip);
  });

  // Heatmap dot tooltips
  document.querySelectorAll("[data-day-idx]").forEach((dot) => {
    const idx = Number(dot.getAttribute("data-day-idx"));
    const day = data.activity.days[idx];
    if (!day) return;
    dot.addEventListener("mouseenter", (e) => {
      const lines =
        day.tokens > 0
          ? [
              `总计：${fmtZh(day.tokens)} (${fmtExact(day.tokens)})`,
              `输入 ${fmtZh(day.inputTokens || 0)} · 缓存 ${fmtZh(day.cacheReadTokens || 0)} · 输出 ${fmtZh(day.outputTokens || 0)}`,
              `模型调用：${fmtExact(day.calls || 0)} 次`,
            ]
          : ["当日无 Token 消耗记录"];
      showTooltip(e, fmtDateZh(day.date), lines);
    });
    dot.addEventListener("mousemove", positionTooltip);
    dot.addEventListener("mouseleave", hideTooltip);
  });

  // Weekly bar tooltips
  document.querySelectorAll("[data-week-idx]").forEach((col) => {
    const idx = Number(col.getAttribute("data-week-idx"));
    const w = data.activity.weeks[idx];
    if (!w) return;
    col.addEventListener("mouseenter", (e) => {
      showTooltip(e, `${w.startDate} ~ ${w.endDate}`, [
        `本周消耗：${fmtZh(w.tokens)} (${fmtExact(w.tokens)})`,
        `调用次数：${fmtExact(w.calls)} 次`,
      ]);
    });
    col.addEventListener("mousemove", positionTooltip);
    col.addEventListener("mouseleave", hideTooltip);
  });

  // Cumulative hover tooltips
  document.querySelectorAll("[data-cum-idx]").forEach((rect) => {
    const idx = Number(rect.getAttribute("data-cum-idx"));
    const c = data.activity.cumulative[idx];
    if (!c) return;
    rect.addEventListener("mouseenter", (e) => {
      showTooltip(e, `截至 ${fmtDateZh(c.date)}`, [
        `${data.meta.year} 年累计：${fmtZh(c.total)} (${fmtExact(c.total)})`,
        `当周新增：+${fmtZh(c.delta)}`,
      ]);
    });
    rect.addEventListener("mousemove", positionTooltip);
    rect.addEventListener("mouseleave", hideTooltip);
  });
}

function closeModal() {
  $modalRoot.innerHTML = "";
}

function processAvatarBlobToDataUrl(blob) {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error("读取图片失败"));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error("图片格式不受支持"));
      img.onload = () => {
        const size = 192;
        const canvas = document.createElement("canvas");
        canvas.width = size;
        canvas.height = size;
        const ctx = canvas.getContext("2d");
        const side = Math.min(img.width, img.height);
        const sx = (img.width - side) / 2;
        const sy = (img.height - side) / 2;
        ctx.drawImage(img, sx, sy, side, side, 0, 0, size, size);
        resolve(canvas.toDataURL("image/jpeg", 0.86));
      };
      img.src = reader.result;
    };
    reader.readAsDataURL(blob);
  });
}

function openEditProfileModal() {
  const p = state.data?.profile;
  if (!p) return;
  let selectedColor = p.avatarColor || "#EAB81A";
  let draftAvatarDataUrl = p.avatarDataUrl || "";

  const swatches = AVATAR_PRESETS.map(
    (c) =>
      `<button type="button" class="swatch ${c.toLowerCase() === selectedColor.toLowerCase() ? "active" : ""}" data-color="${c}" style="background:${c}" aria-label="${c}"></button>`
  ).join("");

  const candidates = Array.isArray(p.candidates) ? p.candidates : [];
  const presetsHtml =
    candidates.length > 0
      ? `
        <div class="form-field">
          <label class="form-label">快速同步本机账号</label>
          <div class="preset-row">
            ${candidates
              .map(
                (c, i) =>
                  `<button type="button" class="preset-chip" data-preset-idx="${i}">${esc(c.label)}：${esc(c.displayName)} (${esc(c.handle)})</button>`
              )
              .join("")}
          </div>
        </div>
      `
      : "";

  $modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card" id="edit-modal-card" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div class="modal-title">编辑个人资料与头像</div>
          <button class="modal-close" id="modal-close" type="button">×</button>
        </div>
        <form id="edit-profile-form">
          ${presetsHtml}
          <div class="form-field">
            <label class="form-label">头像</label>
            <div class="avatar-edit-row">
              <div class="avatar-preview-sm" id="avatar-preview-sm" style="background:${esc(selectedColor)}">
                ${draftAvatarDataUrl ? `<img class="avatar-img" src="${esc(draftAvatarDataUrl)}" alt="头像预览" />` : esc(p.initials || "U")}
              </div>
              <div class="avatar-edit-actions">
                <div class="avatar-btn-row">
                  <button type="button" class="mini-pill" id="btn-upload-avatar">上传头像图片</button>
                  <button type="button" class="mini-pill ${draftAvatarDataUrl ? "" : "hidden"}" id="btn-clear-avatar">改用文字头像</button>
                  <input type="file" id="inp-avatar-file" accept="image/*" class="hidden" />
                </div>
                <div class="form-hint">支持选择本地图片，或直接按 ⌘V 粘贴 Google 头像截图。</div>
              </div>
            </div>
          </div>
          <div class="form-field">
            <label class="form-label">显示名称</label>
            <input class="form-input" id="inp-name" value="${esc(p.displayName)}" maxlength="40" required />
          </div>
          <div class="form-field">
            <label class="form-label">账号 / 邮箱 Handle</label>
            <input class="form-input" id="inp-handle" value="${esc(p.handle)}" maxlength="60" placeholder="例如 @username 或 you@gmail.com" required />
          </div>
          <div class="form-field">
            <label class="form-label">文字头像（未上传图片时显示，1–3 字）</label>
            <input class="form-input" id="inp-initials" value="${esc(p.initials)}" maxlength="3" required />
          </div>
          <div class="form-field">
            <label class="form-label">文字头像背景色</label>
            <div class="swatch-row">${swatches}</div>
          </div>
          <div class="form-hint">说明：Antigravity 插件沙盒出于隐私隔离不直接开放宿主 Google 登录昵称与头像，修改后将持久保存在本机。</div>
          <div class="modal-footer">
            <button class="btn-secondary" id="btn-reset-system" type="button" style="margin-right:auto;">恢复本机默认</button>
            <button class="btn-secondary" id="btn-cancel-modal" type="button">取消</button>
            <button class="btn-primary" type="submit">保存</button>
          </div>
        </form>
      </div>
    </div>
  `;

  function syncPreview() {
    const prev = document.getElementById("avatar-preview-sm");
    const clearBtn = document.getElementById("btn-clear-avatar");
    const initialsVal = document.getElementById("inp-initials")?.value.trim() || "U";
    if (!prev) return;
    prev.style.background = selectedColor;
    if (draftAvatarDataUrl) {
      prev.innerHTML = `<img class="avatar-img" src="${esc(draftAvatarDataUrl)}" alt="头像预览" />`;
      clearBtn?.classList.remove("hidden");
    } else {
      prev.textContent = initialsVal;
      clearBtn?.classList.add("hidden");
    }
  }

  async function handleImageFile(file) {
    if (!file || !file.type.startsWith("image/")) return;
    try {
      draftAvatarDataUrl = await processAvatarBlobToDataUrl(file);
      syncPreview();
      showToast("头像图片已载入，点击保存生效");
    } catch {
      showToast("头像图片解析失败");
    }
  }

  const onPaste = (e) => {
    const items = e.clipboardData?.items;
    if (!items) return;
    for (const item of items) {
      if (item.type.startsWith("image/")) {
        e.preventDefault();
        handleImageFile(item.getAsFile());
        return;
      }
    }
  };
  document.addEventListener("paste", onPaste);

  const cleanupClose = () => {
    document.removeEventListener("paste", onPaste);
    closeModal();
  };

  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop") cleanupClose();
  });
  document.getElementById("modal-close")?.addEventListener("click", cleanupClose);
  document.getElementById("btn-cancel-modal")?.addEventListener("click", cleanupClose);

  document.getElementById("btn-upload-avatar")?.addEventListener("click", () => {
    document.getElementById("inp-avatar-file")?.click();
  });
  document.getElementById("inp-avatar-file")?.addEventListener("change", (e) => {
    const file = e.target.files?.[0];
    if (file) handleImageFile(file);
  });
  document.getElementById("btn-clear-avatar")?.addEventListener("click", () => {
    draftAvatarDataUrl = "";
    syncPreview();
  });
  document.getElementById("inp-initials")?.addEventListener("input", syncPreview);

  document.querySelectorAll("[data-preset-idx]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const idx = Number(btn.getAttribute("data-preset-idx"));
      const c = candidates[idx];
      if (!c) return;
      document.getElementById("inp-name").value = c.displayName;
      document.getElementById("inp-handle").value = c.handle;
      document.getElementById("inp-initials").value = c.initials;
      if (c.avatarColor) selectedColor = c.avatarColor;
      if (c.avatarDataUrl) draftAvatarDataUrl = c.avatarDataUrl;
      syncPreview();
    });
  });

  document.querySelectorAll(".swatch").forEach((sw) => {
    sw.addEventListener("click", () => {
      selectedColor = sw.getAttribute("data-color") || "#EAB81A";
      document.querySelectorAll(".swatch").forEach((el) => el.classList.remove("active"));
      sw.classList.add("active");
      syncPreview();
    });
  });

  document.getElementById("btn-reset-system")?.addEventListener("click", async () => {
    cleanupClose();
    await saveProfilePatch({ resetToSystem: true });
  });

  document.getElementById("edit-profile-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const displayName = document.getElementById("inp-name").value;
    const handle = document.getElementById("inp-handle").value;
    const initials = document.getElementById("inp-initials").value;
    cleanupClose();
    await saveProfilePatch({
      displayName,
      handle,
      initials,
      avatarColor: selectedColor,
      avatarDataUrl: draftAvatarDataUrl,
    });
  });
}

function openAddSiteModal() {
  const p = state.data?.profile;
  if (!p) return;

  $modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div class="modal-title">添加精选站点</div>
          <button class="modal-close" id="modal-close" type="button">×</button>
        </div>
        <form id="add-site-form">
          <div class="form-field">
            <label class="form-label">站点名称</label>
            <input class="form-input" id="site-title" placeholder="例如：My Awesome App" maxlength="60" required />
          </div>
          <div class="form-field">
            <label class="form-label">站点网址</label>
            <input class="form-input" id="site-url" placeholder="https://example.com" maxlength="300" required />
          </div>
          <div class="form-field">
            <label class="form-label">一句话简介（可选）</label>
            <input class="form-input" id="site-desc" placeholder="展示在个人主页的作品介绍" maxlength="120" />
          </div>
          <div class="form-field">
            <label class="form-label">标签（可选）</label>
            <input class="form-input" id="site-badge" placeholder="例如：SaaS / AI 工具" maxlength="24" />
          </div>
          <div class="modal-footer">
            <button class="btn-secondary" id="btn-cancel-modal" type="button">取消</button>
            <button class="btn-primary" type="submit">添加</button>
          </div>
        </form>
      </div>
    </div>
  `;

  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop") closeModal();
  });
  document.getElementById("modal-close")?.addEventListener("click", closeModal);
  document.getElementById("btn-cancel-modal")?.addEventListener("click", closeModal);

  document.getElementById("add-site-form")?.addEventListener("submit", async (e) => {
    e.preventDefault();
    const title = document.getElementById("site-title").value.trim();
    const url = document.getElementById("site-url").value.trim();
    const description = document.getElementById("site-desc").value.trim();
    const badge = document.getElementById("site-badge").value.trim();
    if (!title || !url) return;
    const next = [...(p.showcase || []), { id: String(Date.now()), title, url, description, badge }];
    closeModal();
    await saveShowcaseList(next);
  });
}

function loadImageFromDataUrl(src) {
  return new Promise((resolve) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

async function drawShareCardDataUrl(data) {
  const W = 1400;
  const H = 820;
  const canvas = document.createElement("canvas");
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext("2d");
  const { profile, kpis, activity, meta } = data;

  // Clean Codex white background
  ctx.fillStyle = "#FFFFFF";
  ctx.fillRect(0, 0, W, H);

  // Avatar circle (photo or initials)
  const cx = W / 2;
  const cy = 124;
  const ar = 64;
  const avatarImg = profile.avatarDataUrl ? await loadImageFromDataUrl(profile.avatarDataUrl) : null;
  if (avatarImg) {
    ctx.save();
    ctx.beginPath();
    ctx.arc(cx, cy, ar, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(avatarImg, cx - ar, cy - ar, ar * 2, ar * 2);
    ctx.restore();
  } else {
    ctx.beginPath();
    ctx.arc(cx, cy, ar, 0, Math.PI * 2);
    ctx.fillStyle = profile.avatarColor || "#EAB81A";
    ctx.fill();
    ctx.fillStyle = "#FFFFFF";
    const initStr = profile.initials || "U";
    const initSize = isCjkInitials(initStr) ? 40 : 48;
    ctx.font = `500 ${initSize}px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(initStr, cx, cy + 2);
  }

  // Name & handle
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillStyle = "#111827";
  ctx.font = '600 34px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(profile.displayName || "User", cx, 224);
  ctx.fillStyle = "#8E8E93";
  ctx.font = '400 20px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(profile.handle || "", cx, 260);

  // 5-KPI rounded card
  const cardX = 110;
  const cardY = 304;
  const cardW = W - 220;
  const cardH = 116;
  ctx.beginPath();
  ctx.roundRect(cardX, cardY, cardW, cardH, 22);
  ctx.fillStyle = "#FFFFFF";
  ctx.fill();
  ctx.lineWidth = 2;
  ctx.strokeStyle = "#EAEAEA";
  ctx.stroke();

  const metrics = [
    [kpis.totalTokensFormatted, "累计 Token 数"],
    [kpis.peakDayTokensFormatted, "Token 用量峰值"],
    [kpis.longestTaskFormatted, "最长任务用时"],
    [`${kpis.longestStreakDays} 天`, "最长连续天数"],
    [`${kpis.currentStreakDays} 天`, "当前连续天数"],
  ];
  const colW = cardW / 5;
  metrics.forEach(([val, lbl], i) => {
    const mx = cardX + colW * i + colW / 2;
    ctx.fillStyle = "#111827";
    ctx.font = '600 26px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText(val, mx, cardY + 44);
    ctx.fillStyle = "#8E8E93";
    ctx.font = '400 18px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
    ctx.fillText(lbl, mx, cardY + 80);
  });

  // Activity section header
  ctx.textAlign = "left";
  ctx.fillStyle = "#111827";
  ctx.font = '600 22px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText(`Token 活动 (${meta.year})`, cardX, 478);

  // Circular dot heatmap
  const palette = ["#EBEEF2", "#B9E2FA", "#69C0F7", "#1D88E5", "#0B5394"];
  const cols = activity.numWeeks || 53;
  const gap = 6;
  const dotSize = (cardW - gap * (cols - 1)) / cols;
  const r = dotSize / 2;
  const startY = 508;

  for (let i = 0; i < activity.days.length; i++) {
    const day = activity.days[i];
    if (!day.inYear) continue;
    const col = Math.floor(i / 7);
    const row = i % 7;
    const dx = cardX + col * (dotSize + gap) + r;
    const dy = startY + row * (dotSize + gap) + r;
    ctx.beginPath();
    ctx.arc(dx, dy, r, 0, Math.PI * 2);
    ctx.fillStyle = palette[Math.max(0, Math.min(4, day.level))] || palette[0];
    ctx.fill();
  }

  // Month axis labels
  const axisY = startY + 7 * (dotSize + gap) + 22;
  ctx.fillStyle = "#8E8E93";
  ctx.font = '400 17px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  for (const m of activity.monthLabels || []) {
    const mx = cardX + m.weekIndex * (dotSize + gap);
    ctx.fillText(m.label, mx, axisY);
  }

  // Subtle footer
  ctx.fillStyle = "#A1A1AA";
  ctx.font = '400 16px -apple-system, BlinkMacSystemFont, "PingFang SC", sans-serif';
  ctx.fillText("Google Antigravity · Local Token Usage", cardX, H - 36);
  ctx.textAlign = "right";
  ctx.fillText(meta.todayLocal || "", cardX + cardW, H - 36);

  return canvas.toDataURL("image/png");
}

async function openShareModal() {
  if (!state.data) return;
  const dataUrl = await drawShareCardDataUrl(state.data);
  const { profile, kpis, meta } = state.data;
  const shareText = [
    `${profile.displayName} (${profile.handle}) 的 Antigravity Token 战报`,
    `• 累计 Token 数：${kpis.totalTokensFormatted} (${fmtExact(kpis.totalTokens)})`,
    `• 单日用量峰值：${kpis.peakDayTokensFormatted}${kpis.peakDayDate ? ` (${kpis.peakDayDate})` : ""}`,
    `• 最长任务用时：${kpis.longestTaskFormatted}`,
    `• 最长连续天数：${kpis.longestStreakDays} 天｜当前连续：${kpis.currentStreakDays} 天`,
    `• 统计日期：${meta.todayLocal}`,
  ].join("\n");

  $modalRoot.innerHTML = `
    <div class="modal-backdrop" id="modal-backdrop">
      <div class="modal-card share-modal" role="dialog" aria-modal="true">
        <div class="modal-header">
          <div class="modal-title">分享 Token 战报</div>
          <button class="modal-close" id="modal-close" type="button">×</button>
        </div>
        <img class="share-preview-img" src="${dataUrl}" alt="Token 用量分享卡片预览" />
        <div class="modal-footer">
          <button class="btn-secondary" id="btn-copy-summary" type="button">复制文字战报</button>
          <a class="btn-primary" id="btn-download-png" href="${dataUrl}" download="antigravity-token-usage-${esc(meta.todayLocal)}.png" style="display:inline-flex;align-items:center;text-decoration:none;">下载 PNG 卡片</a>
        </div>
      </div>
    </div>
  `;

  document.getElementById("modal-backdrop")?.addEventListener("click", (e) => {
    if (e.target.id === "modal-backdrop") closeModal();
  });
  document.getElementById("modal-close")?.addEventListener("click", closeModal);
  document.getElementById("btn-copy-summary")?.addEventListener("click", async () => {
    try {
      await navigator.clipboard.writeText(shareText);
      showToast("已复制战报文本");
    } catch {
      showToast("复制失败，请手动下载 PNG 卡片");
    }
  });
}

window.addEventListener("scroll", () => {
  document.getElementById("topbar")?.classList.toggle("scrolled", window.scrollY > 4);
});

window.__CODEX_UI__ = {
  receiveData(data) {
    receiveData(data);
  },
  applyTheme(theme) {
    if (!theme || theme === state.currentTheme) return;
    state.currentTheme = theme;
    if (state.data) render();
  },
  attachBridge(bridge) {
    mcpBridge = bridge;
    if (bridge?.hostContext?.timeZone) {
      state.hostTimeZone = bridge.hostContext.timeZone;
    }
    if (bridge?.hostContext?.theme) {
      state.currentTheme = bridge.hostContext.theme;
    }
    if (resolveBridgeReady) {
      resolveBridgeReady(bridge);
      resolveBridgeReady = null;
    }
    // Sync host theme/timeZone prefs in <1ms without triggering redundant 400-dir scan on fresh snapshots
    if (!state.didRevalidate) {
      state.didRevalidate = true;
      const shouldRevalidate = !state.data;
      if (shouldRevalidate) {
        const el = document.getElementById("loading-status-text");
        if (el) el.textContent = "正在汇总本地会话记录…";
      }
      fetchStats({
        revalidate: shouldRevalidate,
        silent: Boolean(state.data),
        timeZone: bridge?.hostContext?.timeZone,
        theme: bridge?.hostContext?.theme,
      });
    }
  },
};

// Stage-1 Instant Frame-0 Paint: render immediately from server-injected snapshot
// BEFORE the deferred @modelcontextprotocol/ext-apps module even starts parsing!
if (window.__INITIAL_DATA__ && window.__INITIAL_DATA__.kpis) {
  receiveData(window.__INITIAL_DATA__, { forceRender: true });
}
