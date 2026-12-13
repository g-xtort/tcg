// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 大会設定・バックアップ／復元・大会の作成と切替・監査ログ・ログアウト。
import { get, patch, post } from '../../shared/api.js';
import { RULE_VERSION, standardRounds } from '../../shared/rules.js';
import { badge, confirmDialog, dialog, downloadFile, fmtDateTime, h, mount, toast } from '../../shared/ui.js';
import { loadEvents, logout, refreshNow, rerender, showError, switchEvent } from '../app.js';
import { eventStateLabel, store } from '../common.js';

let importedCodes = null;

export function renderSettings(main) {
  const snap = store.snap;
  const ev = snap.event;
  const finished = ev.state === 'finished';
  const active = snap.players.filter((p) => p.status === 'active').length;
  const name = h('input', { type: 'text', value: ev.name });
  const rounds = h('input', { type: 'number', min: 0, max: 20, value: ev.plannedRounds });
  const tables = h('input', { type: 'number', min: 1, max: 64, value: ev.tableCount });
  const top = h('input', { type: 'number', min: 0, max: 64, value: ev.tiebreakTop });
  const std = standardRounds(active);

  const form = h('form', {
    class: 'card',
    oninput: () => { form.dataset.editing = '1'; },
    onsubmit: async (e) => {
      e.preventDefault();
      const body = { name: name.value, plannedRounds: Number(rounds.value), tableCount: Number(tables.value), tiebreakTop: Number(top.value), expectedRevision: snap.revision };
      if (ev.state === 'running' && body.plannedRounds !== ev.plannedRounds) {
        if (!(await confirmDialog('回戦数の変更', '大会中の回戦数変更は、事前設定・参加者への通知が必要な例外的な変更です。変更しますか？', { okLabel: '変更する' }))) return;
      }
      try {
        await patch(`/admin/events/${ev.id}`, body);
        delete form.dataset.editing;
        toast('設定を保存しました');
        refreshNow();
      } catch (err) { showError(err); }
    },
  },
  h('h2', {}, '大会設定'),
  h('div', { class: 'field' }, h('label', {}, '大会名'), name),
  h('div', { class: 'grid cols-4' },
    h('div', { class: 'field' }, h('label', {}, '予定回戦数', h('span', { class: 'hint' }, `（0=人数から自動。参加中${active}名の標準：${std ?? '—'}）`)), rounds),
    h('div', { class: 'field' }, h('label', {}, '卓数'), tables),
    h('div', { class: 'field' }, h('label', {}, '同率解消範囲（上位N位）'), top),
  ),
  h('p', { class: 'muted' }, `ルール版：${ev.ruleVersion}。棄権が発生しても予定回戦数は自動変更しません。`),
  finished ? null : h('button', { class: 'primary', type: 'submit' }, '保存'),
  );

  mount(main,
    form,
    h('div', { class: 'card' },
      h('h2', {}, 'バックアップ・復元'),
      h('p', {}, '大会データ（参加者・組み合わせ・原始結果・裁定・順位）をJSONで保存します。参加コード等の認証情報は含みません。大会終了後や更新作業の前に必ず保存してください。'),
      h('div', { class: 'row' },
        h('button', { class: 'primary', onclick: exportBackup }, 'バックアップを保存（JSON）'),
        h('label', { class: 'btn', style: { margin: 0 } }, 'バックアップから復元…', h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: (e) => importBackup(e.target.files[0]) })),
      ),
      importedCodes ? h('div', { class: 'notice ok' }, `復元しました。全員の参加コードを再発行しました（${importedCodes.length}名）。参加者画面のコード票から印刷してください。`) : null,
    ),
    eventsCard(),
    h('div', { class: 'card' },
      h('h2', {}, '操作履歴（監査ログ）'),
      h('button', { onclick: (e) => showAudit(e.currentTarget) }, '最新の操作履歴を表示'),
    ),
    h('div', { class: 'card' },
      h('h2', {}, 'アカウント'),
      h('p', {}, `ログイン中：${store.admin?.username ?? ''}`),
      h('button', { onclick: logout }, 'ログアウト'),
    ),
  );
}

function eventsCard() {
  const canCreate = true;
  return h('div', { class: 'card' },
    h('h2', {}, '大会の切替・新規作成'),
    h('p', { class: 'muted' }, '複数大会を並行して運営できます。操作対象の大会名を確認してください。設定をコピーして新しい大会を作成できます。'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '大会名'), h('th', {}, '状態'), h('th', { class: 'num' }, '参加者'), h('th', {}, '作成'), h('th', {}, ''))),
      h('tbody', {}, store.events.map((e) => h('tr', {},
        h('td', {}, e.name), h('td', {}, badge(eventStateLabel(e.state))), h('td', { class: 'num' }, e.playerCount), h('td', {}, fmtDateTime(e.createdAt)),
        h('td', {}, e.id === store.eventId ? badge('表示中', 'info') : h('button', { class: 'small', onclick: () => switchEvent(e.id) }, '表示'), h('button', { class: 'small', onclick: () => createEventDialog(e) }, '設定をコピー')),
      ))),
    )),
    canCreate ? h('button', { class: 'primary', style: { marginTop: '10px' }, onclick: () => createEventDialog() }, '新しい大会を作成') : null,
  );
}

