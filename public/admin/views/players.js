// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 参加者管理：登録（個別コード発行・コード票印刷）、名前変更、棄権・失格、コード再発行、削除。
import { del, patch, post } from '../../shared/api.js';
import { PLAYER_STATUS, MAX_PLAYERS } from '../../shared/rules.js';
import { confirmDialog, dialog, h, mount, promptDialog, toast } from '../../shared/ui.js';
import { refreshNow, rerender, showError } from '../app.js';
import { joinUrl, penaltyLabel, statusBadge, store } from '../common.js';
import { penaltyAdvice } from '../engine/standings.js';
import { qrSvg } from './dashboard.js';

let issuedEventId = null;
let issued = null; // 直近に発行したコード（この画面でのみ一時表示）

export function showIssued(list) {
  issued = list; issuedEventId = store.eventId;
}

export function renderPlayers(main) {
  const snap = store.snap;
  const ev = snap.event;
  if (issuedEventId !== ev.id) { issued = null; issuedEventId = ev.id; }
  const finished = ev.state === 'finished';
  const textarea = h('textarea', {
    placeholder: '1行に1名ずつ入力（例：山田太郎）\n参加者番号を指定する場合は「番号,名前」',
    oninput: () => { textarea.dataset.editing = textarea.value ? '1' : ''; },
  });

  const addForm = h('form', {
    class: 'card',
    onsubmit: async (e) => {
      e.preventDefault();
      const lines = textarea.value.split(/\r?\n/).map((s) => s.trim()).filter(Boolean);
      if (!lines.length) return;
      const players = lines.map((line) => {
        const m = line.match(/^(\d{1,4})\s*[,，、\t]\s*(.+)$/);
        return m ? { number: Number(m[1]), name: m[2].trim() } : { name: line };
      });
      if (ev.currentRound > 0 && !(await confirmDialog('途中参加の登録', `第${ev.currentRound}回戦以降の途中参加として登録します。次の組み合わせ生成から対象になります（途中参加の扱いは運営判断）。`, { okLabel: '登録する' }))) return;
      try {
        const res = await post(`/admin/events/${ev.id}/players`, { players });
        issued = res.players;
        textarea.value = '';
        delete textarea.dataset.editing;
        toast(`${res.players.length}名を登録しました`);
        await refreshNow();
        rerender();
      } catch (err) {
        showError(err, '登録できませんでした');
      }
    },
  },
  h('h2', {}, '参加者の登録'),
  h('p', { class: 'muted' }, `初期版の上限は${MAX_PLAYERS}名です。登録時に個別参加コードを発行します。コードは発行直後にのみ表示されるため、必ず印刷・配布してください（紛失時は再発行）。`),
  h('div', { class: 'field' }, textarea),
  h('button', { class: 'primary', type: 'submit' }, '登録してコードを発行'),
  );

  const rows = snap.players.map((p) => {
    const pens = snap.penalties.filter((x) => x.playerId === p.id && !x.voided);
    const advice = penaltyAdvice(snap.penalties, p.id);
    return h('tr', { class: p.status === 'active' ? '' : 'dim' },
      h('td', { class: 'num' }, p.number),
      h('td', {}, p.name),
      h('td', {}, statusBadge(p.status), p.statusRound ? h('small', {}, ` 第${p.statusRound}回戦`) : null),
      h('td', {}, pens.length ? pens.map((x) => penaltyLabel(x.type)).join('・') : '—', advice.level !== 'none' && advice.level !== 'disqualified' ? h('div', {}, h('small', { class: 'muted' }, advice.message)) : null),
      h('td', {}, p.hasCode ? '発行済み' : h('span', { class: 'badge danger' }, '無効')),
      h('td', { class: 'no-print' }, finished ? null : h('div', { class: 'row' },
        h('button', { class: 'small', onclick: () => rename(p) }, '名前'),
        h('button', { class: 'small', onclick: () => changeStatus(p) }, '状態'),
        h('button', { class: 'small', onclick: () => reissue(p) }, 'コード再発行'),
        ev.state === 'preparing' ? h('button', { class: 'small danger', onclick: () => remove(p) }, '削除') : null,
      )),
    );
  });

  mount(main,
    issued ? slipsCard(ev, issued) : null,
    finished ? null : addForm,
    h('div', { class: 'card' },
      h('div', { class: 'row between' },
        h('h2', {}, `参加者一覧（${snap.players.length}名・参加中 ${snap.players.filter((p) => p.status === 'active').length}名）`),
        h('button', { class: 'small no-print', onclick: () => window.print() }, '印刷'),
      ),
      snap.players.length === 0 ? h('p', { class: 'muted' }, 'まだ登録がありません。') :
        h('div', { class: 'table-wrap' }, h('table', {},
          h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '番号'), h('th', {}, '名前'), h('th', {}, '参加状態'), h('th', {}, '罰則'), h('th', {}, '参加コード'), h('th', { class: 'no-print' }, '操作'))),
          h('tbody', {}, rows),
        )),
    ),
  );
}

