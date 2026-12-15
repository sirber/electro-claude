import { describe, expect, test } from 'bun:test';
import { formatDuration, formatTokens } from '../src/shared/format';

describe('formatDuration', () => {
  test('seconds', () => {
    expect(formatDuration(0)).toBe('0s');
    expect(formatDuration(4624)).toBe('5s');
    expect(formatDuration(59_400)).toBe('59s');
  });
  test('minutes and seconds', () => {
    expect(formatDuration(60_000)).toBe('1m 00s');
    expect(formatDuration(86_000)).toBe('1m 26s');
  });
  test('hours and minutes', () => {
    expect(formatDuration(3_600_000)).toBe('1h 00m');
    expect(formatDuration(3_725_000)).toBe('1h 02m');
  });
  test('a negative duration is 0 seconds', () => expect(formatDuration(-5000)).toBe('0s'));
});

describe('formatTokens', () => {
  test('under a thousand, the number as it is', () => {
    expect(formatTokens(0)).toBe('0');
    expect(formatTokens(950)).toBe('950');
  });
  test('thousands with one decimal', () => {
    expect(formatTokens(1000)).toBe('1.0k');
    expect(formatTokens(137_300)).toBe('137.3k');
  });
  test('millions with one decimal', () => expect(formatTokens(1_200_000)).toBe('1.2M'));
});
