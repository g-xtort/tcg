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
    const [roster, list, events] = await Promise.all([get('/admin/competitors'), get('/admin/series'), get('/admin/series/events')]);
    if (token !== generation || store.eventId !== eventId || !location.hash.includes('series')) return;
    const error = h('div', { class: 'notice danger', role: 'alert', hidden: true });
    const action = fn => async () => { error.textContent = ''; error.hidden = true; try { await fn(); } catch (e) { error.textContent = e.message; error.hidden = false; } };
    const name = h('input', { id: 'roster-name', type: 'text', placeholder: '選手名', maxLength: 50 });
    const selector = h('select', { id: 'roster-competitor' }, h('option', { value: '' }, '名簿から選ぶ'), roster.competitors.map(p => h('option', { value: p.id }, `${p.name}（${p.id.slice(0, 8)}）`)));
    const playerLabel = p => `${p.number}. ${p.name}${p.competitorId ? `（名簿ID: ${p.competitorId.slice(0, 8)}）` : '（未連携）'}`;
    const linkage = h('div', { role: 'status', 'aria-live': 'polite' });
    const showLinkage = () => {
      const player = store.snap.players.find(p => p.id === target.value);
      if (!player) return mount(linkage, h('p', { class: 'muted' }, 'この大会に参加者が登録されていません。'));
      const competitor = roster.competitors.find(c => c.id === player.competitorId);
      const idLine = (label, value) => h('p', {}, label, h('code', { class: 'mono', style: { overflowWrap: 'anywhere' } }, value));
      mount(linkage, h('div', { class: `notice ${player.competitorId ? 'info' : 'warn'}` },
        h('p', {}, h('strong', {}, '現在の関連付け'), '：', `${player.number}. ${player.name} → ${player.competitorId ? competitor?.name ?? '名簿の選手' : '未連携'}`),
        idLine('大会参加者ID：', player.id),
        player.competitorId ? idLine('共通名簿ID：', player.competitorId) : h('p', {}, '名簿の選手を選んで「既存参加者に関連付け」を押してください。')));
    };
    const target = h('select', { id: 'roster-player', onchange: showLinkage }, store.snap.players.map(p => h('option', { value: p.id }, playerLabel(p))));
    const title = h('input', { id: 'series-name', type: 'text', placeholder: '総合ランキング名', maxLength: 100 });
    const points = h('input', { id: 'series-points', type: 'text', value: '10,7,5,3,2,1', 'aria-label': '1位からの順位ポイント' });
    let checkboxes = [], creating = false;
    const eventList = h('div'), selectionStatus = h('p', { role: 'status', 'aria-live': 'polite' });
    const results = h('div');
    const load = async id => {
      const data = await get('/admin/series/' + encodeURIComponent(id));
      if (token !== generation) return;
      const rows = aggregateSeries(data.rows, JSON.parse(data.series.points_json));
      mount(results, h('h2', {}, data.series.name), h('p', {}, '対象大会 ' + data.events.map(e => e.name).join('、')),
        h('div', { class: 'table-wrap' }, h('table', {}, h('thead', {}, h('tr', {}, ['順位', '選手', 'ポイント', '大会別内訳'].map(x => h('th', {}, x)))),
          h('tbody', {}, rows.map(p => h('tr', {}, h('td', {}, p.rank), h('td', {}, p.name), h('td', {}, p.points), h('td', {}, p.events.map(e => `${e.eventName} ${e.rank}位 ${e.points}pt`).join(' / '))))))),
        h('button', { onclick: () => downloadFile('series.csv', toCsv([['順位', '選手ID', '選手', 'ポイント', '参加大会数'], ...rows.map(p => [p.rank, p.competitorId, p.name, p.points, p.events.length])]), 'text/csv') }, 'CSV出力'));
    };
    const updateAvailability = () => {
      const selected = checkboxes.filter(x => x.input.checked);
      const blocked = selected.filter(x => x.e.unlinkedPlayers.length || !x.e.hasFinalRanking);
      createButton.disabled = creating || !selected.length || !!blocked.length;
      selectionStatus.textContent = !selected.length ? '集計対象の大会を選択してください。'
        : blocked.length ? `${blocked.map(x => `「${x.e.name}」`).join('、')}の集計準備が必要です。下の未連携の参加者や最終順位を確認してください。`
          : `${selected.length}大会を集計できます。`;
    };
    const refreshEligibility = async () => {
      const [nextEvents, nextRoster] = await Promise.all([get('/admin/series/events'), get('/admin/competitors')]);
      if (token !== generation || store.eventId !== eventId || !location.hash.includes('series')) return;
      roster.competitors = nextRoster.competitors;
      const previous = selector.value;
      selector.replaceChildren(h('option', { value: '' }, '名簿から選ぶ'), ...roster.competitors.map(p => h('option', { value: p.id }, `${p.name}（${p.id.slice(0, 8)}）`)));
      selector.value = previous;
      const previousTarget = target.value;
      target.replaceChildren(...store.snap.players.map(p => h('option', { value: p.id }, playerLabel(p))));
      target.value = previousTarget;
      showLinkage();
      renderEventChoices(nextEvents.events);
    };
    const renderEventChoices = available => {
      const checked = new Set(checkboxes.filter(x => x.input.checked).map(x => x.e.id));
      const opened = new Set(checkboxes.filter(x => x.details?.open).map(x => x.e.id));
      const assignments = new Map(checkboxes.flatMap(x => x.links ?? []).map(x => [x.playerId, x.select.value]));
      checkboxes = available.filter(e => e.state === 'finished').map(e => ({ e, input: h('input', { type: 'checkbox', checked: checked.has(e.id), onchange: updateAvailability }) }));
      mount(eventList, checkboxes.length ? checkboxes.map(choice => {
        const { e, input } = choice;
        const details = e.unlinkedPlayers.length ? h('details', { open: opened.has(e.id) },
          h('summary', {}, `未連携の参加者 ${e.unlinkedPlayers.length}人：名簿への関連付け`),
          e.unlinkedPlayers.map(p => {
            const link = h('select', { 'aria-label': `${e.name} ${p.number}. ${p.name} の共通名簿` },
              h('option', { value: '' }, '関連付け先を選んでください'),
              h('option', { value: '__new__' }, 'この名前で共通名簿に新規登録'),
              roster.competitors.map(c => h('option', { value: c.id }, `${c.name}（${c.id.slice(0, 8)}）`)));
            link.value = assignments.get(p.id) ?? '';
            (choice.links ??= []).push({ playerId: p.id, select: link });
            const button = h('button', { type: 'button', onclick: action(async () => {
              if (!link.value) throw new Error('名簿の選手または新規登録を選んでください');
              button.disabled = true;
              try {
                await put(`/admin/events/${e.id}/players/${p.id}/competitor`, link.value === '__new__' ? { createCompetitor: true } : { competitorId: link.value });
                await refreshNow(); await refreshEligibility(); toast('名簿に関連付けました');
              } finally { button.disabled = false; }
            }) }, '名簿へ関連付ける');
            return h('div', { class: 'field', style: { margin: '12px 0' } }, h('label', {}, `${p.number}. ${p.name}`, link), h('div', { class: 'row', style: { marginTop: '8px' } }, button));
          })) : null;
        choice.details = details;
        return h('div', { style: { marginBottom: '12px' } }, h('label', { class: 'check' }, input, e.name),
          e.unlinkedPlayers.length ? h('p', { class: 'notice warn' }, `共通名簿に未連携の参加者が${e.unlinkedPlayers.length}人います。`) : null,
          !e.hasFinalRanking ? h('p', { class: 'notice warn' }, '有効な最終順位がありません。対象大会に切り替え、「順位」で最終順位を確定・公開してください。') : null,
          !e.unlinkedPlayers.length && e.hasFinalRanking ? h('small', {}, '集計可能') : null, details);
      }) : h('p', {}, '終了済みの大会がありません。'));
      updateAvailability();
    };
    const createRanking = action(async () => {
      creating = true; updateAvailability();
      try {
        const values = points.value.split(',').map(x => x.trim());
        if (values.some(x => !/^\d+$/.test(x))) throw new Error('順位ポイントは0以上の整数で入力してください');
        const res = await post('/admin/series', { name: title.value, points: values.map(Number), eventIds: checkboxes.filter(x => x.input.checked).map(x => x.e.id) });
        await load(res.id); toast('作成しました');
      } catch (e) {
        // 条件が別端末で変わった場合も、選択・名前・ポイントを保持して案内を更新する。
        await refreshEligibility().catch(() => {});
        throw e;
      } finally { creating = false; updateAvailability(); }
    });
    const createButton = h('button', { type: 'submit', class: 'primary' }, '作成・集計');
    const addCompetitor = action(async () => { await post('/admin/competitors', { name: name.value }); name.value = ''; await refreshEligibility(); });
    mount(main, h('div', { dataset: { persistent: '1' } }, h('h1', {}, '選手名簿・総合ランキング'), error,
      h('form', { class: 'card', onsubmit: async e => { e.preventDefault(); await addCompetitor(); } },
        h('h2', {}, '共通の選手名簿'), h('p', { class: 'muted' }, '同名の選手はIDで区別します。大会間で同じ人物を集計するときは、同じ名簿の選手を使います。'),
        h('div', { class: 'field' }, h('label', { for: 'roster-name' }, '選手名'), name),
        h('button', { type: 'submit', class: 'primary' }, '名簿に追加')),
      h('div', { class: 'card' }, h('h2', {}, '大会参加者と名簿の関連付け'),
        h('div', { class: 'grid cols-2' },
          h('div', { class: 'field' }, h('label', { for: 'roster-competitor' }, '名簿の選手'), selector),
          h('div', { class: 'field' }, h('label', { for: 'roster-player' }, 'この大会の参加者'), target)),
        linkage,
        h('div', { class: 'row' },
        h('button', { disabled: store.snap.event.state === 'finished', onclick: action(async () => {
          if (!selector.value) throw new Error('名簿の選手を選んでください');
          const res = await post(`/admin/events/${eventId}/players`, { players: [{ competitorId: selector.value }] });
          showIssued(res.players); await refreshNow(); go('players');
        }) }, 'この大会に登録してコード発行'),
        h('button', { class: 'primary', disabled: !store.snap.players.length, onclick: action(async () => {
          if (!selector.value) throw new Error('名簿の選手を選んでください');
          await put(`/admin/events/${eventId}/players/${target.value}/competitor`, { competitorId: selector.value }); await refreshNow(); await refreshEligibility(); toast('関連付けました');
        }) }, '既存参加者に関連付け'))),
      h('form', { class: 'card', onsubmit: async e => { e.preventDefault(); if (!createButton.disabled) await createRanking(); } }, h('h2', {}, '総合ランキングの作成'),
      h('div', { class: 'field' }, h('label', { for: 'series-name' }, 'ランキング名'), title),
      h('div', { class: 'field' }, h('label', { for: 'series-points' }, '1位からの順位ポイント'), points,
        h('p', { class: 'hint' }, 'カンマ区切りで入力します。設定した順位より下は0ポイントです。')),
      h('p', {}, '終了済み大会のみ集計します。全参加者を名簿に関連付けてください。同率順位は同じポイント、総合も同点は同率です。復元した同じ大会を重ねて選ばないでください。'),
      h('button', { type: 'button', onclick: action(refreshEligibility) }, '集計条件を再取得'), h('h3', { style: { marginTop: '16px' } }, '集計対象の大会'), eventList, selectionStatus, createButton),
      h('div', { class: 'card' }, h('h2', {}, '保存したランキング'), h('div', { class: 'row' }, list.series.map(s => h('button', { onclick: action(() => load(s.id)) }, s.name))), results)));
    showLinkage();
    renderEventChoices(events.events);
  })().catch(e => { if (token === generation) mount(main, h('p', { role: 'alert' }, e.message), h('button', { onclick: () => renderSeries(main) }, '再試行')); });
}
