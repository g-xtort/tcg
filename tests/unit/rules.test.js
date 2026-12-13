// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { computeScores, validateResultInput, standardRounds, REASONS } from '../../public/shared/rules.js';

describe('得点表（T03）', () => {
  const table = {
    castle: { win: [10, 1], draw: null },
    resign: { win: [10, 1], draw: null },
    foul: { win: [10, 0], draw: null },
    forfeit: { win: [10, 0], draw: null },
    deckout: { win: [7, 1], draw: [4, 4] },
    repetition: { win: [7, 1], draw: [4, 4] },
    timeout: { win: [6, 0], draw: [3, 3] },
  };
  for (const [reason, exp] of Object.entries(table)) {
    it(reason, () => {
      expect(computeScores(reason, 'A')).toEqual({ scoreA: exp.win[0], scoreB: exp.win[1] });
      expect(computeScores(reason, 'B')).toEqual({ scoreA: exp.win[1], scoreB: exp.win[0] });
      if (exp.draw) expect(computeScores(reason, 'draw')).toEqual({ scoreA: exp.draw[0], scoreB: exp.draw[1] });
      else expect(() => computeScores(reason, 'draw')).toThrow(/引き分け/);
    });
  }
  it('全理由を網羅している', () => expect(Object.keys(REASONS).sort()).toEqual(Object.keys(table).sort()));
  it('不正な入力を拒否', () => {
    expect(() => computeScores('xxx', 'A')).toThrow();
    expect(() => computeScores('castle', 'C')).toThrow();
  });
  it('参加者は反則・不戦勝を申告できない', () => {
    expect(() => validateResultInput({ reason: 'foul', outcome: 'A' }, { byPlayer: true })).toThrow();
    expect(() => validateResultInput({ reason: 'forfeit', outcome: 'A' }, { byPlayer: true })).toThrow();
    expect(validateResultInput({ reason: 'foul', outcome: 'A' })).toMatchObject({ scoreA: 10, scoreB: 0 });
  });
});

describe('回戦数（6.1, T17）', () => {
  it.each([[0, null], [1, 0], [2, 1], [3, 2], [4, 2], [5, 3], [8, 3], [9, 4], [16, 4], [17, 5], [32, 5], [33, 6], [64, 6], [65, null]])(
    '%i名 → %s', (n, r) => expect(standardRounds(n)).toBe(r));
});
