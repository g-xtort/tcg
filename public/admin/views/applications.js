// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { get, post, put } from '../../shared/api.js';
import { badge, confirmDialog, downloadFile, fmtDateTime, h, mount, promptDialog, toast } from '../../shared/ui.js';
import { applicationUrl, store } from '../common.js';
import { refreshNow, showError } from '../app.js';
import { qrSvg } from './dashboard.js';
import { showIssued } from './players.js';

async function approve(eventId, application) {
  try {
    const { competitors } = await get('/admin/competitors');
    if (store.eventId !== eventId) return;
    const selector = h('select', { 'aria-label': '共通名簿の選手' }, h('option', { value: '' }, '今回は名簿に関連付けない'),
      h('option', { value: '__new__' }, '共通名簿に新規登録して関連付ける'),
      competitors.map(p => h('option', { value: p.id }, `${p.name}（${p.id.slice(0, 8)}）`)));
    const late = store.snap.event.currentRound > 0;
    const accepted = await confirmDialog('参加申込の承認', [h('p', {}, `${application.name} さんを大会参加者として登録します。`),
      h('label', {}, '総合ランキング用の共通名簿（任意）', selector),
      h('p', { class: 'muted' }, '初参加の方は新規登録、登録済みの方は名簿の選手を選んでください。新規登録では申込時の名前を使用します。'),
      late ? h('p', { class: 'notice warn' }, '途中参加として承認します。次の組み合わせ生成から対象になります。') : null,
    ], { okLabel: '承認して参加者に登録' });
    if (!accepted) return;
    const send = confirmLate => post(`/admin/events/${eventId}/applications/${application.id}/approve`, {
      competitorId: selector.value === '__new__' ? null : selector.value || null,
      createCompetitor: selector.value === '__new__', confirmLate,
    });
    let res;
    try { res = await send(late); }
    catch (e) {
      // 確認画面を開いている間に第1回戦が公開された場合は、途中参加になることを確認し直す。
      if (e.code !== 'late_entry_confirmation') throw e;
      if (!await confirmDialog('途中参加の確認', `${application.name} さんの確認中に大会が始まりました。途中参加として承認しますか？次の組み合わせ生成から対象になります。`, { okLabel: '途中参加として承認' })) return;
      res = await send(true);
    }
    if (store.eventId === eventId && res.player) showIssued([res.player]);
    toast('参加を承認しました。申込者の画面に参加コードが表示されます。');
    await refreshNow();
  } catch (e) { showError(e); }
}

export function renderApplications(main) {
  const snap = store.snap, id = snap.event.id, reg = snap.registration;
  const pending = snap.applications.filter(a => a.state === 'pending');
  const url = applicationUrl(id);
  const finished = snap.event.state === 'finished';
  mount(main,
    h('div', { class: 'card' }, h('h1', {}, '参加申込の受付'), badge(reg.open ? '受付中' : '受付停止中', reg.open ? 'ok' : ''),
      h('p', {}, '名前を入力して申し込むためのURLです。承認するまでは参加者・組み合わせに追加されません。'),
      h('div', { class: 'row' }, qrSvg(url), h('div', { class: 'stack grow' }, h('a', { href: url, target: '_blank', rel: 'noopener' }, url),
        h('div', { class: 'row no-print' },
          h('button', { onclick: async () => { try { await navigator.clipboard.writeText(url); toast('申込URLをコピーしました'); } catch { toast('表示された申込URLを選択してコピーしてください', { error: true }); } } }, '申込URLをコピー'),
          h('button', { onclick: () => downloadFile('application-qr.svg', qrSvg(url).querySelector('svg').outerHTML, 'image/svg+xml') }, '申込QRを保存'),
          h('button', { onclick: () => window.print() }, '印刷')))),
      h('button', { class: 'primary no-print', disabled: finished, onclick: async () => {
        try { await put(`/admin/events/${id}/registration`, { open: !reg.open, expectedVersion: reg.version }); await refreshNow(); }
        catch (e) { showError(e); }
      } }, reg.open ? '新規申込の受付を終了' : '申込受付を開始'),
      finished ? h('p', {}, '終了した大会の受付は開始できません。') : null),
    h('div', { class: 'card' }, h('h2', {}, `承認待ち ${pending.length}件`),
      pending.length ? h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, ['申込日時', '名前', '操作'].map(t => h('th', {}, t)))),
        h('tbody', {}, pending.map(a => h('tr', {}, h('td', {}, fmtDateTime(a.createdAt)), h('td', {}, a.name),
          h('td', { class: 'row no-print' }, h('button', { class: 'primary', disabled: finished, onclick: () => approve(id, a) }, '承認'),
            h('button', { onclick: async () => {
              const note = await promptDialog('参加の見送り', '申込者への理由（任意）', { required: false, note: `${a.name} さんの参加を見送ります。理由は申込者にも表示されます。`, okLabel: '見送る' });
              if (note === null) return;
              try { await post(`/admin/events/${id}/applications/${a.id}/reject`, { note: note || null }); await refreshNow(); }
              catch (e) { showError(e); }
            } }, '見送り'))))))) : h('p', {}, '承認待ちの申込はありません。')),
    h('div', { class: 'card' }, h('h2', {}, '処理済みの申込'),
      snap.applications.filter(a => a.state !== 'pending').map(a => h('p', {}, `${a.name} `, badge(a.state === 'approved' ? '承認済み' : '見送り', a.state === 'approved' ? 'ok' : ''), ' ', fmtDateTime(a.decidedAt)))),
  );
}
