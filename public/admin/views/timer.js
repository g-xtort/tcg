// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { get, post, Poller } from '../../shared/api.js';
import { h, mount, confirmDialog } from '../../shared/ui.js';
import { timerState, formatRemaining } from '../../shared/timer.js';
import { store } from '../common.js';

let dispose = () => {};
export function stopTimerView() { dispose(); dispose = () => {}; }

export function renderTimer(main) {
  stopTimerView();
  const eventId = store.eventId;
  let active = true, timer, anchor, lastPhase;
  const display = h('strong', { style: { fontSize: '5rem', fontVariantNumeric: 'tabular-nums' } }, '—');
  const phase = h('p');
  const error = h('p', { role: 'alert' });
  const minutes = h('input', { type: 'number', min: 1, max: 240, value: 30 });
  const extension = h('input', { type: 'number', min: 0, max: 60, value: 10 });
  const notice = h('input', { type: 'checkbox' });
  const tick = () => {
    if (!active || !timer) return;
    const s = timerState(timer, anchor.server + performance.now() - anchor.local);
    display.textContent = formatRemaining(s.remainingSeconds);
    phase.textContent = ({ main: '試合時間', extension: '終了宣言・延長中', ended: '延長時間終了・判定を確認' })[s.phase] + (s.running ? '' : '（停止中）');
    if (lastPhase && lastPhase !== s.phase && notice.checked) {
      if ('Notification' in window && Notification.permission === 'granted') new Notification(store.snap.event.name, { body: phase.textContent });
    }
    lastPhase = s.phase;
  };
  const accept = data => {
    // 操作前に始まった定期取得の応答が後から届いても、新しい状態を上書きしない。
    if (!active || (timer && data.timer.version < timer.version)) return;
    const changed = !timer || timer.version !== data.timer.version;
    timer = data.timer;
    anchor = { server: Date.parse(data.serverTime), local: performance.now() };
    buttons.forEach(b => b.disabled = store.snap.event.state === 'finished');
    if (changed) { minutes.value = timer.duration_seconds / 60; extension.value = timer.extension_seconds / 60; lastPhase = null; }
    error.textContent = '';
    tick();
  };
  const command = async action => {
    if (!timer) return;
    if (action === 'reset' && !await confirmDialog('タイマーのリセット', '経過時間をゼロに戻し、入力した時間を適用します。')) return;
    buttons.forEach(b => b.disabled = true);
    try {
      accept(await post(`/admin/events/${eventId}/timer`, { action, expectedVersion: timer.version, durationSeconds: Number(minutes.value) * 60, extensionSeconds: Number(extension.value) * 60 }));
    } catch (e) { error.textContent = e.message; }
    finally { buttons.forEach(b => b.disabled = store.snap.event.state === 'finished'); }
  };
  const buttons = [['start', '開始・再開'], ['pause', '一時停止'], ['reset', '設定してリセット']].map(([a, label]) => h('button', { onclick: () => command(a), disabled: true }, label));
  mount(main, h('div', { class: 'card', dataset: { persistent: '1' } }, h('h1', {}, '運営用タイマー'), display, phase,
    h('p', {}, '時間だけで勝敗は確定しません。終了宣言後の投了は認められません。延長は次ターン終了と追加時間経過の早い方で終了します。審判が確認してください。'),
    h('div', { class: 'grid cols-4' }, h('label', {}, '試合時間（分）', minutes), h('label', {}, '追加時間（分）', extension)),
    h('div', { class: 'row' }, buttons),
    h('label', {}, notice, '通知を使用する（この画面を開いている間）'),
    h('p', { class: 'muted' }, '試合中の参加者端末の利用は原則禁止です。通知は端末の設定や画面の停止状態により届かない場合があります。'), error));
  notice.addEventListener('change', async () => {
    if (notice.checked && 'Notification' in window && Notification.permission === 'default') await Notification.requestPermission();
  });
  const poller = new Poller(async () => accept(await get(`/admin/events/${eventId}/timer`)), { interval: 30000, onError: e => { error.textContent = e.message + ' 表示は古い可能性があります。'; } });
  const interval = setInterval(tick, 250);
  poller.start();
  dispose = () => { active = false; clearInterval(interval); poller.stop(); };
}
