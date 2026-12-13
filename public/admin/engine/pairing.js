// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// スイスドローの組み合わせ生成（7章・アプリ独自の提案仕様）。
// 第1回戦：シード付き無作為。第2回戦以降：重み付き完全マッチングによる全体最適化。
// 優先順位（辞書式）：再戦組数最小 → 不戦勝の重複回避 → 得点差（二乗和）最小 → シード付き乱数。
import { maxWeightMatching } from './blossom.js';
import { collectRecords } from './standings.js';
import { createRng, randomInt, shuffle } from './rng.js';

const ACTIVE = 'active';

/** 確定済み・公開済みの過去対戦から対戦回数と不戦勝(奇数)回数を数える。 */
export function buildHistory(matches, beforeRound) {
  const met = new Map(); // "a|b" -> 回数
  const byes = new Map();
  for (const m of matches) {
    if (m.roundNumber >= beforeRound) continue;
    if (m.b === null) {
      byes.set(m.a, (byes.get(m.a) ?? 0) + 1);
      continue;
    }
    const k = pairKey(m.a, m.b);
    met.set(k, (met.get(k) ?? 0) + 1);
  }
  return { met, byes };
}

export function pairKey(a, b) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * @param {object} p
 * @param {Array} p.players  [{id, number, name, status}]
 * @param {Array} p.matches  過去回戦の対戦（standings.js と同じ形）
 * @param {number} p.roundNumber 生成する回戦番号
 * @param {number} p.seed 乱数シード
 * @param {number} [p.tableCount] 使用可能な卓数（超過時は警告）
 */
export function generatePairings({ players, matches, roundNumber, seed, tableCount = Infinity }) {
  const rng = createRng(seed);
  const active = players.filter((p) => p.status === ACTIVE);
  const warnings = [];
  if (active.length === 0) throw new Error('参加中の選手がいません');

  const history = buildHistory(matches, roundNumber);
  const records = collectRecords(players, matches.filter((m) => m.roundNumber < roundNumber));
  const points = (id) => records.get(id)?.points ?? 0;
  const byesOf = (id) => history.byes.get(id) ?? 0;
  const metCount = (a, b) => history.met.get(pairKey(a, b)) ?? 0;

  let pairs = [];
  let bye = null;
  const hasHistory = matches.some((m) => m.roundNumber < roundNumber);

  if (!hasHistory) {
    // 第1回戦：無作為。奇数なら末尾の1名を不戦勝。
    const order = shuffle(active.map((p) => p.id), rng);
    if (order.length % 2 === 1) bye = order.pop();
    for (let i = 0; i < order.length; i += 2) pairs.push([order[i], order[i + 1]]);
  } else {
    const ids = active.map((p) => p.id);
    const odd = ids.length % 2 === 1;
    const n = ids.length + (odd ? 1 : 0);
    const dummy = odd ? ids.length : -1; // 不戦勝を表す仮想頂点
    const m = n / 2;

    // 辞書式の優先順位を整数重みの桁で表現する
    const randMax = 99;
    const unitScore = randMax * m + 1;
    let maxPts = 0;
    for (const id of ids) maxPts = Math.max(maxPts, points(id));
    const scoreTierMax = m * maxPts * maxPts * unitScore;
    const unitBye = scoreTierMax + unitScore; // > 得点差 + 乱数の総和
    let maxByes = 0;
    for (const id of ids) maxByes = Math.max(maxByes, byesOf(id));
    const unitRematch = (maxByes + 1) * unitBye; // > 不戦勝 + 下位層の総和

    const edges = [];
    const costs = [];
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const d = points(ids[i]) - points(ids[j]);
        const cost = (metCount(ids[i], ids[j]) > 0 ? 1 : 0) * unitRematch + d * d * unitScore + randomInt(rng, randMax + 1);
        edges.push([i, j]);
        costs.push(cost);
      }
      if (odd) {
        // 不戦勝：過去の不戦勝が少なく、得点の低い選手を優先（0点の仮想相手との得点差として評価）
        const pt = points(ids[i]);
        const cost = byesOf(ids[i]) * unitBye + pt * pt * unitScore + randomInt(rng, randMax + 1);
        edges.push([i, dummy]);
        costs.push(cost);
      }
    }
    const maxCost = Math.max(...costs);
    const C = maxCost + 1;
    if ((C * 2) * m > Number.MAX_SAFE_INTEGER / 4) throw new Error('重みが大きすぎます');
    const weighted = edges.map(([i, j], k) => [i, j, C - costs[k]]);
    const mate = maxWeightMatching(weighted, true);
    for (let i = 0; i < ids.length; i++) {
      const j = mate[i];
      if (j === -1) throw new Error('完全マッチングを構成できませんでした');
      if (j === dummy) bye = ids[i];
      else if (i < j) pairs.push([ids[i], ids[j]]);
    }
  }

  // 席A/B：得点の高い方をA（同点は乱数）
  pairs = pairs.map(([a, b]) => {
    const pa = points(a), pb = points(b);
    if (pa > pb || (pa === pb && rng() < 0.5)) return [a, b];
    return [b, a];
  });

  // 卓番号：上位得点帯から若い番号
  const tieKey = new Map(pairs.map((pr) => [pairKey(pr[0], pr[1]), rng()]));
  pairs.sort((x, y) => {
    const hx = Math.max(points(x[0]), points(x[1])), hy = Math.max(points(y[0]), points(y[1]));
    if (hx !== hy) return hy - hx;
    const sx = points(x[0]) + points(x[1]), sy = points(y[0]) + points(y[1]);
    if (sx !== sy) return sy - sx;
    return tieKey.get(pairKey(x[0], x[1])) - tieKey.get(pairKey(y[0], y[1]));
  });
  const result = pairs.map(([a, b], idx) => ({ table: idx + 1, a, b }));

  const rematches = result.filter((p) => metCount(p.a, p.b) > 0);
  if (rematches.length) warnings.push(`再戦が ${rematches.length} 組発生します（回避不能）。運営の承認が必要です。`);
  if (bye && byesOf(bye) > 0) warnings.push('全員が不戦勝経験済みのため、不戦勝回数の少ない選手を割り当てました。運営確認が必要です。');
  if (result.length > tableCount) warnings.push(`卓数が不足しています（必要 ${result.length} 卓 / 設定 ${tableCount} 卓）`);

  return {
    roundNumber,
    seed,
    pairs: result,
    bye,
    rematches: rematches.map((p) => ({ a: p.a, b: p.b, times: metCount(p.a, p.b) })),
    warnings,
    scoreDiffSum: result.reduce((s, p) => s + Math.abs(points(p.a) - points(p.b)), 0),
  };
}

