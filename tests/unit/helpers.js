// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// テスト用：大会データを組み立てる補助
import { computeScores } from '../../public/shared/rules.js';

export function mkPlayers(n) {
  return Array.from({ length: n }, (_, i) => ({ id: `p${i + 1}`, number: i + 1, name: `選手${i + 1}`, status: 'active' }));
}

let seq = 0;
export function mkMatch(roundNumber, a, b, reason, outcome, table = null) {
  if (b === null) {
    return { id: `m${++seq}`, roundNumber, table: null, a, b: null, state: 'confirmed', result: { reason: 'bye', outcome: 'A', scoreA: 10, scoreB: 0 } };
  }
  const s = computeScores(reason, outcome);
  return { id: `m${++seq}`, roundNumber, table, a, b, state: 'confirmed', result: { reason, outcome, ...s } };
}
