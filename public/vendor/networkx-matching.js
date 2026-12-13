// SPDX-License-Identifier: BSD-3-Clause
// JavaScript adaptation (2026-12-14) of NetworkX max_weight_matching.
// Source: https://github.com/networkx/networkx/blob/78192bab48d7ddd56da50d5b6e9884c19867cdd5/networkx/algorithms/matching.py
// Changes: edge-list/array API, Map-based graph storage, JavaScript generators,
// and removal of Python decorators and NetworkX runtime dependencies.
// Modifications Copyright (C) 2026 g-xtort
/*
NetworkX is distributed with the 3-clause BSD license.

::

   Copyright (c) 2004-2026, NetworkX Developers
   Aric Hagberg <hagberg@lanl.gov>
   Dan Schult <dschult@colgate.edu>
   Pieter Swart <swart@lanl.gov>
   All rights reserved.

   Redistribution and use in source and binary forms, with or without
   modification, are permitted provided that the following conditions are
   met:

     * Redistributions of source code must retain the above copyright
       notice, this list of conditions and the following disclaimer.

     * Redistributions in binary form must reproduce the above
       copyright notice, this list of conditions and the following
       disclaimer in the documentation and/or other materials provided
       with the distribution.

     * Neither the name of the NetworkX Developers nor the names of its
       contributors may be used to endorse or promote products derived
       from this software without specific prior written permission.

   THIS SOFTWARE IS PROVIDED BY THE COPYRIGHT HOLDERS AND CONTRIBUTORS
   "AS IS" AND ANY EXPRESS OR IMPLIED WARRANTIES, INCLUDING, BUT NOT
   LIMITED TO, THE IMPLIED WARRANTIES OF MERCHANTABILITY AND FITNESS FOR
   A PARTICULAR PURPOSE ARE DISCLAIMED. IN NO EVENT SHALL THE COPYRIGHT
   OWNER OR CONTRIBUTORS BE LIABLE FOR ANY DIRECT, INDIRECT, INCIDENTAL,
   SPECIAL, EXEMPLARY, OR CONSEQUENTIAL DAMAGES (INCLUDING, BUT NOT
   LIMITED TO, PROCUREMENT OF SUBSTITUTE GOODS OR SERVICES; LOSS OF USE,
   DATA, OR PROFITS; OR BUSINESS INTERRUPTION) HOWEVER CAUSED AND ON ANY
   THEORY OF LIABILITY, WHETHER IN CONTRACT, STRICT LIABILITY, OR TORT
   (INCLUDING NEGLIGENCE OR OTHERWISE) ARISING IN ANY WAY OUT OF THE USE
   OF THIS SOFTWARE, EVEN IF ADVISED OF THE POSSIBILITY OF SUCH DAMAGE.
*/

class Blossom {
  childs = [];
  edges = [];
  mybestedges = null;

  *leaves() {
    const stack = [...this.childs];
    while (stack.length) {
      const t = stack.pop();
      if (t instanceof Blossom) stack.push(...t.childs);
      else yield t;
    }
  }
}

// Python's negative list indices are used while walking around a blossom.
const at = (list, i) => list.at(i);
const assert = condition => { if (!condition) throw new Error('Matching invariant failed'); };

// Execute recursive generators without growing the JavaScript call stack.
function trampoline(generator, ...args) {
  const stack = [generator(...args)];
  while (stack.length) {
    const next = stack.at(-1).next();
    if (next.done) stack.pop();
    else stack.push(generator(...next.value));
  }
}

