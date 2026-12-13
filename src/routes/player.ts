// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 参加者API：個別参加コードによる認証、自分の対戦の閲覧・結果報告・承認、公開順位。
import { RuleError, validateResultInput } from '../../public/shared/rules.js';
import { checkRateLimit, clearFailures, clientIp, createSession, recordFailure, requirePlayer, requireSecret } from '../lib/auth';
import { randomId } from '../lib/crypto';
import { MatchRow, audit, bumpRevision, guard, guardedBatch, nowIso, withIdempotency } from '../lib/db';
import { HttpError, badRequest, conflict, forbidden, idempotencyKey, int, json, notFound, oneOf, readJson, str } from '../lib/http';
import { Ctx, Router } from '../router';
import { codeHash } from './admin';

const JOIN_WINDOW = 15 * 60;

interface ReportRow {
  id: string;
  reporter_player_id: string;
  kind: string;
  reason: string;
  outcome: string;
  target_report_id: string | null;
  match_version: number;
  created_at: string;
}

async function playerCtx(ctx: Ctx) {
  const eventId = ctx.params.eventId;
  const { playerId } = await requirePlayer(ctx.env, ctx.request, eventId);
  return { eventId, playerId };
}

function seatOf(m: MatchRow, playerId: string): 'A' | 'B' | null {
  if (m.player_a === playerId) return 'A';
  if (m.player_b === playerId) return 'B';
  return null;
}

/** 申告内容をクライアント向けに整形（相手の申告は確認対象としてのみ返す） */
function viewReport(r: ReportRow | null, me: string) {
  if (!r) return null;
  return { id: r.id, by: r.reporter_player_id === me ? 'me' : 'opponent', reason: r.reason, outcome: r.outcome, createdAt: r.created_at };
}

