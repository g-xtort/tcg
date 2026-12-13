// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 組み合わせ・結果：生成（下書き保存）、手動修正、公開、取消、対戦一覧、結果確定・訂正、締切。
import { del, newKey, post, put } from '../../shared/api.js';
import { REASONS, computeScores, outcomeLabel, reasonLabel } from '../../shared/rules.js';
import { badge, confirmDialog, dialog, downloadFile, fmtTime, h, mount, promptDialog, toCsv, toast } from '../../shared/ui.js';
import { go, refreshNow, rerender, showError } from '../app.js';
import {
  engineData, freshSnapshot, liveStandings, matchBadge, nextRoundNumber, plannedRounds, pname, resultText, roundBadge, roundProgress, store,
} from '../common.js';
import { generatePairings, validatePairing } from '../engine/pairing.js';
import { collectRecords, toSnapshotEntries } from '../engine/standings.js';
import { newSeed } from '../engine/rng.js';

let edit = null; // { round, version, pairs, bye } 下書きの手動修正中の作業コピー
let editEventId = null;

export function renderRounds(main, arg) {
  const snap = store.snap;
  if (editEventId !== snap.event.id) { edit = null; editEventId = snap.event.id; }
  const next = nextRoundNumber(snap);
  const maxN = Math.max(snap.rounds.length, next ?? 0, 1);
  let n = Number(arg);
  if (!Number.isInteger(n) || n < 1 || n > maxN) n = snap.rounds.length ? snap.rounds[snap.rounds.length - 1].number : 1;
  if (next && !arg) n = next;
  const round = snap.rounds.find((r) => r.number === n) ?? null;
  if (edit && (edit.round !== n || !round || round.state !== 'draft' || round.version !== edit.version)) edit = null;

  const tabs = h('div', { class: 'row no-print', style: { marginBottom: '12px' } },
    Array.from({ length: maxN }, (_, i) => i + 1).map((k) => {
      const r = snap.rounds.find((x) => x.number === k);
      return h('button', { class: `small${k === n ? ' primary' : ''}`, onclick: () => go('rounds', k), 'aria-pressed': k === n ? 'true' : 'false' },
        `第${k}回戦`, r ? ` (${{ draft: '下書き', published: '公開中', closed: '締切' }[r.state]})` : ' (未作成)');
    }));

  let body;
  if (!round) body = renderCreate(snap, n, next);
  else if (round.state === 'draft') body = renderDraft(snap, round);
  else body = renderPublished(snap, round);
  mount(main, tabs, body);
}

// ---------- 生成 ----------
function renderCreate(snap, n, next) {
  if (snap.event.state === 'finished') return h('div', { class: 'card' }, h('p', {}, '大会は終了しています。'));
  if (next !== n) return h('div', { class: 'card' }, h('p', {}, `第${n}回戦はまだ作成できません（前の回戦を締切ってください）。`));
  const active = snap.players.filter((p) => p.status === 'active');
  const planned = plannedRounds(snap);
  const seedInput = h('input', { type: 'number', placeholder: '空欄なら自動', min: 0 });
  const warnings = [];
  if (active.length === 0) warnings.push('参加中の選手がいません。');
  if (active.length === 1) warnings.push('参加中の選手が1名のため対戦はありません（対戦なし優勝）。最終順位の確定へ進んでください。');
  if (planned > 0 && n > planned) warnings.push(`予定回戦数（${planned}）を超える回戦です。事前設定・参加者への通知が必要です。`);
  if (Math.floor(active.length / 2) > snap.event.tableCount) warnings.push(`有効卓数が不足しています（必要 ${Math.floor(active.length / 2)} / 設定 ${snap.event.tableCount}）。設定で卓数を変更してください。`);
  return h('div', { class: 'card' },
    h('h2', {}, `第${n}回戦の組み合わせ生成`),
    h('p', {}, n === 1
      ? '参加中の選手を無作為に並べてペアを作成します（奇数なら1名が不戦勝）。'
      : '確定得点と対戦履歴から、再戦組数の最小化 → 不戦勝の重複回避 → 得点差の最小化 → 乱数 の優先順で全体最適化します。'),
    h('p', { class: 'muted' }, `参加中 ${active.length} 名。生成結果は下書きとしてサーバに保存され、公開するまで参加者には表示されません。`),
    warnings.map((w) => h('div', { class: 'notice warn' }, w)),
    h('div', { class: 'field', style: { maxWidth: '260px' } }, h('label', {}, '乱数シード', h('span', { class: 'hint' }, '（再現用・任意）')), seedInput),
    h('button', { class: 'primary', disabled: active.length < 2, onclick: () => generate(n, seedInput.value === '' ? null : Number(seedInput.value)) }, '組み合わせを生成して下書き保存'),
  );
}

