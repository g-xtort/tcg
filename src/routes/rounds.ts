// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 管理者API：組み合わせ下書き・公開・取消・締切、結果確定・訂正、最終順位確定。
import { BYE_POINTS, RULE_VERSION, RuleError, standardRounds, validateResultInput } from '../../public/shared/rules.js';
import { audit, bumpRevision, guard, guardedBatch, nowIso, requireEventRow, withIdempotency, EventRow, RoundRow, MatchRow } from '../lib/db';
import { badRequest, conflict, idempotencyKey, int, json, notFound, oneOf, optStr, readJson, str } from '../lib/http';
import { randomId } from '../lib/crypto';
import { Ctx, Router } from '../router';
import { adminActor } from './admin';

interface DraftPair { table: number; a: string; b: string }

function pairKey(a: string, b: string) {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

async function getRound(db: D1Database, eventId: string, n: number) {
  return db.prepare('SELECT * FROM rounds WHERE event_id = ? AND number = ?').bind(eventId, n).first<RoundRow>();
}

function roundNo(ctx: Ctx) {
  const n = Number(ctx.params.roundNo);
  if (!Number.isInteger(n) || n < 1 || n > 20) throw badRequest('invalid_input', '回戦番号が不正です');
  return n;
}

/** サーバ側の組み合わせ制約検証（7.1）。クライアントの検証結果は信用しない。 */
async function validateDraft(db: D1Database, ev: EventRow, n: number, pairs: DraftPair[], bye: string | null) {
  const [players, past] = await db.batch([
    db.prepare('SELECT id, status FROM players WHERE event_id = ?').bind(ev.id),
    db.prepare('SELECT player_a, player_b FROM matches WHERE event_id = ? AND round_number < ?').bind(ev.id, n),
  ]);
  const status = new Map((players.results as any[]).map((p) => [p.id, p.status]));
  const errors: string[] = [];
  const seen = new Set<string>();
  const tables = new Set<number>();
  const use = (id: string) => {
    if (!status.has(id)) errors.push('この大会に登録されていない選手が含まれています');
    else if (status.get(id) !== 'active') errors.push('参加中でない選手（棄権・失格等）が含まれています');
    if (seen.has(id)) errors.push('同じ選手が重複しています');
    seen.add(id);
  };
  for (const p of pairs) {
    if (p.a === p.b) errors.push('自己対戦は登録できません');
    use(p.a);
    use(p.b);
    if (tables.has(p.table)) errors.push(`卓番号 ${p.table} が重複しています`);
    if (p.table > ev.table_count) errors.push(`卓番号 ${p.table} が設定卓数（${ev.table_count}）を超えています`);
    tables.add(p.table);
  }
  if (bye) use(bye);
  const active = [...status.entries()].filter(([, s]) => s === 'active').map(([id]) => id);
  if (active.some((id) => !seen.has(id))) errors.push('割り当てのない参加中の選手がいます');
  if (active.length < 2) errors.push('2名以上必要です。1名の場合は対戦なしで最終順位を確定してください');
  if (active.length % 2 === 0 && bye) errors.push('偶数人数では不戦勝を設定できません');
  if (active.length % 2 === 1 && !bye) errors.push('奇数人数では不戦勝が1名必要です');
  if (pairs.length > ev.table_count) errors.push(`有効卓数が不足しています（必要 ${pairs.length} / 設定 ${ev.table_count}）`);
  if (errors.length) throw badRequest('invalid_pairing', '組み合わせが制約に違反しています', { details: [...new Set(errors)] });

  const met = new Set((past.results as any[]).filter((m) => m.player_b).map((m) => pairKey(m.player_a, m.player_b)));
  return pairs.filter((p) => met.has(pairKey(p.a, p.b))).length;
}

/** 確定結果から各選手の総得点をサーバ側で算出（順位スナップショットの軽量検証用）。 */
async function serverPoints(db: D1Database, eventId: string, uptoRound: number) {
  const rows = await db.prepare(
    `SELECT s.player_id AS pid, SUM(CASE WHEN s.seat = 'A' THEN r.score_a ELSE r.score_b END) AS pts
     FROM match_seats s JOIN matches m ON m.id = s.match_id JOIN match_results r ON r.match_id = m.id
     WHERE m.event_id = ? AND m.round_number <= ? GROUP BY s.player_id`,
  ).bind(eventId, uptoRound).all<{ pid: string; pts: number }>();
  return new Map(rows.results.map((r) => [r.pid, r.pts]));
}

interface RankingEntryInput {
  playerId: string; rank: number; points: number; mwpPct: string | null; oppPct: string | null; needsDecision?: boolean;
  [k: string]: unknown;
}

async function validateRanking(db: D1Database, ev: EventRow, uptoRound: number, entries: unknown): Promise<RankingEntryInput[]> {
  if (!Array.isArray(entries)) throw badRequest('invalid_ranking', '順位データがありません');
  const players = await db.prepare('SELECT id FROM players WHERE event_id = ?').bind(ev.id).all<{ id: string }>();
  const ids = new Set(players.results.map((p) => p.id));
  if (entries.length !== ids.size) throw badRequest('invalid_ranking', '順位データの人数が登録人数と一致しません');
  const pts = await serverPoints(db, ev.id, uptoRound);
  const seen = new Set<string>();
  for (const e of entries as RankingEntryInput[]) {
    if (!e || typeof e.playerId !== 'string' || !ids.has(e.playerId) || seen.has(e.playerId)) throw badRequest('invalid_ranking', '順位データの選手が不正です');
    seen.add(e.playerId);
    if (!Number.isInteger(e.rank) || e.rank < 1 || e.rank > ids.size) throw badRequest('invalid_ranking', '順位の値が不正です');
    if (e.points !== (pts.get(e.playerId) ?? 0)) throw badRequest('invalid_ranking', '総得点がサーバの確定結果と一致しません。再取得して再計算してください。');
    for (const k of ['mwpPct', 'oppPct'] as const) {
      if (e[k] !== null && (typeof e[k] !== 'string' || !/^\d{1,3}(\.\d{1,4})?$/.test(e[k] as string))) throw badRequest('invalid_ranking', '百分率の形式が不正です');
    }
  }
  return entries as RankingEntryInput[];
}

function rankingStatements(db: D1Database, ev: EventRow, roundNumber: number, sourceRevision: number, isFinal: boolean, entries: RankingEntryInput[]) {
  const id = randomId();
  const now = nowIso();
  const rows = JSON.stringify(entries.map((e) => ({
    p: e.playerId, r: e.rank, pt: e.points, m: e.mwpPct, o: e.oppPct,
    d: JSON.stringify({ record: e.record ?? null, tiedWith: e.tiedWith ?? 0, tiebreak: e.tiebreak ?? null, needsDecision: !!e.needsDecision, status: e.status ?? null }),
  })));
  return [
    db.prepare('INSERT INTO ranking_snapshots (id, event_id, round_number, source_revision, rule_version, is_final, published_at) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .bind(id, ev.id, roundNumber, sourceRevision, RULE_VERSION, isFinal ? 1 : 0, now),
    db.prepare(
      `INSERT INTO ranking_entries (snapshot_id, player_id, rank, points, mwp_pct, opp_pct, detail)
       SELECT ?, json_extract(value, '$.p'), json_extract(value, '$.r'), json_extract(value, '$.pt'), json_extract(value, '$.m'), json_extract(value, '$.o'), json_extract(value, '$.d')
       FROM json_each(?)`,
    ).bind(id, rows),
  ];
}

export function registerRounds(r: Router) {
  // ---- 下書き一括登録・修正 ----
  r.on('PUT', '/api/v1/admin/events/:eventId/rounds/:roundNo/draft', async (ctx) => {
    const actor = await adminActor(ctx);
    const { env, params } = ctx;
    const db = env.DB;
    const n = roundNo(ctx);
    const ev = await requireEventRow(db, params.eventId);
    if (ev.state === 'finished') throw conflict('event_finished', '終了した大会です');
    const body = await readJson(ctx.request);
    const sourceRevision = int(body.sourceRevision, 'sourceRevision', { min: 1, max: 1e9 });
    const seed = body.seed === undefined || body.seed === null ? null : int(body.seed, 'seed', { min: 0, max: 4294967295 });
    if (!Array.isArray(body.pairs) || body.pairs.length > 64) throw badRequest('invalid_input', 'pairs が不正です');
    const pairs: DraftPair[] = body.pairs.map((p: any) => ({
      table: int(p?.table, '卓番号', { min: 1, max: 64 }),
      a: str(p?.a, '選手A', { max: 64 }),
      b: str(p?.b, '選手B', { max: 64 }),
    }));
    const bye = body.bye ? str(body.bye, '不戦勝', { max: 64 }) : null;
    const rematchApproved = body.rematchApproved === true;

    if (sourceRevision !== ev.revision) throw conflict('stale_revision', '計算元のデータが更新されています。再取得して再計算してください。', { revision: ev.revision });
    const prev = n > 1 ? await getRound(db, ev.id, n - 1) : null;
    if (n > 1 && prev?.state !== 'closed') throw conflict('previous_round_open', `第${n - 1}回戦が締切済みではありません`);
    const existing = await getRound(db, ev.id, n);
    if (existing && existing.state !== 'draft') throw conflict('round_already_published', `第${n}回戦は公開済みです`);
    const expectedVersion = int(body.expectedVersion ?? 0, '下書き版', { min: 0, max: 1e9 });
    const expectedId = body.expectedDraftId ?? null;
    if ((existing?.version ?? 0) !== expectedVersion || (existing?.id ?? null) !== expectedId) throw conflict('stale_draft', '下書きが更新されています。再取得してください');
    const rematches = await validateDraft(db, ev, n, pairs, bye);
    if (rematches > 0 && !rematchApproved) {
      throw conflict('rematch_requires_approval', `再戦が${rematches}組含まれます。運営の承認が必要です。`, { rematches });
    }

    const roundId = randomId();
    const now = nowIso();
    const matchRows = pairs.map((p) => ({ id: randomId(), table: p.table, a: p.a, b: p.b }));
    if (bye) matchRows.push({ id: randomId(), table: null as any, a: bye, b: null as any });
    const seats = matchRows.flatMap((m) => (m.b ? [{ m: m.id, p: m.a, s: 'A' }, { m: m.id, p: m.b, s: 'B' }] : [{ m: m.id, p: m.a, s: 'A' }]));
    const version = (existing?.version ?? 0) + 1;
    const draftSub = `SELECT id FROM rounds WHERE event_id = ? AND number = ? AND state = 'draft'`;

    await guardedBatch(db, [
      guard(db,
        `(SELECT revision FROM events WHERE id = ?) = ? AND (SELECT state FROM events WHERE id = ?) <> 'finished'
         AND NOT EXISTS (SELECT 1 FROM rounds WHERE event_id = ? AND number = ? AND state <> 'draft')
         AND (? = 1 OR EXISTS (SELECT 1 FROM rounds WHERE event_id = ? AND number = ? AND state = 'closed'))
         AND COALESCE((SELECT version FROM rounds WHERE event_id = ? AND number = ?), 0) = ?
         AND COALESCE((SELECT id FROM rounds WHERE event_id = ? AND number = ?), '') = ?`,
        ev.id, sourceRevision, ev.id, ev.id, n, n, ev.id, n - 1, ev.id, n, expectedVersion, ev.id, n, expectedId ?? ''),
    ], [
      db.prepare(`DELETE FROM match_seats WHERE round_id IN (${draftSub})`).bind(ev.id, n),
      db.prepare(`DELETE FROM matches WHERE round_id IN (${draftSub})`).bind(ev.id, n),
      db.prepare(`DELETE FROM rounds WHERE event_id = ? AND number = ? AND state = 'draft'`).bind(ev.id, n),
      db.prepare(
        `INSERT INTO rounds (id, event_id, number, state, seed, source_revision, version, rematch_approved, rematch_count, created_at)
         VALUES (?, ?, ?, 'draft', ?, ?, ?, ?, ?, ?)`,
      ).bind(roundId, ev.id, n, seed, sourceRevision, version, rematchApproved ? 1 : 0, rematches, now),
      db.prepare(
        `INSERT INTO matches (id, event_id, round_id, round_number, table_number, player_a, player_b, state, version, updated_at)
         SELECT json_extract(value, '$.id'), ?, ?, ?, json_extract(value, '$.table'), json_extract(value, '$.a'), json_extract(value, '$.b'), 'unreported', 1, ?
         FROM json_each(?)`,
      ).bind(ev.id, roundId, n, now, JSON.stringify(matchRows)),
      db.prepare(
        `INSERT INTO match_seats (match_id, round_id, player_id, seat)
         SELECT json_extract(value, '$.m'), ?, json_extract(value, '$.p'), json_extract(value, '$.s') FROM json_each(?)`,
      ).bind(roundId, JSON.stringify(seats)),
      audit(db, ev.id, actor, 'round.draft', `round:${n}`, null, { version, seed, pairs: pairs.length, bye, rematches, rematchApproved }),
    ]);
    return json({ roundId, number: n, version, sourceRevision, rematches });
  });

  r.on('DELETE', '/api/v1/admin/events/:eventId/rounds/:roundNo/draft', async (ctx) => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB;
    const n = roundNo(ctx);
    const ev = await requireEventRow(db, ctx.params.eventId);
    const draftSub = `SELECT id FROM rounds WHERE event_id = ? AND number = ? AND state = 'draft'`;
    const body = await readJson(ctx.request);
    const expectedVersion = int(body.expectedVersion, '下書き版', { min: 1, max: 1e9 });
    const expectedId = str(body.expectedDraftId, '下書きID', { max: 64 });
    await guardedBatch(db, [guard(db, `(SELECT version FROM rounds WHERE id = ? AND event_id = ? AND number = ? AND state = 'draft') = ? AND (SELECT state FROM events WHERE id = ?) <> 'finished'`, expectedId, ev.id, n, expectedVersion, ev.id)], [
      db.prepare(`DELETE FROM match_seats WHERE round_id IN (${draftSub})`).bind(ev.id, n),
      db.prepare(`DELETE FROM matches WHERE round_id IN (${draftSub})`).bind(ev.id, n),
      db.prepare(`DELETE FROM rounds WHERE event_id = ? AND number = ? AND state = 'draft'`).bind(ev.id, n),
      audit(db, ev.id, actor, 'round.draft_delete', `round:${n}`, null, null),
    ]);
    return json({ ok: true });
  });

  // ---- 公開（回戦・不戦勝結果・大会状態を一括で切替） ----
  r.on('POST', '/api/v1/admin/events/:eventId/rounds/:roundNo/publish', async (ctx) => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB;
    const n = roundNo(ctx);
    const ev = await requireEventRow(db, ctx.params.eventId);
    const body = await readJson(ctx.request);
    const draftVersion = int(body.draftVersion, 'draftVersion', { min: 1, max: 1e9 });
    const key = idempotencyKey(body.idempotencyKey);
    return json(await withIdempotency(db, `publish:${ev.id}`, key, async (store) => {
      const round = await getRound(db, ev.id, n);
      if (!round) throw notFound(`第${n}回戦の下書きがありません`);
      if (round.state !== 'draft') throw conflict('round_already_published', `第${n}回戦は公開済みです`, { state: round.state });
      if (round.version !== draftVersion) throw conflict('stale_draft', '下書きが別の端末で更新されています。再取得してください。');
      if (round.source_revision !== ev.revision) {
        throw conflict('stale_revision', '下書き作成後に結果・参加者等が更新されました。組み合わせを再生成してください。', { revision: ev.revision });
      }
      if (round.rematch_count > 0 && !round.rematch_approved) throw conflict('rematch_requires_approval', '再戦の承認がありません');
      const assigned = await db.prepare('SELECT * FROM matches WHERE round_id = ?').bind(round.id).all<MatchRow>();
      await validateDraft(db, ev, n, assigned.results.filter(m => m.player_b).map(m => ({ table: m.table_number!, a: m.player_a, b: m.player_b! })), assigned.results.find(m => !m.player_b)?.player_a ?? null);
      const count = await db.prepare("SELECT COUNT(*) AS n FROM players WHERE event_id = ? AND status = 'active'").bind(ev.id).first<{n: number}>();
      // 第1回戦の公開時に固定する。公開取消後の再公開では、その時点の人数から決め直す。
      const locked = (n > 1 && ev.locked_rounds) || ev.planned_rounds || standardRounds(count!.n) || 0;
      const now = nowIso();
      const response = { ok: true, number: n, revision: ev.revision + 1 };
      await guardedBatch(db, [
        guard(db,
          `(SELECT state FROM rounds WHERE id = ?) = 'draft' AND (SELECT version FROM rounds WHERE id = ?) = ?
           AND (SELECT revision FROM events WHERE id = ?) = (SELECT source_revision FROM rounds WHERE id = ?)
           AND (SELECT state FROM events WHERE id = ?) <> 'finished'
           AND (? = 1 OR EXISTS (SELECT 1 FROM rounds WHERE event_id = ? AND number = ? AND state = 'closed'))`,
          round.id, round.id, draftVersion, ev.id, round.id, ev.id, n, ev.id, n - 1),
      ], [
        db.prepare(`UPDATE rounds SET state = 'published', published_at = ?, version = version + 1 WHERE id = ?`).bind(now, round.id),
        db.prepare(
          `INSERT INTO match_results (match_id, event_id, reason, outcome, score_a, score_b, forfeit, decided_by, decided_at)
           SELECT id, event_id, 'bye', 'A', ?, NULL, 1, 'system', ? FROM matches WHERE round_id = ? AND player_b IS NULL`,
        ).bind(BYE_POINTS, now, round.id),
        db.prepare(`UPDATE matches SET state = 'confirmed', version = version + 1, updated_at = ? WHERE round_id = ? AND player_b IS NULL`).bind(now, round.id),
        db.prepare(`UPDATE events SET current_round = ?, state = 'running', locked_rounds = ?, revision = revision + 1, updated_at = ? WHERE id = ?`).bind(n, locked, now, ev.id),
        audit(db, ev.id, actor, 'round.publish', `round:${n}`, null, { draftVersion }),
        ...store(response),
      ]);
      return response;
    }));
  });

  // ---- 公開取消（下書きへ戻す）：旧組み合わせへの報告を受け付けなくする ----
  r.on('POST', '/api/v1/admin/events/:eventId/rounds/:roundNo/unpublish', async (ctx) => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB;
    const n = roundNo(ctx);
    const ev = await requireEventRow(db, ctx.params.eventId);
    const body = await readJson(ctx.request);
    const reason = str(body.reason, '取消理由', { max: 500 });
    const round = await getRound(db, ev.id, n);
    if (!round || round.state !== 'published') throw conflict('round_not_published', `第${n}回戦は公開中ではありません`);
    const confirmed = await db.prepare(`SELECT COUNT(*) AS c FROM matches WHERE round_id = ? AND state <> 'unreported' AND player_b IS NOT NULL`).bind(round.id).first<{ c: number }>();
    if ((confirmed?.c ?? 0) > 0 && body.force !== true) {
      throw conflict('results_exist', `報告・確定済みの結果が${confirmed!.c}件あります。取消すと破棄されます。`, { affected: confirmed!.c });
    }
    const now = nowIso();
    const ms = `SELECT id FROM matches WHERE round_id = ?`;
    await guardedBatch(db, [
      guard(db, `(SELECT state FROM rounds WHERE id = ?) = 'published' AND (SELECT revision FROM events WHERE id = ?) = ?
                 AND NOT EXISTS (SELECT 1 FROM rounds WHERE event_id = ? AND number > ?)`, round.id, ev.id, ev.revision, ev.id, n),
    ], [
      db.prepare(`DELETE FROM result_reports WHERE match_id IN (${ms})`).bind(round.id),
      db.prepare(`DELETE FROM match_results WHERE match_id IN (${ms})`).bind(round.id),
      db.prepare(`UPDATE matches SET state = 'unreported', pending_report_id = NULL, version = version + 1, updated_at = ? WHERE round_id = ?`).bind(now, round.id),
      db.prepare(`UPDATE rounds SET state = 'draft', published_at = NULL, version = version + 1, source_revision = ? WHERE id = ?`).bind(ev.revision + 1, round.id),
      db.prepare(`UPDATE events SET current_round = ?, locked_rounds = ?, revision = revision + 1, updated_at = ? WHERE id = ?`).bind(n - 1, n === 1 ? 0 : ev.locked_rounds, now, ev.id),
      audit(db, ev.id, actor, 'round.unpublish', `round:${n}`, { affectedResults: confirmed?.c ?? 0 }, null, reason),
    ]);
    return json({ ok: true, revision: ev.revision + 1 });
  });

  // ---- 回戦締切（全結果確定を確認し、暫定順位を公開） ----
  r.on('POST', '/api/v1/admin/events/:eventId/rounds/:roundNo/close', async (ctx) => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB;
    const n = roundNo(ctx);
    const ev = await requireEventRow(db, ctx.params.eventId);
    const body = await readJson(ctx.request);
    const sourceRevision = int(body.sourceRevision, 'sourceRevision', { min: 1, max: 1e9 });
    const key = idempotencyKey(body.idempotencyKey);
    return json(await withIdempotency(db, `close:${ev.id}`, key, async (store) => {
      const round = await getRound(db, ev.id, n);
      if (!round || round.state !== 'published') throw conflict('round_not_published', `第${n}回戦は締切できる状態ではありません`, { state: round?.state ?? null });
      const open = await db.prepare(`SELECT COUNT(*) AS c FROM matches WHERE round_id = ? AND state <> 'confirmed'`).bind(round.id).first<{ c: number }>();
      if ((open?.c ?? 0) > 0) throw conflict('results_pending', `未確定の対戦が${open!.c}件あります`, { pending: open!.c });
      if (sourceRevision !== ev.revision) throw conflict('stale_revision', '集計後にデータが更新されました。再取得して再計算してください。', { revision: ev.revision });
      const entries = await validateRanking(db, ev, n, body.ranking?.entries);
      const response = { ok: true, number: n, revision: ev.revision + 1 };
      await guardedBatch(db, [
        guard(db, `(SELECT state FROM rounds WHERE id = ?) = 'published' AND (SELECT revision FROM events WHERE id = ?) = ?
                   AND NOT EXISTS (SELECT 1 FROM matches WHERE round_id = ? AND state <> 'confirmed')`, round.id, ev.id, sourceRevision, round.id),
      ], [
        db.prepare(`UPDATE rounds SET state = 'closed', closed_at = ?, version = version + 1 WHERE id = ?`).bind(nowIso(), round.id),
        bumpRevision(db, ev.id),
        ...rankingStatements(db, ev, n, sourceRevision, false, entries),
        audit(db, ev.id, actor, 'round.close', `round:${n}`, null, { sourceRevision }),
        ...store(response),
      ]);
      return response;
    }));
  });

  // ---- 運営による結果確定・代行・訂正 ----
  r.on('PUT', '/api/v1/admin/events/:eventId/matches/:matchId/result', async (ctx) => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB;
    const ev = await requireEventRow(db, ctx.params.eventId);
    if (ev.state === 'finished') throw conflict('event_finished', '最終順位確定済みの大会は訂正できません');
    const body = await readJson(ctx.request);
    const matchVersion = int(body.matchVersion, 'matchVersion', { min: 1, max: 1e9 });
    const note = optStr(body.note, '理由', { min: 0, max: 500 });
    const key = idempotencyKey(body.idempotencyKey);
    let input;
    try {
      input = validateResultInput({ reason: oneOf(body.reason, '終了理由', ['castle', 'resign', 'foul', 'forfeit', 'deckout', 'repetition', 'timeout']), outcome: oneOf(body.outcome, '勝敗', ['A', 'B', 'draw']) });
    } catch (e) {
      if (e instanceof RuleError) throw badRequest(e.code, e.message);
      throw e;
    }
    return json(await withIdempotency(db, `result:${ev.id}`, key, async (store) => {
      const m = await db.prepare('SELECT * FROM matches WHERE id = ? AND event_id = ?').bind(ctx.params.matchId, ev.id).first<MatchRow>();
      if (!m) throw notFound('対戦が見つかりません');
      if (!m.player_b) throw badRequest('bye_match', '奇数による不戦勝は変更できません');
      const round = await db.prepare('SELECT * FROM rounds WHERE id = ?').bind(m.round_id).first<RoundRow>();
      if (!round || round.state === 'draft') throw conflict('round_not_published', '公開前の対戦には結果を登録できません');
      if (m.version !== matchVersion) throw conflict('stale_match', '対戦が別の操作で更新されています。最新の状態を確認してください。', { version: m.version });
      const before = await db.prepare('SELECT * FROM match_results WHERE match_id = ?').bind(m.id).first<any>();
      if (before && !note) throw badRequest('reason_required', '確定済み結果の訂正には理由が必要です');
      // 後続回戦が公開済みなら影響確認を必須にする（既存の後続対戦は自動変更しない）
      const later = await db.prepare(`SELECT COUNT(*) AS c FROM rounds WHERE event_id = ? AND number > ? AND state <> 'draft'`).bind(ev.id, m.round_number).first<{ c: number }>();
      if ((later?.c ?? 0) > 0 && body.confirmImpact !== true) {
        throw conflict('impact_confirmation_required', '後続の回戦が公開済みです。訂正しても既存の組み合わせは変更されません。確認のうえ再実行してください。', { laterRounds: later!.c });
      }
      const now = nowIso();
      const response = { ok: true, matchId: m.id, version: m.version + 1, revision: ev.revision + 1, scoreA: input.scoreA, scoreB: input.scoreB };
      await guardedBatch(db, [
        guard(db, `(SELECT version FROM matches WHERE id = ?) = ? AND (SELECT state FROM events WHERE id = ?) <> 'finished'
                   AND (SELECT state FROM rounds WHERE id = ?) IN ('published', 'closed')`, m.id, matchVersion, ev.id, m.round_id),
      ], [
        db.prepare(
          `INSERT INTO match_results (match_id, event_id, reason, outcome, score_a, score_b, forfeit, decided_by, decided_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
           ON CONFLICT(match_id) DO UPDATE SET reason = excluded.reason, outcome = excluded.outcome, score_a = excluded.score_a,
             score_b = excluded.score_b, forfeit = excluded.forfeit, decided_by = excluded.decided_by, decided_at = excluded.decided_at,
             version = match_results.version + 1`,
        ).bind(m.id, ev.id, input.reason, input.outcome, input.scoreA, input.scoreB, input.forfeit ? 1 : 0, `admin:${actor.id}`, now),
        db.prepare(`UPDATE matches SET state = 'confirmed', pending_report_id = NULL, version = version + 1, updated_at = ? WHERE id = ?`).bind(now, m.id),
        bumpRevision(db, ev.id),
        // 訂正対象以降の公開済み順位は無効（再集計が必要）にする
        db.prepare(`UPDATE ranking_snapshots SET invalidated_at = ? WHERE event_id = ? AND round_number >= ? AND invalidated_at IS NULL`).bind(now, ev.id, m.round_number),
        audit(db, ev.id, actor, before ? 'result.correct' : 'result.decide', m.id,
          before ? { reason: before.reason, outcome: before.outcome, scoreA: before.score_a, scoreB: before.score_b, decidedBy: before.decided_by } : { state: m.state },
          { reason: input.reason, outcome: input.outcome, scoreA: input.scoreA, scoreB: input.scoreB }, note),
        ...store(response),
      ]);
      return response;
    }));
  });

  // ---- 暫定順位の再公開（締切後の結果訂正で無効になった順位を再集計して公開） ----
  r.on('POST', '/api/v1/admin/events/:eventId/rankings', async (ctx) => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB;
    const ev = await requireEventRow(db, ctx.params.eventId);
    if (ev.state === 'finished') throw conflict('event_finished', '最終順位は確定済みです');
    const body = await readJson(ctx.request);
    const sourceRevision = int(body.sourceRevision, 'sourceRevision', { min: 1, max: 1e9 });
    if (sourceRevision !== ev.revision) throw conflict('stale_revision', '集計後にデータが更新されました。再取得して再計算してください。', { revision: ev.revision });
    const last = await db.prepare(`SELECT MAX(number) AS n FROM rounds WHERE event_id = ? AND state = 'closed'`).bind(ev.id).first<{ n: number | null }>();
    const n = last?.n ?? 0;
    if (n < 1) throw conflict('no_closed_round', '締切済みの回戦がありません');
    const entries = await validateRanking(db, ev, n, body.ranking?.entries);
    await guardedBatch(db, [guard(db, `(SELECT revision FROM events WHERE id = ?) = ?`, ev.id, sourceRevision)], [
      ...rankingStatements(db, ev, n, sourceRevision, false, entries),
      bumpRevision(db, ev.id),
      audit(db, ev.id, actor, 'ranking.republish', `round:${n}`, null, { sourceRevision }),
    ]);
    return json({ ok: true, roundNumber: n });
  });

  // ---- 最終順位・裁定確定 ----
  r.on('POST', '/api/v1/admin/events/:eventId/finish', async (ctx) => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB;
    const ev = await requireEventRow(db, ctx.params.eventId);
    const body = await readJson(ctx.request);
    const sourceRevision = int(body.sourceRevision, 'sourceRevision', { min: 1, max: 1e9 });
    const key = idempotencyKey(body.idempotencyKey);
    return json(await withIdempotency(db, `finish:${ev.id}`, key, async (store) => {
      if (ev.state === 'finished') throw conflict('event_finished', '最終順位は確定済みです');
      const count = await db.prepare('SELECT COUNT(*) AS n FROM players WHERE event_id = ?').bind(ev.id).first<{n: number}>();
      if (!count?.n) throw conflict('no_players', '参加者がいません');
      const open = await db.prepare(`SELECT COUNT(*) AS c FROM rounds WHERE event_id = ? AND state = 'published'`).bind(ev.id).first<{ c: number }>();
      if ((open?.c ?? 0) > 0) throw conflict('round_open', '締切されていない回戦があります');
      if (sourceRevision !== ev.revision) throw conflict('stale_revision', '集計後にデータが更新されました。再取得して再計算してください。', { revision: ev.revision });
      const closedRounds = await db.prepare(`SELECT COUNT(*) AS c FROM rounds WHERE event_id = ? AND state = 'closed'`).bind(ev.id).first<{ c: number }>();
      const done = closedRounds?.c ?? 0;
      const planned = ev.planned_rounds || ev.locked_rounds;
      if (done < planned && body.force !== true) {
        throw conflict('rounds_remaining', `予定回戦数（${planned}）に達していません（実施 ${done}）。`, { done });
      }
      const entries = await validateRanking(db, ev, Math.max(done, 0), body.ranking?.entries);
      if (entries.some((e) => e.needsDecision) && body.force !== true) {
        throw conflict('decision_required', '必要順位内に未決着の同率があります。ダイス結果を記録してください。');
      }
      const decisions = Array.isArray(body.decisions) ? body.decisions : [];
      if (decisions.length > 64) throw badRequest('invalid_input', '裁定記録が多すぎます');
      const decisionRows = decisions.map((d: any) => {
        if (!Array.isArray(d?.playerIds) || !Array.isArray(d?.order) || d.playerIds.length < 2 || d.playerIds.length > 64) throw badRequest('invalid_input', '裁定記録の形式が不正です');
        return {
          id: randomId(),
          ids: JSON.stringify(d.playerIds.map(String)),
          order: JSON.stringify(d.order.map(String)),
          rolls: d.rolls === undefined || d.rolls === null ? null : JSON.stringify(d.rolls).slice(0, 4000),
          reason: str(d.reason ?? 'ダイスによる決着', '裁定理由', { max: 500 }),
        };
      });
      const now = nowIso();
      const response = { ok: true, revision: ev.revision + 1 };
      const draftSub = `SELECT id FROM rounds WHERE event_id = ? AND state = 'draft'`;
      await guardedBatch(db, [
        guard(db, `(SELECT revision FROM events WHERE id = ?) = ? AND (SELECT state FROM events WHERE id = ?) <> 'finished'
                   AND NOT EXISTS (SELECT 1 FROM rounds WHERE event_id = ? AND state = 'published')`, ev.id, sourceRevision, ev.id, ev.id),
      ], [
        db.prepare(`DELETE FROM match_seats WHERE round_id IN (${draftSub})`).bind(ev.id),
        db.prepare(`DELETE FROM matches WHERE round_id IN (${draftSub})`).bind(ev.id),
        db.prepare(`DELETE FROM rounds WHERE event_id = ? AND state = 'draft'`).bind(ev.id),
        db.prepare('UPDATE ranking_decisions SET voided_at = ? WHERE event_id = ? AND voided_at IS NULL').bind(now, ev.id),
        db.prepare(
          `INSERT INTO ranking_decisions (id, event_id, player_ids, final_order, rolls, reason, decided_by, created_at)
           SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.ids'), json_extract(value, '$.order'), json_extract(value, '$.rolls'), json_extract(value, '$.reason'), ?, ?
           FROM json_each(?)`,
        ).bind(ev.id, `admin:${actor.id}`, now, JSON.stringify(decisionRows)),
        ...rankingStatements(db, ev, done, sourceRevision, true, entries),
        db.prepare(`UPDATE events SET state = 'finished', finished_at = ?, revision = revision + 1, updated_at = ? WHERE id = ?`).bind(now, now, ev.id),
        audit(db, ev.id, actor, 'event.finish', ev.id, null, { rounds: done, decisions: decisionRows.length, forced: body.force === true }),
        ...store(response),
      ]);
      return response;
    }));
  });
}
