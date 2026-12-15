import { describe, expect, test } from 'bun:test';
import type { UsageLimit } from '../src/shared/types';
import { parseContextUsage, parseUsage, percentUsed, severityLevel } from '../src/shared/usage';

// The shape of a real `get_usage` answer from a Max account, reduced to the fields that matter.
const answer = {
  subscription_type: 'max',
  rate_limits_available: true,
  rate_limits: {
    five_hour: null,
    limits: [
      { kind: 'weekly_all', group: 'weekly', percent: 19, severity: 'normal', resets_at: '2026-12-13T11:00:00.252477+00:00', scope: null, is_active: true, percent_precise: 18.7 },
      {
        kind: 'weekly_scoped',
        group: 'weekly',
        percent: 35,
        severity: 'warning',
        resets_at: '2026-12-13T11:00:00.252607+00:00',
        scope: { model: { id: null, display_name: 'Fable' }, surface: null },
        is_active: false,
        percent_precise: 34.7,
        scope_key: 'fable',
      },
    ],
  },
};

describe('parseUsage', () => {
  test('gives one limit for all models and one for each model', () => {
    const usage = parseUsage(answer, 1000);
    expect(usage.fetchedAt).toBe(1000);
    expect(usage.limits).toEqual([
      { key: 'weekly_all', label: 'Tous les modèles', percent: 19, resetsAt: '2026-12-13T11:00:00.252477+00:00', severity: 'normal' },
      { key: 'weekly_scoped:Fable', label: 'Fable', percent: 35, resetsAt: '2026-12-13T11:00:00.252607+00:00', severity: 'warning' },
    ]);
  });

  test('puts all models first, whatever the order of the CLI', () => {
    const usage = parseUsage({ rate_limits: { limits: [...answer.rate_limits.limits].reverse() } });
    expect(usage.limits.map((l) => l.key)).toEqual(['weekly_all', 'weekly_scoped:Fable']);
  });

  test('shows one bar for each scoped limit, so that a new model limit appears by itself', () => {
    const extra = { kind: 'weekly_scoped', percent: 5, severity: 'normal', scope: { model: { display_name: 'Opus' } } };
    const usage = parseUsage({ rate_limits: { limits: [...answer.rate_limits.limits, extra] } });
    expect(usage.limits.map((l) => l.label)).toEqual(['Tous les modèles', 'Fable', 'Opus']);
  });

  test('is empty when the account has no plan limits', () => {
    expect(parseUsage({ rate_limits_available: false, rate_limits: { limits: answer.rate_limits.limits } }).limits).toEqual([]);
  });

  test('is empty when the answer has no list of limits', () => {
    expect(parseUsage({}).limits).toEqual([]);
    expect(parseUsage(null).limits).toEqual([]);
    expect(parseUsage({ rate_limits: { limits: 'x' } }).limits).toEqual([]);
  });

  test('skips a window that the app does not show', () => {
    const usage = parseUsage({ rate_limits: { limits: [{ kind: 'five_hour', percent: 50, severity: 'normal' }, answer.rate_limits.limits[0]] } });
    expect(usage.limits.map((l) => l.key)).toEqual(['weekly_all']);
  });

  test('skips an entry without a number for the percent, or a scoped entry without a model', () => {
    const usage = parseUsage({
      rate_limits: {
        limits: [
          { kind: 'weekly_all', percent: '19' },
          { kind: 'weekly_all', percent: NaN },
          { kind: 'weekly_scoped', percent: 10, scope: null },
          { kind: 'weekly_scoped', percent: 10, scope: { model: { display_name: null } } },
        ],
      },
    });
    expect(usage.limits).toEqual([]);
  });

  test('names a scoped limit with its scope key when there is no display name', () => {
    const usage = parseUsage({ rate_limits: { limits: [{ kind: 'weekly_scoped', percent: 1, scope_key: 'sonnet' }] } });
    expect(usage.limits[0]).toMatchObject({ label: 'sonnet', severity: 'normal' });
  });

  test('keeps the percent between 0 and 100', () => {
    const usage = parseUsage({ rate_limits: { limits: [{ kind: 'weekly_all', percent: 140 }, { kind: 'weekly_scoped', percent: -3, scope_key: 'a' }] } });
    expect(usage.limits.map((l) => l.percent)).toEqual([100, 0]);
  });
});

describe('percentUsed', () => {
  const limit = (percent: number): UsageLimit => ({ key: 'k', label: 'L', percent, severity: 'normal' });
  test('goes from 0 (nothing used) to 100 (nothing left)', () => {
    expect(percentUsed(limit(0))).toBe(0);
    expect(percentUsed(limit(19))).toBe(19);
    expect(percentUsed(limit(100))).toBe(100);
  });
  test('is a whole number', () => expect(percentUsed(limit(18.7))).toBe(19));
});

describe('severityLevel', () => {
  test('normal is the usual color', () => {
    expect(severityLevel('normal')).toBe('normal');
    expect(severityLevel('Normal')).toBe('normal');
    expect(severityLevel('')).toBe('normal');
  });
  test('a warning level gives the warning color', () => {
    expect(severityLevel('warning')).toBe('warning');
    expect(severityLevel('elevated')).toBe('warning');
  });
  test('a level for a limit that is almost reached gives the critical color', () => {
    expect(severityLevel('critical')).toBe('critical');
    expect(severityLevel('exceeded')).toBe('critical');
  });
});

describe('parseContextUsage', () => {
  // The fields that the CLI 2.1.347 gave to `get_context_usage` for a new conversation. The other fields are left out.
  const answer = { categories: [], totalTokens: 25133, maxTokens: 1000000, percentage: 3, model: 'claude-opus-5-5' };

  test('reads the total, the size of the window, the percent and the model', () => {
    expect(parseContextUsage(answer)).toEqual({ totalTokens: 25133, maxTokens: 1000000, percentage: 3, model: 'claude-opus-5-5' });
  });
  test('computes the percent when the CLI does not give it', () => {
    expect(parseContextUsage({ totalTokens: 250, maxTokens: 1000 })?.percentage).toBe(25);
  });
  test('is null without a total', () => {
    expect(parseContextUsage({})).toBeNull();
    expect(parseContextUsage(null)).toBeNull();
    expect(parseContextUsage({ totalTokens: 'x' })).toBeNull();
  });
});
