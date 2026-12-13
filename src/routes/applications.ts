// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { MAX_PLAYERS } from '../../public/shared/rules.js';
import { checkRateLimit, clientIp, createSession, recordFailure, requireSecret } from '../lib/auth';
import { hmacHex, newParticipantCode, randomId } from '../lib/crypto';
import { audit, bumpRevision, guard, guardedBatch, nowIso, requireEventRow } from '../lib/db';
import { badRequest, conflict, int, json, notFound, optStr, readJson, str, unauthorized } from '../lib/http';
import { Ctx, Router } from '../router';
import { adminActor, codeHash } from './admin';

interface Application {
  id: string; event_id: string; name: string; receipt_hash: string | null;
  state: 'pending' | 'approved' | 'rejected'; player_id: string | null;
  created_at: string; decided_at: string | null; decided_by: string | null; note: string | null;
  event_state?: string;
}

function receipt(value: unknown) {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/.test(value)) throw badRequest('invalid_receipt', '申込の確認情報が不正です。申込画面からやり直してください');
  return value;
}

// 確認情報のハッシュとサーバ秘密からコードを導出する。平文コードは保存しない。
async function applicationCode(secret: string, hash: string | null) {
  if (!hash) return newParticipantCode(); // JSON復元時は運営からコードを渡す。
  const bytes = await hmacHex(secret, `application-code:${hash}`);
  const alphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';
  const text = Array.from({ length: 10 }, (_, i) => alphabet[parseInt(bytes.slice(i * 2, i * 2 + 2), 16) % alphabet.length]).join('');
  return text.slice(0, 5) + '-' + text.slice(5);
}

function registrationChange(db: D1Database, eventId: string) {
  return db.prepare(`INSERT INTO event_registrations(event_id, is_open, version) VALUES (?, 0, 1)
    ON CONFLICT(event_id) DO UPDATE SET version = version + 1`).bind(eventId);
}

async function ownedApplication(ctx: Ctx) {
  const token = ctx.request.headers.get('Authorization')?.match(/^Bearer ([a-f0-9]{64})$/)?.[1];
  if (!token) throw unauthorized('申込を行った端末から開いてください');
  const hash = await hmacHex(requireSecret(ctx.env), 'application:' + receipt(token));
  const application = await ctx.env.DB.prepare('SELECT a.*, e.state AS event_state FROM applications a JOIN events e ON e.id = a.event_id WHERE a.event_id = ? AND a.receipt_hash = ?')
    .bind(ctx.params.eventId, hash).first<Application>();
  if (!application) throw notFound('この端末からの申込は見つかりません');
  return application;
}

async function approvedCredential(ctx: Ctx, application: Application) {
  if (application.state !== 'approved' || !application.player_id) throw conflict('not_approved', '参加が承認されていません');
  const code = await applicationCode(requireSecret(ctx.env), application.receipt_hash);
  const hash = await codeHash(requireSecret(ctx.env), code);
  const credential = await ctx.env.DB.prepare(`SELECT id FROM participant_credentials WHERE event_id = ? AND player_id = ? AND code_hash = ? AND revoked_at IS NULL`)
    .bind(application.event_id, application.player_id, hash).first<{id: string}>();
  if (!credential) throw conflict('credential_reissued', '参加コードは再発行または失効されています。運営に確認してください');
  return { code, credential };
}

