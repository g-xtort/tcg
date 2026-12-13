// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 得点・MWP・オポーネント・順位の全件計算（6.3）。管理者ブラウザで実行する純粋関数。
import { Fraction, cmpNullable } from './fraction.js';
import { BYE_REASON, PENALTY_TYPES, REASONS } from '../../shared/rules.js';

/**
 * 正規化済み大会データ（snapshot）の形:
 * players:   [{id, number, name, status}]
 * matches:   [{id, roundNumber, table, a, b, state, result: {reason, outcome, scoreA, scoreB} | null}]
 *            b === null は奇数による不戦勝（result.reason === 'bye'）
 * penalties: [{playerId, type}]
 * decisions: [{playerIds, order, rolls, reason}]  ダイス等による同率決着の記録
 */

function emptyRecord() {
  return {
    points: 0, wins: 0, losses: 0, draws: 0, byes: 0,
    forfeitWins: 0, forfeitLosses: 0, timeWins: 0, timeLosses: 0,
    realGames: 0, realPoints: 0, realOpponents: [], opponents: [],
  };
}

/** 確定済み対戦から各選手の記録を集計する。 */
export function collectRecords(players, matches, { uptoRound = Infinity } = {}) {
  const rec = new Map(players.map((p) => [p.id, emptyRecord()]));
  for (const m of matches) {
    if (m.roundNumber > uptoRound) continue;
    if (m.state !== 'confirmed' || !m.result) continue;
    const r = m.result;
    if (m.b === null || r.reason === BYE_REASON) {
      const ra = rec.get(m.a);
      if (!ra) continue;
      ra.points += r.scoreA;
      ra.byes += 1;
      continue;
    }
    const ra = rec.get(m.a);
    const rb = rec.get(m.b);
    if (!ra || !rb) continue;
    ra.points += r.scoreA;
    rb.points += r.scoreB;
    ra.opponents.push(m.b);
    rb.opponents.push(m.a);
    const forfeit = REASONS[r.reason]?.forfeit === true;
    const winA = r.outcome === 'A';
    const winB = r.outcome === 'B';
    if (r.outcome === 'draw') { ra.draws++; rb.draws++; }
    if (winA) { ra.wins++; rb.losses++; }
    if (winB) { rb.wins++; ra.losses++; }
    if (forfeit) {
      if (winA) { ra.forfeitWins++; rb.forfeitLosses++; }
      if (winB) { rb.forfeitWins++; ra.forfeitLosses++; }
      continue; // 不戦はMWP・オポーネントの対象外
    }
    if (r.reason === 'timeout') {
      if (winA) { ra.timeWins++; rb.timeLosses++; }
      if (winB) { rb.timeWins++; ra.timeLosses++; }
    }
    ra.realGames++; rb.realGames++;
    ra.realPoints += r.scoreA; rb.realPoints += r.scoreB;
    ra.realOpponents.push(m.b);
    rb.realOpponents.push(m.a);
  }
  return rec;
}

/** 罰則の重さ。比較は (最大重大度, 警告数, 注意数) の辞書式で小さいほど軽い。 */
export function penaltyKey(penalties, playerId) {
  let maxSev = 0, warnings = 0, cautions = 0;
  for (const p of penalties) {
    if (p.playerId !== playerId || p.voided) continue;
    const sev = PENALTY_TYPES[p.type]?.severity ?? 0;
    if (sev > maxSev) maxSev = sev;
    if (p.type === 'warning') warnings++;
    if (p.type === 'caution') cautions++;
  }
  return maxSev * 10000 + warnings * 100 + cautions;
}

/**
 * 罰則の累積ルール（注意2回で警告、警告後の注意または警告で失格）に照らした推奨。
 * 最終裁定は運営が行うため、表示・検証用の情報のみ返す。
 */
export function penaltyAdvice(penalties, playerId) {
  const list = penalties.filter((p) => p.playerId === playerId && !p.voided);
  if (list.some(p => p.type === 'disqualified' || p.type === 'expelled')) return { level: 'disqualified', message: '失格／退場処分が記録済み' };
  let cautions = 0, warned = false, pendingWarning = false;
  for (const p of list) {
    if (p.type === 'warning') {
      // 注意2回から提案された警告の確定を二重に加算しない。
      if (warned && !pendingWarning) return { level: 'suggest_dq', message: '累積により失格相当です（運営が裁定してください）' };
      warned = true; pendingWarning = false;
    } else if (p.type === 'caution') {
      if (warned) return { level: 'suggest_dq', message: '警告後の注意により失格相当です（運営が裁定してください）' };
      if (++cautions === 2) { warned = true; pendingWarning = true; }
    }
  }
  if (pendingWarning) return { level: 'suggest_warning', message: '注意2回：警告相当です（運営が裁定してください）' };
  return { level: 'none', message: '' };
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const s = new Set(a);
  return b.every((x) => s.has(x));
}

/**
 * 順位を計算する。
 * @param {object} data snapshot（players, matches, penalties, decisions）
 * @param {object} opts { uptoRound, cutoff: 同率解消対象の上位順位数(既定3) }
 */