/**
 * 手動修正を含む組み合わせの制約検証（公開前・UIとテスト用）。
 * errors があれば公開不可、warnings は運営承認で公開可。
 */
export function validatePairing({ pairs, bye }, { players, matches, roundNumber, tableCount = Infinity }) {
  const errors = [];
  const warnings = [];
  const status = new Map(players.map((p) => [p.id, p.status]));
  const seen = new Set();
  const tables = new Set();
  const use = (id) => {
    if (!status.has(id)) errors.push(`未登録の選手: ${id}`);
    else if (status.get(id) !== ACTIVE) errors.push(`参加中でない選手が含まれています: ${id}`);
    if (seen.has(id)) errors.push(`同じ選手が重複しています: ${id}`);
    seen.add(id);
  };
  for (const p of pairs) {
    if (p.a === p.b) errors.push(`自己対戦: ${p.a}`);
    use(p.a);
    use(p.b);
    if (!Number.isInteger(p.table) || p.table < 1) errors.push(`卓番号が不正です: ${p.table}`);
    if (tables.has(p.table)) errors.push(`卓番号が重複しています: ${p.table}`);
    tables.add(p.table);
  }
  if (bye !== null && bye !== undefined) use(bye);
  const activeIds = players.filter((p) => p.status === ACTIVE).map((p) => p.id);
  const missing = activeIds.filter((id) => !seen.has(id));
  if (missing.length) errors.push(`割り当てのない参加中の選手がいます: ${missing.join(', ')}`);
  if (activeIds.length % 2 === 0 && bye) errors.push('偶数人数では不戦勝を設定できません');
  if (activeIds.length % 2 === 1 && !bye) errors.push('奇数人数では不戦勝が1名必要です');
  if (pairs.length > tableCount) errors.push(`卓数が不足しています（必要 ${pairs.length} / 設定 ${tableCount}）`);
  for (const t of tables) if (t > tableCount) errors.push(`卓番号 ${t} が設定卓数を超えています`);

  const history = buildHistory(matches, roundNumber);
  for (const p of pairs) {
    const times = history.met.get(pairKey(p.a, p.b)) ?? 0;
    if (times > 0) warnings.push(`再戦: 卓${p.table}（${times}回目の対戦済み）`);
  }
  if (bye && (history.byes.get(bye) ?? 0) > 0) warnings.push('不戦勝の再割当があります');
  return { errors: [...new Set(errors)], warnings };
}