async function generate(n, seed) {
  try {
    const snap = await freshSnapshot();
    const s = seed ?? newSeed();
    const t0 = performance.now();
    const gen = generatePairings({ players: snap.players, matches: engineData(snap).matches, roundNumber: n, seed: s, tableCount: snap.event.tableCount });
    const ms = Math.round(performance.now() - t0);
    const v = validatePairing(gen, { players: snap.players, matches: engineData(snap).matches, roundNumber: n, tableCount: snap.event.tableCount });
    if (v.errors.length) {
      return dialog({ title: '組み合わせを作成できません', body: h('ul', {}, v.errors.map((e) => h('li', {}, e))), buttons: [{ label: '閉じる', value: true, primary: true }] });
    }
    let approved = false;
    if (gen.warnings.length) {
      approved = await confirmDialog('運営の確認が必要です', [h('ul', {}, gen.warnings.map((w) => h('li', {}, w))), h('p', {}, '理由を確認のうえ、この組み合わせで下書きを保存しますか？')], { okLabel: '承認して保存' });
      if (!approved) return;
    }
    await saveDraft(n, snap.revision, s, gen.pairs, gen.bye, approved || gen.rematches.length > 0, snap.rounds.find(r => r.number === n));
    toast(`第${n}回戦の下書きを保存しました（計算 ${ms}ms）`);
  } catch (e) {
    showError(e, '生成できませんでした');
  }
}

async function saveDraft(n, sourceRevision, seed, pairs, bye, rematchApproved, expected) {
  try {
    await put(`/admin/events/${store.eventId}/rounds/${n}/draft`, { sourceRevision, seed, pairs, bye, rematchApproved, expectedVersion: expected?.version ?? 0, expectedDraftId: expected?.id ?? null });
  } catch (e) {
    if (e.code === 'rematch_requires_approval' && !rematchApproved) {
      if (await confirmDialog('再戦の承認', `${e.message} 承認して保存しますか？`, { okLabel: '承認して保存' })) {
        return saveDraft(n, sourceRevision, seed, pairs, bye, true, expected);
      }
      return;
    }
    throw e;
  } finally {
    edit = null;
    await refreshNow();
    rerender();
  }
}

