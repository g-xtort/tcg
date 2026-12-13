// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 管理者画面の共有状態と小道具。
import { get } from '../shared/api.js';
import { badge } from '../shared/ui.js';
import { PLAYER_STATUS, MATCH_STATES, PENALTY_TYPES, reasonLabel, standardRounds } from '../shared/rules.js';
import { computeStandings } from './engine/standings.js';

export const store = {
  admin: null,
  events: [],
  eventId: null,
  snap: null,
  lastFetch: null,
  fetchError: null,
  listeners: new Set(),
  notify() { for (const fn of this.listeners) fn(); },
};

export async function refreshSnapshot({ full = false } = {}) {
  if (!store.eventId) return null;
  const eventId = store.eventId;
  const q = !full && store.snap ? `?since=${store.snap.revision}&draftVersions=${encodeURIComponent(store.snap.draftKey ?? '')}` : '';
  const data = await get(`/admin/events/${eventId}/snapshot${q}`);
  if (store.eventId !== eventId) return null;
  store.lastFetch = new Date();
  store.fetchError = null;
  if (!data.unchanged) {
    store.snap = data;
    store.notify();
  }
  return store.snap;
}

/** 計算直前に必ず最新の一貫したスナップショットを取得する（別々に読んだデータを混在させない）。 */
export async function freshSnapshot() {
  const eventId = store.eventId;
  const snap = await get(`/admin/events/${eventId}/snapshot`);
  if (eventId !== store.eventId) throw new Error('操作対象の大会が変更されました');
  store.snap = snap;
  store.lastFetch = new Date();
  store.notify();
  return store.snap;
}

export function engineData(snap) {
  return {
    players: snap.players,
    matches: snap.matches.filter((m) => !m.draft),
    penalties: snap.penalties,
    decisions: snap.decisions,
  };
}

export function liveStandings(snap, extra = {}) {
  const data = engineData(snap);
  return computeStandings({ ...data, ...extra }, { cutoff: snap.event.tiebreakTop });
}

export function playerMap(snap) {
  return new Map(snap.players.map((p) => [p.id, p]));
}

export function pname(snap, id) {
  if (!id) return '—';
  const p = snap.players.find((x) => x.id === id);
  return p ? `${p.number}. ${p.name}` : '(不明)';
}

export function statusBadge(status) {
  const kind = status === 'active' ? 'ok' : status === 'withdrawn' ? 'warn' : 'danger';
  return badge(PLAYER_STATUS[status] ?? status, kind);
}

export function matchBadge(m) {
  if (m.b === null) return badge('不戦勝（奇数）', 'info');
  const kind = { unreported: '', pending: 'warn', disputed: 'danger', confirmed: 'ok' }[m.state] ?? '';
  return badge(MATCH_STATES[m.state] ?? m.state, kind);
}

export function roundStateLabel(state) {
  return { draft: '下書き（非公開）', published: '公開中・結果受付', closed: '締切済み' }[state] ?? state;
}

export function roundBadge(state) {
  return badge(roundStateLabel(state), { draft: 'warn', published: 'info', closed: 'ok' }[state]);
}

export function eventStateLabel(state) {
  return { preparing: '準備中', running: '進行中', finished: '終了（順位確定）' }[state] ?? state;
}

export function resultText(snap, m) {
  if (!m.result) return '';
  const r = m.result;
  if (r.reason === 'bye') return '不戦勝 10点';
  const who = r.outcome === 'draw' ? '引き分け' : `${r.outcome === 'A' ? pname(snap, m.a) : pname(snap, m.b)} の勝ち`;
  return `${reasonLabel(r.reason)}・${who}（${r.scoreA} - ${r.scoreB}）`;
}

export function penaltyLabel(type) {
  return PENALTY_TYPES[type]?.label ?? type;
}

export function plannedRounds(snap) {
  if (snap.event.plannedRounds > 0) return snap.event.plannedRounds;
  if (snap.event.lockedRounds > 0) return snap.event.lockedRounds;
  return standardRounds(snap.players.filter((p) => p.status === 'active').length) ?? 0;
}

/** 回戦の進行状況を集計 */
export function roundProgress(snap, n) {
  const ms = snap.matches.filter((m) => m.roundNumber === n);
  const real = ms.filter((m) => m.b !== null);
  const count = (s) => real.filter((m) => m.state === s).length;
  return {
    total: real.length,
    confirmed: count('confirmed'),
    unreported: count('unreported'),
    pending: count('pending'),
    disputed: count('disputed'),
    bye: ms.find((m) => m.b === null) ?? null,
  };
}

export function latestRound(snap) {
  return snap.rounds.length ? snap.rounds[snap.rounds.length - 1] : null;
}

/** 次に作成すべき回戦番号（作成不可なら null） */
export function nextRoundNumber(snap) {
  if (snap.event.state === 'finished') return null;
  const last = latestRound(snap);
  if (!last) return 1;
  if (last.state === 'closed') return last.number + 1;
  return null;
}

export function joinUrl(eventId) {
  return `${location.origin}/player/?event=${encodeURIComponent(eventId)}`;
}

export function applicationUrl(eventId) {
  return `${location.origin}/apply/?event=${encodeURIComponent(eventId)}`;
}
