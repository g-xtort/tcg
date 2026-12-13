// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { audit, guardedBatch, nowIso, requireEventRow, guard } from '../lib/db';
import { badRequest, json, notFound, readJson, str } from '../lib/http';
import { randomId } from '../lib/crypto';
import { Router } from '../router';
import { adminActor } from './admin';

export function registerSeries(r: Router) {
  r.on('GET', '/api/v1/admin/competitors', async ctx => {
    await adminActor(ctx);
    const rows = await ctx.env.DB.prepare('SELECT * FROM competitors ORDER BY name, id').all();
    return json({ competitors: rows.results });
  });
  r.on('POST', '/api/v1/admin/competitors', async ctx => {
    const actor = await adminActor(ctx);
    const b = await readJson(ctx.request);
    const id = randomId(), name = str(b.name, '選手名', { max: 50 });
    await guardedBatch(ctx.env.DB, [], [
      ctx.env.DB.prepare('INSERT INTO competitors(id, name, created_at) VALUES (?, ?, ?)').bind(id, name, nowIso()),
      audit(ctx.env.DB, null, actor, 'competitor.create', id, null, { name }),
    ]);
    return json({ competitor: { id, name } }, 201);
  });
  // 過去大会も運営の明示操作で名簿に関連付ける。同名による自動結合はしない。
  r.on('PUT', '/api/v1/admin/events/:eventId/players/:playerId/competitor', async ctx => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB, ev = await requireEventRow(db, ctx.params.eventId);
    const b = await readJson(ctx.request);
    const id = str(b.competitorId, '選手ID', { max: 64 });
    const p = await db.prepare('SELECT competitor_id FROM players WHERE id = ? AND event_id = ?').bind(ctx.params.playerId, ev.id).first<{competitor_id: string | null}>();
    if (!p) throw notFound('参加者が見つかりません');
    if (!await db.prepare('SELECT id FROM competitors WHERE id = ?').bind(id).first()) throw notFound('選手が見つかりません');
    await guardedBatch(db, [guard(db, `COALESCE((SELECT competitor_id FROM players WHERE id = ?), '') = ?`, ctx.params.playerId, p.competitor_id ?? '')], [
      db.prepare('UPDATE players SET competitor_id = ? WHERE id = ? AND event_id = ?').bind(id, ctx.params.playerId, ev.id),
      db.prepare('UPDATE events SET revision = revision + 1 WHERE id = ?').bind(ev.id),
      audit(db, ev.id, actor, 'player.competitor', ctx.params.playerId, p, { competitorId: id }),
    ]);
    return json({ ok: true });
  });
  r.on('GET', '/api/v1/admin/series', async ctx => {
    await adminActor(ctx);
    return json({ series: (await ctx.env.DB.prepare('SELECT * FROM ranking_series ORDER BY created_at DESC').all()).results });
  });
  r.on('POST', '/api/v1/admin/series', async ctx => {
    const actor = await adminActor(ctx), db = ctx.env.DB;
    const b = await readJson(ctx.request);
    const name = str(b.name, 'ランキング名', { max: 100 });
    if (!Array.isArray(b.points) || !b.points.length || b.points.length > 64 || b.points.some((x: unknown) => !Number.isInteger(x) || Number(x) < 0 || Number(x) > 100000)) throw badRequest('invalid_points', '順位ポイントは0以上の整数を1〜64件指定してください');
    if (!Array.isArray(b.eventIds) || !b.eventIds.length || b.eventIds.length > 100 || b.eventIds.some((x: unknown) => typeof x !== 'string') || new Set(b.eventIds).size !== b.eventIds.length) throw badRequest('invalid_events', '対象大会を重複なく選択してください（最大100大会）');
    const id = randomId();
    await guardedBatch(db, [guard(db, `
      (SELECT COUNT(*) FROM events WHERE id IN (SELECT value FROM json_each(?)) AND state = 'finished') = ?
      AND NOT EXISTS (SELECT 1 FROM players WHERE event_id IN (SELECT value FROM json_each(?)) AND competitor_id IS NULL)`, JSON.stringify(b.eventIds), b.eventIds.length, JSON.stringify(b.eventIds))], [
      db.prepare('INSERT INTO ranking_series(id, name, points_json, created_at) VALUES (?, ?, ?, ?)').bind(id, name, JSON.stringify(b.points), nowIso()),
      db.prepare('INSERT INTO series_events(series_id, event_id) SELECT ?, value FROM json_each(?)').bind(id, JSON.stringify(b.eventIds)),
      audit(db, null, actor, 'series.create', id, null, { name, points: b.points, eventIds: b.eventIds }),
    ]);
    return json({ id }, 201);
  });
  r.on('GET', '/api/v1/admin/series/:seriesId', async ctx => {
    await adminActor(ctx);
    const db = ctx.env.DB;
    const [series, rows, events] = await db.batch([
      db.prepare('SELECT * FROM ranking_series WHERE id = ?').bind(ctx.params.seriesId),
      db.prepare(`SELECT p.competitor_id AS competitorId, c.name, e.id AS eventId, e.name AS eventName, re.rank
        FROM series_events se JOIN events e ON e.id = se.event_id
        JOIN ranking_snapshots rs ON rs.event_id = e.id AND rs.is_final = 1 AND rs.invalidated_at IS NULL
        JOIN ranking_entries re ON re.snapshot_id = rs.id
        JOIN players p ON p.id = re.player_id JOIN competitors c ON c.id = p.competitor_id
        WHERE se.series_id = ? AND e.state = 'finished' ORDER BY e.created_at, p.number`).bind(ctx.params.seriesId),
      db.prepare('SELECT e.id, e.name FROM series_events se JOIN events e ON e.id = se.event_id WHERE se.series_id = ?').bind(ctx.params.seriesId),
    ]);
    if (!series.results.length) throw notFound('ランキングが見つかりません');
    return json({ series: series.results[0], rows: rows.results, events: events.results });
  });
}
