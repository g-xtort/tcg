// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 公式大会運営ルール（ver2.50 / 2025-09-11）に基づく得点表・回戦数。
// ブラウザ（管理者・参加者画面）とWorkers（1試合分の検証）の双方から読み込む純粋モジュール。

export const RULE_VERSION = 'moncolle-ver2.50-2025-09-11';
export const SCHEMA_VERSION = 3;
export const MAX_PLAYERS = 64;

/**
 * 終了理由。win: [勝者, 敗者]、draw: 引き分け時の双方得点（null は引き分け不可）。
 * playerReportable=false の理由は運営・審判の裁定が必須（参加者は申告できない）。
 * forfeit=true は不戦扱い（MWP・オポーネントの対象外）。
 */
export const REASONS = Object.freeze({
  castle:     { label: '本陣陥落',     win: [10, 1], draw: null, playerReportable: true,  forfeit: false },
  resign:     { label: '投了',         win: [10, 1], draw: null, playerReportable: true,  forfeit: false },
  foul:       { label: '反則',         win: [10, 0], draw: null, playerReportable: false, forfeit: false },
  forfeit:    { label: '不戦勝',       win: [10, 0], draw: null, playerReportable: false, forfeit: true  },
  deckout:    { label: '山札切れ判定', win: [7, 1],  draw: [4, 4], playerReportable: true, forfeit: false },
  repetition: { label: '千日手判定',   win: [7, 1],  draw: [4, 4], playerReportable: true, forfeit: false },
  timeout:    { label: '時間切れ判定', win: [6, 0],  draw: [3, 3], playerReportable: true, forfeit: false },
});

/** 奇数人数による不戦勝（実在しない相手）。対戦者は1名のみ、10点。 */
export const BYE_REASON = 'bye';
export const BYE_POINTS = 10;

export const OUTCOMES = Object.freeze({ A: 'A', B: 'B', DRAW: 'draw' });

export const PENALTY_TYPES = Object.freeze({
  caution:      { label: '注意',     severity: 1 },
  warning:      { label: '警告',     severity: 2 },
  disqualified: { label: '失格',     severity: 3 },
  expelled:     { label: '退場処分', severity: 4 },
});

export const PLAYER_STATUS = Object.freeze({
  active:       '参加中',
  withdrawn:    '棄権',
  disqualified: '失格',
  expelled:     '退場',
});

/** 結果申告の状態 */
export const MATCH_STATES = Object.freeze({
  unreported: '未報告',
  pending:    '相手確認待ち',
  disputed:   '不一致（運営確認待ち）',
  confirmed:  '確定',
});

export class RuleError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

/**
 * 終了理由と勝敗から両者の得点を算出する。両者の点数を独立入力させない（6.2）。
 * @param {string} reason REASONS のキー
 * @param {'A'|'B'|'draw'} outcome
 * @returns {{scoreA:number, scoreB:number}}
 */
export function computeScores(reason, outcome) {
  const def = REASONS[reason];
  if (!def) throw new RuleError('invalid_reason', `不明な終了理由: ${reason}`);
  if (outcome === OUTCOMES.DRAW) {
    if (!def.draw) throw new RuleError('draw_not_allowed', `${def.label}では引き分けにできません`);
    return { scoreA: def.draw[0], scoreB: def.draw[1] };
  }
  if (outcome === OUTCOMES.A) return { scoreA: def.win[0], scoreB: def.win[1] };
  if (outcome === OUTCOMES.B) return { scoreA: def.win[1], scoreB: def.win[0] };
  throw new RuleError('invalid_outcome', `不明な勝敗: ${outcome}`);
}

/** 申告・確定の入力値を検証し、得点を付けて返す。 */
export function validateResultInput({ reason, outcome }, { byPlayer = false } = {}) {
  const def = REASONS[reason];
  if (!def) throw new RuleError('invalid_reason', `不明な終了理由: ${reason}`);
  if (byPlayer && !def.playerReportable) {
    throw new RuleError('admin_only_reason', `${def.label}は運営・審判の裁定が必要です`);
  }
  const scores = computeScores(reason, outcome);
  return { reason, outcome, ...scores, forfeit: def.forfeit };
}

/** 参加人数に応じた標準回戦数（6.1）。0名は開始不可(null)、1名は0回戦（対戦なし優勝）。 */
export function standardRounds(n) {
  if (!Number.isInteger(n) || n < 0) return null;
  if (n === 0) return null;
  if (n === 1) return 0;
  if (n === 2) return 1; // アプリ提案値（公式表に未記載）
  if (n <= 4) return 2;
  if (n <= 8) return 3;
  if (n <= 16) return 4;
  if (n <= 32) return 5;
  if (n <= 64) return 6;
  return null; // 65名以上は初期版未対応
}

export function reasonLabel(reason) {
  if (reason === BYE_REASON) return '不戦勝（奇数）';
  return REASONS[reason]?.label ?? reason;
}

export function outcomeLabel(outcome, nameA = 'A', nameB = 'B') {
  if (outcome === OUTCOMES.DRAW) return '引き分け';
  if (outcome === OUTCOMES.A) return `${nameA} の勝ち`;
  if (outcome === OUTCOMES.B) return `${nameB} の勝ち`;
  return '';
}
