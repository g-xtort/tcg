// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { audit, guardedBatch, nowIso, requireEventRow, guard } from '../lib/db';
import { badRequest, conflict, json, notFound, readJson, str } from '../lib/http';
import { randomId } from '../lib/crypto';
import { Router } from '../router';
import { adminActor } from './admin';

interface SeriesEvent {
  id: string; name: string; state: string; hasFinalRanking: boolean;
  unlinkedPlayers: { id: string; number: number; name: string }[];
}

async function seriesEvents(db: D1Database, eventIds?: string[]): Promise<SeriesEvent[]> {
  const filter = eventIds ? 'WHERE e.id IN (SELECT value FROM json_each(?))' : '';
  const args = eventIds ? [JSON.stringify(eventIds)] : [];
  const [events, players] = await db.batch([
    db.prepare(`SELECT e.id, e.name, e.state,
      EXISTS(SELECT 1 FROM ranking_snapshots r WHERE r.event_id = e.id AND r.is_final = 1 AND r.invalidated_at IS NULL) AS has_final_ranking
      FROM events e ${filter} ORDER BY e.created_at, e.id`).bind(...args),
    db.prepare(`SELECT p.id, p.event_id, p.number, p.name FROM players p JOIN events e ON e.id = p.event_id
      ${filter ? filter + ' AND' : 'WHERE'} p.competitor_id IS NULL ORDER BY p.number, p.id`).bind(...args),
  ]);
  return events.results.map((e: any) => ({
    id: e.id, name: e.name, state: e.state, hasFinalRanking: !!e.has_final_ranking,
    unlinkedPlayers: players.results.filter((p: any) => p.event_id === e.id).map((p: any) => ({ id: p.id, number: p.number, name: p.name })),
  }));
}

