// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { timerState, formatRemaining } from '../../public/shared/timer.js';
import { aggregateSeries } from '../../public/admin/engine/series.js';
import { penaltyAdvice } from '../../public/admin/engine/standings.js';

describe('永続タイマー', () => {
  const base = { duration_seconds: 1800, extension_seconds: 600, elapsed_ms: 0, started_at: '2026-12-13T00:00:00Z' };
  const start = Date.parse(base.started_at);
  it('再表示・終了宣言・追加時間終了を絶対時刻から計算する', () => {
    expect(timerState(base, start + 1799001)).toMatchObject({ phase: 'main', remainingSeconds: 1 });
    expect(timerState(base, start + 1800000)).toMatchObject({ phase: 'extension', remainingSeconds: 600 });
    expect(timerState(base, start + 2400000)).toMatchObject({ phase: 'ended', remainingSeconds: 0 });
    expect(formatRemaining(601)).toBe('10:01');
  });
  it('一時停止は時間が進まず、延長なしは試合時間終了で終了する', () => {
    expect(timerState({ ...base, elapsed_ms: 600000, started_at: null }, start + 9999999).remainingSeconds).toBe(1200);
    expect(timerState({ ...base, extension_seconds: 0 }, start + 1800000).phase).toBe('ended');
  });
});

describe('総合ランキング', () => {
  it('共通IDで集計し、同名の別人を分け、同率には同じポイントを付与する', () => {
    const rows = [
      { competitorId: 'a', name: '同名', eventId: '1', rank: 1 },
      { competitorId: 'b', name: '同名', eventId: '1', rank: 2 },
      { competitorId: 'a', name: '同名', eventId: '2', rank: 2 },
      { competitorId: 'b', name: '同名', eventId: '2', rank: 1 },
      { competitorId: 'c', name: '三人目', eventId: '2', rank: 1 },
      { competitorId: 'd', name: '圏外', eventId: '2', rank: 10 },
    ];
    const result = aggregateSeries(rows, [10, 7]);
    expect(result.map(p => [p.points, p.rank])).toEqual([[17, 1], [17, 1], [10, 3], [0, 4]]);
    expect(result[0].events).toHaveLength(2);
  });
});

describe('罰則の順序と累積', () => {
  const check = types => penaltyAdvice(types.map(type => ({ playerId: 'a', type })), 'a').level;
  it('注意からの警告を重複計上せず、警告後の注意で失格を提案する', () => {
    expect(check(['caution', 'warning'])).toBe('none');
    expect(check(['caution', 'caution'])).toBe('suggest_warning');
    expect(check(['caution', 'caution', 'warning'])).toBe('none');
    expect(check(['caution', 'caution', 'caution'])).toBe('suggest_dq');
    expect(check(['warning', 'caution'])).toBe('suggest_dq');
  });
});