// ---------- 下書き ----------
function renderDraft(snap, round) {
  const n = round.number;
  const ms = snap.matches.filter((m) => m.roundNumber === n);
  if (!edit) {
    edit = {
      round: n,
      version: round.version,
      pairs: ms.filter((m) => m.b !== null).map((m) => ({ table: m.table, a: m.a, b: m.b })).sort((x, y) => x.table - y.table),
      bye: ms.find((m) => m.b === null)?.a ?? null,
      dirty: false,
    };
  }
  const stale = round.sourceRevision !== snap.revision;
  const history = engineData(snap).matches;
  const v = validatePairing(edit, { players: snap.players, matches: history, roundNumber: n, tableCount: snap.event.tableCount });
  const pts = collectRecords(snap.players, history.filter((m) => m.roundNumber < n));
  const points = (id) => pts.get(id)?.points ?? 0;
  const active = snap.players.filter((p) => p.status === 'active');

  // 選手の差し替え：既に別の場所にいる選手を選ぶと入れ替える
  const assign = (slot, newId) => {
    const where = findSlot(newId);
    const oldId = getSlot(slot);
    if (where) setSlot(where, oldId);
    setSlot(slot, newId);
    edit.dirty = true;
    rerender();
  };
  const getSlot = (s) => (s.kind === 'bye' ? edit.bye : edit.pairs[s.i][s.side]);
  const setSlot = (s, id) => { if (s.kind === 'bye') edit.bye = id; else edit.pairs[s.i][s.side] = id; };
  const findSlot = (id) => {
    if (edit.bye === id) return { kind: 'bye' };
    for (let i = 0; i < edit.pairs.length; i++) for (const side of ['a', 'b']) if (edit.pairs[i][side] === id) return { kind: 'pair', i, side };
    return null;
  };
  const playerSelect = (slot) => h('select', {
    'aria-label': '選手',
    onchange: (e) => assign(slot, e.target.value),
  }, active.map((p) => h('option', { value: p.id, selected: getSlot(slot) === p.id }, `${p.number}. ${p.name}（${points(p.id)}点）`)));
  const tableInput = (i) => h('input', {
    type: 'number', min: 1, max: snap.event.tableCount, value: edit.pairs[i].table, style: { width: '72px' }, 'aria-label': '卓番号',
    onchange: (e) => { edit.pairs[i].table = Number(e.target.value); edit.dirty = true; rerender(); },
  });

  const rematchSet = new Set(v.warnings.filter((w) => w.startsWith('再戦')).map((w) => Number(w.match(/卓(\d+)/)?.[1])));
  const container = h('div', { class: 'card', dataset: { editing: edit.dirty ? '1' : '' } },
    h('div', { class: 'row between' },
      h('h2', {}, `第${n}回戦 `, roundBadge('draft')),
      h('small', { class: 'muted' }, `下書き版 ${round.version}・シード ${round.seed ?? '—'}・計算元 revision ${round.sourceRevision}`),
    ),
    stale ? h('div', { class: 'notice danger' }, '下書き作成後に結果・参加者・罰則等が更新されました（revision 不一致）。このままでは公開できません。再生成してください（手動修正を保存した場合は最新データで再検証されます）。') : null,
    v.errors.length ? h('div', { class: 'notice danger' }, h('strong', {}, '制約違反（公開不可）'), h('ul', {}, v.errors.map((e) => h('li', {}, e)))) : null,
    v.warnings.length ? h('div', { class: 'notice warn' }, h('strong', {}, '運営の確認が必要'), h('ul', {}, v.warnings.map((e) => h('li', {}, e)))) : null,
    round.rematchCount > 0 ? h('div', { class: 'notice warn' }, `再戦 ${round.rematchCount} 組（承認済み）`) : null,
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '卓'), h('th', {}, '席A'), h('th', {}, '席B'), h('th', { class: 'num hide-sm' }, '得点'), h('th', {}, ''))),
      h('tbody', {},
        edit.pairs.map((p, i) => h('tr', {},
          h('td', {}, tableInput(i)),
          h('td', {}, playerSelect({ kind: 'pair', i, side: 'a' })),
          h('td', {}, playerSelect({ kind: 'pair', i, side: 'b' })),
          h('td', { class: 'num hide-sm' }, `${points(p.a)} - ${points(p.b)}`),
          h('td', {}, rematchSet.has(p.table) ? badge('再戦', 'warn') : null),
        )),
        edit.bye ? h('tr', {}, h('td', {}, '不戦勝'), h('td', { colspan: 2 }, playerSelect({ kind: 'bye' })), h('td', { class: 'num hide-sm' }, points(edit.bye)), h('td', {}, badge('10点', 'info'))) : null,
      ),
    )),
    h('p', { class: 'muted' }, '選手欄で別の選手を選ぶと、その選手と入れ替わります。卓番号は直接変更できます。'),
    h('div', { class: 'row' },
      edit.dirty ? h('button', {
        class: 'primary',
        disabled: v.errors.length > 0,
        onclick: async () => {
          try {
            const fresh = await freshSnapshot();
            const approved = v.warnings.length === 0 || await confirmDialog('確認が必要な組み合わせ', [h('ul', {}, v.warnings.map((w) => h('li', {}, w))), h('p', {}, '承認して保存しますか？')], { okLabel: '承認して保存' });
            if (!approved) return;
            await saveDraft(n, fresh.revision, round.seed, edit.pairs, edit.bye, v.warnings.length > 0, round);
            toast('修正を保存しました');
          } catch (e) { showError(e, '保存できませんでした'); }
        },
      }, '修正を保存') : null,
      edit.dirty ? h('button', { onclick: () => { edit = null; rerender(); } }, '修正を破棄') : null,
      !edit.dirty ? h('button', {
        class: 'primary',
        disabled: stale || v.errors.length > 0,
        onclick: () => publish(round),
      }, '検証して公開') : null,
      h('button', { onclick: async () => {
        if (await confirmDialog('再生成', '現在の下書きを破棄し、新しい乱数で再生成します。', { okLabel: '再生成' })) generate(n, null);
      } }, '再生成'),
      h('button', { class: 'danger', onclick: async () => {
        if (!(await confirmDialog('下書きの破棄', `第${n}回戦の下書きを破棄します。`, { okLabel: '破棄', danger: true }))) return;
        try { await del(`/admin/events/${store.eventId}/rounds/${n}/draft`, { expectedVersion: round.version, expectedDraftId: round.id }); edit = null; refreshNow(); } catch (e) { showError(e); }
      } }, '下書き破棄'),
    ),
  );
  return container;
}

