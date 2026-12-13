// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 大会エンジン用の配列API。最大重みマッチング本体はBSD-3-ClauseのNetworkX移植。
import { maximumWeightMatching } from '../../vendor/networkx-matching.js';

/**
 * @param {Array<[number, number, number]>} edges [i, j, weight]（i != j、頂点は非負整数）
 * @param {boolean} maxcardinality trueなら最大基数を優先し、その中で重みを最大化
 * @returns {number[]} mate[v] = 相手頂点（なしは -1）
 * 整数重みを推奨。非整数の重みは浮動小数点の丸めの影響を受ける。
 */
export function maxWeightMatching(edges, maxcardinality = false) {
  for (const [i, j, weight] of edges) {
    if (i === j) throw new Error('self loop');
    if (!Number.isSafeInteger(i) || i < 0 || !Number.isSafeInteger(j) || j < 0 || !Number.isFinite(weight)) throw new Error('invalid matching edge');
  }
  return maximumWeightMatching(edges, maxcardinality);
}
