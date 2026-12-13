// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 順位：全件再計算した暫定順位、同率処理（ダイス記録）、最終順位確定、CSV・印刷。
import { newKey, post } from '../../shared/api.js';
import { badge, confirmDialog, downloadFile, fmtDateTime, h, mount, toCsv, toast } from '../../shared/ui.js';
import { refreshNow, rerender, showError } from '../app.js';
import { freshSnapshot, latestRound, liveStandings, plannedRounds, pname, statusBadge, store } from '../common.js';
import { pct, toSnapshotEntries } from '../engine/standings.js';

// グループごとのダイス記録：key -> rolls[level][playerId] = 出目
const dice = new Map();
let diceContext = null;
const gkey = (ids) => [...ids].sort().join('|');

/** 出目から順序を決める。同値の選手のみ次の振り直しが必要。 */
export function resolveDice(ids, rolls) {
  const order = [];
  const needs = [];
  const part = (group, level) => {
    if (group.length === 1) { order.push(group[0]); return; }
    const lv = rolls[level] ?? {};
    if (group.some((id) => !Number.isInteger(lv[id]))) {
      needs.push({ ids: group, level });
      order.push(...group);
      return;
    }
    const byVal = new Map();
    for (const id of group) byVal.set(lv[id], [...(byVal.get(lv[id]) ?? []), id]);
    for (const v of [...byVal.keys()].sort((a, b) => b - a)) part(byVal.get(v), level + 1);
  };
  part(ids, 0);
  return { order, needs, complete: needs.length === 0 };
}

function decisionsFromDice(unresolved) {
  const out = [];
  for (const g of unresolved) {
    const rec = dice.get(gkey(g.playerIds));
    if (!rec) continue;
    const r = resolveDice(g.playerIds, rec);
    if (r.complete) out.push({ playerIds: g.playerIds, order: r.order, rolls: rec, reason: '実物の6面ダイスによる決着（運営記録）' });
  }
  return out;
}

export function renderStandings(main) {
  const snap = store.snap;
  const ev = snap.event;
  const context = ev.id + ':' + snap.revision;
  if (diceContext !== context) { dice.clear(); diceContext = context; }
  const finished = ev.state === 'finished';
  const base = liveStandings(snap);
  const decisions = finished ? [] : decisionsFromDice(base.unresolved);
  const st = decisions.length ? liveStandings(snap, { decisions: [...snap.decisions, ...decisions] }) : base;
  const last = latestRound(snap);
  const allClosed = last && last.state === 'closed';
  const planned = plannedRounds(snap);
  const done = snap.rounds.filter((r) => r.state === 'closed').length;
  const latestSnap = snap.rankings[0] ?? null;
  const editing = !finished && base.unresolved.length > 0;

  const table = h('table', {},
    h('thead', {}, h('tr', {},
      h('th', { class: 'num' }, '順位'), h('th', { class: 'num' }, '番号'), h('th', {}, '名前'), h('th', { class: 'hide-sm' }, '状態'),
      h('th', { class: 'num' }, '総得点'), h('th', { class: 'num' }, '勝-敗-分'), h('th', { class: 'num hide-sm' }, '不戦勝'),
      h('th', { class: 'num hide-sm' }, 'MWP'), h('th', { class: 'num' }, 'オポーネント'), h('th', {}, '備考'),
    )),
    h('tbody', {}, st.entries.map((e) => h('tr', { class: e.status === 'active' ? '' : 'dim' },
      h('td', { class: 'num' }, e.rank, e.tiedWith > 1 ? '（同率）' : ''),
      h('td', { class: 'num' }, e.number),
      h('td', {}, e.name),
      h('td', { class: 'hide-sm' }, statusBadge(e.status)),
      h('td', { class: 'num' }, e.points),
      h('td', { class: 'num' }, `${e.record.wins}-${e.record.losses}-${e.record.draws}`),
      h('td', { class: 'num hide-sm' }, e.record.byes + e.record.forfeitWins),
      h('td', { class: 'num hide-sm' }, e.mwp ? `${pct(e.mwp)}%` : '未算出'),
      h('td', { class: 'num' }, e.opp ? `${pct(e.opp)}%` : '未算出'),
      h('td', {},
        e.needsDecision ? badge('要ダイス決着', 'danger') : null,
        e.decided ? badge('ダイス決着', 'info') : null,
        e.tiebreakApplied && !e.decided ? h('small', {}, `同率→${e.tiebreakApplied}`) : null,
        e.oppUndefined ? badge('実戦なし・運営裁定', 'warn') : null,
      ),
    ))),
  );

  mount(main,
    h('div', { class: 'card', dataset: { editing: editing && dice.size ? '1' : '' } },
      h('div', { class: 'row between' },
        h('h1', {}, finished ? '最終順位' : '暫定順位'),
        h('div', { class: 'row no-print' },
          h('button', { class: 'small', onclick: () => exportCsv(st) }, 'CSV'),
          h('button', { class: 'small', onclick: () => window.print() }, '印刷'),
        ),
      ),
      h('p', { class: 'muted' }, finished
        ? `確定日時 ${fmtDateTime(ev.finishedAt)}・ルール ${ev.ruleVersion}`
        : `確定済みの全結果から再計算した値です（途中順位は暫定）。総得点 → オポーネント（相手の実戦MWP平均）の順。上位${ev.tiebreakTop}位に関わる同率は 時間切れ勝利数 → 時間切れ敗北数 → 不戦勝数 → 罰則 の少ない順、なお同じ場合はダイス。`),
      latestSnap ? h('p', { class: 'muted' }, `参加者へ公開中：第${latestSnap.roundNumber}回戦終了時点（${fmtDateTime(latestSnap.publishedAt)}）`,
        latestSnap.invalidatedAt ? badge('結果訂正により無効（再公開が必要）', 'warn') : null) : null,
      st.undefinedOpp.length ? h('div', { class: 'notice warn' }, `実戦がない選手（不戦勝・不戦敗のみ）はMWP・オポーネントが未算出です：${st.undefinedOpp.map((id) => pname(snap, id)).join('、')}。順位への扱いは運営で裁定してください。`) : null,
      h('div', { class: 'table-wrap' }, table),
    ),
    !finished && latestSnap?.invalidatedAt && allClosed ? h('div', { class: 'card no-print' },
      h('h2', {}, '暫定順位の再公開'),
      h('p', {}, '締切後の結果訂正により、公開中の順位が無効になっています。'),
      h('button', { class: 'primary', onclick: republish }, '再集計して公開'),
    ) : null,
    !finished ? finishCard(snap, base, st, { allClosed, planned, done }) : null,
  );
}