export function registerPlayer(r: Router) {
  r.on('POST', '/api/v1/player/join', async ({ env, request }) => {
    const secret = requireSecret(env);
    const key = `join:${clientIp(request)}`;
    await checkRateLimit(env, key, 20, JOIN_WINDOW);
    const body = await readJson(request);
    const eventId = str(body.eventId, '大会ID', { max: 64 });
    const code = str(body.code, '参加コード', { min: 4, max: 32 });
    const hash = await codeHash(secret, code);
    const row = await env.DB.prepare(
      `SELECT c.player_id, p.number, p.name, e.state FROM participant_credentials c
       JOIN players p ON p.id = c.player_id JOIN events e ON e.id = c.event_id
       WHERE c.code_hash = ? AND c.event_id = ? AND c.revoked_at IS NULL`,
    ).bind(hash, eventId).first<any>();
    if (!row) {
      await recordFailure(env, key, JOIN_WINDOW);
      throw new HttpError(401, 'invalid_code', '参加コードが正しくありません。運営に確認してください。');
    }
    const s = await createSession(env, 'player', row.player_id, eventId);
    await env.DB.batch([s.statement, clearFailures(env, key), audit(env.DB, eventId, { kind: 'player', id: row.player_id }, 'player.join', row.player_id, null, null)]);
    return json({ ok: true, eventId, player: { id: row.player_id, number: row.number, name: row.name } }, 200, { 'Set-Cookie': s.setCookie });
  });

  // ---- 最新状態（1回の小さなAPI：自分の卓・結果状態・現在回戦・revision） ----
  r.on('GET', '/api/v1/player/events/:eventId/state', async (ctx) => {
    const { eventId, playerId } = await playerCtx(ctx);
    const db = ctx.env.DB;
    const ev = await db.prepare('SELECT id, name, state, current_round, planned_rounds, locked_rounds, revision, updated_at FROM events WHERE id = ?').bind(eventId).first<any>();
    if (!ev) throw notFound('大会が見つかりません');
    const since = ctx.url.searchParams.get('since');
    if (since !== null && Number(since) === ev.revision) {
      return json({ unchanged: true, revision: ev.revision, serverTime: nowIso() });
    }
    const [me, matches, reports, ranking] = await db.batch([
      db.prepare('SELECT id, number, name, status FROM players WHERE id = ? AND event_id = ?').bind(playerId, eventId),
      db.prepare(
        `SELECT m.*, rd.state AS round_state,
                pa.name AS a_name, pa.number AS a_number, pb.name AS b_name, pb.number AS b_number,
                r.reason, r.outcome, r.score_a, r.score_b, r.decided_by
         FROM matches m JOIN rounds rd ON rd.id = m.round_id
         JOIN players pa ON pa.id = m.player_a LEFT JOIN players pb ON pb.id = m.player_b
         LEFT JOIN match_results r ON r.match_id = m.id
         WHERE m.event_id = ? AND (m.player_a = ? OR m.player_b = ?) AND rd.state IN ('published', 'closed')
         ORDER BY m.round_number DESC`,
      ).bind(eventId, playerId, playerId),
      db.prepare(
        `SELECT rr.* FROM result_reports rr JOIN matches m ON m.id = rr.match_id
         WHERE m.event_id = ? AND (m.player_a = ? OR m.player_b = ?) AND m.state IN ('pending', 'disputed') AND rr.kind = 'report'
         ORDER BY rr.created_at`,
      ).bind(eventId, playerId, playerId),
      db.prepare('SELECT id, round_number, is_final, published_at, invalidated_at FROM ranking_snapshots WHERE event_id = ? ORDER BY published_at DESC LIMIT 1').bind(eventId),
    ]);
    const meRow = (me.results as any[])[0];
    if (!meRow) throw forbidden('参加者情報が見つかりません');
    const reportsByMatch = new Map<string, ReportRow[]>();
    for (const rr of reports.results as ReportRow[] & { match_id: string }[]) {
      const list = reportsByMatch.get((rr as any).match_id) ?? [];
      list.push(rr);
      reportsByMatch.set((rr as any).match_id, list);
    }
    const view = (m: any) => {
      const seat = seatOf(m, playerId)!;
      const opp = m.player_b === null ? null : seat === 'A'
        ? { name: m.b_name, number: m.b_number }
        : { name: m.a_name, number: m.a_number };
      const list = reportsByMatch.get(m.id) ?? [];
      const pending = list.find((x) => x.id === m.pending_report_id) ?? null;
      const mine = [...list].reverse().find((x) => x.reporter_player_id === playerId) ?? null;
      return {
        id: m.id,
        roundNumber: m.round_number,
        roundState: m.round_state,
        table: m.table_number,
        seat,
        bye: m.player_b === null,
        opponent: opp,
        state: m.state,
        version: m.version,
        pendingReport: viewReport(pending, playerId),
        myLatestReport: m.state === 'disputed' ? viewReport(mine, playerId) : null,
        result: m.reason ? {
          reason: m.reason, outcome: m.outcome,
          myScore: seat === 'A' ? m.score_a : m.score_b,
          opponentScore: seat === 'A' ? m.score_b : m.score_a,
          byAdmin: String(m.decided_by).startsWith('admin'),
        } : null,
        updatedAt: m.updated_at,
      };
    };
    const all = (matches.results as any[]).map(view);
    const current = all.find((m) => m.roundNumber === ev.current_round) ?? null;
    const rk = (ranking.results as any[])[0];
    return json({
      revision: ev.revision,
      serverTime: nowIso(),
      event: { id: ev.id, name: ev.name, state: ev.state, currentRound: ev.current_round, plannedRounds: ev.planned_rounds || ev.locked_rounds },
      me: meRow,
      current,
      history: all.filter((m) => m !== current),
      ranking: rk ? { roundNumber: rk.round_number, isFinal: !!rk.is_final, publishedAt: rk.published_at, invalidated: !!rk.invalidated_at } : null,
    });
  });

  // ---- 結果報告（または相手の申告と異なる報告＝異議） ----
  r.on('POST', '/api/v1/player/events/:eventId/matches/:matchId/reports', async (ctx) => {
    const { eventId, playerId } = await playerCtx(ctx);
    const db = ctx.env.DB;
    const body = await readJson(ctx.request);
    const matchVersion = int(body.matchVersion, 'matchVersion', { min: 1, max: 1e9 });
    const key = idempotencyKey(body.idempotencyKey);
    let input;
    try {
      input = validateResultInput(
        { reason: oneOf(body.reason, '終了理由', ['castle', 'resign', 'foul', 'forfeit', 'deckout', 'repetition', 'timeout']), outcome: oneOf(body.outcome, '勝敗', ['A', 'B', 'draw']) },
        { byPlayer: true },
      );
    } catch (e) {
      if (e instanceof RuleError) throw badRequest(e.code, e.message);
      throw e;
    }
    const submit = () => withIdempotency(db, `report:${eventId}:${playerId}`, key, async (store) => {
      const { m } = await loadPlayerMatch(db, eventId, ctx.params.matchId, playerId);
      if (m.state === 'confirmed') {
        const res = await db.prepare('SELECT reason, outcome FROM match_results WHERE match_id = ?').bind(m.id).first<any>();
        if (res && res.reason === input.reason && res.outcome === input.outcome) {
          return { ok: true, state: 'confirmed', version: m.version, duplicate: true };
        }
        throw conflict('already_confirmed', 'この対戦の結果は確定済みです。変更は運営に申し出てください。', { version: m.version });
      }
      if (m.state === 'disputed') throw conflict('disputed', '結果が一致しないため運営の確認待ちです。運営に申し出てください。', { version: m.version });
      const pending = m.pending_report_id
        ? await db.prepare('SELECT * FROM result_reports WHERE id = ?').bind(m.pending_report_id).first<ReportRow>()
        : null;
      // 同一内容の再送は二重処理しない
      if (pending && pending.reporter_player_id === playerId && pending.reason === input.reason && pending.outcome === input.outcome) {
        return { ok: true, state: 'pending', version: m.version, reportId: pending.id, duplicate: true };
      }
      // 同じ版の画面から両者が同じ結果を入力した場合は、相手の先着報告を
      // 承認として扱う。訂正や公開取消を挟んだ古い画面には適用しない。
      const matchingConcurrentReport = m.state === 'pending' && pending
        && pending.reporter_player_id !== playerId
        && pending.reason === input.reason && pending.outcome === input.outcome
        && pending.match_version === matchVersion && m.version === matchVersion + 1;
      if (m.version !== matchVersion && !matchingConcurrentReport) {
        throw conflict('stale_match', '対戦情報が更新されています。最新の画面を確認してください。', { version: m.version });
      }
      const now = nowIso();
      const reportId = randomId();
      const insertReport = db.prepare(
        `INSERT INTO result_reports (id, event_id, match_id, reporter_player_id, kind, reason, outcome, target_report_id, match_version, created_at)
         VALUES (?, ?, ?, ?, 'report', ?, ?, ?, ?, ?)`,
      ).bind(reportId, eventId, m.id, playerId, input.reason, input.outcome, pending?.id ?? null, matchVersion, now);
      const g = matchGuard(db, m, m.version);
      const actor = { kind: 'player' as const, id: playerId };

      if (pending && pending.reporter_player_id !== playerId) {
        if (pending.reason === input.reason && pending.outcome === input.outcome) {
          // 相手と同じ内容の報告＝承認として確定
          const response = { ok: true, state: 'confirmed', version: m.version + 1 };
          await guardedBatch(db, [g], [
            insertReport,
            ...confirmStatements(db, m, eventId, pending, now),
            audit(db, eventId, actor, 'result.confirm', m.id, null, { reason: input.reason, outcome: input.outcome }),
            ...store(response),
          ]);
          return response;
        }
        const response = { ok: true, state: 'disputed', version: m.version + 1 };
        await guardedBatch(db, [g], [
          insertReport,
          db.prepare(`UPDATE matches SET state = 'disputed', pending_report_id = NULL, version = version + 1, updated_at = ? WHERE id = ?`).bind(now, m.id),
          bumpRevision(db, eventId),
          audit(db, eventId, actor, 'result.dispute', m.id, { reason: pending.reason, outcome: pending.outcome }, { reason: input.reason, outcome: input.outcome }),
          ...store(response),
        ]);
        return response;
      }
      // 未報告、または自分の申告の修正（相手承認前）
      const response = { ok: true, state: 'pending', version: m.version + 1, reportId };
      await guardedBatch(db, [g], [
        insertReport,
        db.prepare(`UPDATE matches SET state = 'pending', pending_report_id = ?, version = version + 1, updated_at = ? WHERE id = ?`).bind(reportId, now, m.id),
        bumpRevision(db, eventId),
        audit(db, eventId, actor, pending ? 'result.report_update' : 'result.report', m.id, null, { reason: input.reason, outcome: input.outcome }),
        ...store(response),
      ]);
      return response;
    });
    try {
      return json(await submit());
    } catch (e) {
      // 両リクエストが未報告を読み取ってから片方が先に保存したケース。
      // ロールバックされた版競合だけ1回再評価し、同内容なら合意として確定する。
      if (!(e instanceof Error) || !/guard_ok/.test(e.message)) throw e;
      return json(await submit());
    }
  });

  // ---- 相手の申告（特定の版）を承認 ----
  r.on('POST', '/api/v1/player/events/:eventId/matches/:matchId/confirm', async (ctx) => {
    const { eventId, playerId } = await playerCtx(ctx);
    const db = ctx.env.DB;
    const body = await readJson(ctx.request);
    const reportId = str(body.reportId, 'reportId', { max: 64 });
    const matchVersion = int(body.matchVersion, 'matchVersion', { min: 1, max: 1e9 });
    const key = idempotencyKey(body.idempotencyKey);
    return json(await withIdempotency(db, `confirm:${eventId}:${playerId}`, key, async (store) => {
      const { m } = await loadPlayerMatch(db, eventId, ctx.params.matchId, playerId);
      if (m.state === 'confirmed') {
        // 承認済みの申告に対する再送は成功扱い
        const mine = await db.prepare(`SELECT id FROM result_reports WHERE match_id = ? AND reporter_player_id = ? AND kind = 'confirm' AND target_report_id = ?`).bind(m.id, playerId, reportId).first();
        if (mine) return { ok: true, state: 'confirmed', version: m.version, duplicate: true };
        throw conflict('already_confirmed', 'この対戦の結果は確定済みです', { version: m.version });
      }
      if (m.state !== 'pending' || m.pending_report_id !== reportId || m.version !== matchVersion) {
        throw conflict('stale_report', '承認しようとした申告は古いか、取り消されています。最新の内容を確認してください。', { version: m.version, state: m.state });
      }
      const pending = await db.prepare('SELECT * FROM result_reports WHERE id = ?').bind(reportId).first<ReportRow>();
      if (!pending) throw conflict('stale_report', '申告が見つかりません');
      if (pending.reporter_player_id === playerId) throw forbidden('自分の申告は承認できません。相手の承認を待ってください。');
      const now = nowIso();
      const response = { ok: true, state: 'confirmed', version: m.version + 1 };
      await guardedBatch(db, [
        guard(db, `(SELECT version FROM matches WHERE id = ?) = ? AND (SELECT pending_report_id FROM matches WHERE id = ?) = ? AND (SELECT state FROM matches WHERE id = ?) = 'pending'
                   AND (SELECT state FROM rounds WHERE id = ?) = 'published'`, m.id, matchVersion, m.id, reportId, m.id, m.round_id),
      ], [
        db.prepare(
          `INSERT INTO result_reports (id, event_id, match_id, reporter_player_id, kind, reason, outcome, target_report_id, match_version, created_at)
           VALUES (?, ?, ?, ?, 'confirm', ?, ?, ?, ?, ?)`,
        ).bind(randomId(), eventId, m.id, playerId, pending.reason, pending.outcome, pending.id, matchVersion, now),
        ...confirmStatements(db, m, eventId, pending, now),
        audit(db, eventId, { kind: 'player', id: playerId }, 'result.confirm', m.id, null, { reason: pending.reason, outcome: pending.outcome }),
        ...store(response),
      ]);
      return response;
    }));
  });

  // ---- 公開順位 ----
  r.on('GET', '/api/v1/player/events/:eventId/rankings', async (ctx) => {
    const { eventId } = await playerCtx(ctx);
    const db = ctx.env.DB;
    const snap = await db.prepare('SELECT * FROM ranking_snapshots WHERE event_id = ? ORDER BY published_at DESC LIMIT 1').bind(eventId).first<any>();
    if (!snap) return json({ snapshot: null, entries: [] });
    const rows = await db.prepare(
      `SELECT e.*, p.number, p.name FROM ranking_entries e JOIN players p ON p.id = e.player_id WHERE e.snapshot_id = ? ORDER BY e.rank, p.number`,
    ).bind(snap.id).all<any>();
    return json({
      snapshot: { roundNumber: snap.round_number, isFinal: !!snap.is_final, publishedAt: snap.published_at, invalidated: !!snap.invalidated_at },
      entries: rows.results.map((e) => {
        const d = JSON.parse(e.detail);
        return { rank: e.rank, number: e.number, name: e.name, points: e.points, mwpPct: e.mwp_pct, oppPct: e.opp_pct, record: d.record, tiedWith: d.tiedWith, status: d.status };
      }),
    });
  });

  // ---- 現在回戦の公開済み組み合わせ（全卓） ----
  r.on('GET', '/api/v1/player/events/:eventId/pairings', async (ctx) => {
    const { eventId } = await playerCtx(ctx);
    const db = ctx.env.DB;
    const rows = await db.prepare(
      `SELECT m.round_number, m.table_number, m.state, pa.number AS a_number, pa.name AS a_name, pb.number AS b_number, pb.name AS b_name
       FROM matches m JOIN rounds rd ON rd.id = m.round_id
       JOIN players pa ON pa.id = m.player_a LEFT JOIN players pb ON pb.id = m.player_b
       WHERE m.event_id = ? AND rd.state IN ('published', 'closed')
         AND m.round_number = (SELECT current_round FROM events WHERE id = ?)
       ORDER BY m.table_number IS NULL, m.table_number`,
    ).bind(eventId, eventId).all<any>();
    return json({
      pairings: rows.results.map((m) => ({
        roundNumber: m.round_number, table: m.table_number, confirmed: m.state === 'confirmed',
        a: { number: m.a_number, name: m.a_name }, b: m.b_number === null ? null : { number: m.b_number, name: m.b_name },
      })),
    });
  });
}