export function renderNoEvent(main) {
  mount(main,
    h('div', { class: 'card' },
      h('h1', {}, '大会の初期化'),
      h('p', {}, `大会がまだありません。大会を作成してください（ルール：${RULE_VERSION}）。`),
      h('button', { class: 'primary', onclick: () => createEventDialog() }, '大会を作成'),
    ),
    h('div', { class: 'card' },
      h('h2', {}, 'バックアップから復元'),
      h('label', { class: 'btn' }, 'JSONファイルを選択…', h('input', { type: 'file', accept: 'application/json,.json', hidden: true, onchange: (e) => importBackup(e.target.files[0]) })),
    ),
    h('div', { class: 'card' }, h('button', { onclick: logout }, 'ログアウト')),
  );
}

async function createEventDialog(template = {}) {
  const name = h('input', { type: 'text', placeholder: '例：第1回 ○○杯', value: template.name ? template.name + '（コピー）' : '' });
  const rounds = h('input', { type: 'number', min: 0, max: 20, value: template.plannedRounds ?? 0 });
  const tables = h('input', { type: 'number', min: 1, max: 64, value: template.tableCount ?? 32 });
  const top = h('input', { type: 'number', min: 0, max: 64, value: template.tiebreakTop ?? 3 });
  await dialog({
    title: '大会の作成',
    body: h('div', {},
      h('div', { class: 'field' }, h('label', {}, '大会名'), name),
      h('div', { class: 'field' }, h('label', {}, '予定回戦数', h('span', { class: 'hint' }, '（0=参加人数から標準回戦数を自動）')), rounds),
      h('div', { class: 'field' }, h('label', {}, '使用できる卓数'), tables),
      h('div', { class: 'field' }, h('label', {}, '同率解消範囲（上位N位）'), top),
    ),
    buttons: [{ label: '作成', value: true, primary: true }],
    onSubmit: async () => {
      if (!name.value.trim()) throw new Error('大会名を入力してください');
      const res = await post('/admin/events', { name: name.value.trim(), plannedRounds: Number(rounds.value), tableCount: Number(tables.value), tiebreakTop: Number(top.value) });
      await switchEvent(res.id);
      toast('大会を作成しました');
      return true;
    },
  });
}

async function exportBackup() {
  try {
    const data = await get(`/admin/events/${store.eventId}/export`);
    const ts = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '');
    downloadFile(`tcg-backup-${ts}.json`, JSON.stringify(data, null, 2));
    toast('バックアップを保存しました');
  } catch (e) { showError(e, '保存できませんでした'); }
}

async function importBackup(file) {
  if (!file) return;
  let backup;
  try {
    backup = JSON.parse(await file.text());
  } catch {
    return showError(new Error('JSONとして読み込めませんでした'));
  }
  const ev = backup?.event ?? {};
  const ok = await confirmDialog('バックアップから復元', [
    h('p', {}, `大会「${ev.name ?? '?'}」（状態：${eventStateLabel(ev.state)}、参加者 ${backup?.tables?.players?.length ?? '?'} 名、保存日時 ${fmtDateTime(backup?.exportedAt)}）を復元します。`),
    h('p', {}, '既存の大会は上書きせず、新しい大会として登録します。参加コードは全員分を再発行します（旧コードは使えません）。'),
  ], { okLabel: '復元する' });
  if (!ok) return;
  try {
    const res = await post('/admin/events/import', { backup, confirm: true });
    importedCodes = res.players;
    await loadEvents(res.eventId);
    // 再発行したコードを参加者画面のコード票で表示する
    const players = await import('./players.js');
    players.showIssued?.(res.players);
    location.hash = '#/players';
    rerender();
  } catch (e) { showError(e, '復元できませんでした'); }
}

async function showAudit(btn) {
  try {
    const { logs } = await get(`/admin/events/${store.eventId}/audit?limit=300`);
    const snap = store.snap;
    const nameOf = (id) => snap.players.find((p) => p.id === id)?.name ?? id ?? '';
    const table = h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', {}, '日時'), h('th', {}, '操作者'), h('th', {}, '操作'), h('th', {}, '対象'), h('th', {}, '変更前→後'), h('th', {}, '理由'))),
      h('tbody', {}, logs.map((l) => h('tr', {},
        h('td', {}, fmtDateTime(l.createdAt)),
        h('td', {}, l.actorKind === 'player' ? `参加者 ${nameOf(l.actorId)}` : l.actorKind === 'admin' ? '運営' : 'システム'),
        h('td', {}, l.action),
        h('td', {}, nameOf(l.target)),
        h('td', {}, h('small', { class: 'mono' }, [l.before ? JSON.stringify(l.before) : '', l.after ? ` → ${JSON.stringify(l.after)}` : ''].join(''))),
        h('td', {}, l.reason ?? ''),
      ))),
    ));
    btn.replaceWith(table);
  } catch (e) { showError(e); }
}
