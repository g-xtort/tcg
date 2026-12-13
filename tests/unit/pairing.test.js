// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { generatePairings, validatePairing, buildHistory, pairKey } from '../../public/admin/engine/pairing.js';
import { computeStandings } from '../../public/admin/engine/standings.js';
import { computeScores } from '../../public/shared/rules.js';
import { createRng, randomInt } from '../../public/admin/engine/rng.js';
import { mkPlayers, mkMatch } from './helpers.js';

function toMatches(round, gen) {
  const ms = gen.pairs.map((p) => ({ id: `r${round}t${p.table}`, roundNumber: round, table: p.table, a: p.a, b: p.b, state: 'unreported', result: null }));
  if (gen.bye) ms.push(mkMatch(round, gen.bye, null));
  return ms;
}

// ランダムな結果で確定させる
function playRandom(ms, rng) {
  const reasons = ['castle', 'resign', 'deckout', 'repetition', 'timeout'];
  for (const m of ms) {
    if (m.b === null) continue;
    const reason = reasons[randomInt(rng, reasons.length)];
    const canDraw = ['deckout', 'repetition', 'timeout'].includes(reason);
    const outcome = canDraw && rng() < 0.2 ? 'draw' : rng() < 0.5 ? 'A' : 'B';
    m.state = 'confirmed';
    m.result = { reason, outcome, ...computeScores(reason, outcome) };
  }
  return ms;
}

function runTournament(n, rounds, seed, tableCount = Math.floor(n / 2)) {
  const players = mkPlayers(n);
  const rng = createRng(seed);
  let matches = [];
  const gens = [];
  for (let r = 1; r <= rounds; r++) {
    const gen = generatePairings({ players, matches, roundNumber: r, seed: seed * 31 + r, tableCount });
    const v = validatePairing(gen, { players, matches, roundNumber: r, tableCount });
    expect(v.errors).toEqual([]);
    gens.push(gen);
    matches = matches.concat(playRandom(toMatches(r, gen), rng));
  }
  return { players, matches, gens };
}

describe('第1回戦', () => {
  it('8名：4卓、重複なし（T01）', () => {
    const players = mkPlayers(8);
    const g = generatePairings({ players, matches: [], roundNumber: 1, seed: 1 });
    expect(g.pairs).toHaveLength(4);
    expect(g.bye).toBeNull();
    expect(g.pairs.map((p) => p.table)).toEqual([1, 2, 3, 4]);
    const ids = g.pairs.flatMap((p) => [p.a, p.b]);
    expect(new Set(ids).size).toBe(8);
  });

  it('7名：3卓＋不戦勝1名（T02）', () => {
    const g = generatePairings({ players: mkPlayers(7), matches: [], roundNumber: 1, seed: 2 });
    expect(g.pairs).toHaveLength(3);
    expect(g.bye).not.toBeNull();
    const ids = [...g.pairs.flatMap((p) => [p.a, p.b]), g.bye];
    expect(new Set(ids).size).toBe(7);
  });

  it('同じシードなら同じ組み合わせ、別シードなら（通常）異なる', () => {
    const players = mkPlayers(16);
    const a = generatePairings({ players, matches: [], roundNumber: 1, seed: 42 });
    const b = generatePairings({ players, matches: [], roundNumber: 1, seed: 42 });
    const c = generatePairings({ players, matches: [], roundNumber: 1, seed: 43 });
    expect(a.pairs).toEqual(b.pairs);
    expect(a.pairs).not.toEqual(c.pairs);
  });

  it('棄権・失格者を除外する（T09）', () => {
    const players = mkPlayers(6);
    players[0].status = 'withdrawn';
    players[1].status = 'disqualified';
    const g = generatePairings({ players, matches: [], roundNumber: 1, seed: 3 });
    const ids = g.pairs.flatMap((p) => [p.a, p.b]);
    expect(ids).not.toContain('p1');
    expect(ids).not.toContain('p2');
    expect(ids).toHaveLength(4);
  });

  it('2名：1卓', () => {
    const g = generatePairings({ players: mkPlayers(2), matches: [], roundNumber: 1, seed: 3 });
    expect(g.pairs).toHaveLength(1);
  });
});