async function publish(round) {
  if (!(await confirmDialog('組み合わせの公開', `第${round.number}回戦を公開します。参加者の端末に卓番号と対戦相手が表示され、結果受付を開始します。`, { okLabel: '公開する' }))) return;
  try {
    await post(`/admin/events/${store.eventId}/rounds/${round.number}/publish`, { draftVersion: round.version, idempotencyKey: newKey() });
    toast(`第${round.number}回戦を公開しました`);
  } catch (e) {
    showError(e, '公開できませんでした');
  } finally {
    edit = null;
    await refreshNow();
    rerender();
  }
}

// ---------- 公開中・締切済み ----------
function renderPublished(snap, round) {
  const n = round.number;
  const ms = snap.matches.filter((m) => m.roundNumber === n);
  const prog = roundProgress(snap, n);
  const isLatest = snap.rounds[snap.rounds.length - 1].number === n;
  const finished = snap.event.state === 'finished';
  const order = { disputed: 0, pending: 1, unreported: 2, confirmed: 3 };
  const filter = sessionGet('tcg_round_filter') ?? 'all';
  const shown = ms.filter((m) => filter === 'all' || (filter === 'open' && m.b !== null && m.state !== 'confirmed'))
    .sort((a, b) => (a.table ?? 999) - (b.table ?? 999));

  const rows = shown.map((m) => {
    const reports = m.reports ?? [];
    const repText = reports.filter((r) => r.kind === 'report').map((r) => h('div', {}, h('small', {},
      `${pname(snap, r.reporter)} の申告：${reasonLabel(r.reason)}・${outcomeLabel(r.outcome, pname(snap, m.a), pname(snap, m.b))}（${fmtTime(r.createdAt)}）`)));
    return h('tr', {},
      h('td', { class: 'num' }, m.table ?? '—'),
      h('td', {}, pname(snap, m.a)),
      h('td', {}, m.b ? pname(snap, m.b) : '（不戦勝）'),
      h('td', {}, matchBadge(m), m.state === 'disputed' || m.state === 'pending' ? repText : null),
      h('td', {}, resultText(snap, m), m.result?.decidedBy?.startsWith('admin') ? h('div', {}, h('small', { class: 'muted' }, '運営確定')) : null),
      h('td', { class: 'no-print' }, m.b && !finished ? h('button', { class: 'small', onclick: () => resultDialog(snap, m) }, m.state === 'confirmed' ? '訂正' : m.state === 'disputed' ? '裁定' : '代行入力') : null),
    );
  });

  const allConfirmed = prog.confirmed === prog.total;
  return h('div', {},
    h('div', { class: 'card' },
      h('div', { class: 'row between' },
        h('h2', {}, `第${n}回戦 `, roundBadge(round.state)),
        h('small', { class: 'muted' }, `公開 ${fmtTime(round.publishedAt)}${round.closedAt ? `・締切 ${fmtTime(round.closedAt)}` : ''}`),
      ),
      h('div', { class: 'row' },
        badge(`確定 ${prog.confirmed} / ${prog.total}`, allConfirmed ? 'ok' : ''),
        badge(`未報告 ${prog.unreported}`, prog.unreported ? 'warn' : ''),
        badge(`確認待ち ${prog.pending}`, prog.pending ? 'warn' : ''),
        badge(`不一致 ${prog.disputed}`, prog.disputed ? 'danger' : ''),
        prog.bye ? badge(`不戦勝：${pname(snap, prog.bye.a)}`, 'info') : null,
      ),
      round.state === 'published' ? h('div', { class: 'row', style: { marginTop: '12px' } },
        h('button', { class: 'primary', disabled: !allConfirmed, onclick: () => closeRound(n) }, '回戦を締切って集計'),
        !allConfirmed ? h('small', { class: 'muted' }, '全ての対戦が確定すると締切できます。相手端末が使えない場合は「代行入力」で運営確定してください。') : null,
        isLatest ? h('button', { class: 'danger', onclick: () => unpublish(round) }, '公開を取消（下書きへ戻す）') : null,
      ) : null,
      round.state === 'closed' && isLatest && !finished ? h('div', { class: 'row', style: { marginTop: '12px' } },
        h('button', { class: 'primary', onclick: () => go('rounds', n + 1) }, `第${n + 1}回戦へ`),
        h('button', { onclick: () => go('standings') }, '順位・最終確定へ'),
      ) : null,
    ),
    h('div', { class: 'card' },
      h('div', { class: 'row between no-print' },
        h('div', { class: 'row' },
          h('button', { class: `small${filter === 'all' ? ' primary' : ''}`, onclick: () => { sessionSet('tcg_round_filter', 'all'); rerender(); } }, 'すべて'),
          h('button', { class: `small${filter === 'open' ? ' primary' : ''}`, onclick: () => { sessionSet('tcg_round_filter', 'open'); rerender(); } }, '未確定のみ'),
        ),
        h('div', { class: 'row' },
          h('button', { class: 'small', onclick: () => exportCsv(snap, n) }, 'CSV'),
          h('button', { class: 'small', onclick: () => window.print() }, '印刷'),
        ),
      ),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '卓'), h('th', {}, '席A'), h('th', {}, '席B'), h('th', {}, '状態'), h('th', {}, '結果'), h('th', { class: 'no-print' }, '操作'))),
        h('tbody', {}, rows),
      )),
    ),
  );
}

function sessionGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } }

/** 運営による結果確定・代行・裁定・訂正 */
async function resultDialog(snap, m) {
  const nameA = pname(snap, m.a);
  const nameB = pname(snap, m.b);
  const init = m.result ?? (m.reports?.length ? m.reports[m.reports.length - 1] : null);
  let reason = init?.reason ?? 'castle';
  let outcome = init?.outcome ?? 'A';
  const reasonSel = h('select', {}, Object.entries(REASONS).map(([k, d]) => h('option', { value: k, selected: k === reason }, d.label + (d.playerReportable ? '' : '（運営裁定）'))));
  const outcomeBox = h('div', { class: 'segmented' });
  const preview = h('div', { class: 'scorepreview' });
  const note = h('input', { type: 'text', placeholder: m.state === 'confirmed' ? '訂正理由（必須）' : '例：相手端末なしのため代行（任意）' });
  const renderOutcome = () => {
    const def = REASONS[reason];
    if (!def.draw && outcome === 'draw') outcome = 'A';
    outcomeBox.replaceChildren(
      ...[['A', `${nameA} の勝ち`], ['B', `${nameB} の勝ち`], ...(def.draw ? [['draw', '引き分け']] : [])].map(([v, label]) =>
        h('button', { type: 'button', 'aria-pressed': outcome === v ? 'true' : 'false', onclick: () => { outcome = v; renderOutcome(); } }, label)),
    );
    const s = computeScores(reason, outcome);
    preview.replaceChildren(h('div', {}, nameA, h('strong', {}, s.scoreA)), h('div', {}, nameB, h('strong', {}, s.scoreB)));
  };
  reasonSel.addEventListener('change', () => { reason = reasonSel.value; renderOutcome(); });
  renderOutcome();
  await dialog({
    title: `卓${m.table}：${m.state === 'confirmed' ? '結果の訂正' : m.state === 'disputed' ? '不一致の裁定' : '結果の運営確定'}`,
    body: h('div', {},
      m.reports?.length ? h('div', { class: 'notice info' }, m.reports.filter((r) => r.kind === 'report').map((r) => h('div', {}, `${pname(snap, r.reporter)}：${reasonLabel(r.reason)}・${outcomeLabel(r.outcome, nameA, nameB)}`))) : null,
      m.state === 'confirmed' ? h('div', { class: 'notice warn' }, `現在の確定結果：${resultText(snap, m)}。訂正すると全選手の得点・オポーネントが再計算されます。`) : null,
      h('div', { class: 'field' }, h('label', {}, '終了理由'), reasonSel),
      h('div', { class: 'field' }, h('label', {}, '勝敗'), outcomeBox),
      h('div', { class: 'field' }, h('label', {}, '得点（自動計算）'), preview),
      h('div', { class: 'field' }, h('label', {}, '理由・メモ'), note),
      reason === 'forfeit' || reason === 'foul' ? h('p', { class: 'muted' }, '反則・不戦勝は運営・審判の裁定結果として記録されます。') : null,
    ),
    buttons: [{ label: '確定する', value: true, primary: true }],
    onSubmit: async () => {
      if (m.state === 'confirmed' && !note.value.trim()) throw new Error('訂正理由を入力してください');
      const body = { reason, outcome, matchVersion: m.version, note: note.value.trim() || null, idempotencyKey: newKey() };
      try {
        await put(`/admin/events/${store.eventId}/matches/${m.id}/result`, body);
      } catch (e) {
        if (e.code === 'impact_confirmation_required') {
          const ok = await confirmDialog('後続回戦への影響', [
            h('p', {}, e.message),
            h('p', {}, '既存の後続回戦の組み合わせ・結果は自動変更されません。公開済み順位は無効になり、次の締切・確定時に再集計されます。組み合わせを取消す場合は該当回戦の「公開を取消」を使ってください。'),
          ], { okLabel: '影響を確認して訂正' });
          if (!ok) return false;
          await put(`/admin/events/${store.eventId}/matches/${m.id}/result`, { ...body, confirmImpact: true });
        } else {
          refreshNow();
          throw e;
        }
      }
      toast('結果を確定しました');
      refreshNow();
      return true;
    },
  });
}

