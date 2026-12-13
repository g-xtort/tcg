// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { get, post, put } from '../../shared/api.js';
import { h, mount, toast, downloadFile, toCsv } from '../../shared/ui.js';
import { store } from '../common.js';
import { showIssued } from './players.js';
import { refreshNow, go } from '../app.js';
import { aggregateSeries } from '../engine/series.js';

let generation = 0;
export function renderSeries(main) {
  const token = ++generation;
  const eventId = store.eventId;
  mount(main, h('p', {}, '読み込み中…'));
  (async () => {
    const [roster, list, events] = await Promise.all([get('/admin/competitors'), get('/admin/series'), get('/admin/events')]);
    if (token !== generation || store.eventId !== eventId || !location.hash.includes('series')) return;
    const error = h('p', { role: 'alert' });
    const action = fn => async () => { try { await fn(); } catch (e) { error.textContent = e.message; } };
    const name = h('input', { placeholder: '選手名', maxLength: 50 });
    const selector = h('select', {}, h('option', { value: '' }, '名簿から選ぶ'), roster.competitors.map(p => h('option', { value: p.id }, `${p.name}（${p.id.slice(0, 8)}）`)));
    const target = h('select', {}, store.snap.players.map(p => h('option', { value: p.id }, `${p.number}. ${p.name}${p.competitorId ? '（関連付け済み）' : ''}`)));
    const title = h('input', { placeholder: '総合ランキング名' });
    const points = h('input', { value: '10,7,5,3,2,1', 'aria-label': '1位からの順位ポイント' });
    const checkboxes = events.events.filter(e => e.state === 'finished').map(e => ({ e, input: h('input', { type: 'checkbox' }) }));
    const results = h('div');
    const load = async id => {
      const data = await get('/admin/series/' + encodeURIComponent(id));
      if (token !== generation) return;
      const rows = aggregateSeries(data.rows, JSON.parse(data.series.points_json));
      mount(results, h('h2', {}, data.series.name), h('p', {}, '対象大会 ' + data.events.map(e => e.name).join('、')),
        h('table', {}, h('thead', {}, h('tr', {}, ['順位', '選手', 'ポイント', '大会別内訳'].map(x => h('th', {}, x)))),
          h('tbody', {}, rows.map(p => h('tr', {}, h('td', {}, p.rank), h('td', {}, p.name), h('td', {}, p.points), h('td', {}, p.events.map(e => `${e.eventName} ${e.rank}位 ${e.points}pt`).join(' / ')))))),
        h('button', { onclick: () => downloadFile('series.csv', toCsv([['順位', '選手ID', '選手', 'ポイント', '参加大会数'], ...rows.map(p => [p.rank, p.competitorId, p.name, p.points, p.events.length])]), 'text/csv') }, 'CSV出力'));
    };
    mount(main, h('div', { class: 'card', dataset: { persistent: '1' } }, h('h1', {}, '選手名簿・総合ランキング'), error,
      h('h2', {}, '共通の選手名簿'), h('p', {}, '同名の選手はIDで区別します。既存大会の参加者も選択して名簿に関連付けできます。'), name,
      h('button', { onclick: action(async () => { await post('/admin/competitors', { name: name.value }); renderSeries(main); }) }, '名簿に追加'),
      h('div', { class: 'row' }, selector,
        h('button', { disabled: store.snap.event.state === 'finished', onclick: action(async () => {
          if (!selector.value) throw new Error('名簿の選手を選んでください');
          const res = await post(`/admin/events/${eventId}/players`, { players: [{ competitorId: selector.value }] });
          showIssued(res.players); await refreshNow(); go('players');
        }) }, 'この大会に登録してコード発行'), target,
        h('button', { disabled: !store.snap.players.length, onclick: action(async () => {
          if (!selector.value) throw new Error('名簿の選手を選んでください');
          await put(`/admin/events/${eventId}/players/${target.value}/competitor`, { competitorId: selector.value }); await refreshNow(); toast('関連付けました');
        }) }, '既存参加者に関連付け')),
      h('h2', {}, '総合ランキングの作成'), title, h('label', {}, '1位、2位…のポイント（カンマ区切り、設定外の順位は0）', points),
      h('p', {}, '終了済み大会のみ集計します。全参加者を名簿に関連付けてください。同率順位は同じポイント、総合も同点は同率です。復元した同じ大会を重ねて選ばないでください。'),
      checkboxes.map(({ e, input }) => h('label', { style: { display: 'block' } }, input, e.name)),
      h('button', { onclick: action(async () => {
        const values = points.value.split(',').map(x => x.trim());
        if (values.some(x => !/^\d+$/.test(x))) throw new Error('順位ポイントは0以上の整数で入力してください');
        const res = await post('/admin/series', { name: title.value, points: values.map(Number), eventIds: checkboxes.filter(x => x.input.checked).map(x => x.e.id) });
        await load(res.id); toast('作成しました');
      }) }, '作成・集計'),
      h('h2', {}, '保存したランキング'), list.series.map(s => h('button', { onclick: action(() => load(s.id)) }, s.name)), results));
  })().catch(e => { if (token === generation) mount(main, h('p', { role: 'alert' }, e.message), h('button', { onclick: () => renderSeries(main) }, '再試行')); });
}
