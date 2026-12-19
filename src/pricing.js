// Verified official API pricing per 1M tokens (USD, December 2026)
// Gemini 4 rates: https://ai.google.dev/gemini-api/docs/pricing
// Claude 5.5 rates: https://www.anthropic.com/pricing (cached read = 0.05x input)

export const MODEL_RATES = [
  { match: "gemini-4-carbon", in: 4.0, cache: 0.2, out: 20.0, label: "Gemini 4 Carbon" },
  { match: "gemini-4-neon", in: 3.0, cache: 0.15, out: 15.0, label: "Gemini 4 Neon" },
  { match: "gemini-4-hydrogen", in: 1.5, cache: 0.075, out: 7.5, label: "Gemini 4 Hydrogen" },
  { match: "gemini-helium", in: 1.5, cache: 0.075, out: 7.5, label: "Gemini Helium" },
  { match: "gemini-3.8-flash", in: 0.75, cache: 0.075, out: 3.75, label: "Gemini 3.8 Flash" },
  { match: "gemini-3.7-flash", in: 0.75, cache: 0.075, out: 3.75, label: "Gemini 3.7 Flash" },
  { match: "gemini-3.6-flash", in: 0.75, cache: 0.075, out: 3.75, label: "Gemini 3.6 Flash" },
  { match: "gemini-3.5-flash-lite", in: 0.3, cache: 0.03, out: 1.5, label: "Gemini 3.5 Flash-Lite" },
  { match: "gemini-3.1-flash-lite", in: 0.3, cache: 0.03, out: 1.5, label: "Gemini 3.1 Flash-Lite" },
  { match: "claude-opus-5-5", in: 4.0, cache: 0.2, out: 20.0, label: "Claude Opus 5.5" },
  { match: "claude-opus", in: 4.0, cache: 0.2, out: 20.0, label: "Claude Opus" },
  { match: "claude-sonnet-5-5", in: 2.0, cache: 0.1, out: 10.0, label: "Claude Sonnet 5.5" },
  { match: "claude-sonnet", in: 2.0, cache: 0.1, out: 10.0, label: "Claude Sonnet" },
];

// Conservative baseline for internal/unlabeled steps (= Gemini 4 Hydrogen / Helium rate)
export const FALLBACK_RATE = { in: 1.5, cache: 0.075, out: 7.5, label: "Baseline (Hydrogen)" };

export const SUBSCRIPTION_PLANS = [
  { id: "free", name: "Free", monthlyUsd: 0 },
  { id: "plus", name: "Google AI Plus", monthlyUsd: 4.99 },
  { id: "pro", name: "Google AI Pro", monthlyUsd: 19.99 },
  { id: "ultra5", name: "Google AI Ultra 5x", monthlyUsd: 99.99 },
  { id: "ultra20", name: "Google AI Ultra 20x", monthlyUsd: 199.99 },
  { id: "custom", name: "Custom", monthlyUsd: null },
];

export const DEFAULT_PLAN_ID = "pro";

export function getModelRate(modelId) {
  const m = String(modelId || "").toLowerCase();
  if (!m || m === "unknown") return FALLBACK_RATE;
  for (const entry of MODEL_RATES) {
    if (m.includes(entry.match)) return entry;
  }
  return FALLBACK_RATE;
}

export function calcCostUsd(inputTokens, cacheReadTokens, outputTokens, modelId) {
  const r = getModelRate(modelId);
  return (
    ((Number(inputTokens) || 0) * r.in +
      (Number(cacheReadTokens) || 0) * r.cache +
      (Number(outputTokens) || 0) * r.out) /
    1e6
  );
}

export function calcCacheSavingsUsd(cacheReadTokens, modelId) {
  const r = getModelRate(modelId);
  const diff = Math.max(0, r.in - r.cache);
  return ((Number(cacheReadTokens) || 0) * diff) / 1e6;
}

export function resolvePlan(planId, customPlanUsd) {
  const found = SUBSCRIPTION_PLANS.find((p) => p.id === planId);
  if (found && found.id !== "custom") {
    return { id: found.id, name: found.name, monthlyUsd: found.monthlyUsd };
  }
  if (planId === "custom") {
    const num = Number(customPlanUsd);
    const safe = Number.isFinite(num) && num >= 0 && num <= 100000 ? num : 19.99;
    return { id: "custom", name: "Custom", monthlyUsd: safe };
  }
  const def = SUBSCRIPTION_PLANS.find((p) => p.id === DEFAULT_PLAN_ID);
  return { id: def.id, name: def.name, monthlyUsd: def.monthlyUsd };
}

export function formatUsd(amount) {
  const n = Number(amount) || 0;
  if (n >= 1000) {
    return `$${n.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  }
  if (n >= 10) return `$${n.toFixed(2)}`;
  if (n >= 0.01) return `$${n.toFixed(2)}`;
  if (n > 0) return `<$0.01`;
  return "$0.00";
}
