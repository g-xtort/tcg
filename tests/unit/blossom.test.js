// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, it, expect } from 'vitest';
import { maxWeightMatching } from '../../public/admin/engine/blossom.js';
import { createRng, randomInt } from '../../public/admin/engine/rng.js';

// 全マッチングを列挙し、(基数, 重み) の辞書式最大を返す
function bruteForce(n, edges, maxcard) {
  const w = new Map();
  for (const [i, j, wt] of edges) w.set(i * 100 + j, wt), w.set(j * 100 + i, wt);
  let best = { card: -1, weight: -Infinity };
  const used = new Array(n).fill(false);
  function rec(v, card, weight) {
    while (v < n && used[v]) v++;
    if (v >= n) {
      const better = maxcard
        ? (card > best.card || (card === best.card && weight > best.weight))
        : weight > best.weight;
      if (better) best = { card, weight };
      return;
    }
    used[v] = true;
    rec(v + 1, card, weight); // v を未マッチのまま
    for (let u = v + 1; u < n; u++) {
      if (!used[u] && w.has(v * 100 + u)) {
        used[u] = true;
        rec(v + 1, card + 1, weight + w.get(v * 100 + u));
        used[u] = false;
      }
    }
    used[v] = false;
  }
  rec(0, 0, 0);
  return best;
}

function evaluate(mate, edges) {
  const w = new Map();
  for (const [i, j, wt] of edges) w.set(i * 100 + j, wt), w.set(j * 100 + i, wt);
  let weight = 0, card = 0;
  mate.forEach((m, v) => {
    if (m >= 0) {
      expect(mate[m]).toBe(v);
      if (v < m) { weight += w.get(v * 100 + m); card++; }
    }
  });
  return { card, weight };
}

describe('maxWeightMatching', () => {
  it('handles trivial cases', () => {
    expect(maxWeightMatching([])).toEqual([]);
    expect(maxWeightMatching([[0, 1, 1]])).toEqual([1, 0]);
    expect(maxWeightMatching([[1, 2, 10], [2, 3, 11]])).toEqual([-1, -1, 3, 2]);
    expect(maxWeightMatching([[1, 2, 10], [2, 3, 11], [3, 4, 10]], true)).toEqual([-1, 2, 1, 4, 3]);
  });

  it('handles known blossom cases (S-blossom, expand)', () => {
    expect(maxWeightMatching([[1, 2, 8], [1, 3, 9], [2, 3, 10], [3, 4, 7]])).toEqual([-1, 2, 1, 4, 3]);
    expect(maxWeightMatching([[1, 2, 8], [1, 3, 9], [2, 3, 10], [3, 4, 7], [1, 6, 5], [4, 5, 6]]))
      .toEqual([-1, 6, 3, 2, 5, 4, 1]);
    expect(maxWeightMatching([[1, 2, 23], [1, 5, 22], [1, 6, 15], [2, 3, 25], [3, 4, 22], [4, 5, 25], [4, 8, 14], [5, 7, 13]]))
      .toEqual([-1, 6, 3, 2, 8, 7, 1, 5, 4]);
    expect(maxWeightMatching([[1, 2, 45], [1, 5, 45], [2, 3, 50], [3, 4, 45], [4, 5, 50], [1, 6, 30], [3, 9, 35], [4, 8, 35], [5, 7, 26], [9, 10, 5]]))
      .toEqual([-1, 6, 3, 2, 8, 7, 1, 5, 4, 10, 9]);
    expect(maxWeightMatching([[1, 2, 45], [1, 7, 45], [2, 3, 50], [3, 4, 45], [4, 5, 95], [4, 6, 94], [5, 6, 94], [6, 7, 50], [1, 8, 30], [3, 11, 35], [5, 9, 36], [7, 10, 26], [11, 12, 5]]))
      .toEqual([-1, 8, 3, 2, 6, 9, 4, 10, 1, 5, 7, 12, 11]);
  });

  it('handles negative/zero/fractional weights, gaps, and input validation', () => {
    expect(maxWeightMatching([[0, 1, -1]])).toEqual([-1, -1]);
    expect(maxWeightMatching([[0, 1, -1]], true)).toEqual([1, 0]);
    expect(maxWeightMatching([[0, 1, 0]], true)).toEqual([1, 0]);
    expect(maxWeightMatching([[2, 4, 0.5], [4, 7, 0.75]])).toEqual([-1, -1, -1, -1, 7, -1, -1, 4]);
    for (const edges of [[[0, 0, 1]], [[-1, 2, 1]], [[0.5, 1, 1]], [[0, 1, Infinity]], [[0, 1, NaN]]]) {
      expect(() => maxWeightMatching(edges)).toThrow();
    }
  });

  for (const maxcard of [false, true]) {
    it(`matches brute force on random graphs (maxcardinality=${maxcard})`, () => {
      const rng = createRng(12345 + (maxcard ? 1 : 0));
      for (let trial = 0; trial < 600; trial++) {
        const n = 2 + randomInt(rng, 9); // 2..10
        const density = 0.3 + rng() * 0.7;
        const maxW = [3, 10, 1000][trial % 3]; // 小さい重みで同値を多発させる
        const edges = [];
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
          if (rng() < density) edges.push([i, j, 1 + randomInt(rng, maxW)]);
        }
        if (!edges.length) continue;
        const mate = maxWeightMatching(edges, maxcard);
        while (mate.length < n) mate.push(-1);
        const got = evaluate(mate, edges);
        const want = bruteForce(n, edges, maxcard);
        if (maxcard) expect(got.card).toBe(want.card);
        expect(got.weight).toBe(want.weight);
      }
    });

    it(`matches brute force with signed weights and sparse vertex IDs (maxcardinality=${maxcard})`, () => {
      const rng = createRng(9876 + Number(maxcard));
      for (let trial = 0; trial < 600; trial++) {
        const n = 2 + randomInt(rng, 9), edges = [];
        for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) {
          if (rng() < 0.5) edges.push([2 * i, 2 * j, randomInt(rng, 21) - 10]);
        }
        const input = edges.map(edge => [...edge]);
        const got = evaluate(maxWeightMatching(input, maxcard), edges);
        const want = bruteForce(2 * n, edges, maxcard);
        if (maxcard) expect(got.card).toBe(want.card);
        expect(got.weight).toBe(want.weight);
        expect(input).toEqual(edges);
      }
    });
  }
});