async function requireSeriesEvents(db: D1Database, eventIds: string[]) {
  const events = await seriesEvents(db, eventIds);
  if (events.length !== eventIds.length) throw badRequest('series_events_missing', '集計対象の大会が見つかりません。対象大会を選び直してください');
  const unfinished = events.filter(e => e.state !== 'finished');
  if (unfinished.length) throw conflict('series_events_not_finished', `「${unfinished[0].name}」は終了していません。大会を終了してから集計してください`, { events: unfinished });
  const unlinked = events.filter(e => e.unlinkedPlayers.length);
  if (unlinked.length) {
    const first = unlinked[0], names = first.unlinkedPlayers.slice(0, 3).map(p => `${p.number}. ${p.name}`).join('、');
    throw conflict('series_unlinked_players', `「${first.name}」に共通名簿へ未連携の参加者が${first.unlinkedPlayers.length}人います（${names}）。対象大会欄の「未連携の参加者」から関連付けてください`, { events: unlinked });
  }
  const noRanking = events.filter(e => !e.hasFinalRanking);
  if (noRanking.length) throw conflict('series_final_ranking_missing', `「${noRanking[0].name}」の有効な最終順位がありません。対象大会の「順位」で最終順位を確定・公開してください`, { events: noRanking });
}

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
    if (b.createCompetitor !== undefined && typeof b.createCompetitor !== 'boolean') throw badRequest('invalid_input', '名簿への新規登録は真偽値で指定してください');
    const existingId = b.competitorId == null || b.competitorId === '' ? null : str(b.competitorId, '選手ID', { max: 64 });
    if (b.createCompetitor && existingId) throw badRequest('invalid_input', '名簿への新規登録と既存選手の選択は同時に指定できません');
    if (!b.createCompetitor && !existingId) throw badRequest('invalid_input', '名簿の選手または新規登録を選んでください');
    const id = b.createCompetitor ? randomId() : existingId!;
    const p = await db.prepare('SELECT name, competitor_id FROM players WHERE id = ? AND event_id = ?').bind(ctx.params.playerId, ev.id).first<{name: string; competitor_id: string | null}>();
    if (!p) throw notFound('参加者が見つかりません');
    if (b.createCompetitor && p.competitor_id) throw conflict('competitor_already_linked', 'この参加者はすでに名簿へ関連付け済みです。「集計条件を再取得」で最新状態を確認してください');
    if (!b.createCompetitor && !await db.prepare('SELECT id FROM competitors WHERE id = ?').bind(id).first()) throw notFound('選手が見つかりません');
    if (await db.prepare('SELECT id FROM players WHERE event_id = ? AND competitor_id = ? AND id <> ?').bind(ev.id, id, ctx.params.playerId).first()) throw conflict('competitor_already_registered', 'この名簿の選手は、この大会の別の参加者に関連付け済みです');
    await guardedBatch(db, [guard(db, `COALESCE((SELECT competitor_id FROM players WHERE id = ?), '') = ?`, ctx.params.playerId, p.competitor_id ?? '')], [
      ...(b.createCompetitor ? [
        db.prepare('INSERT INTO competitors(id, name, created_at) VALUES (?, ?, ?)').bind(id, p.name, nowIso()),
        audit(db, null, actor, 'competitor.create', id, null, { name: p.name }),
      ] : []),
      db.prepare('UPDATE players SET competitor_id = ? WHERE id = ? AND event_id = ?').bind(id, ctx.params.playerId, ev.id),
      db.prepare('UPDATE events SET revision = revision + 1 WHERE id = ?').bind(ev.id),
      audit(db, ev.id, actor, 'player.competitor', ctx.params.playerId, p, { competitorId: id }),
    ]);
    return json({ ok: true, competitorId: id });
  });
  r.on('GET', '/api/v1/admin/series', async ctx => {
    await adminActor(ctx);
    return json({ series: (await ctx.env.DB.prepare('SELECT * FROM ranking_series ORDER BY created_at DESC').all()).results });
  });
  r.on('GET', '/api/v1/admin/series/events', async ctx => {
    await adminActor(ctx);
    return json({ events: await seriesEvents(ctx.env.DB) });
  });
  r.on('POST', '/api/v1/admin/series', async ctx => {
    const actor = await adminActor(ctx), db = ctx.env.DB;
    const b = await readJson(ctx.request);
    const name = str(b.name, 'ランキング名', { max: 100 });
    if (!Array.isArray(b.points) || !b.points.length || b.points.length > 64 || b.points.some((x: unknown) => !Number.isInteger(x) || Number(x) < 0 || Number(x) > 100000)) throw badRequest('invalid_points', '順位ポイントは0以上の整数を1〜64件指定してください');
    if (!Array.isArray(b.eventIds) || !b.eventIds.length || b.eventIds.length > 100 || b.eventIds.some((x: unknown) => typeof x !== 'string') || new Set(b.eventIds).size !== b.eventIds.length) throw badRequest('invalid_events', '対象大会を重複なく選択してください（最大100大会）');
    const id = randomId();
    await requireSeriesEvents(db, b.eventIds);
    try {
      await guardedBatch(db, [guard(db, `
        (SELECT COUNT(*) FROM events WHERE id IN (SELECT value FROM json_each(?)) AND state = 'finished') = ?
        AND NOT EXISTS (SELECT 1 FROM players WHERE event_id IN (SELECT value FROM json_each(?)) AND competitor_id IS NULL)
        AND NOT EXISTS (SELECT 1 FROM events e WHERE e.id IN (SELECT value FROM json_each(?))
          AND NOT EXISTS (SELECT 1 FROM ranking_snapshots r WHERE r.event_id = e.id AND r.is_final = 1 AND r.invalidated_at IS NULL))`, JSON.stringify(b.eventIds), b.eventIds.length, JSON.stringify(b.eventIds), JSON.stringify(b.eventIds))], [
        db.prepare('INSERT INTO ranking_series(id, name, points_json, created_at) VALUES (?, ?, ?, ?)').bind(id, name, JSON.stringify(b.points), nowIso()),
        db.prepare('INSERT INTO series_events(series_id, event_id) SELECT ?, value FROM json_each(?)').bind(id, JSON.stringify(b.eventIds)),
        audit(db, null, actor, 'series.create', id, null, { name, points: b.points, eventIds: b.eventIds }),
      ]);
    } catch (e) {
      if (e instanceof Error && /guard_ok/.test(e.message)) await requireSeriesEvents(db, b.eventIds);
      throw e;
    }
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
