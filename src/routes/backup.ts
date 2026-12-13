// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// バックアップ（JSON出力）と検証付き復元。認証秘密（参加コード・セッション・管理者）は含めない。
import { RULE_VERSION, SCHEMA_VERSION, standardRounds } from '../../public/shared/rules.js';
import { requireSecret } from '../lib/auth';
import { newParticipantCode, randomId } from '../lib/crypto';
import { audit, guard, guardedBatch, nowIso } from '../lib/db';
import { badRequest, conflict, json, notFound, readJson, str } from '../lib/http';
import { Router } from '../router';
import { adminActor, codeHash } from './admin';
import { APP_VERSION } from './common';

const FORMAT = 'tcg-tournament-backup';

// テーブルごとの列（復元時の INSERT 列。固定リストのみ使用し、入力から列名を作らない）
const TABLES = {
  players: ['id', 'event_id', 'number', 'name', 'status', 'status_changed_at', 'status_round', 'created_at', 'competitor_id'],
  event_timers: ['event_id', 'version', 'duration_seconds', 'extension_seconds', 'elapsed_ms', 'started_at', 'updated_at'],
  event_registrations: ['event_id', 'is_open', 'version'],
  applications: ['id', 'event_id', 'name', 'state', 'player_id', 'created_at', 'decided_at', 'decided_by', 'note'],
  rounds: ['id', 'event_id', 'number', 'state', 'seed', 'source_revision', 'version', 'rematch_approved', 'rematch_count', 'created_at', 'published_at', 'closed_at'],
  matches: ['id', 'event_id', 'round_id', 'round_number', 'table_number', 'player_a', 'player_b', 'state', 'pending_report_id', 'version', 'updated_at'],
  match_seats: ['match_id', 'round_id', 'player_id', 'seat'],
  result_reports: ['id', 'event_id', 'match_id', 'reporter_player_id', 'kind', 'reason', 'outcome', 'target_report_id', 'match_version', 'created_at'],
  match_results: ['match_id', 'event_id', 'reason', 'outcome', 'score_a', 'score_b', 'forfeit', 'decided_by', 'decided_at', 'version'],
  penalties: ['id', 'event_id', 'player_id', 'round_number', 'type', 'reason', 'judge', 'created_at', 'voided_at', 'void_reason'],
  ranking_decisions: ['id', 'event_id', 'player_ids', 'final_order', 'rolls', 'reason', 'decided_by', 'created_at', 'voided_at'],
  ranking_snapshots: ['id', 'event_id', 'round_number', 'source_revision', 'rule_version', 'is_final', 'published_at', 'invalidated_at'],
  ranking_entries: ['snapshot_id', 'player_id', 'rank', 'points', 'mwp_pct', 'opp_pct', 'detail'],
  audit_logs: ['event_id', 'actor_kind', 'actor_id', 'action', 'target', 'before_json', 'after_json', 'reason', 'created_at'],
} as const;
type TableName = keyof typeof TABLES;

// 参照列（ID を付け替える列）
const ID_COLUMNS: Record<TableName, string[]> = {
  players: ['id'],
  event_timers: [],
  event_registrations: [],
  applications: ['id', 'player_id'],
  rounds: ['id'],
  matches: ['id', 'round_id', 'player_a', 'player_b', 'pending_report_id'],
  match_seats: ['match_id', 'round_id', 'player_id'],
  result_reports: ['id', 'match_id', 'reporter_player_id', 'target_report_id'],
  match_results: ['match_id'],
  penalties: ['id', 'player_id'],
  ranking_decisions: ['id'],
  ranking_snapshots: ['id'],
  ranking_entries: ['snapshot_id', 'player_id'],
  audit_logs: [],
};

const EVENT_COLUMNS = ['name', 'rule_version', 'planned_rounds', 'current_round', 'table_count', 'tiebreak_top', 'state', 'revision', 'created_at', 'updated_at', 'finished_at', 'locked_rounds'];

/** 固定回戦数。値のない旧形式では、マイグレーション0002と同じく第1回戦の割当人数から求める。 */
function lockedRounds(ev: any, matches: any[]): number {
  if (!(ev.current_round > 0)) return 0;
  const seats = matches.filter((m) => m?.round_number === 1).reduce((sum, m) => sum + (m.player_b ? 2 : 1), 0);
  return ev.locked_rounds || ev.planned_rounds || standardRounds(seats) || 0;
}

