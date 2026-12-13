// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 管理者画面：認証・大会選択・ヘッダ常時表示・画面切替・定期更新。
import { ApiError, Poller, get, post } from '../shared/api.js';
import { badge, confirmDialog, dialog, fmtTime, h, mount, toast } from '../shared/ui.js';
import { eventStateLabel, latestRound, refreshSnapshot, roundProgress, roundStateLabel, store } from './common.js';
import { renderDashboard } from './views/dashboard.js';
import { renderPlayers } from './views/players.js';
import { renderRounds } from './views/rounds.js';
import { renderStandings } from './views/standings.js';
import { renderPenalties } from './views/penalties.js';
import { renderSettings, renderNoEvent } from './views/settings.js';

import { renderTimer, stopTimerView } from './views/timer.js';
import { renderSeries } from './views/series.js';
import { renderApplications } from './views/applications.js';

const root = document.getElementById('app');

const NAV = [
  ['dashboard', 'ダッシュボード'],
  ['players', '参加者'],
  ['applications', '参加申込'],
  ['rounds', '組み合わせ・結果'],
  ['standings', '順位'],
  ['penalties', '罰則・裁定'],
  ['timer', 'タイマー'],
  ['series', '名簿・総合ランキング'],
  ['settings', '設定・保存'],
];
const VIEWS = {
  dashboard: renderDashboard,
  players: renderPlayers,
  applications: renderApplications,
  rounds: renderRounds,
  standings: renderStandings,
  penalties: renderPenalties,
  settings: renderSettings,
  timer: renderTimer,
  series: renderSeries,
};

let poller = null;
let eventRequest = 0;
const header = h('header', { class: 'appbar' });
const nav = h('nav', { class: 'tabs', 'aria-label': '管理メニュー' });
const main = h('main', { class: 'container', id: 'main' });