function finishCard(snap, base, st, { allClosed, planned, done }) {
  const ev = snap.event;
  const context = ev.id + ':' + snap.revision;
  if (diceContext !== context) { dice.clear(); diceContext = context; }
  const active = snap.players.filter((p) => p.status === 'active').length;
  const canFinish = (allClosed || (snap.rounds.length === 0 && active === 1)) && snap.event.state !== 'finished';
  const groups = canFinish ? base.unresolved.map((g) => diceGroup(snap, g)) : [];
  const remaining = st.unresolved.length;
  return h('div', { class: 'card no-print' },
    h('h2', {}, '最終順位の確定'),
    !canFinish ? h('p', { class: 'muted' }, '全ての回戦を締切ると確定できます。') : null,
    canFinish && planned > 0 && done < planned ? h('div', { class: 'notice warn' }, `予定回戦数 ${planned} のうち ${done} 回戦が終了しています。予定より早く終了する場合のみ確定してください。`) : null,
    base.unresolved.length ? h('div', {},
      h('p', {}, `上位${ev.tiebreakTop}位に関わる同率が ${base.unresolved.length} 組あります。実物の6面ダイスを振り、出目を入力してください（同値の選手のみ振り直し）。`),
      groups,
    ) : h('p', { class: 'muted' }, '必要順位内の同率はありません。'),
    h('div', { class: 'row' },
      h('button', { class: 'primary', disabled: !canFinish || remaining > 0, onclick: () => finish(planned, done) }, '最終順位を確定して公開'),
      remaining > 0 ? h('small', { class: 'muted' }, `未決着 ${remaining} 組`) : null,
    ),
  );
}

