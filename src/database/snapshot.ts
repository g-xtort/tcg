// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 管理者の計算用に、大会データを一貫したスナップショットとして読み出す。
// 全ての SELECT を 1 回の batch()（= 1トランザクション）で実行し、別々の読取結果を混在させない。
import { EventRow, MatchRow, RoundRow } from '../lib/db';

export interface Snapshot {
  revision: number;
  event: ReturnType<typeof mapEvent>;
  players: any[];
  rounds: any[];
  matches: any[];
  penalties: any[];
  decisions: any[];
  rankings: any[];
  registration: { open: boolean; version: number };
  applications: any[];
  serverTime: string;
}

export function mapEvent(e: EventRow) {
  return {
    id: e.id,
    name: e.name,
    ruleVersion: e.rule_version,
    plannedRounds: e.planned_rounds,
    lockedRounds: e.locked_rounds,
    currentRound: e.current_round,
    tableCount: e.table_count,
    tiebreakTop: e.tiebreak_top,
    state: e.state,
    revision: e.revision,
    createdAt: e.created_at,
    updatedAt: e.updated_at,
    finishedAt: e.finished_at,
  };
}

export function mapRound(r: RoundRow) {
  return {
    id: r.id,
    number: r.number,
    state: r.state,
    seed: r.seed,
    sourceRevision: r.source_revision,
    version: r.version,
    rematchApproved: !!r.rematch_approved,
    rematchCount: r.rematch_count,
    createdAt: r.created_at,
    publishedAt: r.published_at,
    closedAt: r.closed_at,
  };
}

export function mapResult(r: any) {
  if (!r || r.reason === null || r.reason === undefined) return null;
  return {
    reason: r.reason,
    outcome: r.outcome,
    scoreA: r.score_a,
    scoreB: r.score_b,
    forfeit: !!r.forfeit,
    decidedBy: r.decided_by,
    decidedAt: r.decided_at,
    version: r.result_version ?? r.version,
  };
}

export async function loadSnapshot(db: D1Database, eventId: string, { includeDrafts = true } = {}): Promise<Snapshot | null> {
  const [ev, players, rounds, matches, reports, penalties, decisions, rankings, registration, applications] = await db.batch([
    db.prepare('SELECT * FROM events WHERE id = ?').bind(eventId),
    db.prepare(
      `SELECT p.*, EXISTS(SELECT 1 FROM participant_credentials c WHERE c.player_id = p.id AND c.revoked_at IS NULL) AS has_code
       FROM players p WHERE p.event_id = ? ORDER BY p.number`,
    ).bind(eventId),
    db.prepare('SELECT * FROM rounds WHERE event_id = ? ORDER BY number').bind(eventId),
    db.prepare(
      `SELECT m.*, r.reason, r.outcome, r.score_a, r.score_b, r.forfeit, r.decided_by, r.decided_at, r.version AS result_version
       FROM matches m LEFT JOIN match_results r ON r.match_id = m.id
       WHERE m.event_id = ? ORDER BY m.round_number, m.table_number IS NULL, m.table_number`,
    ).bind(eventId),
    db.prepare(
      `SELECT rr.* FROM result_reports rr JOIN matches m ON m.id = rr.match_id
       WHERE rr.event_id = ? AND m.state IN ('pending', 'disputed') ORDER BY rr.created_at`,
    ).bind(eventId),
    db.prepare('SELECT * FROM penalties WHERE event_id = ? ORDER BY created_at').bind(eventId),
    db.prepare('SELECT * FROM ranking_decisions WHERE event_id = ? AND voided_at IS NULL ORDER BY created_at').bind(eventId),
    db.prepare('SELECT * FROM ranking_snapshots WHERE event_id = ? ORDER BY published_at DESC LIMIT 20').bind(eventId),
    db.prepare('SELECT is_open, version FROM event_registrations WHERE event_id = ?').bind(eventId),
    db.prepare('SELECT id, name, state, player_id AS playerId, created_at AS createdAt, decided_at AS decidedAt, note FROM applications WHERE event_id = ? ORDER BY created_at, id').bind(eventId),
  ]);
  const e = (ev.results as EventRow[])[0];
  if (!e) return null;

  const reportsByMatch = new Map<string, any[]>();
  for (const r of reports.results as any[]) {
    const list = reportsByMatch.get(r.match_id) ?? [];
    list.push({
      id: r.id,
      reporter: r.reporter_player_id,
      kind: r.kind,
      reason: r.reason,
      outcome: r.outcome,
      targetReportId: r.target_report_id,
      matchVersion: r.match_version,
      createdAt: r.created_at,
    });
    reportsByMatch.set(r.match_id, list);
  }

  const roundRows = rounds.results as RoundRow[];
  const draftRoundIds = new Set(roundRows.filter((r) => r.state === 'draft').map((r) => r.id));
  const reg = registration.results[0] as { is_open: number; version: number } | undefined;

  return {
    revision: e.revision,
    registration: { open: !!reg?.is_open && e.state !== 'finished', version: reg?.version ?? 0 },
    applications: applications.results,
    event: mapEvent(e),
    players: (players.results as any[]).map((p) => ({
      id: p.id,
      number: p.number,
      name: p.name,
      competitorId: p.competitor_id,
      status: p.status,
      statusChangedAt: p.status_changed_at,
      statusRound: p.status_round,
      hasCode: !!p.has_code,
    })),
    rounds: roundRows.filter((r) => includeDrafts || r.state !== 'draft').map(mapRound),
    matches: (matches.results as any[])
      .filter((m: MatchRow) => includeDrafts || !draftRoundIds.has(m.round_id))
      .map((m) => ({
        id: m.id,
        roundId: m.round_id,
        roundNumber: m.round_number,
        table: m.table_number,
        a: m.player_a,
        b: m.player_b,
        state: m.state,
        version: m.version,
        pendingReportId: m.pending_report_id,
        updatedAt: m.updated_at,
        draft: draftRoundIds.has(m.round_id),
        result: mapResult(m),
        reports: reportsByMatch.get(m.id) ?? [],
      })),
    penalties: (penalties.results as any[]).map((p) => ({
      id: p.id,
      playerId: p.player_id,
      roundNumber: p.round_number,
      type: p.type,
      reason: p.reason,
      judge: p.judge,
      createdAt: p.created_at,
      voided: !!p.voided_at,
      voidedAt: p.voided_at,
      voidReason: p.void_reason,
    })),
    decisions: (decisions.results as any[]).map((d) => ({
      id: d.id,
      playerIds: JSON.parse(d.player_ids),
      order: JSON.parse(d.final_order),
      rolls: d.rolls ? JSON.parse(d.rolls) : null,
      reason: d.reason,
      decidedBy: d.decided_by,
      createdAt: d.created_at,
    })),
    rankings: (rankings.results as any[]).map((s) => ({
      id: s.id,
      roundNumber: s.round_number,
      sourceRevision: s.source_revision,
      isFinal: !!s.is_final,
      publishedAt: s.published_at,
      invalidatedAt: s.invalidated_at,
    })),
    serverTime: new Date().toISOString(),
  };
}