describe('第2回戦以降（T04, T05）', () => {
  it('同得点同士を優先して組む', () => {
    const players = mkPlayers(8);
    const r1 = [
      mkMatch(1, 'p1', 'p2', 'castle', 'A'),
      mkMatch(1, 'p3', 'p4', 'castle', 'A'),
      mkMatch(1, 'p5', 'p6', 'castle', 'A'),
      mkMatch(1, 'p7', 'p8', 'castle', 'A'),
    ];
    const g = generatePairings({ players, matches: r1, roundNumber: 2, seed: 9 });
    const winners = new Set(['p1', 'p3', 'p5', 'p7']);
    for (const p of g.pairs) expect(winners.has(p.a)).toBe(winners.has(p.b));
    expect(g.rematches).toEqual([]);
    // 勝者グループが若い卓番号
    expect(winners.has(g.pairs[0].a)).toBe(true);
    expect(winners.has(g.pairs[1].a)).toBe(true);
  });

  it('単純な隣接ペアで再戦になる場合も別候補で回避する', () => {
    // 4名、1回戦 p1-p2, p3-p4、p1,p3 勝利。2回戦は p1-p3, p2-p4 が理想（再戦なし）
    // 3回戦：p1-p3 で p1 勝利、p2-p4 で p2 勝利 → 得点順 p1(20) p3(10)/p2(11)... 再戦なしの組は p1-p4, p2-p3 のみ
    const players = mkPlayers(4);
    const ms = [
      mkMatch(1, 'p1', 'p2', 'castle', 'A'),
      mkMatch(1, 'p3', 'p4', 'castle', 'A'),
      mkMatch(2, 'p1', 'p3', 'castle', 'A'),
      mkMatch(2, 'p2', 'p4', 'castle', 'A'),
    ];
    const g = generatePairings({ players, matches: ms, roundNumber: 3, seed: 5 });
    expect(g.rematches).toEqual([]);
    const keys = g.pairs.map((p) => pairKey(p.a, p.b)).sort();
    expect(keys).toEqual([pairKey('p1', 'p4'), pairKey('p2', 'p3')].sort());
  });

  it('再戦が不可避なら警告を出す', () => {
    // 4名で4回戦目：3回戦で全組合せ消化済み
    const players = mkPlayers(4);
    const ms = [
      mkMatch(1, 'p1', 'p2', 'castle', 'A'), mkMatch(1, 'p3', 'p4', 'castle', 'A'),
      mkMatch(2, 'p1', 'p3', 'castle', 'A'), mkMatch(2, 'p2', 'p4', 'castle', 'A'),
      mkMatch(3, 'p1', 'p4', 'castle', 'A'), mkMatch(3, 'p2', 'p3', 'castle', 'A'),
    ];
    const g = generatePairings({ players, matches: ms, roundNumber: 4, seed: 5 });
    expect(g.rematches).toHaveLength(2);
    expect(g.warnings.join()).toMatch(/再戦/);
  });

  it('不戦勝は未経験者の低得点側を優先', () => {
    const players = mkPlayers(5);
    const ms = [
      mkMatch(1, 'p1', 'p2', 'castle', 'A'),
      mkMatch(1, 'p3', 'p4', 'castle', 'A'),
      mkMatch(1, 'p5', null),
    ];
    const g = generatePairings({ players, matches: ms, roundNumber: 2, seed: 7 });
    expect(['p2', 'p4']).toContain(g.bye);
  });

  it('卓数不足を警告する', () => {
    const g = generatePairings({ players: mkPlayers(8), matches: [], roundNumber: 1, seed: 1, tableCount: 3 });
    expect(g.warnings.join()).toMatch(/卓数/);
  });
});

describe('大会全体シミュレーション', () => {
  it('8名3回戦・7名3回戦で再戦なし・不戦勝重複なし', () => {
    for (const n of [7, 8]) {
      for (let seed = 1; seed <= 30; seed++) {
        const { matches } = runTournament(n, 3, seed);
        const h = buildHistory(matches, 99);
        for (const v of h.met.values()) expect(v).toBe(1);
        for (const v of h.byes.values()) expect(v).toBe(1);
      }
    }
  });

  it('64名・32卓・6回戦を処理でき、各回の計算が5秒以内（T16）', () => {
    const t0 = performance.now();
    const { players, matches, gens } = runTournament(64, 6, 2026);
    const elapsed = performance.now() - t0;
    expect(gens.every((g) => g.pairs.length === 32)).toBe(true);
    expect(gens.reduce((s, g) => s + g.rematches.length, 0)).toBe(0);
    const s = computeStandings({ players, matches }, { cutoff: 3 });
    expect(s.entries).toHaveLength(64);
    expect(elapsed / 6).toBeLessThan(5000);
  });

  it('63名（奇数）6回戦で毎回1名だけ不戦勝', () => {
    const { gens } = runTournament(63, 6, 77);
    for (const g of gens) {
      expect(g.bye).not.toBeNull();
      expect(g.pairs).toHaveLength(31);
    }
    expect(new Set(gens.map((g) => g.bye)).size).toBe(6);
  });
});

describe('validatePairing', () => {
  it('重複・自己対戦・欠落・棄権者を検出（T31相当のクライアント検証）', () => {
    const players = mkPlayers(4);
    players[3].status = 'withdrawn';
    const v = validatePairing(
      { pairs: [{ table: 1, a: 'p1', b: 'p1' }, { table: 1, a: 'p2', b: 'p4' }], bye: null },
      { players, matches: [], roundNumber: 1 });
    expect(v.errors.join('\n')).toMatch(/自己対戦/);
    expect(v.errors.join('\n')).toMatch(/重複/);
    expect(v.errors.join('\n')).toMatch(/参加中でない/);
    expect(v.errors.join('\n')).toMatch(/割り当てのない/);
  });
});