function diceGroup(snap, g) {
  const k = gkey(g.playerIds);
  if (!dice.has(k)) dice.set(k, []);
  const rolls = dice.get(k);
  const r = resolveDice(g.playerIds, rolls);
  const maxLevel = Math.max(rolls.length, ...r.needs.map((n) => n.level + 1));
  const need = new Set(r.needs.flatMap((n) => n.ids.map((id) => `${id}@${n.level}`)));
  const input = (id, level) => {
    const has = Number.isInteger(rolls[level]?.[id]);
    if (!has && !need.has(`${id}@${level}`)) return h('td', {}, '');
    return h('td', {}, h('select', {
      'aria-label': `${pname(snap, id)} の${level + 1}回目の出目`,
      onchange: (e) => {
        rolls[level] ??= {};
        if (e.target.value === '') delete rolls[level][id]; else rolls[level][id] = Number(e.target.value);
        // 上位の出目を変えたら以降の振り直し記録を破棄
        rolls.length = Math.max(level + 1, 0);
        rerender();
      },
    }, h('option', { value: '' }, '—'), [1, 2, 3, 4, 5, 6].map((v) => h('option', { value: v, selected: rolls[level]?.[id] === v }, v))));
  };
  return h('div', { class: 'notice' },
    h('strong', {}, `第${g.startRank}位〜の同率（${g.playerIds.length}名）`),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '選手'), Array.from({ length: maxLevel }, (_, i) => h('th', {}, `${i + 1}回目`)))),
      h('tbody', {}, g.playerIds.map((id) => h('tr', {}, h('td', {}, pname(snap, id)), Array.from({ length: maxLevel }, (_, i) => input(id, i))))),
    )),
    r.complete ? h('p', {}, '決定順：', r.order.map((id, i) => `${g.startRank + i}位 ${pname(snap, id)}`).join('、')) : h('small', { class: 'muted' }, '出目を入力してください。'),
  );
}

async function finish(planned, done) {
  const early = planned > 0 && done < planned;
  if (!(await confirmDialog('最終順位の確定', [
    h('p', {}, '最終順位と同率決着の記録を確定し、参加者に公開します。確定後は参加者からの報告・変更はできなくなります。'),
    early ? h('p', {}, h('strong', {}, `予定回戦数（${planned}）に達していませんが確定します。`)) : null,
  ], { okLabel: '確定する' }))) return;
  let finished = false;
  try {
    const snap = await freshSnapshot();
    const base = liveStandings(snap);
    const decisions = decisionsFromDice(base.unresolved);
    const st = liveStandings(snap, { decisions: [...snap.decisions, ...decisions] });
    if (st.unresolved.length) throw new Error('未決着の同率があります。ダイスの出目を入力してください。');
    await post(`/admin/events/${store.eventId}/finish`, {
      sourceRevision: snap.revision,
      ranking: { entries: toSnapshotEntries(st) },
      decisions: [...snap.decisions.map(({ playerIds, order, rolls, reason }) => ({ playerIds, order, rolls, reason })), ...decisions],
      force: early,
      idempotencyKey: newKey(),
    });
    dice.clear();
    finished = true;
    toast('最終順位を確定しました。バックアップを保存してください。');
  } catch (e) {
    showError(e, '確定できませんでした');
  } finally {
    await refreshNow();
    // ダイス入力中は自動更新で再描画しないため、確定後は明示的に描き直す。
    if (finished) rerender();
  }
}

async function republish() {
  try {
    const snap = await freshSnapshot();
    const st = liveStandings(snap);
    await post(`/admin/events/${store.eventId}/rankings`, { sourceRevision: snap.revision, ranking: { entries: toSnapshotEntries(st) } });
    toast('暫定順位を再公開しました');
  } catch (e) {
    showError(e);
  } finally {
    refreshNow();
  }
}

function exportCsv(st) {
  const rows = [['順位', '同率人数', '番号', '名前', '状態', '総得点', '勝', '敗', '分', '不戦勝(奇数)', '不戦勝(裁定)', '不戦敗', '時間切れ勝', '時間切れ敗', 'MWP(%)', 'オポーネント(%)', '備考']];
  for (const e of st.entries) {
    rows.push([e.rank, e.tiedWith || 1, e.number, e.name, e.status, e.points, e.record.wins, e.record.losses, e.record.draws, e.record.byes,
      e.record.forfeitWins, e.record.forfeitLosses, e.record.timeWins, e.record.timeLosses, pct(e.mwp, 4) ?? '未算出', pct(e.opp, 4) ?? '未算出',
      [e.needsDecision ? '要決着' : '', e.decided ? 'ダイス決着' : '', e.tiebreakApplied ?? ''].filter(Boolean).join(' ')]);
  }
  downloadFile(`standings-${new Date().toISOString().slice(0, 10)}.csv`, toCsv(rows), 'text/csv');
}
