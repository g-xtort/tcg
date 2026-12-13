// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { computeStandings, penaltyAdvice } from '../../public/admin/engine/standings.js';
import { Fraction } from '../../public/admin/engine/fraction.js';
import { mkPlayers, mkMatch } from './helpers.js';

describe('MWP・オポーネント（T06）', () => {
  it('6.3の計算例：総得点21、MWP55%、オポーネント70%', () => {
    // p1: 本陣陥落勝(10) vs p2、山札切れ敗(1) vs p3、不戦勝(10)。p2 のMWP 60%、p3 のMWP 80% になるよう構成
    const data = {
      players: mkPlayers(6),
      matches: [
        mkMatch(1, 'p1', 'p2', 'castle', 'A'),     // p1 10 / p2 1
        mkMatch(2, 'p1', 'p3', 'deckout', 'B'),    // p1 1 / p3 7
        mkMatch(3, 'p1', null),                     // p1 bye 10
        // p2: 1 + 10 + 7 = 18/30 = 60%
        mkMatch(2, 'p2', 'p4', 'castle', 'A'),
        mkMatch(3, 'p2', 'p5', 'deckout', 'A'),
        // p3: 7 + 10 + ... = 7+10+7 = 24/30 = 80%
        mkMatch(1, 'p3', 'p6', 'castle', 'A'),
        mkMatch(3, 'p3', 'p4', 'deckout', 'A'),
      ],
    };
    const s = computeStandings(data);
    const p1 = s.entries.find((e) => e.playerId === 'p1');
    expect(p1.points).toBe(21);
    expect(p1.mwp.equals(Fraction.of(11, 20))).toBe(true);
    const p2 = s.entries.find((e) => e.playerId === 'p2');
    const p3 = s.entries.find((e) => e.playerId === 'p3');
    expect(p2.mwp.equals(Fraction.of(60, 100))).toBe(true);
    expect(p3.mwp.equals(Fraction.of(80, 100))).toBe(true);
    expect(p1.opp.equals(Fraction.of(70, 100))).toBe(true);
    expect(p1.record.byes).toBe(1);
  });

  it('不戦勝・不戦負のみは未算出でゼロ除算しない（T07）', () => {
    const data = {
      players: mkPlayers(3),
      matches: [mkMatch(1, 'p1', null), mkMatch(1, 'p2', 'p3', 'forfeit', 'A')],
    };
    const s = computeStandings(data);
    for (const e of s.entries) {
      expect(e.mwp).toBeNull();
      expect(e.opp).toBeNull();
    }
    expect(s.undefinedOpp.sort()).toEqual(['p1', 'p2', 'p3']);
    expect(s.entries.find((e) => e.playerId === 'p2').points).toBe(10);
    expect(s.entries.find((e) => e.playerId === 'p3').points).toBe(0);
  });

  it('不戦対戦はオポーネント平均から除外する', () => {
    const data = {
      players: mkPlayers(4),
      matches: [
        mkMatch(1, 'p1', 'p2', 'castle', 'A'),   // 実戦
        mkMatch(2, 'p1', 'p3', 'forfeit', 'A'),  // 不戦
        mkMatch(1, 'p3', 'p4', 'castle', 'A'),
      ],
    };
    const p1 = computeStandings(data).entries.find((e) => e.playerId === 'p1');
    expect(p1.points).toBe(20);
    expect(p1.mwp.equals(Fraction.of(1))).toBe(true);
    expect(p1.opp.equals(Fraction.of(1, 10))).toBe(true); // p2 のMWPのみ
  });

  it('丸め値ではなく厳密値で比較する', () => {
    const a = Fraction.of(1, 3).add(Fraction.of(1, 3)).add(Fraction.of(1, 3));
    expect(a.equals(Fraction.of(1))).toBe(true);
  });
});