/** Maximum weight matching, optionally prioritizing cardinality. O(n^3). */
export function maximumWeightMatching(edges, maxcardinality = false) {
  if (!edges.length) return [];
  const graph = new Map();
  let maxweight = 0, allinteger = true, size = 0;
  for (const [v, w, weight] of edges) {
    if (!graph.has(v)) graph.set(v, new Map());
    if (!graph.has(w)) graph.set(w, new Map());
    graph.get(v).set(w, weight);
    graph.get(w).set(v, weight);
    maxweight = Math.max(maxweight, weight);
    allinteger &&= Number.isInteger(weight);
    size = Math.max(size, v + 1, w + 1);
  }
  const nodes = [...graph.keys()];
  const mate = new Map(), label = new Map(), labeledge = new Map();
  const inblossom = new Map(nodes.map(v => [v, v]));
  const blossomparent = new Map(nodes.map(v => [v, null]));
  const blossombase = new Map(nodes.map(v => [v, v]));
  const bestedge = new Map(), blossomdual = new Map();
  const dualvar = new Map(nodes.map(v => [v, maxweight]));
  const allowedge = new Set(), queue = [];
  const edgeKey = (v, w) => `${v},${w}`;
  const allow = (v, w) => { allowedge.add(edgeKey(v, w)); allowedge.add(edgeKey(w, v)); };
  const slack = (v, w) => dualvar.get(v) + dualvar.get(w) - 2 * graph.get(v).get(w);

  function assignLabel(w, t, v) {
    const b = inblossom.get(w);
    assert(label.get(w) == null && label.get(b) == null);
    label.set(w, t); label.set(b, t);
    const edge = v == null ? null : [v, w];
    labeledge.set(w, edge); labeledge.set(b, edge);
    bestedge.set(w, null); bestedge.set(b, null);
    if (t === 1) queue.push(...(b instanceof Blossom ? b.leaves() : [b]));
    else if (t === 2) {
      const base = blossombase.get(b);
      assignLabel(mate.get(base), 1, base);
    }
  }

  function scanBlossom(v, w) {
    const path = [];
    let base = null;
    while (v != null) {
      let b = inblossom.get(v);
      if (label.get(b) & 4) { base = blossombase.get(b); break; }
      assert(label.get(b) === 1);
      path.push(b); label.set(b, 5);
      if (labeledge.get(b) == null) {
        assert(!mate.has(blossombase.get(b)));
        v = null;
      } else {
        assert(labeledge.get(b)[0] === mate.get(blossombase.get(b)));
        v = labeledge.get(b)[0]; b = inblossom.get(v);
        assert(label.get(b) === 2);
        v = labeledge.get(b)[0];
      }
      if (w != null) [v, w] = [w, v];
    }
    for (const b of path) label.set(b, 1);
    return base;
  }

  function addBlossom(base, v, w) {
    const bb = inblossom.get(base), b = new Blossom();
    let bv = inblossom.get(v), bw = inblossom.get(w);
    blossombase.set(b, base); blossomparent.set(b, null); blossomparent.set(bb, b);
    const path = b.childs, edgs = b.edges;
    edgs.push([v, w]);
    while (bv !== bb) {
      blossomparent.set(bv, b); path.push(bv); edgs.push(labeledge.get(bv));
      v = labeledge.get(bv)[0]; bv = inblossom.get(v);
    }
    path.push(bb); path.reverse(); edgs.reverse();
    while (bw !== bb) {
      blossomparent.set(bw, b); path.push(bw);
      edgs.push([...labeledge.get(bw)].reverse());
      w = labeledge.get(bw)[0]; bw = inblossom.get(w);
    }
    assert(label.get(bb) === 1);
    label.set(b, 1); labeledge.set(b, labeledge.get(bb)); blossomdual.set(b, 0);
    for (const vertex of b.leaves()) {
      if (label.get(inblossom.get(vertex)) === 2) queue.push(vertex);
      inblossom.set(vertex, b);
    }
    const bestedgeto = new Map();
    for (const child of path) {
      let nblist;
      if (child instanceof Blossom && child.mybestedges != null) {
        nblist = child.mybestedges; child.mybestedges = null;
      } else {
        const leaves = child instanceof Blossom ? [...child.leaves()] : [child];
        nblist = leaves.flatMap(i => [...graph.get(i).keys()].map(j => [i, j]));
      }
      for (const edge of nblist) {
        let [i, j] = edge;
        if (inblossom.get(j) === b) [i, j] = [j, i];
        const bj = inblossom.get(j);
        if (bj !== b && label.get(bj) === 1 && (!bestedgeto.has(bj) || slack(i, j) < slack(...bestedgeto.get(bj)))) bestedgeto.set(bj, edge);
      }
      bestedge.set(child, null);
    }
    b.mybestedges = [...bestedgeto.values()];
    let mybestedge = null, mybestslack = Infinity;
    for (const edge of b.mybestedges) {
      const value = slack(...edge);
      if (mybestedge == null || value < mybestslack) { mybestedge = edge; mybestslack = value; }
    }
    bestedge.set(b, mybestedge);
  }

  function* expand(b, endstage) {
    for (const s of b.childs) {
      blossomparent.set(s, null);
      if (s instanceof Blossom) {
        if (endstage && blossomdual.get(s) === 0) yield [s, endstage];
        else for (const v of s.leaves()) inblossom.set(v, s);
      } else inblossom.set(s, s);
    }
    if (!endstage && label.get(b) === 2) {
      const entrychild = inblossom.get(labeledge.get(b)[1]);
      let j = b.childs.indexOf(entrychild);
      const jstep = j & 1 ? 1 : -1;
      if (j & 1) j -= b.childs.length;
      let [v, w] = labeledge.get(b);
      while (j !== 0) {
        let p, q;
        if (jstep === 1) [p, q] = at(b.edges, j);
        else [q, p] = at(b.edges, j - 1);
        label.delete(w); label.delete(q); assignLabel(w, 2, v);
        allow(p, q); j += jstep;
        if (jstep === 1) [v, w] = at(b.edges, j);
        else [w, v] = at(b.edges, j - 1);
        allow(v, w); j += jstep;
      }
      const bw = at(b.childs, j);
      label.set(w, 2); label.set(bw, 2);
      labeledge.set(w, [v, w]); labeledge.set(bw, [v, w]); bestedge.set(bw, null);
      j += jstep;
      while (at(b.childs, j) !== entrychild) {
        const bv = at(b.childs, j);
        if (label.get(bv) === 1) { j += jstep; continue; }
        if (bv instanceof Blossom) {
          for (const vertex of bv.leaves()) { v = vertex; if (label.get(v)) break; }
        } else v = bv;
        if (label.get(v)) {
          assert(label.get(v) === 2 && inblossom.get(v) === bv);
          label.delete(v); label.delete(mate.get(blossombase.get(bv)));
          assignLabel(v, 2, labeledge.get(v)[0]);
        }
        j += jstep;
      }
    }
    label.delete(b); labeledge.delete(b); bestedge.delete(b);
    blossomparent.delete(b); blossombase.delete(b); blossomdual.delete(b);
  }

  function* augment(b, v) {
    let t = v;
    while (blossomparent.get(t) !== b) t = blossomparent.get(t);
    if (t instanceof Blossom) yield [t, v];
    const i = b.childs.indexOf(t);
    let j = i;
    const jstep = i & 1 ? 1 : -1;
    if (i & 1) j -= b.childs.length;
    while (j !== 0) {
      j += jstep; t = at(b.childs, j);
      let w, x;
      if (jstep === 1) [w, x] = at(b.edges, j);
      else [x, w] = at(b.edges, j - 1);
      if (t instanceof Blossom) yield [t, w];
      j += jstep; t = at(b.childs, j);
      if (t instanceof Blossom) yield [t, x];
      mate.set(w, x); mate.set(x, w);
    }
    b.childs = [...b.childs.slice(i), ...b.childs.slice(0, i)];
    b.edges = [...b.edges.slice(i), ...b.edges.slice(0, i)];
    blossombase.set(b, blossombase.get(b.childs[0]));
    assert(blossombase.get(b) === v);
  }

  function augmentMatching(v, w) {
    for (let [s, j] of [[v, w], [w, v]]) {
      while (true) {
        const bs = inblossom.get(s);
        assert(label.get(bs) === 1);
        if (bs instanceof Blossom) trampoline(augment, bs, s);
        mate.set(s, j);
        if (labeledge.get(bs) == null) break;
        const t = labeledge.get(bs)[0], bt = inblossom.get(t);
        assert(label.get(bt) === 2);
        [s, j] = labeledge.get(bt);
        assert(blossombase.get(bt) === t);
        if (bt instanceof Blossom) trampoline(augment, bt, j);
        mate.set(j, s);
      }
    }
  }

  // Check primal/dual optimality for integer weights, as in the upstream code.
  function verifyOptimum() {
    const offset = maxcardinality ? Math.max(0, -Math.min(...dualvar.values())) : 0;
    assert(Math.min(...dualvar.values()) + offset >= 0);
    for (const value of blossomdual.values()) assert(value >= 0);
    for (const [i, neighbors] of graph) for (const [j, weight] of neighbors) {
      if (i > j) continue;
      let s = dualvar.get(i) + dualvar.get(j) - 2 * weight;
      const ib = [i], jb = [j];
      while (blossomparent.get(ib.at(-1)) != null) ib.push(blossomparent.get(ib.at(-1)));
      while (blossomparent.get(jb.at(-1)) != null) jb.push(blossomparent.get(jb.at(-1)));
      ib.reverse(); jb.reverse();
      for (let k = 0; k < Math.min(ib.length, jb.length) && ib[k] === jb[k]; k++) s += 2 * blossomdual.get(ib[k]);
      assert(s >= 0);
      if (mate.get(i) === j || mate.get(j) === i) assert(mate.get(i) === j && mate.get(j) === i && s === 0);
    }
    for (const v of nodes) assert(mate.has(v) || dualvar.get(v) + offset === 0);
    for (const [b, value] of blossomdual) if (value > 0) {
      assert(b.edges.length % 2 === 1);
      for (let k = 1; k < b.edges.length; k += 2) {
        const [i, j] = b.edges[k]; assert(mate.get(i) === j && mate.get(j) === i);
      }
    }
  }

  while (true) {
    label.clear(); labeledge.clear(); bestedge.clear(); allowedge.clear(); queue.length = 0;
    for (const b of blossomdual.keys()) b.mybestedges = null;
    for (const v of nodes) if (!mate.has(v) && label.get(inblossom.get(v)) == null) assignLabel(v, 1, null);
    let augmented = false;
    while (true) {
      while (queue.length && !augmented) {
        const v = queue.pop();
        assert(label.get(inblossom.get(v)) === 1);
        for (const w of graph.get(v).keys()) {
          const bv = inblossom.get(v), bw = inblossom.get(w);
          if (bv === bw) continue;
          let kslack;
          if (!allowedge.has(edgeKey(v, w))) {
            kslack = slack(v, w);
            if (kslack <= 0) allow(v, w);
          }
          if (allowedge.has(edgeKey(v, w))) {
            if (label.get(bw) == null) assignLabel(w, 2, v);
            else if (label.get(bw) === 1) {
              const base = scanBlossom(v, w);
              if (base != null) addBlossom(base, v, w);
              else { augmentMatching(v, w); augmented = true; break; }
            } else if (label.get(w) == null) {
              assert(label.get(bw) === 2);
              label.set(w, 2); labeledge.set(w, [v, w]);
            }
          } else if (label.get(bw) === 1) {
            if (bestedge.get(bv) == null || kslack < slack(...bestedge.get(bv))) bestedge.set(bv, [v, w]);
          } else if (label.get(w) == null) {
            if (bestedge.get(w) == null || kslack < slack(...bestedge.get(w))) bestedge.set(w, [v, w]);
          }
        }
      }
      if (augmented) break;
      let deltatype = -1, delta = null, deltaedge = null, deltablossom = null;
      if (!maxcardinality) { deltatype = 1; delta = Math.min(...dualvar.values()); }
      for (const v of nodes) if (label.get(inblossom.get(v)) == null && bestedge.get(v) != null) {
        const d = slack(...bestedge.get(v));
        if (deltatype === -1 || d < delta) { delta = d; deltatype = 2; deltaedge = bestedge.get(v); }
      }
      for (const [b, parent] of blossomparent) if (parent == null && label.get(b) === 1 && bestedge.get(b) != null) {
        const kslack = slack(...bestedge.get(b));
        if (allinteger) assert(kslack % 2 === 0);
        const d = kslack / 2;
        if (deltatype === -1 || d < delta) { delta = d; deltatype = 3; deltaedge = bestedge.get(b); }
      }
      for (const [b, value] of blossomdual) if (blossomparent.get(b) == null && label.get(b) === 2 && (deltatype === -1 || value < delta)) {
        delta = value; deltatype = 4; deltablossom = b;
      }
      if (deltatype === -1) {
        assert(maxcardinality); deltatype = 1; delta = Math.max(0, Math.min(...dualvar.values()));
      }
      for (const v of nodes) {
        if (label.get(inblossom.get(v)) === 1) dualvar.set(v, dualvar.get(v) - delta);
        else if (label.get(inblossom.get(v)) === 2) dualvar.set(v, dualvar.get(v) + delta);
      }
      for (const [b, value] of blossomdual) if (blossomparent.get(b) == null) {
        if (label.get(b) === 1) blossomdual.set(b, value + delta);
        else if (label.get(b) === 2) blossomdual.set(b, value - delta);
      }
      if (deltatype === 1) break;
      if (deltatype === 2 || deltatype === 3) { allow(...deltaedge); queue.push(deltaedge[0]); }
      else trampoline(expand, deltablossom, false);
    }
    for (const [v, w] of mate) assert(mate.get(w) === v);
    if (!augmented) break;
    for (const b of [...blossomdual.keys()]) {
      if (blossomdual.has(b) && blossomparent.get(b) == null && label.get(b) === 1 && blossomdual.get(b) === 0) trampoline(expand, b, true);
    }
  }
  if (allinteger) verifyOptimum();
  return Array.from({ length: size }, (_, v) => mate.get(v) ?? -1);
}
