// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 共通APIクライアント。相対URL（同一オリジン）で呼び出し、接続先の設定を不要にする。

export class ApiError extends Error {
  constructor(status, code, message, retryable = false, data = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.retryable = retryable;
    this.data = data;
  }
}

const TIMEOUT_MS = 15000;

export async function api(method, path, body, extraHeaders = {}) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), TIMEOUT_MS);
  const headers = { ...extraHeaders, 'X-TCG-Client': '1' };
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  let res;
  try {
    res = await fetch(`/api/v1${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
      credentials: 'same-origin',
      cache: 'no-store',
      signal: ctrl.signal,
    });
  } catch (e) {
    // 通信断・タイムアウト：保存されたかどうか不明として扱う
    throw new ApiError(0, 'network', '通信できませんでした。保存されたか不明です。最新状態を確認してください。', true);
  } finally {
    clearTimeout(timer);
  }
  let data = null;
  const text = await res.text();
  try { data = text ? JSON.parse(text) : null; } catch { data = null; }
  if (!res.ok) {
    const err = data?.error ?? {};
    throw new ApiError(res.status, err.code ?? 'http_' + res.status, err.message ?? `エラーが発生しました（${res.status}）`, err.retryable ?? res.status >= 500, err);
  }
  return data;
}

export const get = (p) => api('GET', p);
export const post = (p, b = {}) => api('POST', p, b);
export const put = (p, b = {}) => api('PUT', p, b);
export const patch = (p, b = {}) => api('PATCH', p, b);
export const del = (p, b) => api('DELETE', p, b);

export function newKey() {
  const b = new Uint8Array(12);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/**
 * 画面表示中だけ定期取得するポーラ。非表示タブでは停止し、復帰時に即時取得する。
 * 失敗時は指数バックオフ（上限あり）。重複実行しない。
 */
export class Poller {
  constructor(fn, { interval = 30000, maxBackoff = 300000, onError, onSuccess } = {}) {
    this.fn = fn;
    this.interval = interval;
    this.maxBackoff = maxBackoff;
    this.onError = onError;
    this.onSuccess = onSuccess;
    this.timer = null;
    this.running = false;
    this.failures = 0;
    this.stopped = true;
    this.lastSuccess = null;
    this._vis = () => {
      if (document.visibilityState === 'visible') this.now();
      else this._clear();
    };
  }
  start() {
    this.stopped = false;
    document.addEventListener('visibilitychange', this._vis);
    window.addEventListener('online', this._vis);
    this.now();
  }
  stop() {
    this.stopped = true;
    this._clear();
    document.removeEventListener('visibilitychange', this._vis);
    window.removeEventListener('online', this._vis);
  }
  setInterval(ms) { this.interval = ms; }
  _clear() { if (this.timer) clearTimeout(this.timer); this.timer = null; }
  _schedule() {
    this._clear();
    if (this.stopped || document.visibilityState !== 'visible' || !this.interval) return;
    const delay = this.failures ? Math.min(this.maxBackoff, this.interval * 2 ** this.failures) : this.interval;
    this.timer = setTimeout(() => this.now(), delay);
  }
  async now() {
    if (this.running) return;
    this.running = true;
    this._clear();
    try {
      await this.fn();
      this.failures = 0;
      this.lastSuccess = new Date();
      this.onSuccess?.(this.lastSuccess);
    } catch (e) {
      this.failures = Math.min(this.failures + 1, 6);
      this.onError?.(e, this.failures);
    } finally {
      this.running = false;
      this._schedule();
    }
  }
}
