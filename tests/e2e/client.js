// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// テスト用 API クライアント（Cookie を保持し、同一オリジンの Origin ヘッダと X-TCG-Client を送る）
export class Client {
  constructor(base, { origin = base, csrf = true } = {}) {
    this.base = base;
    this.origin = origin;
    this.csrf = csrf;
    this.cookies = new Map();
  }
  async req(method, path, body, extraHeaders = {}) {
    const headers = { ...extraHeaders };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (method !== 'GET') {
      if (this.origin) headers.Origin = this.origin;
      if (this.csrf) headers['X-TCG-Client'] = '1';
    }
    if (this.cookies.size) headers.Cookie = [...this.cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    const res = await fetch(this.base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
    for (const sc of res.headers.getSetCookie?.() ?? []) {
      const [pair] = sc.split(';');
      const idx = pair.indexOf('=');
      const k = pair.slice(0, idx), v = pair.slice(idx + 1);
      if (/Max-Age=0/.test(sc) || v === '') this.cookies.delete(k); else this.cookies.set(k, v);
    }
    const text = await res.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: res.status, data, headers: res.headers };
  }
  get(p) { return this.req('GET', p); }
  post(p, b = {}) { return this.req('POST', p, b); }
  put(p, b = {}) { return this.req('PUT', p, b); }
  patch(p, b = {}) { return this.req('PATCH', p, b); }
  del(p, b) { return this.req('DELETE', p, b); }
}

export const key = () => `k${Math.random().toString(36).slice(2)}${Date.now().toString(36)}`;
