// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { afterEach, expect, it, vi } from 'vitest';
import { stubDom } from './fake-dom.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

it('開始操作より後に届いた古い取得結果で、停止中の表示へ戻らない', async () => {
  vi.useFakeTimers();
  const root = stubDom();
  const at = '2026-12-13T00:00:00.000Z';
  const reply = (version, started_at) => Response.json({ serverTime: at, timer: { version, started_at, elapsed_ms: 0, duration_seconds: 1800, extension_seconds: 600 } });
  let gets = 0, release;
  vi.stubGlobal('fetch', vi.fn((url, options) => {
    if (options.method === 'POST') return Promise.resolve(reply(2, at));
    return ++gets === 1 ? Promise.resolve(reply(1, null)) : new Promise(r => { release = () => r(reply(1, null)); });
  }));
  const { store } = await import('../../public/admin/common.js');
  store.eventId = 'e'; store.snap = { event: { name: '試験大会', state: 'running' } };
  const { renderTimer, stopTimerView } = await import('../../public/admin/views/timer.js');
  renderTimer(root);
  await vi.waitFor(() => expect(root.text()).toContain('（停止中）'));
  await vi.advanceTimersByTimeAsync(31000);
  expect(release).toBeTruthy();
  await root.find('開始・再開', 'click').events.click();
  expect(root.text()).not.toContain('（停止中）');
  release();
  await vi.advanceTimersByTimeAsync(500);
  expect(root.text()).not.toContain('（停止中）');
  stopTimerView();
});
