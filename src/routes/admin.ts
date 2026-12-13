// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 管理者API：初期登録・ログイン、大会、参加者、罰則、監査ログ。
import { MAX_PLAYERS, PENALTY_TYPES, RULE_VERSION } from '../../public/shared/rules.js';
import {
  checkRateLimit, clearFailures, clientIp, createSession, recordFailure, requireAdmin, requireSecret,
} from '../lib/auth';
import { hmacHex, newParticipantCode, newSalt, normalizeCode, pbkdf2Hex, randomId, timingSafeEqual } from '../lib/crypto';
import { Actor, audit, bumpRevision, guard, guardedBatch, nowIso, requireEventRow } from '../lib/db';
import { HttpError, badRequest, conflict, int, json, notFound, oneOf, optStr, readJson, str } from '../lib/http';
import { loadSnapshot, mapEvent } from '../database/snapshot';
import { Ctx, Router } from '../router';

const LOGIN_WINDOW = 15 * 60;

export async function adminActor(ctx: Ctx): Promise<Actor> {
  const { adminId } = await requireAdmin(ctx.env, ctx.request);
  return { kind: 'admin', id: adminId };
}

export async function codeHash(secret: string, code: string) {
  return hmacHex(secret, `code:${normalizeCode(code)}`);
}

function iterations(env: Ctx['env']) {
  const n = Number(env.PBKDF2_ITERATIONS ?? '50000');
  return Number.isInteger(n) && n >= 10000 && n <= 100000 ? n : 50000;
}

