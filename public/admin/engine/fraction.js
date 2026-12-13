// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// BigInt による厳密な有理数。MWP・オポーネントを丸め誤差なしで比較するために使う（6.3）。

function gcd(a, b) {
  a = a < 0n ? -a : a;
  b = b < 0n ? -b : b;
  while (b) [a, b] = [b, a % b];
  return a;
}

export class Fraction {
  constructor(num, den = 1n) {
    num = BigInt(num);
    den = BigInt(den);
    if (den === 0n) throw new RangeError('denominator is zero');
    if (den < 0n) { num = -num; den = -den; }
    const g = gcd(num, den) || 1n;
    this.num = num / g;
    this.den = den / g;
  }
  static of(num, den = 1) { return new Fraction(BigInt(num), BigInt(den)); }
  add(o) { return new Fraction(this.num * o.den + o.num * this.den, this.den * o.den); }
  div(k) { return new Fraction(this.num, this.den * BigInt(k)); }
  cmp(o) {
    const l = this.num * o.den;
    const r = o.num * this.den;
    return l < r ? -1 : l > r ? 1 : 0;
  }
  equals(o) { return this.cmp(o) === 0; }
  toNumber() { return Number(this.num) / Number(this.den); }
  toJSON() { return { num: this.num.toString(), den: this.den.toString() }; }
}

/** null を最小として扱う比較（降順ソートで未算出を末尾へ）。 */
export function cmpNullable(a, b) {
  if (a === null && b === null) return 0;
  if (a === null) return -1;
  if (b === null) return 1;
  return a.cmp(b);
}
