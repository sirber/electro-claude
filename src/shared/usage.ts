import type { ContextUsage, Usage, UsageLimit } from './types';

/**
 * Turn the answer of the CLI to a `get_usage` control request into the limits that the app shows.
 * The answer has `rate_limits.limits`, a list of windows. The app shows the weekly limit of all
 * models (`weekly_all`) and the weekly limit of each model (`weekly_scoped`).
 * With `rate_limits_available: false` (an API key, for example), the list is empty.
 */
export function parseUsage(response: any, now = Date.now()): Usage {
  const raw = response?.rate_limits?.limits;
  if (response?.rate_limits_available === false || !Array.isArray(raw)) return { limits: [], fetchedAt: now };

  const limits: UsageLimit[] = [];
  for (const l of raw) {
    if (typeof l?.percent !== 'number' || !Number.isFinite(l.percent)) continue;
    let key: string;
    let label: string;
    if (l.kind === 'weekly_all') {
      key = 'weekly_all';
      label = 'Tous les modèles';
    } else if (l.kind === 'weekly_scoped') {
      const model = l.scope?.model?.display_name ?? l.scope_key;
      if (typeof model !== 'string' || !model) continue;
      key = `weekly_scoped:${model}`;
      label = model;
    } else {
      continue;
    }
    limits.push({
      key,
      label,
      percent: Math.min(100, Math.max(0, l.percent)),
      resetsAt: typeof l.resets_at === 'string' ? l.resets_at : undefined,
      severity: typeof l.severity === 'string' ? l.severity : 'normal',
    });
  }
  // "All models" first, then the models in the order of the CLI.
  limits.sort((a, b) => Number(b.key === 'weekly_all') - Number(a.key === 'weekly_all'));
  return { limits, fetchedAt: now };
}

/** The part of the limit that is used, from 0 to 100. At 100, nothing is left. */
export function percentUsed(limit: UsageLimit): number {
  return Math.round(limit.percent);
}

/** "normal" for the usual color, "warning" when the limit is close, "critical" when it is almost reached. */
export function severityLevel(severity: string): 'normal' | 'warning' | 'critical' {
  const s = severity.toLowerCase();
  if (s === 'normal' || s === '') return 'normal';
  if (/crit|danger|error|exceed|reached|blocked/.test(s)) return 'critical';
  return 'warning';
}

/** Read the answer of the CLI to a `get_context_usage` control request. Null when it has no total. */
export function parseContextUsage(response: any): ContextUsage | null {
  if (typeof response?.totalTokens !== 'number' || !Number.isFinite(response.totalTokens)) return null;
  const max = typeof response.maxTokens === 'number' && response.maxTokens > 0 ? response.maxTokens : 0;
  return {
    totalTokens: response.totalTokens,
    maxTokens: max,
    percentage: typeof response.percentage === 'number' ? response.percentage : max ? Math.round((response.totalTokens / max) * 100) : 0,
    model: typeof response.model === 'string' ? response.model : undefined,
  };
}