async function loadPlayerMatch(db: D1Database, eventId: string, matchId: string, playerId: string) {
  const m = await db.prepare(
    `SELECT m.*, rd.state AS round_state, e.state AS event_state FROM matches m
     JOIN rounds rd ON rd.id = m.round_id JOIN events e ON e.id = m.event_id
     WHERE m.id = ? AND m.event_id = ?`,
  ).bind(matchId, eventId).first<MatchRow & { round_state: string; event_state: string }>();
  if (!m) throw notFound('対戦が見つかりません');
  if (!seatOf(m, playerId)) throw forbidden('自分の対戦ではありません');
  if (m.event_state === 'finished') throw conflict('event_finished', '大会は終了しています');
  if (m.round_state !== 'published') throw conflict('round_not_open', 'この回戦は結果受付中ではありません', { version: m.version });
  if (m.player_b === null) throw badRequest('bye_match', '不戦勝の対戦には報告不要です');
  return { m };
}

function matchGuard(db: D1Database, m: MatchRow, matchVersion: number) {
  return guard(db, `(SELECT version FROM matches WHERE id = ?) = ? AND (SELECT state FROM rounds WHERE id = ?) = 'published'`, m.id, matchVersion, m.round_id);
}

function confirmStatements(db: D1Database, m: MatchRow, eventId: string, report: ReportRow, now: string) {
  const input = validateResultInput({ reason: report.reason, outcome: report.outcome }, { byPlayer: true });
  return [
    db.prepare(
      `INSERT INTO match_results (match_id, event_id, reason, outcome, score_a, score_b, forfeit, decided_by, decided_at) VALUES (?, ?, ?, ?, ?, ?, 0, 'players', ?)`,
    ).bind(m.id, eventId, input.reason, input.outcome, input.scoreA, input.scoreB, now),
    db.prepare(`UPDATE matches SET state = 'confirmed', pending_report_id = NULL, version = version + 1, updated_at = ? WHERE id = ?`).bind(now, m.id),
    bumpRevision(db, eventId),
  ];
}