export function registerAdmin(r: Router) {
  // ---- 初期管理者登録（一度限り・デプロイ時の秘密トークンが必要） ----
  r.on('GET', '/api/v1/admin/setup-status', async ({ env }) => {
    const row = await env.DB.prepare('SELECT COUNT(*) AS n FROM admin_accounts').first<{ n: number }>();
    return json({ needsSetup: (row?.n ?? 0) === 0, setupTokenConfigured: !!env.ADMIN_SETUP_TOKEN });
  });

  r.on('POST', '/api/v1/admin/setup', async ({ env, request }) => {
    requireSecret(env);
    const key = `setup:${clientIp(request)}`;
    await checkRateLimit(env, key, 10, LOGIN_WINDOW);
    const body = await readJson(request);
    // 設定ファイルの行（ADMIN_SETUP_TOKEN=...）をそのまま貼り付けた場合も受け付ける
    const token = str(body.token, 'token', { max: 200 }).replace(/^ADMIN_SETUP_TOKEN\s*=\s*/, '').replace(/^["']|["']$/g, '');
    // トークンを先に照合し、不一致と入力不備（パスワード長など）を区別して伝える
    if (!env.ADMIN_SETUP_TOKEN || !timingSafeEqual(token, env.ADMIN_SETUP_TOKEN)) {
      await recordFailure(env, key, LOGIN_WINDOW);
      throw new HttpError(403, 'invalid_setup_token', '初期設定トークンが一致しません');
    }
    const username = str(body.username, 'username', { max: 64 });
    const password = str(body.password, 'password', { min: 10, max: 200 });
    const salt = newSalt();
    const iters = iterations(env);
    const hash = await pbkdf2Hex(password, salt, iters);
    const id = randomId();
    // 管理者が0人のときだけ登録できる（同時実行でも1人目のみ成功）
    await guardedBatch(env.DB, [guard(env.DB, 'NOT EXISTS (SELECT 1 FROM admin_accounts)')], [
      env.DB.prepare('INSERT INTO admin_accounts (id, username, password_hash, password_salt, password_iterations, created_at) VALUES (?, ?, ?, ?, ?, ?)')
        .bind(id, username, hash, salt, iters, nowIso()),
      audit(env.DB, null, { kind: 'system', id: null }, 'admin.setup', id, null, { username }),
    ]).catch((e) => {
      if (/guard_ok/.test(String(e))) throw conflict('already_setup', '初期管理者は登録済みです');
      throw e;
    });
    return json({ ok: true }, 201);
  });

  r.on('POST', '/api/v1/admin/login', async ({ env, request }) => {
    requireSecret(env);
    const key = `admin:${clientIp(request)}`;
    await checkRateLimit(env, key, 10, LOGIN_WINDOW);
    const body = await readJson(request);
    const username = str(body.username, 'username', { max: 64 });
    const password = str(body.password, 'password', { min: 1, max: 200 });
    const acc = await env.DB.prepare('SELECT * FROM admin_accounts WHERE username = ? AND disabled_at IS NULL').bind(username).first<any>();
    // アカウントの有無で応答時間が大きく変わらないよう、存在しない場合もハッシュ計算を行う
    const hash = await pbkdf2Hex(password, acc?.password_salt ?? 'AAAAAAAAAAAAAAAAAAAAAA==', acc?.password_iterations ?? iterations(env));
    if (!acc || !timingSafeEqual(hash, acc.password_hash)) {
      await recordFailure(env, key, LOGIN_WINDOW);
      throw new HttpError(401, 'invalid_credentials', 'ユーザー名またはパスワードが違います');
    }
    const s = await createSession(env, 'admin', acc.id, null);
    await env.DB.batch([s.statement, clearFailures(env, key), audit(env.DB, null, { kind: 'admin', id: acc.id }, 'admin.login', acc.id, null, null)]);
    return json({ ok: true, username }, 200, { 'Set-Cookie': s.setCookie });
  });

  r.on('GET', '/api/v1/admin/me', async (ctx) => {
    const actor = await adminActor(ctx);
    const acc = await ctx.env.DB.prepare('SELECT id, username FROM admin_accounts WHERE id = ?').bind(actor.id).first();
    return json({ admin: acc });
  });

  // ---- 大会 ----
  r.on('GET', '/api/v1/admin/events', async (ctx) => {
    await adminActor(ctx);
    const rows = await ctx.env.DB.prepare(
      `SELECT e.*, (SELECT COUNT(*) FROM players p WHERE p.event_id = e.id) AS player_count FROM events e ORDER BY e.created_at DESC LIMIT 100`,
    ).all<any>();
    return json({ events: rows.results.map((e) => ({ ...mapEvent(e), playerCount: e.player_count })) });
  });

  r.on('POST', '/api/v1/admin/events', async (ctx) => {
    const actor = await adminActor(ctx);
    const { env } = ctx;
    const body = await readJson(ctx.request);
    const name = str(body.name, '大会名', { max: 100 });
    const plannedRounds = body.plannedRounds === undefined ? 0 : int(body.plannedRounds, '回戦数', { min: 0, max: 20 });
    const tableCount = body.tableCount === undefined ? 32 : int(body.tableCount, '卓数', { min: 1, max: 64 });
    const tiebreakTop = body.tiebreakTop === undefined ? 3 : int(body.tiebreakTop, '同率解消範囲', { min: 0, max: 64 });
    const id = randomId();
    const now = nowIso();
    // 大会IDごとに独立して並行開催する。
    await guardedBatch(env.DB, [], [
      env.DB.prepare(
        'INSERT INTO events (id, name, rule_version, planned_rounds, table_count, tiebreak_top, state, revision, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?)',
      ).bind(id, name, RULE_VERSION, plannedRounds, tableCount, tiebreakTop, 'preparing', now, now),
      audit(env.DB, id, actor, 'event.create', id, null, { name, plannedRounds, tableCount, tiebreakTop }),
    ]);
    return json({ id }, 201);
  });

  r.on('PATCH', '/api/v1/admin/events/:eventId', async (ctx) => {
    const actor = await adminActor(ctx);
    const { env, params } = ctx;
    const ev = await requireEventRow(env.DB, params.eventId);
    if (ev.state === 'finished') throw conflict('event_finished', '終了した大会は変更できません');
    const body = await readJson(ctx.request);
    const next = {
      name: body.name === undefined ? ev.name : str(body.name, '大会名', { max: 100 }),
      planned_rounds: body.plannedRounds === undefined ? ev.planned_rounds : int(body.plannedRounds, '回戦数', { min: 0, max: 20 }),
      table_count: body.tableCount === undefined ? ev.table_count : int(body.tableCount, '卓数', { min: 1, max: 64 }),
      tiebreak_top: body.tiebreakTop === undefined ? ev.tiebreak_top : int(body.tiebreakTop, '同率解消範囲', { min: 0, max: 64 }),
    };
    if (body.plannedRounds === 0 && ev.locked_rounds > 0) next.planned_rounds = ev.locked_rounds;
    if (next.planned_rounds !== 0 && next.planned_rounds < ev.current_round) {
      throw badRequest('invalid_input', '回戦数は実施済みの回戦数以上にしてください');
    }
    const expected = body.expectedRevision === undefined ? ev.revision : int(body.expectedRevision, 'expectedRevision', { min: 1, max: 1e9 });
    await guardedBatch(env.DB, [guard(env.DB, `(SELECT revision FROM events WHERE id = ?) = ? AND (SELECT state FROM events WHERE id = ?) <> 'finished'`, ev.id, expected, ev.id)], [
      env.DB.prepare('UPDATE events SET name = ?, planned_rounds = ?, table_count = ?, tiebreak_top = ? WHERE id = ?')
        .bind(next.name, next.planned_rounds, next.table_count, next.tiebreak_top, ev.id),
      bumpRevision(env.DB, ev.id),
      audit(env.DB, ev.id, actor, 'event.update', ev.id,
        { name: ev.name, plannedRounds: ev.planned_rounds, tableCount: ev.table_count, tiebreakTop: ev.tiebreak_top },
        { name: next.name, plannedRounds: next.planned_rounds, tableCount: next.table_count, tiebreakTop: next.tiebreak_top },
        optStr(body.reason, '理由')),
    ]);
    return json({ ok: true, revision: expected + 1 });
  });

  r.on('GET', '/api/v1/admin/events/:eventId/snapshot', async (ctx) => {
    await adminActor(ctx);
    const snap = await loadSnapshot(ctx.env.DB, ctx.params.eventId);
    if (!snap) throw notFound('大会が見つかりません');
    // 変更がなければ小さい応答を返す
    const since = ctx.url.searchParams.get('since');
    if (since !== null && Number(since) === snap.revision && ctx.url.searchParams.get('draftVersions') === draftKey(snap)) {
      return json({ unchanged: true, revision: snap.revision, serverTime: snap.serverTime });
    }
    return json({ ...snap, draftKey: draftKey(snap) });
  });

  // ---- 参加者 ----
  r.on('POST', '/api/v1/admin/events/:eventId/players', async (ctx) => {
    const actor = await adminActor(ctx);
    const { env, params } = ctx;
    const secret = requireSecret(env);
    const ev = await requireEventRow(env.DB, params.eventId);
    if (ev.state === 'finished') throw conflict('event_finished', '終了した大会には登録できません');
    const body = await readJson(ctx.request);
    if (!Array.isArray(body.players) || body.players.length === 0 || body.players.length > MAX_PLAYERS) {
      throw badRequest('invalid_input', `players は1〜${MAX_PLAYERS}件の配列で指定してください`);
    }
    const existing = await env.DB.prepare('SELECT number FROM players WHERE event_id = ?').bind(ev.id).all<{ number: number }>();
    const used = new Set(existing.results.map((x) => x.number));
    if (existing.results.length + body.players.length > MAX_PLAYERS) {
      throw badRequest('too_many_players', `初期版の参加者上限は${MAX_PLAYERS}名です`);
    }
    let nextNo = Math.max(0, ...used) + 1;
    const now = nowIso();
    const created: { id: string; number: number; name: string; competitorId: string | null; code: string; credId: string; codeHash: string }[] = [];
    const roster = await env.DB.prepare('SELECT id, name FROM competitors WHERE id IN (SELECT value FROM json_each(?))')
      .bind(JSON.stringify(body.players.map((p: any) => p?.competitorId).filter(Boolean))).all<{id: string; name: string}>();
    const rosterNames = new Map(roster.results.map(p => [p.id, p.name]));
    for (const p of body.players) {
      const competitorId = p?.competitorId ? str(p.competitorId, '選手ID', { max: 64 }) : null;
      if (competitorId && !rosterNames.has(competitorId)) throw notFound('名簿の選手が見つかりません');
      const name = str((competitorId ? rosterNames.get(competitorId) : null) ?? p?.name, '名前', { max: 50 });
      let number: number;
      if (p?.number !== undefined && p?.number !== null && p?.number !== '') {
        number = int(Number(p.number), '参加者番号', { min: 1, max: 9999 });
      } else {
        while (used.has(nextNo)) nextNo++;
        number = nextNo;
      }
      if (used.has(number)) throw badRequest('duplicate_number', `参加者番号 ${number} は使用済みです`);
      used.add(number);
      const code = newParticipantCode();
      created.push({ id: randomId(), number, name, competitorId, code, credId: randomId(), codeHash: await codeHash(secret, code) });
    }
    const rows = JSON.stringify(created.map((c) => ({ id: c.id, number: c.number, name: c.name, competitorId: c.competitorId, credId: c.credId, hash: c.codeHash })));
    await guardedBatch(env.DB, [guard(env.DB, `(SELECT state FROM events WHERE id = ?) <> 'finished' AND (SELECT COUNT(*) FROM players WHERE event_id = ?) + ? <= ?`, ev.id, ev.id, created.length, MAX_PLAYERS)], [
      env.DB.prepare(
        `INSERT INTO players (id, event_id, number, name, status, created_at, competitor_id)
         SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.number'), json_extract(value, '$.name'), 'active', ?, json_extract(value, '$.competitorId') FROM json_each(?)`,
      ).bind(ev.id, now, rows),
      env.DB.prepare(
        `INSERT INTO participant_credentials (id, event_id, player_id, code_hash, created_at)
         SELECT json_extract(value, '$.credId'), ?, json_extract(value, '$.id'), json_extract(value, '$.hash'), ? FROM json_each(?)`,
      ).bind(ev.id, now, rows),
      bumpRevision(env.DB, ev.id),
      audit(env.DB, ev.id, actor, 'player.add', null, null, created.map((c) => ({ id: c.id, number: c.number, name: c.name }))),
    ]);
    return json({ players: created.map(({ id, number, name, code }) => ({ id, number, name, code })), lateEntry: ev.current_round > 0 }, 201);
  });

  r.on('PATCH', '/api/v1/admin/events/:eventId/players/:playerId', async (ctx) => {
    const actor = await adminActor(ctx);
    const { env, params } = ctx;
    const ev = await requireEventRow(env.DB, params.eventId);
    if (ev.state === 'finished') throw conflict('event_finished', '終了した大会は変更できません');
    const p = await env.DB.prepare('SELECT * FROM players WHERE id = ? AND event_id = ?').bind(params.playerId, ev.id).first<any>();
    if (!p) throw notFound('参加者が見つかりません');
    const body = await readJson(ctx.request);
    const name = body.name === undefined ? p.name : str(body.name, '名前', { max: 50 });
    const status = body.status === undefined ? p.status : oneOf(body.status, '参加状態', ['active', 'withdrawn', 'disqualified', 'expelled'] as const);
    const reason = optStr(body.reason, '理由');
    if (status !== p.status && !reason) throw badRequest('reason_required', '参加状態の変更には理由が必要です');
    if (status === p.status && name === p.name) return json({ ok: true, revision: ev.revision });
    const statusChanged = status !== p.status;
    await guardedBatch(env.DB, [guard(env.DB, `(SELECT state FROM events WHERE id = ?) <> 'finished'`, ev.id)], [
      env.DB.prepare(
        `UPDATE players SET name = ?, status = ?,
           status_changed_at = CASE WHEN ? THEN ? ELSE status_changed_at END,
           status_round = CASE WHEN ? THEN (SELECT current_round FROM events WHERE id = ?) ELSE status_round END
         WHERE id = ? AND event_id = ?`,
      ).bind(name, status, statusChanged ? 1 : 0, nowIso(), statusChanged ? 1 : 0, ev.id, p.id, ev.id),
      bumpRevision(env.DB, ev.id),
      audit(env.DB, ev.id, actor, statusChanged ? 'player.status' : 'player.rename', p.id, { name: p.name, status: p.status }, { name, status }, reason),
    ]);
    return json({ ok: true, revision: ev.revision + 1 });
  });

  r.on('DELETE', '/api/v1/admin/events/:eventId/players/:playerId', async (ctx) => {
    const actor = await adminActor(ctx);
    const { env, params } = ctx;
    const ev = await requireEventRow(env.DB, params.eventId);
    const p = await env.DB.prepare('SELECT * FROM players WHERE id = ? AND event_id = ?').bind(params.playerId, ev.id).first<any>();
    if (!p) throw notFound('参加者が見つかりません');
    await guardedBatch(env.DB, [guard(env.DB, 'NOT EXISTS (SELECT 1 FROM match_seats WHERE player_id = ?) AND NOT EXISTS (SELECT 1 FROM penalties WHERE player_id = ?)', p.id, p.id)], [
      env.DB.prepare('DELETE FROM participant_credentials WHERE player_id = ?').bind(p.id),
      env.DB.prepare("UPDATE applications SET state = 'rejected', player_id = NULL, decided_at = ?, decided_by = ?, note = '運営が参加者登録を取り消しました' WHERE player_id = ?").bind(nowIso(), actor.id, p.id),
      env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE subject_id = ? AND kind = 'player' AND revoked_at IS NULL`).bind(nowIso(), p.id),
      env.DB.prepare('DELETE FROM players WHERE id = ?').bind(p.id),
      bumpRevision(env.DB, ev.id),
      audit(env.DB, ev.id, actor, 'player.delete', p.id, { number: p.number, name: p.name }, null),
    ]).catch((e) => {
      if (/guard_ok/.test(String(e))) throw conflict('player_in_use', '組み合わせ・罰則の記録がある参加者は削除できません。棄権として扱ってください。');
      throw e;
    });
    return json({ ok: true });
  });

  r.on('POST', '/api/v1/admin/events/:eventId/players/:playerId/reissue-code', async (ctx) => {
    const actor = await adminActor(ctx);
    const { env, params } = ctx;
    const secret = requireSecret(env);
    const p = await env.DB.prepare('SELECT * FROM players WHERE id = ? AND event_id = ?').bind(params.playerId, params.eventId).first<any>();
    if (!p) throw notFound('参加者が見つかりません');
    const code = newParticipantCode();
    const now = nowIso();
    await env.DB.batch([
      env.DB.prepare('UPDATE participant_credentials SET revoked_at = ? WHERE player_id = ? AND revoked_at IS NULL').bind(now, p.id),
      env.DB.prepare(`UPDATE sessions SET revoked_at = ? WHERE subject_id = ? AND kind = 'player' AND revoked_at IS NULL`).bind(now, p.id),
      env.DB.prepare('INSERT INTO participant_credentials (id, event_id, player_id, code_hash, created_at) VALUES (?, ?, ?, ?, ?)')
        .bind(randomId(), params.eventId, p.id, await codeHash(secret, code), now),
      audit(env.DB, params.eventId, actor, 'player.reissue_code', p.id, null, null),
    ]);
    return json({ player: { id: p.id, number: p.number, name: p.name, code } });
  });

  // ---- 罰則・裁定 ----
  r.on('POST', '/api/v1/admin/events/:eventId/penalties', async (ctx) => {
    const actor = await adminActor(ctx);
    const { env, params } = ctx;
    const ev = await requireEventRow(env.DB, params.eventId);
    if (ev.state === 'finished') throw conflict('event_finished', '終了した大会は変更できません');
    const body = await readJson(ctx.request);
    const type = oneOf(body.type, '罰則種別', Object.keys(PENALTY_TYPES) as ('caution' | 'warning' | 'disqualified' | 'expelled')[]);
    const reason = str(body.reason, '理由', { max: 500 });
    const judge = optStr(body.judge, '裁定者', { min: 0, max: 64 }) ?? 'admin';
    const roundNumber = body.roundNumber === undefined || body.roundNumber === null ? ev.current_round || null : int(body.roundNumber, '回戦', { min: 0, max: 20 });
    const p = await env.DB.prepare('SELECT * FROM players WHERE id = ? AND event_id = ?').bind(String(body.playerId ?? ''), ev.id).first<any>();
    if (!p) throw notFound('参加者が見つかりません');
    const applyStatus = body.applyStatus === true && (type === 'disqualified' || type === 'expelled');
    const id = randomId();
    const stmts = [
      env.DB.prepare('INSERT INTO penalties (id, event_id, player_id, round_number, type, reason, judge, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)')
        .bind(id, ev.id, p.id, roundNumber, type, reason, judge, nowIso()),
      bumpRevision(env.DB, ev.id),
      audit(env.DB, ev.id, actor, 'penalty.add', p.id, null, { id, type, roundNumber, judge, applyStatus }, reason),
    ];
    if (applyStatus) {
      stmts.push(
        env.DB.prepare(`UPDATE players SET status = ?, status_changed_at = ?, status_round = (SELECT current_round FROM events WHERE id = ?) WHERE id = ?`)
          .bind(type, nowIso(), ev.id, p.id),
        audit(env.DB, ev.id, actor, 'player.status', p.id, { status: p.status }, { status: type }, reason),
      );
    }
    await guardedBatch(env.DB, [guard(env.DB, `(SELECT state FROM events WHERE id = ?) <> 'finished'`, ev.id)], stmts);
    return json({ id, revision: ev.revision + 1 }, 201);
  });

  r.on('POST', '/api/v1/admin/events/:eventId/penalties/:penaltyId/void', async (ctx) => {
    const actor = await adminActor(ctx);
    const { env, params } = ctx;
    const ev = await requireEventRow(env.DB, params.eventId);
    const body = await readJson(ctx.request);
    const reason = str(body.reason, '取消理由', { max: 500 });
    const pen = await env.DB.prepare('SELECT * FROM penalties WHERE id = ? AND event_id = ?').bind(params.penaltyId, ev.id).first<any>();
    if (!pen) throw notFound('罰則記録が見つかりません');
    await guardedBatch(env.DB, [guard(env.DB, `(SELECT state FROM events WHERE id = ?) <> 'finished' AND (SELECT voided_at FROM penalties WHERE id = ?) IS NULL`, ev.id, pen.id)], [
      env.DB.prepare('UPDATE penalties SET voided_at = ?, void_reason = ? WHERE id = ?').bind(nowIso(), reason, pen.id),
      bumpRevision(env.DB, ev.id),
      audit(env.DB, ev.id, actor, 'penalty.void', pen.player_id, { id: pen.id, type: pen.type }, null, reason),
    ]);
    return json({ ok: true });
  });

  r.on('GET', '/api/v1/admin/events/:eventId/audit', async (ctx) => {
    await adminActor(ctx);
    const limit = Math.min(500, Math.max(1, Number(ctx.url.searchParams.get('limit') ?? '200') || 200));
    const rows = await ctx.env.DB.prepare('SELECT * FROM audit_logs WHERE event_id = ? ORDER BY id DESC LIMIT ?').bind(ctx.params.eventId, limit).all<any>();
    return json({
      logs: rows.results.map((l) => ({
        id: l.id, actorKind: l.actor_kind, actorId: l.actor_id, action: l.action, target: l.target,
        before: l.before_json ? JSON.parse(l.before_json) : null, after: l.after_json ? JSON.parse(l.after_json) : null,
        reason: l.reason, createdAt: l.created_at,
      })),
    });
  });
}

/** 下書きの版を含めた変更検知キー（下書き保存は大会revisionを変えないため）。 */
export function draftKey(snap: { rounds: { state: string; number: number; version: number }[]; registration: { version: number } }) {
  return snap.rounds.filter((r) => r.state === 'draft').map((r) => `${r.number}.${r.version}`).join(',') + `;registration=${snap.registration.version}`;
}