export function registerBackup(r: Router) {
  r.on('GET', '/api/v1/admin/events/:eventId/export', async (ctx) => {
    await adminActor(ctx);
    const db = ctx.env.DB;
    const id = ctx.params.eventId;

    const names = Object.keys(TABLES) as TableName[];
    const sql: Record<TableName, string> = {
      players: 'SELECT * FROM players WHERE event_id = ? ORDER BY number',
      event_timers: 'SELECT * FROM event_timers WHERE event_id = ?',
      event_registrations: 'SELECT * FROM event_registrations WHERE event_id = ?',
      applications: 'SELECT * FROM applications WHERE event_id = ? ORDER BY created_at',
      rounds: 'SELECT * FROM rounds WHERE event_id = ? ORDER BY number',
      matches: 'SELECT * FROM matches WHERE event_id = ? ORDER BY round_number, table_number',
      match_seats: 'SELECT s.* FROM match_seats s JOIN matches m ON m.id = s.match_id WHERE m.event_id = ?',
      result_reports: 'SELECT * FROM result_reports WHERE event_id = ? ORDER BY created_at',
      match_results: 'SELECT * FROM match_results WHERE event_id = ?',
      penalties: 'SELECT * FROM penalties WHERE event_id = ? ORDER BY created_at',
      ranking_decisions: 'SELECT * FROM ranking_decisions WHERE event_id = ? ORDER BY created_at',
      ranking_snapshots: 'SELECT * FROM ranking_snapshots WHERE event_id = ? ORDER BY published_at',
      ranking_entries: 'SELECT e.* FROM ranking_entries e JOIN ranking_snapshots s ON s.id = e.snapshot_id WHERE s.event_id = ?',
      audit_logs: 'SELECT * FROM audit_logs WHERE event_id = ? ORDER BY id',
    };
    const [evResult, rosterResult, ...results] = await db.batch([
      db.prepare('SELECT * FROM events WHERE id = ?').bind(id),
      db.prepare('SELECT * FROM competitors WHERE id IN (SELECT competitor_id FROM players WHERE event_id = ?)').bind(id),
      ...names.map((n) => db.prepare(sql[n]).bind(id)),
    ]);
    const event = evResult.results[0];
    if (!event) throw notFound('大会が見つかりません');
    const tables: Record<string, unknown[]> = {};
    names.forEach((n, i) => {
      tables[n] = (results[i].results as any[]).map((row) => Object.fromEntries(TABLES[n].map((c) => [c, row[c] ?? null])));
    });
    // 復元時は停止した状態から再開する。
    const exportedAt = nowIso();
    tables.event_timers = (tables.event_timers as any[]).map(t => ({ ...t, elapsed_ms: t.elapsed_ms + (t.started_at ? Math.max(0, Date.parse(exportedAt) - Date.parse(t.started_at)) : 0), started_at: null }));
    const body = {
      format: FORMAT,
      schemaVersion: SCHEMA_VERSION,
      ruleVersion: RULE_VERSION,
      appVersion: APP_VERSION,
      exportedAt,
      competitors: rosterResult.results,
      eventId: id,
      event,
      tables,
    };
    const filename = `tcg-backup-${id.slice(0, 8)}-${nowIso().slice(0, 19).replace(/[:T]/g, '')}.json`;
    return json(body, 200, { 'Content-Disposition': `attachment; filename="${filename}"` });
  });

  // 復元は常に新しい大会IDで作成し、既存大会を上書きしない。参加コードは全員分を再発行する。
  r.on('POST', '/api/v1/admin/events/import', async (ctx) => {
    const actor = await adminActor(ctx);
    const db = ctx.env.DB;
    const secret = requireSecret(ctx.env);
    const body = await readJson(ctx.request, 8 * 1024 * 1024);
    if (body.confirm !== true) throw badRequest('confirm_required', '復元には明示的な確認（confirm: true）が必要です');
    const b = body.backup;
    if (!b || b.format !== FORMAT) throw badRequest('invalid_backup', 'バックアップ形式が不正です');
    if (b.ruleVersion !== RULE_VERSION) throw badRequest('unsupported_rules', '未対応のルール版です');
    if (![1, 2, SCHEMA_VERSION].includes(b.schemaVersion)) throw badRequest('unsupported_schema', `未対応のスキーマ版です（${b.schemaVersion}）`);
    if (!b.event || typeof b.event !== 'object' || !b.tables || typeof b.tables !== 'object') throw badRequest('invalid_backup', 'バックアップの内容が不足しています');
    if (b.schemaVersion === 1 && !b.tables.event_timers) b.tables.event_timers = [];
    if (b.schemaVersion < 3) { b.tables.applications ??= []; b.tables.event_registrations ??= []; }
    for (const n of Object.keys(TABLES)) {
      if (!Array.isArray(b.tables[n])) throw badRequest('invalid_backup', `${n} がありません`);
      if (b.tables[n].length > 20000) throw badRequest('invalid_backup', `${n} の件数が多すぎます`);
    }
    if (b.tables.players.length > 64) throw badRequest('invalid_backup', '参加者が上限を超えています');

    const newEventId = randomId();
    const map = new Map<string, string>();
    const remap = (v: unknown) => {
      if (v === null || v === undefined) return null;
      const s = String(v);
      if (!map.has(s)) map.set(s, randomId());
      return map.get(s)!;
    };
    const stmts: D1PreparedStatement[] = [];
    if (!Array.isArray(b.competitors ?? []) || (b.competitors?.length ?? 0) > 64) throw badRequest('invalid_backup', '選手名簿が不正です');
    for (const competitor of b.competitors ?? []) {
      const cid = str(competitor.id, '選手ID', { max: 64 });
      const cname = str(competitor.name, '選手名', { max: 50 });
      stmts.push(db.prepare('INSERT INTO competitors(id, name, created_at) VALUES (?, ?, ?) ON CONFLICT(id) DO NOTHING').bind(cid, cname, nowIso()));
    }
    const ev = b.event;
    const evState = ['preparing', 'running', 'finished'].includes(ev.state) ? ev.state : 'preparing';
    stmts.push(db.prepare(
      `INSERT INTO events (id, ${EVENT_COLUMNS.join(', ')}) VALUES (?, ${EVENT_COLUMNS.map(() => '?').join(', ')})`,
    ).bind(newEventId, ...EVENT_COLUMNS.map((c) => (c === 'state' ? evState : c === 'locked_rounds' ? lockedRounds(ev, b.tables.matches) : ev[c] ?? null))));

    const order: TableName[] = ['players', 'event_timers', 'event_registrations', 'applications', 'rounds', 'matches', 'match_seats', 'result_reports', 'match_results', 'penalties', 'ranking_decisions', 'ranking_snapshots', 'ranking_entries', 'audit_logs'];
    for (const n of order) {
      const cols = TABLES[n] as readonly string[];
      const rows = (b.tables[n] as any[]).map((row) => {
        const out: Record<string, unknown> = {};
        for (const c of cols) {
          let v = row?.[c] ?? null;
          if (c === 'event_id') v = newEventId;
          else if (n === 'event_timers' && c === 'started_at') v = null;
          else if (n === 'event_registrations' && c === 'is_open') v = 0;
          else if (ID_COLUMNS[n].includes(c)) v = remap(v);
          else if (n === 'ranking_decisions' && (c === 'player_ids' || c === 'final_order')) {
            const arr = JSON.parse(String(v ?? '[]'));
            v = JSON.stringify(Array.isArray(arr) ? arr.map(remap) : []);
          }
          if (n === 'ranking_decisions' && c === 'rolls' && v) {
            const rolls = JSON.parse(String(v));
            if (!Array.isArray(rolls)) throw badRequest('invalid_backup', 'ダイス記録が不正です');
            v = JSON.stringify(rolls.map(level => Array.isArray(level) ? level : Object.fromEntries(Object.entries(level ?? {}).map(([pid, value]) => [remap(pid), value]))));
          }
          out[c] = v;
        }
        return out;
      });
      if (!rows.length) continue;
      stmts.push(db.prepare(
        `INSERT INTO ${n} (${cols.join(', ')}) SELECT ${cols.map((c) => `json_extract(value, '$.${c}')`).join(', ')} FROM json_each(?)`,
      ).bind(JSON.stringify(rows)));
    }

    // 参加コード再発行
    const codes: { id: string; number: number; name: string; code: string }[] = [];
    const creds: { id: string; p: string; h: string }[] = [];
    for (const p of b.tables.players as any[]) {
      const code = newParticipantCode();
      const pid = map.get(String(p.id))!;
      codes.push({ id: pid, number: p.number, name: p.name, code });
      creds.push({ id: randomId(), p: pid, h: await codeHash(secret, code) });
    }
    if (creds.length) {
      stmts.push(db.prepare(
        `INSERT INTO participant_credentials (id, event_id, player_id, code_hash, created_at)
         SELECT json_extract(value, '$.id'), ?, json_extract(value, '$.p'), json_extract(value, '$.h'), ? FROM json_each(?)`,
      ).bind(newEventId, nowIso(), JSON.stringify(creds)));
    }
    stmts.push(audit(db, newEventId, actor, 'event.import', newEventId, { sourceEventId: b.eventId ?? null, exportedAt: b.exportedAt ?? null }, { players: codes.length }));

    const guards: D1PreparedStatement[] = [];
    try {
      await guardedBatch(db, guards, stmts);
    } catch (e) {
      const msg = String(e);
      if (/guard_ok/.test(msg)) throw conflict('active_event_exists', '進行中または準備中の大会があるため、進行中の大会は復元できません。');
      if (/constraint/i.test(msg)) throw badRequest('invalid_backup', 'バックアップのデータが整合性検証に失敗しました（得点表・重複・参照の不整合）。');
      throw e;
    }
    return json({ eventId: newEventId, players: codes }, 201);
  });
}
