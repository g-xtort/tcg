// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 運営ダッシュボード：現在回戦・参加人数・確定数・未処理一覧・次の操作・参加用URL/QR。
import { qrcode } from '../../vendor/qrcode.mjs';
import { badge, h, mount, downloadFile, toast } from '../../shared/ui.js';
import { go } from '../app.js';
import {
  applicationUrl, joinUrl, latestRound, matchBadge, nextRoundNumber, plannedRounds, pname, roundBadge, roundProgress, store,
} from '../common.js';

export function qrSvg(text) {
  const qr = qrcode(0, 'M');
  qr.addData(text);
  qr.make();
  const holder = h('div', { class: 'qr', role: 'img', 'aria-label': `QRコード：${text}` });
  // ライブラリが生成するSVG（入力はURLのみ）
  holder.innerHTML = qr.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
  return holder;
}

function stat(label, value) {
  return h('div', { class: 'stat' }, h('div', { class: 'label' }, label), h('div', { class: 'value' }, value));
}

export function renderDashboard(main) {
  const snap = store.snap;
  const ev = snap.event;
  const last = latestRound(snap);
  const prog = last ? roundProgress(snap, last.number) : null;
  const active = snap.players.filter((p) => p.status === 'active').length;
  const planned = plannedRounds(snap);
  const next = nextRoundNumber(snap);

  // 次の操作
  let action;
  if (ev.state === 'finished') {
    action = h('div', {}, h('p', {}, '最終順位は確定済みです。バックアップを保存してください。'),
      h('div', { class: 'row' }, h('button', { class: 'primary', onclick: () => go('standings') }, '最終順位を見る'), h('button', { onclick: () => go('settings') }, 'バックアップ')));
  } else if (snap.players.length === 0) {
    action = h('div', {}, h('p', {}, 'まず参加者を登録してください。'), h('button', { class: 'primary', onclick: () => go('players') }, '参加者を登録'));
  } else if (!last || (last.state === 'closed' && next)) {
    const n = next ?? 1;
    const done = last ? last.number : 0;
    const reached = planned > 0 && done >= planned;
    action = h('div', {},
      reached ? h('p', {}, `予定の${planned}回戦が終了しました。最終順位を確定してください。`) : h('p', {}, `第${n}回戦の組み合わせを作成できます（参加中 ${active} 名）。`),
      h('div', { class: 'row' },
        reached ? h('button', { class: 'primary', onclick: () => go('standings') }, '最終順位の確定へ') : null,
        h('button', { class: reached ? '' : 'primary', onclick: () => go('rounds', n) }, `第${n}回戦の組み合わせを作成`),
      ));
  } else if (last.state === 'draft') {
    action = h('div', {}, h('p', {}, `第${last.number}回戦の下書きがあります。確認して公開してください。`), h('button', { class: 'primary', onclick: () => go('rounds', last.number) }, '下書きを確認・公開'));
  } else if (last.state === 'published') {
    const allDone = prog.confirmed === prog.total;
    action = h('div', {},
      h('p', {}, allDone ? '全ての結果が確定しました。回戦を締切って集計してください。' : `結果受付中です（確定 ${prog.confirmed} / ${prog.total}）。`),
      h('button', { class: allDone ? 'primary' : '', onclick: () => go('rounds', last.number) }, allDone ? '締切・集計へ' : '対戦一覧・結果入力'));
  }

  // 未処理一覧
  const pending = last && last.state === 'published'
    ? snap.matches.filter((m) => m.roundNumber === last.number && m.b !== null && m.state !== 'confirmed')
      .sort((a, b) => ({ disputed: 0, pending: 1, unreported: 2 }[a.state] - { disputed: 0, pending: 1, unreported: 2 }[b.state]) || a.table - b.table)
    : [];

  const url = joinUrl(ev.id);
  mount(main,
    h('div', { class: 'card' },
      h('h1', {}, '進行状況'),
      h('div', { class: 'grid cols-4' },
        stat('参加中 / 登録', `${active} / ${snap.players.length}`),
        stat('現在回戦 / 予定', `${ev.currentRound} / ${planned || '—'}`),
        stat('確定 / 全対戦', prog ? `${prog.confirmed} / ${prog.total}` : '—'),
        stat('未報告 / 確認待ち / 不一致', prog ? `${prog.unreported} / ${prog.pending} / ${prog.disputed}` : '—'),
      ),
      last ? h('p', { style: { marginTop: '10px' } }, `第${last.number}回戦 `, roundBadge(last.state)) : null,
    ),
    h('div', { class: 'card' }, h('h2', {}, '次の操作'), action),
    h('div', { class: 'card' }, h('h2', {}, '大会参加の申込'),
      h('p', {}, `承認待ち ${snap.applications.filter(a => a.state === 'pending').length}件・${snap.registration.open ? '新規申込を受付中' : '新規申込の受付停止中'}`),
      h('p', {}, '申込者が名前を入力し、運営の承認後に参加者として登録されます。'),
      h('button', { class: 'primary', onclick: () => go('applications') }, '申込URL・QRと承認一覧'),
      h('p', {}, h('a', { href: applicationUrl(ev.id), target: '_blank', rel: 'noopener' }, applicationUrl(ev.id)))),
    pending.length ? h('div', { class: 'card' },
      h('h2', {}, `未処理の対戦（${pending.length}）`),
      h('div', { class: 'table-wrap' }, h('table', {},
        h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '卓'), h('th', {}, '対戦'), h('th', {}, '状態'))),
        h('tbody', {}, pending.map((m) => h('tr', {},
          h('td', { class: 'num' }, m.table),
          h('td', {}, `${pname(snap, m.a)} vs ${pname(snap, m.b)}`),
          h('td', {}, matchBadge(m)),
        ))),
      )),
      h('div', { class: 'row', style: { marginTop: '10px' } }, h('button', { onclick: () => go('rounds', last.number) }, '結果入力・裁定へ')),
    ) : null,
    h('div', { class: 'card' },
      h('h2', {}, '承認済み参加者の対戦画面URL・QRコード'),
      h('p', {}, '大会共通のURLです。参加者は各自の個別参加コードで本人認証します（QRだけでは他人の操作はできません）。'),
      h('div', { class: 'row' },
        qrSvg(url),
        h('div', { class: 'stack grow' },
          h('code', { style: { wordBreak: 'break-all' } }, url),
          h('div', { class: 'row' },
            h('button', { class: 'small', onclick: async () => { try { await navigator.clipboard.writeText(url); toast('URLをコピーしました'); } catch { toast('コピーできませんでした。表示されたURLを選択してコピーしてください。', { error: true }); } } }, 'URLをコピー'),
            h('button', { class: 'small', onclick: () => window.print() }, '印刷'),
            h('button', { class: 'small', onclick: () => downloadFile('event-qr.svg', qrSvg(url).querySelector('svg').outerHTML, 'image/svg+xml') }, 'QRを保存'),
          ),
        ),
      ),
    ),
    ev.state !== 'finished' && snap.players.some((p) => !p.hasCode) ? h('div', { class: 'notice warn' }, '参加コードが無効になっている参加者がいます。参加者画面から再発行してください。') : null,
    badge(`revision ${snap.revision}`),
  );
}
