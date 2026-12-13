// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { api, ApiError, get, post, Poller } from '../shared/api.js';
import { badge, fmtDateTime, h, mount } from '../shared/ui.js';

const root = document.getElementById('app');
const eventId = new URLSearchParams(location.search).get('event');
const storageKey = `tcg-application-${eventId}`;
let saved = null, info = null, result = null, error = '', poller = null, busy = false;
try { saved = JSON.parse(localStorage.getItem(storageKey) ?? 'null'); } catch { /* この画面内ではメモリに保持する */ }
if (!saved || !/^[a-f0-9]{64}$/.test(saved.token ?? '')) saved = null;

const path = `/common/events/${encodeURIComponent(eventId)}`;
const headers = () => ({ Authorization: 'Bearer ' + saved.token });

async function refresh() {
  if (!saved) return;
  const data = await api('GET', path + '/application', undefined, headers());
  result = data;
  info.event.state = data.eventState;
  if (data.eventState === 'finished') info.open = false;
  error = '';
  if (result.application.state !== 'pending' || data.eventState === 'finished') poller?.stop();
  render();
}

function startPolling() {
  poller?.stop();
  if (result?.application.state !== 'pending' || info.event.state === 'finished') return;
  poller = new Poller(refresh, { interval: 30000, onError: e => { error = e.message; render(); } });
  poller.start();
}

async function submit(name) {
  busy = true; error = '';
  if (!saved) {
    const bytes = new Uint8Array(32); crypto.getRandomValues(bytes);
    saved = { token: [...bytes].map(x => x.toString(16).padStart(2, '0')).join(''), name };
  } else saved.name = name;
  try {
    // 応答を失っても、同じ確認情報で再送・状態確認できる。
    localStorage.setItem(storageKey, JSON.stringify(saved));
  } catch { error = 'この端末では申込情報を保存できません。承認までこの画面を閉じずにお待ちください。'; }
  const warning = error;
  render();
  try {
    await post(path + '/applications', { name, receiptToken: saved.token });
    await refresh();
    error = warning;
    startPolling();
  } catch (e) { error = e.message; }
  finally { busy = false; render(); }
}

function render() {
  if (!info) return;
  const a = result?.application;
  const name = h('input', { id: 'applicant-name', type: 'text', required: true, maxLength: 50, autocomplete: 'nickname', value: saved?.name ?? '' });
  const form = !a ? h('form', {
    class: 'card stack', onsubmit: async e => {
      e.preventDefault();
      const value = name.value.trim();
      if (!value) { error = '名前を入力してください'; return render(); }
      if (!busy) await submit(value);
    },
  }, h('h2', {}, '参加申込'), h('label', { for: 'applicant-name' }, '名前（エントリーネーム）'), name,
  h('p', {}, '申込後、運営が参加を承認すると大会参加者として登録されます。'),
  h('button', { class: 'primary big', disabled: busy || !info.open }, busy ? '送信中…' : '参加を申し込む')) : null;
  const state = a ? h('div', { class: 'card stack' },
    h('h2', {}, a.name),
    badge({ pending: '承認待ち', approved: '参加承認済み', rejected: '参加見送り' }[a.state], { pending: 'warn', approved: 'ok', rejected: 'danger' }[a.state]),
    h('p', {}, `申込日時 ${fmtDateTime(a.createdAt)}`),
    a.state === 'pending' ? h('p', {}, info.event.state === 'finished' ? '大会は終了しました。申込の扱いは運営に確認してください。' : '運営の承認をお待ちください。この画面で承認状況を確認できます。') : null,
    a.state === 'rejected' ? h('p', {}, a.note || '詳しくは大会の運営にお問い合わせください。') : null,
    result.code ? [
      h('p', {}, `参加者番号 ${result.player.number}・${result.player.name}`),
      h('p', {}, '参加コードを控えてください。別の端末でも、このコードで対戦画面に入れます。'),
      h('div', { class: 'code', 'aria-label': '参加コード' }, result.code),
      h('button', { class: 'primary big', disabled: busy, onclick: async e => {
        if (busy) return;
        busy = true; e.currentTarget.disabled = true;
        try { await api('POST', path + '/application/claim', {}, headers()); location.href = `/player/?event=${encodeURIComponent(eventId)}`; }
        catch (e) { error = e.message; busy = false; render(); }
      } }, '対戦画面へ進む'),
    ] : null,
    result.credentialUnavailable ? h('p', {}, '参加コードが再発行または失効されています。運営に確認してください。') : null,
    h('button', { onclick: () => poller ? poller.now() : refresh().catch(e => { error = e.message; render(); }) }, '承認状況を更新'),
  ) : null;
  mount(root, h('main', { class: 'narrow' }, h('h1', {}, info.event.name),
    !info.open ? h('p', { class: 'notice warn' }, '現在、新しい参加申込は受け付けていません。') : null,
    error ? h('p', { class: 'notice danger', role: 'alert' }, error) : null,
    form, state,
    h('p', { class: 'muted' }, '申込の確認情報はこのブラウザに保存されます。別の端末への変更やブラウザデータの削除後に確認できない場合は、運営に連絡してください。'),
    h('p', {}, h('a', { href: `/player/?event=${encodeURIComponent(eventId)}` }, '参加コードをお持ちの方は対戦画面へ'))));
}

async function boot() {
  if (!eventId) return mount(root, h('main', { class: 'narrow' }, h('h1', {}, '大会参加申込'), h('p', {}, '運営から案内された申込URLまたはQRコードを開いてください。')));
  try {
    info = await get(path + '/registration');
    document.title = info.event.name + '｜参加申込';
    if (saved) {
      try { await refresh(); }
      catch (e) { if (!(e instanceof ApiError && e.status === 404)) error = e.message; }
    }
    render(); startPolling();
  } catch (e) { mount(root, h('main', { class: 'narrow' }, h('h1', {}, '申込画面を開けません'), h('p', { role: 'alert' }, e.message), h('button', { onclick: boot }, '再試行'))); }
}

boot();