function slipsCard(ev, list) {
  const url = joinUrl(ev.id);
  return h('div', { class: 'card' },
    h('div', { class: 'row between no-print' },
      h('h2', {}, '発行した参加コード'),
      h('div', { class: 'row' },
        h('button', { class: 'primary small', onclick: () => window.print() }, 'コード票を印刷'),
        h('button', { class: 'small', onclick: async () => {
          if (await confirmDialog('表示を閉じる', 'この表示を閉じると、コードは再表示できません（再発行は可能）。印刷・配布は済みましたか？', { okLabel: '閉じる' })) {
            issued = null;
            rerender();
          }
        } }, '閉じる'),
      ),
    ),
    h('div', { class: 'notice warn no-print' }, 'コードは本人確認用の秘密情報です。本人以外に見せないでください。この画面を離れると再表示できません。'),
    h('div', { class: 'slips' }, list.map((p) => h('div', { class: 'slip' },
      h('div', {}, h('strong', {}, ev.name)),
      h('div', {}, `No.${p.number} ${p.name}`),
      h('div', { class: 'code' }, p.code),
      h('small', {}, '参加ページ：'), h('div', { style: { wordBreak: 'break-all', fontSize: '.75rem' } }, url),
    ))),
    h('div', { class: 'row', style: { marginTop: '10px' } }, h('small', { class: 'muted' }, '参加ページQR（全員共通）'), qrSvg(url)),
  );
}

async function rename(p) {
  const name = await promptDialog('名前の変更', '名前（エントリーネーム）', { value: p.name });
  if (!name || name === p.name) return;
  try {
    await patch(`/admin/events/${store.eventId}/players/${p.id}`, { name });
    toast('変更しました');
    refreshNow();
  } catch (e) { showError(e); }
}

async function changeStatus(p) {
  const select = h('select', {}, Object.entries(PLAYER_STATUS).map(([k, v]) => h('option', { value: k, selected: k === p.status }, v)));
  const reason = h('input', { type: 'text', placeholder: '例：体調不良により棄権' });
  await dialog({
    title: `${p.number}. ${p.name} の参加状態`,
    body: h('div', {},
      h('p', { class: 'muted' }, '棄権・失格・退場の選手は以降の組み合わせから除外されます。過去の試合と得点は削除されません。誤操作の訂正（参加中へ戻す）も履歴に残ります。失格時の相手の不戦勝は、該当試合の結果を「不戦勝」で運営確定してください。'),
      h('div', { class: 'field' }, h('label', {}, '参加状態'), select),
      h('div', { class: 'field' }, h('label', {}, '理由（必須）'), reason),
    ),
    buttons: [{ label: '変更する', value: true, primary: true }],
    onSubmit: async () => {
      if (select.value === p.status) return true;
      if (!reason.value.trim()) throw new Error('理由を入力してください');
      await patch(`/admin/events/${store.eventId}/players/${p.id}`, { status: select.value, reason: reason.value.trim() });
      toast('参加状態を変更しました');
      refreshNow();
      return true;
    },
  });
}

async function reissue(p) {
  if (!(await confirmDialog('参加コードの再発行', `${p.number}. ${p.name} の参加コードを再発行します。旧コードとログイン中の端末は無効になります。`, { okLabel: '再発行' }))) return;
  try {
    const res = await post(`/admin/events/${store.eventId}/players/${p.id}/reissue-code`);
    issued = [res.player];
    refreshNow();
    rerender();
  } catch (e) { showError(e); }
}

async function remove(p) {
  if (!(await confirmDialog('参加者の削除', `${p.number}. ${p.name} を削除します（組み合わせ作成前のみ可能）。`, { okLabel: '削除', danger: true }))) return;
  try {
    await del(`/admin/events/${store.eventId}/players/${p.id}`);
    toast('削除しました');
    refreshNow();
  } catch (e) { showError(e); }
}