export function registerApplications(r: Router) {
  r.on('GET', '/api/v1/common/events/:eventId/registration', async ctx => {
    const ev = await requireEventRow(ctx.env.DB, ctx.params.eventId);
    const config = await ctx.env.DB.prepare('SELECT is_open FROM event_registrations WHERE event_id = ?').bind(ev.id).first<{is_open: number}>();
    return json({ event: { id: ev.id, name: ev.name, state: ev.state }, open: !!config?.is_open && ev.state !== 'finished' });
  });

  r.on('POST', '/api/v1/common/events/:eventId/applications', async ctx => {
    const db = ctx.env.DB, secret = requireSecret(ctx.env);
    const ev = await requireEventRow(db, ctx.params.eventId);
    const b = await readJson(ctx.request, 4096);
    const token = receipt(b.receiptToken), name = str(b.name, '名前', { max: 50 });
    const hash = await hmacHex(secret, 'application:' + token);
    const previous = await db.prepare('SELECT id, name FROM applications WHERE event_id = ? AND receipt_hash = ?').bind(ev.id, hash).first<{id: string; name: string}>();
    if (previous) {
      if (previous.name !== name) throw conflict('already_applied', 'この端末からの申込は受付済みです。名前の変更は運営に連絡してください');
      return json({ applicationId: previous.id });
    }
    if (ev.state === 'finished') throw conflict('registration_closed', 'この大会の申込受付は終了しました');
    const config = await db.prepare('SELECT is_open FROM event_registrations WHERE event_id = ?').bind(ev.id).first<{is_open: number}>();
    if (!config?.is_open) throw conflict('registration_closed', '申込を受け付けていません');
    const rateKey = 'application:' + clientIp(ctx.request);
    await checkRateLimit(ctx.env, rateKey, 120, 15 * 60);
    const id = randomId();
    try {
      await guardedBatch(db, [guard(db, `(SELECT state FROM events WHERE id = ?) <> 'finished'
        AND (SELECT is_open FROM event_registrations WHERE event_id = ?) = 1
        AND (SELECT COUNT(*) FROM applications WHERE event_id = ? AND state = 'pending') < 256`, ev.id, ev.id, ev.id)], [
        db.prepare("INSERT INTO applications(id, event_id, name, receipt_hash, created_at) VALUES (?, ?, ?, ?, ?)").bind(id, ev.id, name, hash, nowIso()),
        registrationChange(db, ev.id),
      ]);
    } catch (e) {
      // 成功応答を失って再送された場合も、同じ申込として扱う。
      const existing = await db.prepare('SELECT id, name FROM applications WHERE event_id = ? AND receipt_hash = ?').bind(ev.id, hash).first<{id: string; name: string}>();
      if (existing?.name === name) return json({ applicationId: existing.id });
      throw e;
    }
    await recordFailure(ctx.env, rateKey, 15 * 60);
    return json({ applicationId: id }, 201);
  });

  r.on('GET', '/api/v1/common/events/:eventId/application', async ctx => {
    const a = await ownedApplication(ctx);
    let code: string | null = null, credentialUnavailable = false;
    if (a.state === 'approved') {
      try { code = (await approvedCredential(ctx, a)).code; }
      catch (e) { if ((e as any).code !== 'credential_reissued') throw e; credentialUnavailable = true; }
    }
    const player = a.player_id ? await ctx.env.DB.prepare('SELECT number, name FROM players WHERE id = ? AND event_id = ?').bind(a.player_id, a.event_id).first() : null;
    return json({ eventState: a.event_state, application: { id: a.id, name: a.name, state: a.state, createdAt: a.created_at, decidedAt: a.decided_at, note: a.state === 'rejected' ? a.note : null }, player, code, credentialUnavailable });
  });

  r.on('POST', '/api/v1/common/events/:eventId/application/claim', async ctx => {
    const a = await ownedApplication(ctx);
    const { credential } = await approvedCredential(ctx, a);
    const session = await createSession(ctx.env, 'player', a.player_id!, a.event_id);
    await guardedBatch(ctx.env.DB, [guard(ctx.env.DB, '(SELECT revoked_at FROM participant_credentials WHERE id = ?) IS NULL AND EXISTS (SELECT 1 FROM participant_credentials WHERE id = ?)', credential.id, credential.id)], [session.statement]);
    return json({ ok: true, eventId: a.event_id }, 200, { 'Set-Cookie': session.setCookie });
  });

  r.on('PUT', '/api/v1/admin/events/:eventId/registration', async ctx => {
    const actor = await adminActor(ctx), db = ctx.env.DB;
    const ev = await requireEventRow(db, ctx.params.eventId);
    const b = await readJson(ctx.request);
    if (typeof b.open !== 'boolean') throw badRequest('invalid_input', '受付状態を指定してください');
    const version = int(b.expectedVersion, '受付版', { min: 0, max: 1e9 });
    if (b.open && ev.state === 'finished') throw conflict('event_finished', '終了した大会の申込受付は開始できません');
    await guardedBatch(db, [guard(db, `COALESCE((SELECT version FROM event_registrations WHERE event_id = ?), 0) = ?
      AND (? = 0 OR (SELECT state FROM events WHERE id = ?) <> 'finished')`, ev.id, version, b.open ? 1 : 0, ev.id)], [
      db.prepare(`INSERT INTO event_registrations(event_id, is_open, version) VALUES (?, ?, 1)
        ON CONFLICT(event_id) DO UPDATE SET is_open = excluded.is_open, version = version + 1`).bind(ev.id, b.open ? 1 : 0),
      audit(db, ev.id, actor, 'registration.set', ev.id, null, { open: b.open }),
    ]);
    return json({ ok: true });
  });

  r.on('POST', '/api/v1/admin/events/:eventId/applications/:applicationId/approve', async ctx => {
    const actor = await adminActor(ctx), db = ctx.env.DB, secret = requireSecret(ctx.env);
    const ev = await requireEventRow(db, ctx.params.eventId);
    const a = await db.prepare('SELECT * FROM applications WHERE id = ? AND event_id = ?').bind(ctx.params.applicationId, ev.id).first<Application>();
    if (!a) throw notFound('申込が見つかりません');
    if (a.state === 'approved') return json({ ok: true, playerId: a.player_id, duplicate: true });
    if (a.state !== 'pending') throw conflict('application_decided', 'この申込は処理済みです');
    if (ev.state === 'finished') throw conflict('event_finished', '終了した大会には登録できません');
    const b = await readJson(ctx.request);
    if (ev.current_round > 0 && b.confirmLate !== true) throw conflict('late_entry_confirmation', '途中参加として承認します。以降の組み合わせから対象になります');
    if (b.createCompetitor !== undefined && typeof b.createCompetitor !== 'boolean') throw badRequest('invalid_input', '名簿への新規登録は真偽値で指定してください');
    const existingCompetitorId = b.competitorId == null || b.competitorId === '' ? null : str(b.competitorId, '名簿の選手ID', { max: 64 });
    if (b.createCompetitor && existingCompetitorId) throw badRequest('invalid_input', '名簿への新規登録と既存選手の選択は同時に指定できません');
    if (existingCompetitorId && !await db.prepare('SELECT id FROM competitors WHERE id = ?').bind(existingCompetitorId).first()) throw notFound('名簿の選手が見つかりません');
    const competitorId = b.createCompetitor ? randomId() : existingCompetitorId;
    const count = await db.prepare('SELECT COUNT(*) AS n, COALESCE(MAX(number), 0) AS max_no FROM players WHERE event_id = ?').bind(ev.id).first<{n: number; max_no: number}>();
    if (count!.n >= MAX_PLAYERS) throw conflict('too_many_players', '参加者上限の64名に達しています');
    if (count!.max_no >= 9999) throw conflict('number_exhausted', '参加者番号を自動採番できません。運営が番号を指定して登録してください');
    const pid = randomId(), code = await applicationCode(secret, a.receipt_hash), now = nowIso();
    await guardedBatch(db, [guard(db, `(SELECT state FROM applications WHERE id = ?) = 'pending'
      AND (SELECT revision FROM events WHERE id = ?) = ? AND (SELECT state FROM events WHERE id = ?) <> 'finished'
      AND (SELECT COUNT(*) FROM players WHERE event_id = ?) < ?`, a.id, ev.id, ev.revision, ev.id, ev.id, MAX_PLAYERS)], [
      ...(b.createCompetitor ? [
        db.prepare('INSERT INTO competitors(id, name, created_at) VALUES (?, ?, ?)').bind(competitorId, a.name, now),
        audit(db, null, actor, 'competitor.create', competitorId!, null, { name: a.name }),
      ] : []),
      db.prepare("INSERT INTO players(id, event_id, number, name, status, created_at, competitor_id) VALUES (?, ?, ?, ?, 'active', ?, ?)").bind(pid, ev.id, count!.max_no + 1, a.name, now, competitorId),
      db.prepare('INSERT INTO participant_credentials(id, event_id, player_id, code_hash, created_at) VALUES (?, ?, ?, ?, ?)').bind(randomId(), ev.id, pid, await codeHash(secret, code), now),
      db.prepare("UPDATE applications SET state = 'approved', player_id = ?, decided_at = ?, decided_by = ? WHERE id = ?").bind(pid, now, actor.id, a.id),
      bumpRevision(db, ev.id), registrationChange(db, ev.id),
      audit(db, ev.id, actor, 'application.approve', a.id, { state: a.state }, { playerId: pid, name: a.name, competitorId }),
    ]);
    return json({ ok: true, player: { id: pid, number: count!.max_no + 1, name: a.name, code } }, 201);
  });

  r.on('POST', '/api/v1/admin/events/:eventId/applications/:applicationId/reject', async ctx => {
    const actor = await adminActor(ctx), db = ctx.env.DB;
    const ev = await requireEventRow(db, ctx.params.eventId);
    const b = await readJson(ctx.request), note = optStr(b.note, '見送り理由', { min: 0, max: 500 });
    const a = await db.prepare('SELECT * FROM applications WHERE id = ? AND event_id = ?').bind(ctx.params.applicationId, ev.id).first<Application>();
    if (!a) throw notFound('申込が見つかりません');
    if (a.state === 'rejected') return json({ ok: true, duplicate: true });
    await guardedBatch(db, [guard(db, "(SELECT state FROM applications WHERE id = ?) = 'pending'", a.id)], [
      db.prepare("UPDATE applications SET state = 'rejected', decided_at = ?, decided_by = ?, note = ? WHERE id = ?").bind(nowIso(), actor.id, note, a.id),
      registrationChange(db, ev.id),
      audit(db, ev.id, actor, 'application.reject', a.id, { state: a.state }, { state: 'rejected' }, note),
    ]);
    return json({ ok: true });
  });
}
