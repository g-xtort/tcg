// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { afterEach, expect, it, vi } from 'vitest';
import { stubDom } from './fake-dom.js';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

it('組み合わせ取得の429は再描画で再送せず、手動更新で1回だけ再試行する', async () => {
  vi.useFakeTimers();
  const root = stubDom();
  vi.stubGlobal('location', { search: '?event=e' });
  const event = { id: 'e', name: '試験大会', currentRound: 1, state: 'running' };
  let count = 0;
  vi.stubGlobal('fetch', vi.fn(async url => {
    if (url.endsWith('/pairings')) { count++; return Response.json({ error: { code: 'limited', message: '上限' } }, { status: 429 }); }
    return Response.json({ event, revision: 1, me: { number: 1, name: '選手', status: 'active' }, current: null, history: [] });
  }));
  await import('../../public/player/app.js');
  await vi.waitFor(() => expect(root.find('組み合わせ', 'click')).toBeTruthy());
  root.find('組み合わせ', 'click').events.click({ preventDefault() {} });
  await vi.waitFor(() => expect(root.text()).toContain('上限'));
  for (let i = 0; i < 30; i++) await Promise.resolve();
  expect(count).toBe(1);
  await root.find('更新', 'click').events.click();
  for (let i = 0; i < 30; i++) await Promise.resolve();
  expect(count).toBe(2);
});

it('取得中に次の回戦が公開されたら、届いた古い組み合わせを最新と扱わず取得し直す', async () => {
  vi.useFakeTimers();
  const root = stubDom();
  vi.stubGlobal('location', { search: '?event=e' });
  const event = { id: 'e', name: '試験大会', currentRound: 1, state: 'running' };
  const pairing = n => ({ pairings: [{ roundNumber: n, table: 1, a: { number: 1, name: 'A' }, b: { number: 2, name: 'B' }, confirmed: false }] });
  let revision = 1, count = 0, release;
  vi.stubGlobal('fetch', vi.fn(url => {
    if (url.endsWith('/pairings')) return ++count === 1 ? new Promise(r => { release = () => r(Response.json(pairing(1))); }) : Promise.resolve(Response.json(pairing(2)));
    return Promise.resolve(Response.json({ event: { ...event, currentRound: revision }, revision, me: { number: 1, name: '選手', status: 'active' }, current: null, history: [] }));
  }));
  await import('../../public/player/app.js');
  await vi.waitFor(() => expect(root.find('組み合わせ', 'click')).toBeTruthy());
  root.find('組み合わせ', 'click').events.click({ preventDefault() {} });
  await vi.waitFor(() => expect(count).toBe(1));
  revision = 2;
  await vi.advanceTimersByTimeAsync(31000);
  expect(count).toBe(1);
  release();
  await vi.waitFor(() => expect(root.text()).toContain('第2回戦の組み合わせ'));
  expect(count).toBe(2);
});