async function closeRound(n) {
  if (!(await confirmDialog('回戦の締切', `第${n}回戦を締切り、全件集計した暫定順位を公開します。締切後の結果変更は運営の訂正操作のみになります。`, { okLabel: '締切って集計' }))) return;
  try {
    const snap = await freshSnapshot();
    const st = liveStandings(snap);
    await post(`/admin/events/${store.eventId}/rounds/${n}/close`, { sourceRevision: snap.revision, ranking: { entries: toSnapshotEntries(st) }, idempotencyKey: newKey() });
    toast(`第${n}回戦を締切りました`);
  } catch (e) {
    showError(e, '締切できませんでした');
  } finally {
    refreshNow();
  }
}

async function unpublish(round) {
  const reason = await promptDialog('公開の取消', '取消理由', {
    note: `第${round.number}回戦を下書きに戻します。参加者には表示されなくなり、この組み合わせへの報告は受け付けなくなります。報告・確定済みの結果は破棄されます。`,
    okLabel: '取消する',
  });
  if (!reason) return;
  try {
    await post(`/admin/events/${store.eventId}/rounds/${round.number}/unpublish`, { reason });
  } catch (e) {
    if (e.code === 'results_exist') {
      if (!(await confirmDialog('結果の破棄', `${e.message} それでも取消しますか？`, { okLabel: '破棄して取消', danger: true }))) return;
      try { await post(`/admin/events/${store.eventId}/rounds/${round.number}/unpublish`, { reason, force: true }); } catch (e2) { return showError(e2); }
    } else {
      return showError(e);
    }
  } finally {
    edit = null;
    await refreshNow();
    rerender();
  }
  toast('公開を取消しました');
}

function exportCsv(snap, n) {
  const rows = [['回戦', '卓', '席A番号', '席A', '席B番号', '席B', '状態', '終了理由', '勝敗', '得点A', '得点B']];
  for (const m of snap.matches.filter((x) => x.roundNumber === n)) {
    const a = snap.players.find((p) => p.id === m.a);
    const b = snap.players.find((p) => p.id === m.b);
    rows.push([n, m.table ?? '', a?.number, a?.name, b?.number ?? '', b?.name ?? '(不戦勝)', m.state,
      m.result ? reasonLabel(m.result.reason) : '', m.result ? m.result.outcome : '', m.result?.scoreA ?? '', m.result?.scoreB ?? '']);
  }
  downloadFile(`round-${n}.csv`, toCsv(rows), 'text/csv');
}
