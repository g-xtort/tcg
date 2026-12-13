// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { audit, guard, guardedBatch, nowIso, requireEventRow } from '../lib/db';
import { conflict, int, json, oneOf, readJson } from '../lib/http';
import { Router } from '../router';
import { adminActor } from './admin';

interface Timer { event_id: string; version: number; duration_seconds: number; extension_seconds: number; elapsed_ms: number; started_at: string | null; updated_at: string }
export function registerTimer(r: Router) {
  const path = '/api/v1/admin/events/:eventId/timer';
  r.on('GET', path, async ctx => {
    await adminActor(ctx);
    await requireEventRow(ctx.env.DB, ctx.params.eventId);
    const timer = await ctx.env.DB.prepare('SELECT * FROM event_timers WHERE event_id = ?').bind(ctx.params.eventId).first<Timer>();
    return json({ timer: timer ?? { version: 0, duration_seconds: 1800, extension_seconds: 600, elapsed_ms: 0, started_at: null }, serverTime: nowIso() });
  });
  r.on('POST', path, async ctx => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB;
    const ev = await requireEventRow(db, ctx.params.eventId);
    if (ev.state === 'finished') throw conflict('event_finished', '終了した大会のタイマーは変更できません');
    const b = await readJson(ctx.request);
    const version = int(b.expectedVersion, 'タイマー版', { min: 0, max: 1e9 });
    const action = oneOf(b.action, '操作', ['start', 'pause', 'reset'] as const);
    const old = await db.prepare('SELECT * FROM event_timers WHERE event_id = ?').bind(ev.id).first<Timer>();
    if ((old?.version ?? 0) !== version) throw conflict('stale_timer', 'タイマーが別の端末で変更されました。更新してください');
    const now = nowIso();
    const duration = action === 'reset' || !old ? int(b.durationSeconds ?? 1800, '試合時間（秒）', { min: 1, max: 14400 }) : old.duration_seconds;
    const extension = action === 'reset' || !old ? int(b.extensionSeconds ?? 600, '延長時間（秒）', { min: 0, max: 3600 }) : old.extension_seconds;
    const elapsed = action === 'reset' ? 0 : Math.min((duration + extension) * 1000, (old?.elapsed_ms ?? 0) + (old?.started_at ? Math.max(0, Date.parse(now) - Date.parse(old.started_at)) : 0));
    const started = action === 'start' ? now : null;
    const timer = { event_id: ev.id, version: version + 1, duration_seconds: duration, extension_seconds: extension, elapsed_ms: elapsed, started_at: started, updated_at: now };
    await guardedBatch(db, [guard(db, `COALESCE((SELECT version FROM event_timers WHERE event_id = ?), 0) = ? AND (SELECT state FROM events WHERE id = ?) <> 'finished'`, ev.id, version, ev.id)], [
      db.prepare(`INSERT INTO event_timers (event_id, version, duration_seconds, extension_seconds, elapsed_ms, started_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(event_id) DO UPDATE SET version=excluded.version, duration_seconds=excluded.duration_seconds, extension_seconds=excluded.extension_seconds, elapsed_ms=excluded.elapsed_ms, started_at=excluded.started_at, updated_at=excluded.updated_at`)
        .bind(ev.id, timer.version, duration, extension, elapsed, started, now),
      audit(db, ev.id, actor, 'timer.' + action, ev.id, old, timer),
    ]);
    return json({ timer, serverTime: now });
  });
}
