// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { afterEach, expect, it, vi } from 'vitest';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.resetModules(); });

it('組み合わせ取得の429は再描画で再送せず、手動更新で1回だけ再試行する', async () => {
  vi.useFakeTimers();
  class Element {
    constructor(tag) { this.tag = tag; this.children = []; this.events = {}; this.style = {}; }
    setAttribute() {}
    addEventListener(name, fn) { this.events[name] = fn; }
    appendChild(child) { this.children.push(child); }
    replaceChildren(...children) { this.children = children; }
    text() { return this.children.map(c => c instanceof Element ? c.text() : c).join(''); }
    find(text, event) {
      if (this.text() === text && this.events[event]) return this;
      for (const child of this.children) if (child instanceof Element) { const found = child.find(text, event); if (found) return found; }
    }
  }
  const root = new Element('main');
  vi.stubGlobal('Node', Element);
  vi.stubGlobal('document', { getElementById: () => root, createElement: tag => new Element(tag), createTextNode: String, visibilityState: 'visible', addEventListener() {}, removeEventListener() {} });
  vi.stubGlobal('window', { addEventListener() {}, removeEventListener() {} });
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