export function computeStandings(data, { uptoRound = Infinity, cutoff = 3 } = {}) {
  const players = data.players;
  const records = collectRecords(players, data.matches, { uptoRound });
  const penalties = data.penalties ?? [];
  const decisions = data.decisions ?? [];

  const mwp = new Map();
  for (const p of players) {
    const r = records.get(p.id);
    mwp.set(p.id, r.realGames > 0 ? Fraction.of(r.realPoints, r.realGames * 10) : null);
  }

  const rows = players.map((p) => {
    const r = records.get(p.id);
    let opp = null;
    const oppMwps = r.realOpponents.map((id) => mwp.get(id)).filter((x) => x !== null);
    if (oppMwps.length > 0) {
      let sum = Fraction.of(0);
      for (const f of oppMwps) sum = sum.add(f);
      opp = sum.div(oppMwps.length);
    }
    return {
      playerId: p.id,
      number: p.number,
      name: p.name,
      status: p.status,
      points: r.points,
      mwp: mwp.get(p.id),
      opp,
      record: {
        wins: r.wins, losses: r.losses, draws: r.draws, byes: r.byes,
        forfeitWins: r.forfeitWins, forfeitLosses: r.forfeitLosses,
        timeWins: r.timeWins, timeLosses: r.timeLosses,
        realGames: r.realGames, realPoints: r.realPoints,
        opponents: r.opponents,
      },
      // 不戦勝数には奇数による不戦勝(bye)も含める（アプリ上の前提）
      tb: {
        timeWins: r.timeWins,
        timeLosses: r.timeLosses,
        forfeitWins: r.forfeitWins + r.byes,
        penalty: penaltyKey(penalties, p.id),
      },
      rank: null,
      tiedWith: 0,
      tiebreakApplied: null,
      needsDecision: false,
      oppUndefined: opp === null,
      decided: false,
    };
  });

  // 総得点降順 → オポーネント降順（未算出は末尾）
  rows.sort((x, y) => (y.points - x.points) || cmpNullable(y.opp, x.opp) || (x.number - y.number));

  const groups = [];
  for (const row of rows) {
    const last = groups[groups.length - 1];
    if (last && last[0].points === row.points && cmpNullable(last[0].opp, row.opp) === 0) last.push(row);
    else groups.push([row]);
  }

  const criteria = [
    { key: 'timeWins', label: '時間切れ勝利数' },
    { key: 'timeLosses', label: '時間切れ敗北数' },
    { key: 'forfeitWins', label: '不戦勝数' },
    { key: 'penalty', label: '罰則' },
  ];
  const unresolved = [];

  const resolve = (group, startRank, level) => {
    if (group.length === 1) {
      group[0].rank = startRank;
      return;
    }
    if (startRank > cutoff) {
      for (const r of group) { r.rank = startRank; r.tiedWith = group.length; }
      return;
    }
    if (level < criteria.length) {
      const c = criteria[level];
      const sorted = group.slice().sort((x, y) => (x.tb[c.key] - y.tb[c.key]) || (x.number - y.number));
      const subs = [];
      for (const r of sorted) {
        const last = subs[subs.length - 1];
        if (last && last[0].tb[c.key] === r.tb[c.key]) last.push(r);
        else subs.push([r]);
      }
      if (subs.length > 1) for (const r of group) r.tiebreakApplied ??= c.label;
      let rank = startRank;
      for (const sub of subs) {
        resolve(sub, rank, level + 1);
        rank += sub.length;
      }
      return;
    }
    // ダイス等による運営決着
    const ids = group.map((r) => r.playerId);
    const decision = decisions.find((d) => sameSet(d.playerIds, ids) && Array.isArray(d.order) && sameSet(d.order, ids));
    if (decision) {
      decision.order.forEach((id, idx) => {
        const r = group.find((x) => x.playerId === id);
        r.rank = startRank + idx;
        r.decided = true;
        r.tiebreakApplied = 'ダイス（運営記録）';
      });
      return;
    }
    for (const r of group) {
      r.rank = startRank;
      r.tiedWith = group.length;
      r.needsDecision = true;
    }
    unresolved.push({ startRank, playerIds: ids });
  };

  let rank = 1;
  for (const g of groups) {
    resolve(g, rank, 0);
    rank += g.length;
  }
  rows.sort((x, y) => (x.rank - y.rank) || (x.number - y.number));

  return {
    entries: rows,
    unresolved,
    undefinedOpp: rows.filter((r) => r.oppUndefined).map((r) => r.playerId),
  };
}

export function pct(f, digits = 2) {
  if (f === null || f === undefined) return null;
  return (f.toNumber() * 100).toFixed(digits);
}

/** サーバ保存・公開用の軽量な順位エントリに変換する（Fractionは分子/分母文字列で保持）。 */
export function toSnapshotEntries(standings) {
  return standings.entries.map((r) => ({
    playerId: r.playerId,
    rank: r.rank,
    points: r.points,
    mwp: r.mwp ? r.mwp.toJSON() : null,
    opp: r.opp ? r.opp.toJSON() : null,
    mwpPct: pct(r.mwp),
    oppPct: pct(r.opp),
    record: {
      wins: r.record.wins, losses: r.record.losses, draws: r.record.draws, byes: r.record.byes,
      forfeitWins: r.record.forfeitWins, forfeitLosses: r.record.forfeitLosses,
      timeWins: r.record.timeWins, timeLosses: r.record.timeLosses,
    },
    tiedWith: r.tiedWith,
    tiebreak: r.tiebreakApplied,
    needsDecision: r.needsDecision,
    status: r.status,
  }));
}
