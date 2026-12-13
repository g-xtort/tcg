// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// セッション（HttpOnly Cookie）・CSRF 対策・ログイン試行制限。
import { hmacHex, randomToken } from './crypto';
import { Env, nowIso } from './db';
import { HttpError, forbidden, unauthorized } from './http';

export type SessionKind = 'admin' | 'player';

const COOKIE = { admin: 'tcg_admin', player: 'tcg_player' } as const;
const TTL_HOURS = { admin: 12, player: 24 * 3 } as const;

export interface SessionRow {
  token_hash: string;
  kind: SessionKind;
  subject_id: string;
  event_id: string | null;
  expires_at: string;
  revoked_at: string | null;
}

export function requireSecret(env: Env): string {
  if (!env.APP_SECRET || env.APP_SECRET.length < 16) {
    throw new HttpError(500, 'not_configured', 'サーバの秘密設定（APP_SECRET）が未設定です。導入手順を確認してください。');
  }
  return env.APP_SECRET;
}

function parseCookies(request: Request): Record<string, string> {
  const out: Record<string, string> = {};
  const header = request.headers.get('Cookie');
  if (!header) return out;
  for (const part of header.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 0) continue;
    out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
  }
  return out;
}

function cookieHeader(name: string, value: string, maxAgeSec: number): string {
  return `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${maxAgeSec}`;
}

export async function createSession(
  env: Env,
  kind: SessionKind,
  subjectId: string,
  eventId: string | null,
): Promise<{ statement: D1PreparedStatement; setCookie: string }> {
  const token = randomToken(32);
  const hash = await hmacHex(requireSecret(env), `session:${token}`);
  const ttl = TTL_HOURS[kind] * 3600;
  const expires = new Date(Date.now() + ttl * 1000).toISOString();
  const statement = env.DB.prepare(
    'INSERT INTO sessions (token_hash, kind, subject_id, event_id, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)',
  ).bind(hash, kind, subjectId, eventId, nowIso(), expires);
  return { statement, setCookie: cookieHeader(COOKIE[kind], token, ttl) };
}

export function clearCookie(kind: SessionKind): string {
  return cookieHeader(COOKIE[kind], '', 0);
}

async function tokenHash(env: Env, request: Request, kind: SessionKind): Promise<string | null> {
  const token = parseCookies(request)[COOKIE[kind]];
  if (!token) return null;
  return hmacHex(requireSecret(env), `session:${token}`);
}

export async function getSession(env: Env, request: Request, kind: SessionKind): Promise<SessionRow | null> {
  const hash = await tokenHash(env, request, kind);
  if (!hash) return null;
  const row = await env.DB.prepare('SELECT * FROM sessions WHERE token_hash = ? AND kind = ?').bind(hash, kind).first<SessionRow>();
  if (!row || row.revoked_at || row.expires_at <= nowIso()) return null;
  return row;
}

export async function revokeSession(env: Env, request: Request, kind: SessionKind): Promise<void> {
  const hash = await tokenHash(env, request, kind);
  if (!hash) return;
  await env.DB.prepare('UPDATE sessions SET revoked_at = ? WHERE token_hash = ? AND revoked_at IS NULL').bind(nowIso(), hash).run();
}

export async function requireAdmin(env: Env, request: Request): Promise<{ adminId: string }> {
  const s = await getSession(env, request, 'admin');
  if (!s) throw unauthorized('運営者としてログインしてください');
  return { adminId: s.subject_id };
}

export async function requirePlayer(env: Env, request: Request, eventId: string): Promise<{ playerId: string }> {
  const s = await getSession(env, request, 'player');
  if (!s) throw unauthorized('参加コードで認証してください');
  if (s.event_id !== eventId) throw forbidden('この大会の参加者として認証されていません');
  return { playerId: s.subject_id };
}

/**
 * CSRF 対策：状態を変更する要求は同一オリジンの Origin ヘッダと独自ヘッダを必須とする。
 * 独自ヘッダはクロスサイトの単純リクエストでは送れない（プリフライトで拒否される）。
 */
export function checkCsrf(request: Request): void {
  if (request.method === 'GET' || request.method === 'HEAD') return;
  const origin = request.headers.get('Origin');
  const self = new URL(request.url).origin;
  if (!origin || origin !== self) throw forbidden('不正なリクエスト元です（Origin不一致）');
  if (request.headers.get('X-TCG-Client') !== '1') throw forbidden('不正なリクエストです');
}

// ---- ログイン試行制限 ----
export async function checkRateLimit(env: Env, key: string, limit: number, windowSec: number): Promise<void> {
  const row = await env.DB.prepare('SELECT count, window_start FROM login_attempts WHERE key = ?').bind(key).first<{ count: number; window_start: string }>();
  if (!row) return;
  const expired = Date.parse(row.window_start) + windowSec * 1000 < Date.now();
  if (!expired && row.count >= limit) {
    throw new HttpError(429, 'too_many_attempts', '試行回数が多すぎます。しばらく待ってから再度お試しください。', true);
  }
}

export async function recordFailure(env: Env, key: string, windowSec: number): Promise<void> {
  const now = nowIso();
  const cutoff = new Date(Date.now() - windowSec * 1000).toISOString();
  await env.DB.prepare(
    `INSERT INTO login_attempts (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN login_attempts.window_start < ? THEN 1 ELSE login_attempts.count + 1 END,
       window_start = CASE WHEN login_attempts.window_start < ? THEN excluded.window_start ELSE login_attempts.window_start END`,
  ).bind(key, now, cutoff, cutoff).run();
}

export function clearFailures(env: Env, key: string): D1PreparedStatement {
  return env.DB.prepare('DELETE FROM login_attempts WHERE key = ?').bind(key);
}

export function clientIp(request: Request): string {
  return request.headers.get('CF-Connecting-IP') ?? 'local';
}
