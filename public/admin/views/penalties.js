// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 罰則・裁定記録：注意・警告・失格・退場を時刻・理由・裁定者付きで記録。累積ルールを表示し、最終裁定は運営が行う。
import { post } from '../../shared/api.js';
import { PENALTY_TYPES } from '../../shared/rules.js';
import { badge, fmtDateTime, h, mount, promptDialog, toast } from '../../shared/ui.js';
import { refreshNow, showError } from '../app.js';
import { penaltyLabel, pname, store } from '../common.js';
import { penaltyAdvice } from '../engine/standings.js';

export function renderPenalties(main) {
  const snap = store.snap;
  const finished = snap.event.state === 'finished';
  const playerSel = h('select', {}, h('option', { value: '' }, '選手を選択'), snap.players.map((p) => h('option', { value: p.id }, `${p.number}. ${p.name}`)));
  const typeSel = h('select', {}, Object.entries(PENALTY_TYPES).map(([k, v]) => h('option', { value: k }, v.label)));
  const reason = h('input', { type: 'text', placeholder: '例：試合の遅延' });
  const judge = h('input', { type: 'text', placeholder: '例：ヘッドジャッジ 佐藤' });
  const round = h('input', { type: 'number', min: 0, max: 20, value: snap.event.currentRound || '' });
  const apply = h('input', { type: 'checkbox', checked: true });
  const adviceBox = h('div');
  const updateAdvice = () => {
    const pid = playerSel.value;
    adviceBox.replaceChildren();
    if (!pid) return;
    const a = penaltyAdvice(snap.penalties, pid);
    if (a.level !== 'none') adviceBox.append(h('div', { class: 'notice warn' }, a.message));
  };
  playerSel.addEventListener('change', updateAdvice);
  const form = h('form', {
    class: 'card',
    oninput: () => { form.dataset.editing = reason.value || judge.value ? '1' : ''; },
    onsubmit: async (e) => {
      e.preventDefault();
      if (!playerSel.value) return showError(new Error('選手を選択してください'));
      if (!reason.value.trim()) return showError(new Error('理由を入力してください'));
      try {
        await post(`/admin/events/${snap.event.id}/penalties`, {
          playerId: playerSel.value, type: typeSel.value, reason: reason.value.trim(), judge: judge.value.trim() || null,
          roundNumber: round.value === '' ? null : Number(round.value),
          applyStatus: apply.checked,
        });
        delete form.dataset.editing;
        toast('記録しました');
        refreshNow();
      } catch (err) { showError(err); }
    },
  },
  h('h2', {}, '罰則の記録'),
  h('p', { class: 'muted' }, '累積の目安：注意2回で警告、警告後の注意または警告で失格。アプリは自動で罰則・勝敗を決定しません。最終裁定は運営が行ってください。失格時の相手の不戦勝は、該当試合の結果を「不戦勝」で確定してください。'),
  h('div', { class: 'grid cols-4' },
    h('div', { class: 'field' }, h('label', {}, '選手'), playerSel),
    h('div', { class: 'field' }, h('label', {}, '種別'), typeSel),
    h('div', { class: 'field' }, h('label', {}, '回戦'), round),
    h('div', { class: 'field' }, h('label', {}, '裁定者'), judge),
  ),
  h('div', { class: 'field' }, h('label', {}, '理由（必須）'), reason),
  h('label', { class: 'check' }, apply, '失格・退場の場合は参加状態も変更し、以降の組み合わせから除外する'),
  adviceBox,
  h('button', { class: 'primary', type: 'submit', style: { marginTop: '10px' } }, '記録する'),
  );

  const list = [...snap.penalties].reverse();
  mount(main,
    finished ? null : form,
    h('div', { class: 'card' },
      h('h2', {}, `罰則・裁定の記録（${snap.penalties.filter((p) => !p.voided).length}件）`),
      list.length === 0 ? h('p', { class: 'muted' }, '記録はありません。') : h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', {}, '日時'), h('th', {}, '選手'), h('th', {}, '種別'), h('th', { class: 'num' }, '回戦'), h('th', {}, '理由'), h('th', {}, '裁定者'), h('th', { class: 'no-print' }, ''))),
        h('tbody', {}, list.map((p) => h('tr', { class: p.voided ? 'dim' : '' },
          h('td', {}, fmtDateTime(p.createdAt)),
          h('td', {}, pname(snap, p.playerId)),
          h('td', {}, badge(penaltyLabel(p.type), p.type === 'caution' ? 'warn' : 'danger'), p.voided ? badge('取消', '') : null),
          h('td', { class: 'num' }, p.roundNumber ?? '—'),
          h('td', {}, p.reason, p.voided ? h('div', {}, h('small', {}, `取消理由：${p.voidReason}`)) : null),
          h('td', {}, p.judge),
          h('td', { class: 'no-print' }, !p.voided && !finished ? h('button', { class: 'small', onclick: () => voidPenalty(p) }, '取消') : null),
        ))),
      )),
    ),
  );
}

async function voidPenalty(p) {
  const reason = await promptDialog('罰則記録の取消', '取消理由', { note: '記録は削除されず、取消として履歴に残ります。参加状態は自動では戻りません（必要なら参加者画面で変更）。', okLabel: '取消する' });
  if (!reason) return;
  try {
    await post(`/admin/events/${store.eventId}/penalties/${p.id}/void`, { reason });
    toast('取消しました');
    refreshNow();
  } catch (e) { showError(e); }
}
