// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// D1 の共通処理：ガード付きバッチ、監査ログ、冪等性キー。
import { notFound } from './http';

export interface Env {
  DB: D1Database;
  ASSETS: Fetcher;
  APP_SECRET: string;
  ADMIN_SETUP_TOKEN?: string;
  PBKDF2_ITERATIONS?: string;
}

export const nowIso = () => new Date().toISOString();

/**
 * 条件が成立しなければバッチ全体を失敗させる文。
 * D1 の batch() はトランザクションとして実行され、いずれかの文が失敗すると全体がロールバックされる。
 * 条件付き UPDATE が 0 行でも失敗にならないため、後続の書込を止める目的でこの文をバッチ先頭に置く。
 */
export function guard(db: D1Database, condition: string, ...params: unknown[]): D1PreparedStatement {
  return db.prepare(`INSERT INTO _guard(ok) SELECT CASE WHEN (${condition}) THEN 1 ELSE 0 END`).bind(...params);
}

export function guardCleanup(db: D1Database): D1PreparedStatement {
  return db.prepare('DELETE FROM _guard');
}

/** ガード → 本体 → 後片付け、の順でバッチを実行する。 */
export async function guardedBatch(db: D1Database, guards: D1PreparedStatement[], body: D1PreparedStatement[]) {
  return db.batch([...guards, ...body, guardCleanup(db)]);
}

export function bumpRevision(db: D1Database, eventId: string): D1PreparedStatement {
  return db.prepare('UPDATE events SET revision = revision + 1, updated_at = ? WHERE id = ?').bind(nowIso(), eventId);
}

export interface Actor {
  kind: 'admin' | 'player' | 'system';
  id: string | null;
}

export function audit(
  db: D1Database,
  eventId: string | null,
  actor: Actor,
  action: string,
  target: string | null,
  before: unknown,
  after: unknown,
  reason: string | null = null,
): D1PreparedStatement {
  return db
    .prepare(
      'INSERT INTO audit_logs (event_id, actor_kind, actor_id, action, target, before_json, after_json, reason, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
    )
    .bind(
      eventId,
      actor.kind,
      actor.id,
      action,
      target,
      before === undefined || before === null ? null : JSON.stringify(before),
      after === undefined || after === null ? null : JSON.stringify(after),
      reason,
      nowIso(),
    );
}

// ---- 冪等性キー ----
export async function findIdempotent(db: D1Database, scope: string, key: string | null): Promise<unknown | null> {
  if (!key) return null;
  const row = await db.prepare('SELECT response FROM idempotency_keys WHERE scope = ? AND key = ?').bind(scope, key).first<{ response: string }>();
  return row ? JSON.parse(row.response) : null;
}

export function storeIdempotent(db: D1Database, scope: string, key: string, response: unknown): D1PreparedStatement {
  return db
    .prepare('INSERT INTO idempotency_keys (scope, key, response, created_at) VALUES (?, ?, ?, ?)')
    .bind(scope, key, JSON.stringify(response), nowIso());
}

/**
 * 冪等性キー付きで処理を実行する。同じキーの再送には保存済み応答を返す。
 * 本体のバッチに storeIdempotent を含めることで、処理と記録を同一トランザクションにする。
 */
export async function withIdempotency<T>(
  db: D1Database,
  scope: string,
  key: string | null,
  run: (extra: (response: T) => D1PreparedStatement[]) => Promise<T>,
): Promise<T> {
  const prev = await findIdempotent(db, scope, key);
  if (prev) return prev as T;
  try {
    return await run((response) => (key ? [storeIdempotent(db, scope, key, response)] : []));
  } catch (e) {
    // 同時に同じキーが処理された場合は、先に保存された応答を返す
    if (key && e instanceof Error && /UNIQUE constraint failed: idempotency_keys/.test(e.message)) {
      const again = await findIdempotent(db, scope, key);
      if (again) return again as T;
    }
    throw e;
  }
}

export async function requireEventRow(db: D1Database, eventId: string) {
  const ev = await db.prepare('SELECT * FROM events WHERE id = ?').bind(eventId).first<EventRow>();
  if (!ev) throw notFound('大会が見つかりません');
  return ev;
}

export interface EventRow {
  id: string;
  name: string;
  rule_version: string;
  planned_rounds: number;
  locked_rounds: number;
  current_round: number;
  table_count: number;
  tiebreak_top: number;
  state: 'preparing' | 'running' | 'finished';
  revision: number;
  created_at: string;
  updated_at: string;
  finished_at: string | null;
}

export interface RoundRow {
  id: string;
  event_id: string;
  number: number;
  state: 'draft' | 'published' | 'closed';
  seed: number | null;
  source_revision: number;
  version: number;
  rematch_approved: number;
  rematch_count: number;
  created_at: string;
  published_at: string | null;
  closed_at: string | null;
}

export interface MatchRow {
  id: string;
  event_id: string;
  round_id: string;
  round_number: number;
  table_number: number | null;
  player_a: string;
  player_b: string | null;
  state: 'unreported' | 'pending' | 'disputed' | 'confirmed';
  pending_report_id: string | null;
  version: number;
  updated_at: string;
}
