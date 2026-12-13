// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// HTTP 応答・エラーの共通処理。内部SQLや秘密情報はクライアントへ返さない。

export class HttpError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public retryable = false,
    public extra: Record<string, unknown> = {},
  ) {
    super(message);
  }
}

export const badRequest = (code: string, message: string, extra = {}) => new HttpError(400, code, message, false, extra);
export const unauthorized = (message = 'ログインが必要です') => new HttpError(401, 'unauthorized', message);
export const forbidden = (message = '権限がありません') => new HttpError(403, 'forbidden', message);
export const notFound = (message = '対象が見つかりません') => new HttpError(404, 'not_found', message);
export const conflict = (code: string, message: string, extra = {}) => new HttpError(409, code, message, false, extra);

const NO_STORE = {
  'Content-Type': 'application/json; charset=utf-8',
  'Cache-Control': 'no-store',
  'X-Content-Type-Options': 'nosniff',
};

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(data), { status, headers: { ...NO_STORE, ...headers } });
}

export function errorResponse(err: unknown): Response {
  if (err instanceof HttpError) {
    return json({ error: { code: err.code, message: err.message, retryable: err.retryable, ...err.extra } }, err.status);
  }
  const msg = err instanceof Error ? err.message : String(err);
  if (/guard_ok/.test(msg)) {
    return json({ error: { code: 'conflict', message: 'データが他の操作で更新されました。最新状態を再取得してください。', retryable: false } }, 409);
  }
  if (/UNIQUE constraint failed/.test(msg)) {
    return json({ error: { code: 'duplicate', message: '重複するデータがあるため保存できません（選手・卓番号・回戦の重複）。', retryable: false } }, 409);
  }
  if (/CHECK constraint failed/.test(msg)) {
    return json({ error: { code: 'constraint', message: '入力値が制約に違反しています。', retryable: false } }, 400);
  }
  if (/FOREIGN KEY constraint failed/.test(msg)) {
    return json({ error: { code: 'reference', message: '参照先のデータが存在しません。', retryable: false } }, 400);
  }
  console.error('unhandled error', msg);
  // D1 上限・一時障害など：保存成功と誤認させないため 503 + retryable で返す
  return json({ error: { code: 'server_error', message: 'サーバで処理できませんでした。保存されていない可能性があります。時間をおいて状態を確認してください。', retryable: true } }, 503);
}

const MAX_BODY = 512 * 1024;

export async function readJson<T = any>(request: Request, maxBytes = MAX_BODY): Promise<T> {
  const len = Number(request.headers.get('Content-Length') ?? '0');
  if (len > maxBytes) throw new HttpError(413, 'too_large', 'リクエストが大きすぎます');
  const text = await request.text();
  if (text.length > maxBytes) throw new HttpError(413, 'too_large', 'リクエストが大きすぎます');
  if (!text) return {} as T;
  try {
    return JSON.parse(text) as T;
  } catch {
    throw badRequest('invalid_json', 'JSONの形式が不正です');
  }
}

// ---- 入力検証の小道具 ----
export function str(v: unknown, field: string, { min = 1, max = 200 } = {}): string {
  if (typeof v !== 'string') throw badRequest('invalid_input', `${field} は文字列で指定してください`);
  const s = v.trim();
  if (s.length < min || s.length > max) throw badRequest('invalid_input', `${field} は${min}〜${max}文字で指定してください`);
  return s;
}

export function optStr(v: unknown, field: string, opts = { min: 0, max: 500 }): string | null {
  if (v === undefined || v === null || v === '') return null;
  return str(v, field, opts);
}

export function int(v: unknown, field: string, { min = 0, max = 1_000_000 } = {}): number {
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min || v > max) {
    throw badRequest('invalid_input', `${field} は${min}〜${max}の整数で指定してください`);
  }
  return v;
}

export function oneOf<T extends string>(v: unknown, field: string, allowed: readonly T[]): T {
  if (typeof v !== 'string' || !allowed.includes(v as T)) throw badRequest('invalid_input', `${field} の値が不正です`);
  return v as T;
}

export function idempotencyKey(v: unknown): string | null {
  if (v === undefined || v === null) return null;
  if (typeof v !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/.test(v)) throw badRequest('invalid_input', 'idempotencyKey の形式が不正です');
  return v;
}