function route() {
  const [view, arg] = location.hash.replace(/^#\/?/, '').split('/');
  return { view: VIEWS[view] ? view : 'dashboard', arg };
}

export function go(view, arg) {
  location.hash = `#/${view}${arg !== undefined ? `/${arg}` : ''}`;
}

async function boot() {
  try {
    const me = await get('/admin/me');
    store.admin = me.admin;
  } catch (e) {
    if (e instanceof ApiError && e.status === 401) return renderAuth();
    return renderFatal(e);
  }
  await loadEvents();
  renderShell();
}

export async function loadEvents(preferId) {
  const request = ++eventRequest;
  const { events } = await get('/admin/events');
  if (request !== eventRequest) return;
  store.events = events;
  const saved = preferId ?? sessionStorageGet('tcg_admin_event');
  const active = events.find((e) => e.state !== 'finished');
  const chosen = events.find((e) => e.id === saved) ?? active ?? events[0] ?? null;
  store.eventId = chosen?.id ?? null;
  store.snap = null;
  if (store.eventId) {
    sessionStorageSet('tcg_admin_event', store.eventId);
    await refreshSnapshot({ full: true });
  }
}

export async function switchEvent(id) {
  if (id !== store.eventId && main.querySelector('[data-editing="1"]') && !await confirmDialog('大会の切替', '入力中の内容を閉じて別の大会を表示しますか？')) { renderHeader(); return; }
  stopTimerView();
  delete main.dataset.view;
  await loadEvents(id);
  renderShell();
}

function sessionStorageGet(k) { try { return sessionStorage.getItem(k); } catch { return null; } }
function sessionStorageSet(k, v) { try { sessionStorage.setItem(k, v); } catch { /* ignore */ } }

function renderShell() {
  mount(root, header, nav, main);
  if (!poller) {
    poller = new Poller(() => refreshSnapshot(), {
      interval: 30000,
      onError: (e) => {
        store.fetchError = e;
        renderHeader();
        if (e instanceof ApiError && e.status === 401) location.reload();
      },
      onSuccess: () => renderHeader(),
    });
    store.listeners.add(() => { renderHeader(); renderView(); });
    window.addEventListener('hashchange', () => { renderNav(); renderView(); });
    poller.start();
  }
  renderHeader();
  renderNav();
  renderView();
}

export function refreshNow() {
  return poller?.now();
}

function renderHeader() {
  const snap = store.snap;
  const refreshBtn = h('button', { class: 'small no-print', onclick: () => poller?.now(), title: '最新の状態を取得' }, '更新');
  if (!snap) {
    mount(header, h('div', { class: 'inner' }, h('span', { class: 'title' }, 'TCG大会運営（運営者）'), h('span', { class: 'grow' }), refreshBtn));
    return;
  }
  const last = latestRound(snap);
  const selectedEvent = store.events.find(e => e.id === snap.event.id);
  if (selectedEvent) Object.assign(selectedEvent, snap.event, { playerCount: snap.players.length });
  const prog = last ? roundProgress(snap, last.number) : null;
  const unconfirmed = prog ? prog.total - prog.confirmed : 0;
  const parts = [
    badge(eventStateLabel(snap.event.state), snap.event.state === 'finished' ? 'ok' : snap.event.state === 'running' ? 'info' : ''),
    last ? badge(`第${last.number}回戦：${roundStateLabel(last.state)}`, last.state === 'draft' ? 'warn' : last.state === 'published' ? 'info' : 'ok') : badge('組み合わせ未作成'),
  ];
  if (last && last.state === 'published') {
    parts.push(badge(`未確定 ${unconfirmed} / ${prog.total}`, unconfirmed ? 'warn' : 'ok'));
    parts.push(badge(`未報告卓 ${prog.unreported}`, prog.unreported ? 'warn' : 'ok'));
    if (prog.disputed) parts.push(badge(`不一致 ${prog.disputed}`, 'danger'));
  }
  const stale = store.fetchError
    ? badge(`通信エラー：最終取得 ${fmtTime(store.lastFetch)}（古い情報の可能性）`, 'danger')
    : h('small', {}, `更新 ${fmtTime(store.lastFetch)}`);
  mount(header, h('div', { class: 'inner' },
    h('span', { class: 'title' }, snap.event.name),
    h('select', { 'aria-label': '操作する大会', onchange: e => switchEvent(e.target.value) }, store.events.map(ev => h('option', { value: ev.id, selected: ev.id === store.eventId }, ev.name))),
    h('div', { class: 'statusline' }, parts),
    h('span', { class: 'grow' }),
    stale,
    refreshBtn,
  ));
}

function renderNav() {
  const { view } = route();
  mount(nav, NAV.map(([k, label]) => h('a', { href: `#/${k}`, class: k === view ? 'active' : '', 'aria-current': k === view ? 'page' : null }, label)));
}

function renderView() {
  if (route().view !== 'timer') stopTimerView();
  if (!store.eventId) {
    nav.hidden = true;
    return renderNoEvent(main);
  }
  nav.hidden = false;
  if (!store.snap) return;
  const { view, arg } = route();
  // 入力中のフォームを定期更新で消さない
  if (main.dataset.view === view && main.dataset.arg === (arg ?? '') && main.querySelector('[data-editing="1"], [data-persistent="1"]')) return;
  main.dataset.view = view;
  main.dataset.arg = arg ?? '';
  try {
    VIEWS[view](main, arg);
  } catch (e) {
    console.error(e);
    mount(main, h('div', { class: 'notice danger' }, `画面の表示に失敗しました：${e.message}`));
  }
}

export function rerender() {
  delete main.dataset.view;
  renderView();
}

// ---- 認証 ----
async function renderAuth() {
  let status = { needsSetup: false };
  try { status = await get('/admin/setup-status'); } catch { /* ignore */ }
  if (status.needsSetup) return renderSetup(status);
  const user = h('input', { type: 'text', autocomplete: 'username', id: 'u' });
  const pass = h('input', { type: 'password', autocomplete: 'current-password', id: 'p' });
  const err = h('div', { class: 'notice danger', hidden: true, role: 'alert' });
  const form = h('form', {
    class: 'card stack',
    onsubmit: async (ev) => {
      ev.preventDefault();
      err.hidden = true;
      try {
        await post('/admin/login', { username: user.value, password: pass.value });
        pass.value = '';
        boot();
      } catch (e) {
        err.textContent = e.message;
        err.hidden = false;
      }
    },
  },
  h('h1', {}, '運営者ログイン'),
  err,
  h('div', { class: 'field' }, h('label', { for: 'u' }, 'ユーザー名'), user),
  h('div', { class: 'field' }, h('label', { for: 'p' }, 'パスワード'), pass),
  h('button', { class: 'primary big', type: 'submit' }, 'ログイン'),
  h('p', { class: 'muted' }, h('a', { href: '/player/' }, '参加者の方はこちら')),
  );
  mount(root, h('div', { class: 'narrow' }, form));
  user.focus();
}

function renderSetup(status) {
  // 一度限りのトークン。貼り付けた内容を確認でき、パスワードの自動入力が入らないよう通常のテキスト欄にする
  const token = h('input', { type: 'text', id: 't', autocomplete: 'off', spellcheck: 'false', autocapitalize: 'off' });
  const user = h('input', { type: 'text', id: 'u', autocomplete: 'username', value: 'admin' });
  const pass = h('input', { type: 'password', id: 'p', autocomplete: 'new-password' });
  const pass2 = h('input', { type: 'password', id: 'p2', autocomplete: 'new-password' });
  const err = h('div', { class: 'notice danger', hidden: true, role: 'alert' });
  const form = h('form', {
    class: 'card stack',
    onsubmit: async (ev) => {
      ev.preventDefault();
      err.hidden = true;
      try {
        if (pass.value !== pass2.value) throw new Error('確認用パスワードが一致しません');
        await post('/admin/setup', { token: token.value, username: user.value, password: pass.value });
        await post('/admin/login', { username: user.value, password: pass.value });
        toast('初期管理者を登録しました');
        boot();
      } catch (e) {
        err.textContent = e.message;
        err.hidden = false;
      }
    },
  },
  h('h1', {}, '初期管理者の登録'),
  h('p', {}, 'デプロイ時に設定した初期設定トークン（ADMIN_SETUP_TOKEN）が必要です。登録は一度だけ行えます。'),
  status.setupTokenConfigured ? null : h('div', { class: 'notice warn' }, 'サーバに ADMIN_SETUP_TOKEN が設定されていません。導入手順（docs/deploy.md）を確認してください。'),
  err,
  h('div', { class: 'field' }, h('label', { for: 't' }, '初期設定トークン'), token),
  h('div', { class: 'field' }, h('label', { for: 'u' }, 'ユーザー名'), user),
  h('div', { class: 'field' }, h('label', { for: 'p' }, 'パスワード', h('span', { class: 'hint' }, '（10文字以上）')), pass),
  h('div', { class: 'field' }, h('label', { for: 'p2' }, 'パスワード（確認）'), pass2),
  h('button', { class: 'primary big', type: 'submit' }, '登録してログイン'),
  );
  mount(root, h('div', { class: 'narrow' }, form));
}

function renderFatal(e) {
  mount(root, h('div', { class: 'narrow' }, h('div', { class: 'card' },
    h('h1', {}, '接続できません'),
    h('p', {}, e.message ?? String(e)),
    h('button', { class: 'primary', onclick: () => boot() }, '再試行'),
  )));
}

export async function logout() {
  try { await post('/common/logout', { kind: 'admin' }); } catch { /* ignore */ }
  poller?.stop();
  location.reload();
}

/** API エラーを利用者向けに表示（保存成功と誤認させない） */
export function showError(e, title = '処理できませんでした') {
  const lines = [h('p', {}, e.message ?? String(e))];
  if (Array.isArray(e.data?.details)) lines.push(h('ul', {}, e.data.details.map((d) => h('li', {}, d))));
  if (e.status === 0 || e.retryable) lines.push(h('p', { class: 'muted' }, '通信や一時的な障害の可能性があります。「更新」で最新状態を確認してから再実行してください。'));
  if (e.status === 409) lines.push(h('p', { class: 'muted' }, '他の操作でデータが変わっています。最新状態を取得しました。'));
  if (e.status === 409 || e.status === 0) refreshNow();
  return dialog({ title, body: h('div', {}, lines), buttons: [{ label: '閉じる', value: true, primary: true }] });
}

boot();