describe('同率処理（T08）', () => {
  // 4名・総当たり風：全員同点同オポーネントになる構成
  function tiedData() {
    return {
      players: mkPlayers(4),
      matches: [
        mkMatch(1, 'p1', 'p2', 'deckout', 'draw'),
        mkMatch(1, 'p3', 'p4', 'deckout', 'draw'),
        mkMatch(2, 'p1', 'p3', 'deckout', 'draw'),
        mkMatch(2, 'p2', 'p4', 'deckout', 'draw'),
      ],
    };
  }

  it('得点・オポーネント同値は必要順位内でダイス待ち、圏外は同率', () => {
    const s = computeStandings(tiedData(), { cutoff: 1 });
    // 全員 8点、MWP 40%、オポーネント 40% → 1グループ
    expect(new Set(s.entries.map((e) => e.points))).toEqual(new Set([8]));
    expect(s.unresolved).toHaveLength(1);
    expect(s.entries.every((e) => e.rank === 1 && e.needsDecision)).toBe(true);
  });

  it('時間切れ勝利数が少ない選手を上位とする（必要順位内のみ）', () => {
    const data = {
      players: mkPlayers(4),
      matches: [
        mkMatch(1, 'p1', 'p2', 'timeout', 'draw'), // 3 / 3
        mkMatch(1, 'p3', 'p4', 'timeout', 'A'),    // 6 / 0
        mkMatch(2, 'p1', 'p4', 'timeout', 'draw'), // 3 / 3
        mkMatch(2, 'p3', 'p2', 'timeout', 'B'),    // 0 / 6
      ],
    };
    // p1, p3 とも 6点・オポーネント 30%。p3 は時間切れ勝利 1
    let s = computeStandings(data, { cutoff: 3 });
    expect(s.entries.map((e) => e.playerId)).toEqual(['p2', 'p1', 'p3', 'p4']);
    expect(s.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4]);
    expect(s.entries[1].tiebreakApplied).toBe('時間切れ勝利数');
    s = computeStandings(data, { cutoff: 1 });
    expect(s.entries.map((e) => e.rank)).toEqual([1, 2, 2, 4]);
  });

  it('罰則の軽い選手を上位とし、残りはダイス記録で決着', () => {
    const data = tiedData();
    data.penalties = [{ playerId: 'p2', type: 'caution' }];
    let s = computeStandings(data, { cutoff: 4 });
    // p2 は罰則があるため最下位、他3名はダイス待ち
    expect(s.entries.find((e) => e.playerId === 'p2').rank).toBe(4);
    expect(s.unresolved[0].playerIds.sort()).toEqual(['p1', 'p3', 'p4']);
    // ダイス決着を記録
    data.decisions = [{ playerIds: ['p1', 'p3', 'p4'], order: ['p4', 'p1', 'p3'], rolls: [[3, 6, 2]], reason: 'ダイス' }];
    s = computeStandings(data, { cutoff: 4 });
    expect(s.entries.map((e) => e.playerId)).toEqual(['p4', 'p1', 'p3', 'p2']);
    expect(s.entries.map((e) => e.rank)).toEqual([1, 2, 3, 4]);
    expect(s.unresolved).toHaveLength(0);
  });

  it('必要順位圏外の同率は同順位（競技順位）', () => {
    const data = tiedData();
    data.penalties = [{ playerId: 'p1', type: 'warning' }];
    const s = computeStandings(data, { cutoff: 0 });
    expect(s.entries.map((e) => e.rank)).toEqual([1, 1, 1, 1]);
    expect(s.unresolved).toHaveLength(0);
  });

  it('得点降順・オポーネント降順', () => {
    const data = {
      players: mkPlayers(4),
      matches: [
        mkMatch(1, 'p1', 'p2', 'castle', 'A'),
        mkMatch(1, 'p3', 'p4', 'timeout', 'A'),
      ],
    };
    const s = computeStandings(data);
    expect(s.entries.map((e) => e.playerId)).toEqual(['p1', 'p3', 'p2', 'p4']);
  });
});

describe('罰則の累積助言', () => {
  it('注意2回で警告相当、警告後の注意で失格相当', () => {
    expect(penaltyAdvice([{ playerId: 'x', type: 'caution' }, { playerId: 'x', type: 'caution' }], 'x').level).toBe('suggest_warning');
    expect(penaltyAdvice([{ playerId: 'x', type: 'warning' }, { playerId: 'x', type: 'caution' }], 'x').level).toBe('suggest_dq');
    expect(penaltyAdvice([{ playerId: 'x', type: 'warning' }, { playerId: 'x', type: 'warning' }], 'x').level).toBe('suggest_dq');
    expect(penaltyAdvice([{ playerId: 'x', type: 'caution' }], 'x').level).toBe('none');
  });
});
