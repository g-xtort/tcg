// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 共通API：サーバ情報、大会の公開情報、ログアウト。
import { RULE_VERSION, SCHEMA_VERSION } from '../../public/shared/rules.js';
import { clearCookie, revokeSession } from '../lib/auth';
import { json, notFound, readJson } from '../lib/http';
import { Ctx, Router } from '../router';

export const APP_VERSION = '0.3.1';
export const API_VERSION = 'v1';

export function registerCommon(r: Router) {
  r.on('GET', '/api/v1/common/server-info', async () =>
    json({ app: 'tcg-tournament', appVersion: APP_VERSION, apiVersion: API_VERSION, ruleVersion: RULE_VERSION, schemaVersion: SCHEMA_VERSION, serverTime: new Date().toISOString() }),
  );

  // 参加画面の入口用：進行中（なければ最新）の大会の名称のみを返す
  r.on('GET', '/api/v1/common/events', async ({ env }) => json({ events: (await env.DB.prepare('SELECT id, name, state FROM events ORDER BY created_at DESC LIMIT 100').all()).results }));

  r.on('GET', '/api/v1/common/events/current', async ({ env }: Ctx) => {
    const ev = await env.DB.prepare(
      `SELECT id, name, state FROM events ORDER BY CASE WHEN state IN ('preparing','running') THEN 0 ELSE 1 END, created_at DESC LIMIT 1`,
    ).first();
    return json({ event: ev ?? null });
  });

  r.on('GET', '/api/v1/common/events/:eventId', async ({ env, params }: Ctx) => {
    const ev = await env.DB.prepare('SELECT id, name, state FROM events WHERE id = ?').bind(params.eventId).first();
    if (!ev) throw notFound('大会が見つかりません');
    return json({ event: ev });
  });

  r.on('POST', '/api/v1/common/logout', async ({ env, request }: Ctx) => {
    const body = await readJson<{ kind?: string }>(request);
    const kinds = body.kind === 'admin' ? ['admin'] : body.kind === 'player' ? ['player'] : ['admin', 'player'];
    const headers = new Headers({ 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
    for (const k of kinds as ('admin' | 'player')[]) {
      await revokeSession(env, request, k);
      headers.append('Set-Cookie', clearCookie(k));
    }
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  });
}
