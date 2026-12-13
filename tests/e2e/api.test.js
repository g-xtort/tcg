// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
import { describe, it, expect, inject, beforeAll } from 'vitest';
import { readFileSync } from 'node:fs';
import { Client, key } from './client.js';
import { generatePairings } from '../../public/admin/engine/pairing.js';
import { computeStandings, toSnapshotEntries } from '../../public/admin/engine/standings.js';

const base = inject('baseUrl');
const setupToken = inject('setupToken');

const admin = new Client(base);
const admin2 = new Client(base);
const S = { players: [], codes: new Map(), clients: new Map() };

const engineData = (snap) => ({
  players: snap.players,
  matches: snap.matches.filter((m) => !m.draft),
  penalties: snap.penalties,
  decisions: snap.decisions,
});

async function snapshot(c = admin, eventId = S.eventId) {
  const r = await c.get(`/api/v1/admin/events/${eventId}/snapshot`);
  expect(r.status).toBe(200);
  return r.data;
}

async function saveDraft(n, { seed = 1000 + n, mutate } = {}) {
  const snap = await snapshot();
  const gen = generatePairings({ players: snap.players, matches: engineData(snap).matches, roundNumber: n, seed, tableCount: snap.event.tableCount });
  let body = { sourceRevision: snap.revision, expectedVersion: snap.rounds.find(r => r.number === n)?.version ?? 0, expectedDraftId: snap.rounds.find(r => r.number === n)?.id ?? null, seed, pairs: gen.pairs, bye: gen.bye, rematchApproved: gen.rematches.length > 0 };
  if (mutate) body = mutate(body);
  const r = await admin.put(`/api/v1/admin/events/${S.eventId}/rounds/${n}/draft`, body);
  return { r, gen, snap };
}

function ranking(snap, cutoff) {
  const st = computeStandings(engineData(snap), { cutoff: cutoff ?? snap.event.tiebreakTop });
  return { standings: st, entries: toSnapshotEntries(st) };
}

async function closeRound(n) {
  const snap = await snapshot();
  const { entries } = ranking(snap);
  return admin.post(`/api/v1/admin/events/${S.eventId}/rounds/${n}/close`, { sourceRevision: snap.revision, ranking: { entries }, idempotencyKey: key() });
}

function player(id) {
  return S.clients.get(id);
}

async function currentMatch(pid) {
  const r = await player(pid).get(`/api/v1/player/events/${S.eventId}/state`);
  expect(r.status).toBe(200);
  return r.data.current;
}

describe('共通・初期設定・認証', () => {
  it('各画面にライセンスへのリンクがあり、原本と一致する文書を未認証で読める', async () => {
    for (const path of ['/', '/admin/', '/player/', '/apply/', '/legal/']) {
      const res = await fetch(base + path);
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('aria-label="ライセンス情報"');
      expect(html).toContain('href="https://github.com/g-xtort/tcg"');
      expect(html).toContain('href="/legal/"');
      expect(html).toContain('href="/legal/THIRD_PARTY_NOTICES.txt"');
    }
    for (const [source, target] of [['COPYING', 'COPYING.txt'], ['COPYING.LESSER', 'COPYING.LESSER.txt'], ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.txt']]) {
      const res = await fetch(base + '/legal/' + target);
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toMatch(/text\/plain/);
      expect(await res.text()).toBe(readFileSync(new URL('../../' + source, import.meta.url), 'utf8'));
    }
    const vendor = await fetch(base + '/vendor/networkx-matching.js');
    expect(vendor.status).toBe(200);
    expect(await vendor.text()).toContain('SPDX-License-Identifier: BSD-3-Clause');
  });

  it('server-info', async () => {
    const r = await new Client(base).get('/api/v1/common/server-info');
    expect(r.status).toBe(200);
    expect(r.data.ruleVersion).toMatch(/ver2\.50/);
    expect(r.headers.get('cache-control')).toBe('no-store');
  });

  it('初期管理者登録は秘密トークンが必要で一度限り', async () => {
    let r = await admin.get('/api/v1/admin/setup-status');
    expect(r.data.needsSetup).toBe(true);
    r = await admin.post('/api/v1/admin/setup', { token: 'wrong', username: 'admin', password: 'password-1234' });
    expect(r.status).toBe(403);
    r = await admin.post('/api/v1/admin/setup', { token: setupToken, username: 'admin', password: 'password-1234' });
    expect(r.status).toBe(201);
    r = await admin.post('/api/v1/admin/setup', { token: setupToken, username: 'admin2', password: 'password-1234' });
    expect(r.status).toBe(409);
  });

  it('ログイン（誤りは401、成功でHttpOnly Cookie）', async () => {
    let r = await admin.post('/api/v1/admin/login', { username: 'admin', password: 'nope' });
    expect(r.status).toBe(401);
    r = await admin.post('/api/v1/admin/login', { username: 'admin', password: 'password-1234' });
    expect(r.status).toBe(200);
    expect(r.headers.get('set-cookie')).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    r = await admin2.post('/api/v1/admin/login', { username: 'admin', password: 'password-1234' });
    expect(r.status).toBe(200);
    expect((await admin.get('/api/v1/admin/me')).data.admin.username).toBe('admin');
  });

  it('未認証・CSRF（T20, T32）', async () => {
    const anon = new Client(base);
    expect((await anon.get('/api/v1/admin/events')).status).toBe(401);
    const noHeader = new Client(base, { csrf: false });
    noHeader.cookies = admin.cookies;
    expect((await noHeader.post('/api/v1/admin/events', { name: 'x' })).status).toBe(403);
    const evil = new Client(base, { origin: 'https://evil.example' });
    evil.cookies = admin.cookies;
    expect((await evil.post('/api/v1/admin/events', { name: 'x' })).status).toBe(403);
  });

  it('複数大会を並行作成できる', async () => {
    let r = await admin.post('/api/v1/admin/events', { name: 'テスト大会', plannedRounds: 3, tableCount: 4, tiebreakTop: 3 });
    expect(r.status).toBe(201);
    S.eventId = r.data.id;
    r = await admin.post('/api/v1/admin/events', { name: '二つ目' });
    expect(r.status).toBe(201);
  });

  it('参加者登録と個別コード発行・参加者認証（T28）', async () => {
    const r = await admin.post(`/api/v1/admin/events/${S.eventId}/players`, { players: Array.from({ length: 8 }, (_, i) => ({ name: `選手${i + 1}` })) });
    expect(r.status).toBe(201);
    expect(r.data.players).toHaveLength(8);
    S.players = r.data.players;
    for (const p of S.players) {
      expect(p.code).toMatch(/^[2-9A-Z]{5}-[2-9A-Z]{5}$/);
      S.codes.set(p.id, p.code);
    }
    const bad = new Client(base);
    expect((await bad.post('/api/v1/player/join', { eventId: S.eventId, code: 'AAAAA-AAAAA' })).status).toBe(401);
    for (const p of S.players) {
      const c = new Client(base);
      const j = await c.post('/api/v1/player/join', { eventId: S.eventId, code: p.code.toLowerCase().replace('-', ' ') });
      expect(j.status).toBe(200);
      expect(j.data.player.id).toBe(p.id);
      S.clients.set(p.id, c);
    }
    // 参加者セッションでは管理者APIを使えない
    expect((await player(S.players[0].id).get(`/api/v1/admin/events/${S.eventId}/snapshot`)).status).toBe(401);
    // 他大会IDの参照は拒否
    expect((await player(S.players[0].id).get(`/api/v1/player/events/00000000-0000-0000-0000-000000000000/state`)).status).toBe(403);
  });
});

describe('第1回戦：下書き・公開・結果報告', () => {
  it('下書きは参加者に見えない', async () => {
    const { r } = await saveDraft(1);
    expect(r.status).toBe(200);
    S.draftVersion = r.data.version;
    expect(await currentMatch(S.players[0].id)).toBeNull();
  });

  it('不正な組み合わせを直接登録しても拒否（T31）', async () => {
    const { r } = await saveDraft(1, {
      mutate: (b) => ({ ...b, pairs: b.pairs.map((p, i) => (i === 0 ? { ...p, b: b.pairs[1].a } : p)) }),
    });
    expect(r.status).toBe(400);
    expect(r.data.error.code).toBe('invalid_pairing');
    // 旧下書きは維持
    const snap = await snapshot();
    expect(snap.rounds[0].version).toBe(S.draftVersion);
  });

  it('管理者端末2台から同時公開しても一方だけ成功（T23）', async () => {
    const [a, b] = await Promise.all([
      admin.post(`/api/v1/admin/events/${S.eventId}/rounds/1/publish`, { draftVersion: S.draftVersion, idempotencyKey: key() }),
      admin2.post(`/api/v1/admin/events/${S.eventId}/rounds/1/publish`, { draftVersion: S.draftVersion, idempotencyKey: key() }),
    ]);
    expect([a.status, b.status].sort()).toEqual([200, 409]);
    const snap = await snapshot();
    expect(snap.rounds.filter((x) => x.number === 1)).toHaveLength(1);
    expect(snap.rounds[0].state).toBe('published');
    expect(snap.matches.filter((m) => m.roundNumber === 1)).toHaveLength(4);
    expect(snap.event.currentRound).toBe(1);
  });

  it('同じ冪等性キーの再送は同じ応答（二重公開しない）', async () => {
    const k = key();
    const snap = await snapshot();
    // 既に公開済み → 409
    const r = await admin.post(`/api/v1/admin/events/${S.eventId}/rounds/1/publish`, { draftVersion: snap.rounds[0].version, idempotencyKey: k });
    expect(r.status).toBe(409);
  });

  it('参加者は自分の卓と相手を取得できる', async () => {
    for (const p of S.players) {
      const m = await currentMatch(p.id);
      expect(m.table).toBeGreaterThanOrEqual(1);
      expect(m.opponent.name).toMatch(/選手/);
      expect(m.state).toBe('unreported');
    }
  });

  it('報告→相手承認で確定。古い申告への承認は拒否（T30）、再送は二重加点しない（T11）', async () => {
    const snap = await snapshot();
    const m = snap.matches.find((x) => x.roundNumber === 1 && x.table === 1);
    const pa = m.a, pb = m.b;
    let cur = await currentMatch(pa);
    let r = await player(pa).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'castle', outcome: 'A', matchVersion: cur.version, idempotencyKey: key() });
    expect(r.status).toBe(200);
    expect(r.data.state).toBe('pending');
    const oldReport = r.data.reportId;
    // 自分の申告を修正
    cur = await currentMatch(pa);
    r = await player(pa).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'resign', outcome: 'A', matchVersion: cur.version, idempotencyKey: key() });
    expect(r.status).toBe(200);
    const newReport = r.data.reportId;
    // 相手が古い申告を承認 → 拒否
    const bcur = await currentMatch(pb);
    expect(bcur.pendingReport.id).toBe(newReport);
    expect(bcur.pendingReport.by).toBe('opponent');
    r = await player(pb).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/confirm`, { reportId: oldReport, matchVersion: bcur.version - 1, idempotencyKey: key() });
    expect(r.status).toBe(409);
    // 自分の申告は承認できない
    r = await player(pa).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/confirm`, { reportId: newReport, matchVersion: bcur.version, idempotencyKey: key() });
    expect(r.status).toBe(403);
    // 正しい承認、同じキーで再送
    const k = key();
    r = await player(pb).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/confirm`, { reportId: newReport, matchVersion: bcur.version, idempotencyKey: k });
    expect(r.status).toBe(200);
    expect(r.data.state).toBe('confirmed');
    const again = await player(pb).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/confirm`, { reportId: newReport, matchVersion: bcur.version, idempotencyKey: k });
    expect(again.data).toEqual(r.data);
    // 同一内容の再報告は成功扱い（重複なし）
    r = await player(pa).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'resign', outcome: 'A', matchVersion: 1, idempotencyKey: key() });
    expect(r.status).toBe(200);
    expect(r.data.duplicate).toBe(true);
    const after = await snapshot();
    const res = after.matches.find((x) => x.id === m.id).result;
    expect(res).toMatchObject({ reason: 'resign', outcome: 'A', scoreA: 10, scoreB: 1 });
  });

  it('参加者は反則・不戦勝を申告できず、他人の対戦は操作できない', async () => {
    const snap = await snapshot();
    const m2 = snap.matches.find((x) => x.roundNumber === 1 && x.table === 2);
    const m3 = snap.matches.find((x) => x.roundNumber === 1 && x.table === 3);
    let r = await player(m2.a).post(`/api/v1/player/events/${S.eventId}/matches/${m2.id}/reports`, { reason: 'foul', outcome: 'A', matchVersion: m2.version });
    expect(r.status).toBe(400);
    r = await player(m2.a).post(`/api/v1/player/events/${S.eventId}/matches/${m3.id}/reports`, { reason: 'castle', outcome: 'A', matchVersion: m3.version });
    expect(r.status).toBe(403);
    r = await player(m2.a).post(`/api/v1/player/events/${S.eventId}/matches/${m2.id}/reports`, { reason: 'castle', outcome: 'draw', matchVersion: m2.version });
    expect(r.status).toBe(400);
  });

  it('古い画面の不一致報告は拒否し、同じ版からの一致報告は承認扱いにする（T18）', async () => {
    const snap = await snapshot();
    const m = snap.matches.find((x) => x.roundNumber === 1 && x.table === 3);
    let r = await player(m.a).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'castle', outcome: 'A', matchVersion: m.version });
    expect(r.status).toBe(200);
    r = await player(m.b).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'castle', outcome: 'B', matchVersion: m.version });
    expect(r.status).toBe(409);
    expect(r.data.error.code).toBe('stale_match');
    // 両者とも未報告の同じ版の画面を見ていても、同じ内容ならそのまま確定
    r = await player(m.b).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'castle', outcome: 'A', matchVersion: m.version });
    expect(r.status).toBe(200);
    expect(r.data.state).toBe('confirmed');
  });

  it('両者の報告が不一致なら自動確定せず、締切不可（T10）。運営裁定で確定', async () => {
    const snap = await snapshot();
    const m = snap.matches.find((x) => x.roundNumber === 1 && x.table === 2);
    let r = await player(m.a).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'deckout', outcome: 'A', matchVersion: m.version });
    expect(r.data.state).toBe('pending');
    r = await player(m.b).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'deckout', outcome: 'draw', matchVersion: r.data.version });
    expect(r.data.state).toBe('disputed');
    const snap2 = await snapshot();
    expect(snap2.matches.find((x) => x.id === m.id).reports).toHaveLength(2);
    expect((await closeRound(1)).status).toBe(409);
    const dm = snap2.matches.find((x) => x.id === m.id);
    r = await admin.put(`/api/v1/admin/events/${S.eventId}/matches/${m.id}/result`, { reason: 'deckout', outcome: 'draw', matchVersion: dm.version, note: '審判確認', idempotencyKey: key() });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ scoreA: 4, scoreB: 4 });
  });

  it('運営代行（相手端末なし）で残りを確定し、締切。誤った得点の順位は拒否', async () => {
    let snap = await snapshot();
    const m = snap.matches.find((x) => x.roundNumber === 1 && x.table === 4);
    const r = await admin.put(`/api/v1/admin/events/${S.eventId}/matches/${m.id}/result`, { reason: 'timeout', outcome: 'B', matchVersion: m.version });
    expect(r.status).toBe(200);
    snap = await snapshot();
    const { entries } = ranking(snap);
    const tampered = entries.map((e, i) => (i === 0 ? { ...e, points: e.points + 1 } : e));
    let c = await admin.post(`/api/v1/admin/events/${S.eventId}/rounds/1/close`, { sourceRevision: snap.revision, ranking: { entries: tampered } });
    expect(c.status).toBe(400);
    c = await admin.post(`/api/v1/admin/events/${S.eventId}/rounds/1/close`, { sourceRevision: snap.revision - 1, ranking: { entries } });
    expect(c.status).toBe(409);
    c = await closeRound(1);
    expect(c.status).toBe(200);
    const rk = await player(S.players[0].id).get(`/api/v1/player/events/${S.eventId}/rankings`);
    expect(rk.data.entries).toHaveLength(8);
    expect(rk.data.snapshot.roundNumber).toBe(1);
  });
});

describe('第2回戦以降：競合・棄権・不戦勝・訂正', () => {
  it('計算中に棄権が登録されたら古いrevisionの公開を拒否（T22, T09）', async () => {
    const { r } = await saveDraft(2);
    expect(r.status).toBe(200);
    const withdrawn = S.players[7].id;
    const p = await admin.patch(`/api/v1/admin/events/${S.eventId}/players/${withdrawn}`, { status: 'withdrawn', reason: '体調不良' });
    expect(p.status).toBe(200);
    const pub = await admin.post(`/api/v1/admin/events/${S.eventId}/rounds/2/publish`, { draftVersion: r.data.version, idempotencyKey: key() });
    expect(pub.status).toBe(409);
    expect(pub.data.error.code).toBe('stale_revision');
    const snap = await snapshot();
    expect(snap.rounds.find((x) => x.number === 2).state).toBe('draft');
    // 再生成：7名なので不戦勝1名
    const again = await saveDraft(2, { seed: 77 });
    expect(again.r.status).toBe(200);
    expect(again.gen.bye).not.toBeNull();
    expect(again.gen.pairs.flatMap((x) => [x.a, x.b])).not.toContain(withdrawn);
    const ok = await admin.post(`/api/v1/admin/events/${S.eventId}/rounds/2/publish`, { draftVersion: again.r.data.version, idempotencyKey: key() });
    expect(ok.status).toBe(200);
    const snap2 = await snapshot();
    const byeMatch = snap2.matches.find((m) => m.roundNumber === 2 && m.b === null);
    expect(byeMatch.state).toBe('confirmed');
    expect(byeMatch.result).toMatchObject({ reason: 'bye', scoreA: 10 });
    expect(byeMatch.table).toBeNull();
    // 過去の実戦履歴は維持
    expect(snap2.matches.filter((m) => m.roundNumber === 1 && (m.a === withdrawn || m.b === withdrawn))).toHaveLength(1);
  });

  it('公開取消（下書きへ戻す）で旧組み合わせへの報告を受け付けない', async () => {
    let snap = await snapshot();
    const m = snap.matches.find((x) => x.roundNumber === 2 && x.table === 1);
    let r = await player(m.a).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'castle', outcome: 'A', matchVersion: m.version });
    expect(r.status).toBe(200);
    r = await admin.post(`/api/v1/admin/events/${S.eventId}/rounds/2/unpublish`, { reason: '組み合わせ誤り' });
    expect(r.status).toBe(409);
    expect(r.data.error.code).toBe('results_exist');
    r = await admin.post(`/api/v1/admin/events/${S.eventId}/rounds/2/unpublish`, { reason: '組み合わせ誤り', force: true });
    expect(r.status).toBe(200);
    r = await player(m.b).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/confirm`, { reportId: 'x', matchVersion: m.version + 1 });
    expect(r.status).toBe(409);
    expect((await currentMatch(m.a)).roundNumber).toBe(1); // 取消後は第1回戦が現在回戦
    snap = await snapshot();
    const round = snap.rounds.find((x) => x.number === 2);
    expect(round.state).toBe('draft');
    r = await admin.post(`/api/v1/admin/events/${S.eventId}/rounds/2/publish`, { draftVersion: round.version, idempotencyKey: key() });
    expect(r.status).toBe(200);
  });

  it('第2回戦を全て運営入力で確定し締切', async () => {
    const snap = await snapshot();
    for (const m of snap.matches.filter((x) => x.roundNumber === 2 && x.b)) {
      const r = await admin.put(`/api/v1/admin/events/${S.eventId}/matches/${m.id}/result`, { reason: 'castle', outcome: 'A', matchVersion: m.version });
      expect(r.status).toBe(200);
    }
    expect((await closeRound(2)).status).toBe(200);
  });

  it('第3回戦公開後に第1回戦を訂正：影響確認が必要、後続回戦は変更しない（T12）', async () => {
    const { r } = await saveDraft(3);
    expect(r.status).toBe(200);
    const pub = await admin.post(`/api/v1/admin/events/${S.eventId}/rounds/3/publish`, { draftVersion: r.data.version, idempotencyKey: key() });
    expect(pub.status).toBe(200);
    let snap = await snapshot();
    const before3 = snap.matches.filter((m) => m.roundNumber === 3).map((m) => [m.a, m.b, m.table]);
    const m1 = snap.matches.find((x) => x.roundNumber === 1 && x.table === 4);
    let c = await admin.put(`/api/v1/admin/events/${S.eventId}/matches/${m1.id}/result`, { reason: 'timeout', outcome: 'A', matchVersion: m1.version, note: '記入ミス' });
    expect(c.status).toBe(409);
    expect(c.data.error.code).toBe('impact_confirmation_required');
    c = await admin.put(`/api/v1/admin/events/${S.eventId}/matches/${m1.id}/result`, { reason: 'timeout', outcome: 'A', matchVersion: m1.version, note: '記入ミス', confirmImpact: true });
    expect(c.status).toBe(200);
    snap = await snapshot();
    expect(snap.matches.filter((m) => m.roundNumber === 3).map((m) => [m.a, m.b, m.table])).toEqual(before3);
    expect(snap.rankings[0].invalidatedAt).not.toBeNull();
    // 訂正理由なしの訂正は拒否
    const m1b = snap.matches.find((x) => x.id === m1.id);
    c = await admin.put(`/api/v1/admin/events/${S.eventId}/matches/${m1.id}/result`, { reason: 'timeout', outcome: 'B', matchVersion: m1b.version, confirmImpact: true });
    expect(c.status).toBe(400);
    const audit = await admin.get(`/api/v1/admin/events/${S.eventId}/audit`);
    const corr = audit.data.logs.find((l) => l.action === 'result.correct');
    expect(corr.before).toMatchObject({ outcome: 'B' });
    expect(corr.after).toMatchObject({ outcome: 'A' });
    expect(corr.reason).toBe('記入ミス');
  });

  it('罰則記録', async () => {
    const r = await admin.post(`/api/v1/admin/events/${S.eventId}/penalties`, { playerId: S.players[0].id, type: 'caution', reason: '遅延行為', judge: 'ヘッドジャッジ' });
    expect(r.status).toBe(201);
    const snap = await snapshot();
    expect(snap.penalties).toHaveLength(1);
  });

  it('第3回戦を確定・締切し、最終順位を確定。以降は参加者更新不可', async () => {
    let snap = await snapshot();
    for (const m of snap.matches.filter((x) => x.roundNumber === 3 && x.b)) {
      const r = await admin.put(`/api/v1/admin/events/${S.eventId}/matches/${m.id}/result`, { reason: 'repetition', outcome: 'draw', matchVersion: m.version });
      expect(r.status).toBe(200);
    }
    expect((await closeRound(3)).status).toBe(200);
    snap = await snapshot();
    let { standings, entries } = ranking(snap);
    const decisions = standings.unresolved.map((g) => ({ playerIds: g.playerIds, order: [...g.playerIds], rolls: [[6, 5, 4, 3, 2, 1].slice(0, g.playerIds.length)], reason: 'ダイス' }));
    if (decisions.length) {
      ({ standings, entries } = ranking({ ...snap, decisions }));
    }
    expect(standings.unresolved).toHaveLength(0);
    const r = await admin.post(`/api/v1/admin/events/${S.eventId}/finish`, { sourceRevision: snap.revision, ranking: { entries }, decisions, idempotencyKey: key() });
    expect(r.status).toBe(200);
    const after = await snapshot();
    expect(after.event.state).toBe('finished');
    const rk = await player(S.players[0].id).get(`/api/v1/player/events/${S.eventId}/rankings`);
    expect(rk.data.snapshot.isFinal).toBe(true);
    const m = after.matches.find((x) => x.roundNumber === 3 && x.b);
    const rep = await player(m.a).post(`/api/v1/player/events/${S.eventId}/matches/${m.id}/reports`, { reason: 'castle', outcome: 'A', matchVersion: m.version });
    expect(rep.status).toBe(409);
    S.finalEntries = entries;
  });
});

describe('バックアップ・復元・セッション', () => {
  it('JSON保存・復元で同じ対戦履歴・得点・順位裁定を再現（T15）', async () => {
    const ex = await admin.get(`/api/v1/admin/events/${S.eventId}/export`);
    expect(ex.status).toBe(200);
    expect(ex.headers.get('content-disposition')).toMatch(/attachment/);
    const text = JSON.stringify(ex.data);
    for (const code of S.codes.values()) expect(text).not.toContain(code);
    expect(text).not.toMatch(/password|token_hash|code_hash/);
    let r = await admin.post('/api/v1/admin/events/import', { backup: ex.data });
    expect(r.status).toBe(400);
    r = await admin.post('/api/v1/admin/events/import', { backup: ex.data, confirm: true });
    expect(r.status).toBe(201);
    expect(r.data.eventId).not.toBe(S.eventId);
    expect(r.data.players).toHaveLength(8);
    const a = await snapshot(admin, S.eventId);
    const b = await snapshot(admin, r.data.eventId);
    expect(b.event.state).toBe('finished');
    const sa = computeStandings(engineData(a), { cutoff: 3 }).entries.map((e) => [e.number, e.rank, e.points, e.opp?.toNumber() ?? null]);
    const sb = computeStandings(engineData(b), { cutoff: 3 }).entries.map((e) => [e.number, e.rank, e.points, e.opp?.toNumber() ?? null]);
    expect(sb).toEqual(sa);
    expect(b.decisions.length).toBe(a.decisions.length);
    // 新しいコードで参加者認証できる
    const c = new Client(base);
    expect((await c.post('/api/v1/player/join', { eventId: r.data.eventId, code: r.data.players[0].code })).status).toBe(200);
    // 旧コードは新大会では使えない
    expect((await new Client(base).post('/api/v1/player/join', { eventId: r.data.eventId, code: S.codes.get(S.players[0].id) })).status).toBe(401);
    // 改ざんされたバックアップ（不正な得点）は拒否
    const bad = structuredClone(ex.data);
    bad.tables.match_results.find((x) => x.reason !== 'bye').score_a = 99;
    r = await admin.post('/api/v1/admin/events/import', { backup: bad, confirm: true });
    expect(r.status).toBe(400);
  });

  it('コード再発行で旧コード・旧セッションを失効（T28, T32）', async () => {
    const pid = S.players[1].id;
    const r = await admin.post(`/api/v1/admin/events/${S.eventId}/players/${pid}/reissue-code`);
    expect(r.status).toBe(200);
    expect((await player(pid).get(`/api/v1/player/events/${S.eventId}/state`)).status).toBe(401);
    expect((await new Client(base).post('/api/v1/player/join', { eventId: S.eventId, code: S.codes.get(pid) })).status).toBe(401);
    expect((await new Client(base).post('/api/v1/player/join', { eventId: S.eventId, code: r.data.player.code })).status).toBe(200);
  });

  it('ログアウトでセッション失効', async () => {
    const c = new Client(base);
    await c.post('/api/v1/admin/login', { username: 'admin', password: 'password-1234' });
    const stolen = new Map(c.cookies);
    expect((await c.post('/api/v1/common/logout', { kind: 'admin' })).status).toBe(200);
    const replay = new Client(base);
    replay.cookies = stolen;
    expect((await replay.get('/api/v1/admin/events')).status).toBe(401);
  });

  it('ログイン試行制限（429）', async () => {
    const c = new Client(base);
    let last;
    for (let i = 0; i < 12; i++) last = await c.post('/api/v1/admin/login', { username: 'admin', password: `bad-${i}` });
    expect(last.status).toBe(429);
  });
});

describe('追加機能とレビュー回帰試験', () => {
  const c = admin2;
  const ok = async request => { const r = await request; expect(r.status, JSON.stringify(r.data)).toBeLessThan(300); return r.data; };
  const create = async (n = 2, config = {}) => {
    const { id } = await ok(c.post('/api/v1/admin/events', { name: '追加試験', tiebreakTop: 0, ...config }));
    const path = '/api/v1/admin/events/' + id;
    const players = n ? (await ok(c.post(path + '/players', { players: Array.from({ length: n }, (_, i) => ({ name: 'P' + i })) }))).players : [];
    const snap = () => ok(c.get(path + '/snapshot'));
    const draft = async (round = 1) => {
      const s = await snap();
      const gen = generatePairings({ players: s.players, matches: s.matches.filter(m => !m.draft), seed: round, roundNumber: round });
      const existing = s.rounds.find(r => r.number === round);
      const body = { ...gen, sourceRevision: s.revision, expectedDraftId: existing?.id ?? null, expectedVersion: existing?.version ?? 0, rematchApproved: true };
      return { body, result: await ok(c.put(path + '/rounds/' + round + '/draft', body)) };
    };
    const publish = d => ok(c.post(path + '/rounds/1/publish', { draftVersion: d.result.version, idempotencyKey: key() }));
    const ranks = (s, decisions = []) => ({ sourceRevision: s.revision, ranking: { entries: toSnapshotEntries(computeStandings({ ...s, decisions }, { cutoff: s.event.tiebreakTop })) }, decisions, idempotencyKey: key() });
    return { id, path, players, snap, draft, publish, ranks };
  };

  it('棄権しても9名大会の予定4回戦を維持する', async () => {
    const e = await create(9);
    await e.publish(await e.draft());
    expect((await e.snap()).event.lockedRounds).toBe(4);
    await ok(c.patch(e.path + '/players/' + e.players[0].id, { status: 'withdrawn', reason: 'test' }));
    expect((await e.snap()).event.lockedRounds).toBe(4);
  });

  const participantClients = async e => {
    const clients = new Map();
    for (let i = 0; i < e.players.length; i += 8) {
      await Promise.all(e.players.slice(i, i + 8).map(async p => {
        const client = new Client(base);
        await ok(client.post('/api/v1/player/join', { eventId: e.id, code: p.code }));
        clients.set(p.id, client);
      }));
    }
    return clients;
  };

  it('32卓の両者が同じ版から同時に一致報告すると、全卓が再送なしで確定する', async () => {
    const e = await create(64), clients = await participantClients(e);
    await e.publish(await e.draft());
    const s = await e.snap(), matches = s.matches;
    const reports = await Promise.all(matches.flatMap(m => [m.a, m.b].map(pid => {
      const body = { reason: m.table % 2 ? 'castle' : 'timeout', outcome: m.table % 2 ? 'B' : 'draw', matchVersion: m.version, idempotencyKey: key() };
      return clients.get(pid).post(`/api/v1/player/events/${e.id}/matches/${m.id}/reports`, body);
    })));
    expect(reports.every(r => r.status === 200), JSON.stringify(reports.filter(r => r.status !== 200))).toBe(true);
    expect(reports.filter(r => r.data.state === 'pending')).toHaveLength(32);
    expect(reports.filter(r => r.data.state === 'confirmed')).toHaveLength(32);
    const after = await e.snap();
    for (const m of after.matches) {
      expect(m.state).toBe('confirmed');
      expect(m.result).toMatchObject(m.table % 2 ? { reason: 'castle', outcome: 'B', scoreA: 1, scoreB: 10 } : { reason: 'timeout', outcome: 'draw', scoreA: 3, scoreB: 3 });
    }
    // 通信リトライ・二重クリックがあっても、報告や得点を増やさない。
    const m = matches[0], body = { reason: 'castle', outcome: 'B', matchVersion: m.version, idempotencyKey: key() };
    const [first, second] = await Promise.all([1, 2].map(() => clients.get(m.a).post(`/api/v1/player/events/${e.id}/matches/${m.id}/reports`, body)));
    expect(first.status).toBe(200); expect(second.data).toEqual(first.data);
    const backup = await ok(c.get(e.path + '/export'));
    expect(backup.tables.match_results).toHaveLength(32);
    expect(backup.tables.result_reports).toHaveLength(64);
    for (const match of matches) expect(backup.tables.result_reports.filter(r => r.match_id === match.id)).toHaveLength(2);
  });

  it('申告訂正を挟んだ古い画面は、訂正後と同じ内容でも自動承認しない', async () => {
    const e = await create(), clients = await participantClients(e);
    await e.publish(await e.draft());
    const m = (await e.snap()).matches[0];
    const path = `/api/v1/player/events/${e.id}/matches/${m.id}/reports`;
    const first = await ok(clients.get(m.a).post(path, { reason: 'castle', outcome: 'A', matchVersion: m.version }));
    const corrected = await ok(clients.get(m.a).post(path, { reason: 'resign', outcome: 'A', matchVersion: first.version }));
    for (const body of [
      { reason: 'resign', outcome: 'A', matchVersion: m.version },
      { reason: 'castle', outcome: 'A', matchVersion: m.version },
      { reason: 'resign', outcome: 'A', matchVersion: corrected.version + 1 },
    ]) expect((await clients.get(m.b).post(path, body)).status).toBe(409);
    expect((await e.snap()).matches[0].state).toBe('pending');
    expect((await ok(clients.get(m.b).post(path, { reason: 'resign', outcome: 'A', matchVersion: corrected.version }))).state).toBe('confirmed');
  });

  it('公開取消・再公開を挟んだ旧画面の一致報告も、再公開後の報告に合意させない', async () => {
    const e = await create(), clients = await participantClients(e);
    await e.publish(await e.draft());
    const old = (await e.snap()).matches[0];
    await ok(c.post(e.path + '/rounds/1/unpublish', { reason: '配置確認' }));
    const draft = (await e.snap()).rounds[0];
    await ok(c.post(e.path + '/rounds/1/publish', { draftVersion: draft.version, idempotencyKey: key() }));
    const current = (await e.snap()).matches[0];
    const path = `/api/v1/player/events/${e.id}/matches/${current.id}/reports`;
    await ok(clients.get(current.a).post(path, { reason: 'castle', outcome: 'A', matchVersion: current.version }));
    expect((await clients.get(current.b).post(path, { reason: 'castle', outcome: 'A', matchVersion: old.version })).status).toBe(409);
    expect((await e.snap()).matches[0].state).toBe('pending');
    expect((await ok(clients.get(current.b).post(path, { reason: 'castle', outcome: 'A', matchVersion: current.version }))).state).toBe('confirmed');
  });

  it('同時入力の勝敗・終了理由が異なる場合は上書きせず、最新内容の確認後だけ異議を受け付ける', async () => {
    const e = await create(4), clients = await participantClients(e);
    await e.publish(await e.draft());
    const matches = (await e.snap()).matches;
    for (const m of matches) {
      const path = `/api/v1/player/events/${e.id}/matches/${m.id}/reports`;
      const a = { reason: 'castle', outcome: 'A', matchVersion: m.version };
      const b = m.table === 1 ? { ...a, outcome: 'B' } : { ...a, reason: 'resign' };
      const responses = await Promise.all([clients.get(m.a).post(path, a), clients.get(m.b).post(path, b)]);
      expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
      const current = (await e.snap()).matches.find(x => x.id === m.id);
      expect(current.state).toBe('pending'); expect(current.reports).toHaveLength(1); expect(current.result).toBeNull();
      const loser = responses[0].status === 409 ? m.a : m.b;
      const input = loser === m.a ? a : b;
      expect((await ok(clients.get(loser).post(path, { ...input, matchVersion: current.version }))).state).toBe('disputed');
      expect((await e.snap()).matches.find(x => x.id === m.id).reports).toHaveLength(2);
    }
  });

  it('第1回戦の公開取消後に人数を増やすと、再公開時の人数から回戦数を決め直す', async () => {
    const e = await create(8);
    await e.publish(await e.draft());
    expect((await e.snap()).event.lockedRounds).toBe(3);
    // 公開中に設定を保存しても、自動（0）のまま残る
    await ok(c.patch(e.path, { plannedRounds: 0, tableCount: 32 }));
    expect((await e.snap()).event).toMatchObject({ plannedRounds: 0, lockedRounds: 3 });
    await ok(c.post(e.path + '/rounds/1/unpublish', { reason: 'test' }));
    expect((await e.snap()).event.lockedRounds).toBe(0);
    await ok(c.post(e.path + '/players', { players: Array.from({ length: 8 }, (_, i) => ({ name: '追加' + i })) }));
    await e.publish(await e.draft());
    expect((await e.snap()).event.lockedRounds).toBe(4);
  });

  it('旧形式の進行中大会を復元しても回戦数を固定し、途中終了の文面に予定数を表示する', async () => {
    const e = await create(9);
    await e.publish(await e.draft());
    const backup = await ok(c.get(e.path + '/export'));
    backup.schemaVersion = 1;
    delete backup.event.locked_rounds; delete backup.tables.event_timers; delete backup.competitors;
    const restored = await ok(c.post('/api/v1/admin/events/import', { backup, confirm: true }));
    const path = '/api/v1/admin/events/' + restored.eventId;
    const snap = () => ok(c.get(path + '/snapshot'));
    await ok(c.patch(path + '/players/' + restored.players[0].id, { status: 'withdrawn', reason: 'test' }));
    let s = await snap();
    expect(s.event.lockedRounds).toBe(4);
    for (const m of s.matches.filter(m => m.b)) await ok(c.put(path + '/matches/' + m.id + '/result', { matchVersion: m.version, reason: 'castle', outcome: 'A' }));
    await ok(c.post(path + '/rounds/1/close', e.ranks(await snap())));
    s = await snap();
    const r = await c.post(path + '/finish', e.ranks(s));
    expect(r.status).toBe(409);
    expect(r.data.error).toMatchObject({ code: 'rounds_remaining', message: expect.stringContaining('予定回戦数（4）') });
  });

  it('開始前に1名だけ残った大会を、ダイス決着を記録して終了できる', async () => {
    const e = await create(2, { tiebreakTop: 3 });
    await ok(c.patch(e.path + '/players/' + e.players[0].id, { status: 'withdrawn', reason: 'test' }));
    const s = await e.snap(), order = [e.players[1].id, e.players[0].id];
    expect((await c.post(e.path + '/finish', e.ranks(s))).data.error.code).toBe('decision_required');
    await ok(c.post(e.path + '/finish', e.ranks(s, [{ playerIds: order, order, rolls: [{ [order[0]]: 6, [order[1]]: 1 }], reason: 'ダイス' }])));
    expect((await e.snap()).event.state).toBe('finished');
  });

  it('古い下書き保存・削除、削除再作成による同じ版への上書きを拒否する', async () => {
    const e = await create();
    const first = await e.draft();
    const second = await e.draft();
    const old = { ...first.body, expectedVersion: first.result.version, expectedDraftId: first.result.roundId };
    expect((await c.put(e.path + '/rounds/1/draft', old)).status).toBe(409);
    expect((await c.del(e.path + '/rounds/1/draft', old)).status).toBe(409);
    await ok(c.del(e.path + '/rounds/1/draft', { expectedVersion: second.result.version, expectedDraftId: second.result.roundId }));
    await e.draft();
    expect((await c.put(e.path + '/rounds/1/draft', old)).status).toBe(409);
  });

  it('公開取消後も棄権者を含む対戦の再公開を拒否する', async () => {
    const e = await create(4);
    await e.publish(await e.draft());
    await ok(c.patch(e.path + '/players/' + e.players[0].id, { status: 'withdrawn', reason: 'test' }));
    await ok(c.post(e.path + '/rounds/1/unpublish', { reason: 'test' }));
    const s = await e.snap();
    expect((await c.post(e.path + '/rounds/1/publish', { draftVersion: s.rounds[0].version })).status).toBe(400);
    expect((await e.snap()).rounds[0].state).toBe('draft');
  });

  it('タイマーは大会ごとに永続化し、再取得・停止・再開と版の衝突を処理する', async () => {
    const a = await create(), b = await create();
    expect((await ok(c.get(a.path + '/timer'))).timer.version).toBe(0);
    const started = await ok(c.post(a.path + '/timer', { action: 'start', expectedVersion: 0 }));
    expect(started.timer.started_at).toBeTruthy();
    expect((await ok(c.get(b.path + '/timer'))).timer.started_at).toBeNull();
    expect((await c.post(a.path + '/timer', { action: 'pause', expectedVersion: 0 })).status).toBe(409);
    const paused = await ok(c.post(a.path + '/timer', { action: 'pause', expectedVersion: 1 }));
    expect(paused.timer.elapsed_ms).toBeGreaterThan(0);
    expect(paused.timer.started_at).toBeNull();
    expect((await ok(c.get(a.path + '/timer'))).timer).toEqual(paused.timer);
    const reset = await ok(c.post(a.path + '/timer', { action: 'reset', expectedVersion: 2, durationSeconds: 60, extensionSeconds: 0 }));
    expect(reset.timer).toMatchObject({ elapsed_ms: 0, duration_seconds: 60, extension_seconds: 0 });
    expect((await new Client(base).get(a.path + '/timer')).status).toBe(401);
    const p = new Client(base);
    await ok(p.post('/api/v1/player/join', { eventId: a.id, code: a.players[0].code }));
    expect((await p.post(a.path + '/timer', { action: 'start', expectedVersion: 3 })).status).toBe(401);
    expect((await c.post(a.path + '/timer', { action: 'reset', expectedVersion: 3, durationSeconds: -1 })).status).toBe(400);
    const backup = await ok(c.get(a.path + '/export'));
    const restored = await ok(c.post('/api/v1/admin/events/import', { backup, confirm: true }));
    expect((await ok(c.get('/api/v1/admin/events/' + restored.eventId + '/timer'))).timer).toMatchObject({ started_at: null, elapsed_ms: 0, duration_seconds: 60, extension_seconds: 0 });
  });

  it('再公開した順位は参加者の通常更新に反映し、ダイスの出目は復元後の選手IDに対応する', async () => {
    const e = await create(2, { tiebreakTop: 3 });
    await e.publish(await e.draft());
    let s = await e.snap(), m = s.matches[0];
    await ok(c.put(e.path + '/matches/' + m.id + '/result', { reason: 'castle', outcome: 'A', matchVersion: m.version }));
    await ok(c.post(e.path + '/rounds/1/close', e.ranks(await e.snap())));
    s = await e.snap(); m = s.matches[0];
    await ok(c.put(e.path + '/matches/' + m.id + '/result', { reason: 'timeout', outcome: 'draw', note: 'test', matchVersion: m.version }));
    s = await e.snap();
    const p = new Client(base);
    await ok(p.post('/api/v1/player/join', { eventId: e.id, code: e.players[0].code }));
    await ok(c.post(e.path + '/rankings', e.ranks(s)));
    const current = await ok(p.get('/api/v1/player/events/' + e.id + '/state?since=' + s.revision));
    expect(current.unchanged).not.toBe(true);
    expect(current.ranking.invalidated).toBe(false);
    const ids = e.players.map(x => x.id);
    const decisions = [{ playerIds: ids, order: ids, rolls: [{ [ids[0]]: 6, [ids[1]]: 2 }], reason: 'ダイス' }];
    await ok(c.post(e.path + '/finish', e.ranks(await e.snap(), decisions)));
    const exported = await ok(c.get(e.path + '/export'));
    const restored = await ok(c.post('/api/v1/admin/events/import', { backup: exported, confirm: true }));
    const res = await ok(c.get('/api/v1/admin/events/' + restored.eventId + '/snapshot'));
    const dec = res.decisions[0];
    expect(dec.playerIds.map(pid => dec.rolls[0][pid])).toEqual([6, 2]);
    expect(Object.keys(dec.rolls[0])).not.toContain(ids[0]);
  });

  it('名簿未連携の大会と参加者を案内し、終了後の関連付けを直すと集計できる', async () => {
    const e = await create();
    await e.publish(await e.draft());
    let s = await e.snap();
    const m = s.matches[0];
    await ok(c.put(e.path + '/matches/' + m.id + '/result', { reason: 'castle', outcome: 'A', matchVersion: m.version }));
    await ok(c.post(e.path + '/rounds/1/close', e.ranks(await e.snap())));
    await ok(c.post(e.path + '/finish', e.ranks(await e.snap())));
    const body = { name: '未連携から修復', points: [10, 7], eventIds: [e.id] };
    const before = await ok(c.get('/api/v1/admin/series'));
    const blocked = await c.post('/api/v1/admin/series', body);
    expect(blocked.status).toBe(409);
    expect(blocked.data.error.code).toBe('series_unlinked_players');
    expect(blocked.data.error.message).toContain('共通名簿へ未連携');
    expect(blocked.data.error.events[0].unlinkedPlayers).toHaveLength(2);
    expect(blocked.data.error.events[0].unlinkedPlayers[0]).toMatchObject({ id: e.players[0].id, name: 'P0', number: 1 });
    expect((await ok(c.get('/api/v1/admin/series'))).series).toHaveLength(before.series.length);
    let eligibility = (await ok(c.get('/api/v1/admin/series/events'))).events.find(x => x.id === e.id);
    expect(eligibility).toMatchObject({ state: 'finished', hasFinalRanking: true });
    expect(eligibility.unlinkedPlayers).toHaveLength(2);
    const { competitor } = await ok(c.post('/api/v1/admin/competitors', { name: '以前からの選手' }));
    await ok(c.put(e.path + '/players/' + e.players[0].id + '/competitor', { competitorId: competitor.id }));
    const linked = await ok(c.put(e.path + '/players/' + e.players[1].id + '/competitor', { createCompetitor: true }));
    s = await e.snap();
    expect(s.players.find(p => p.id === e.players[0].id).competitorId).toBe(competitor.id);
    expect(s.players.find(p => p.id === e.players[1].id)).toMatchObject({ name: 'P1', competitorId: linked.competitorId });
    expect((await ok(c.get('/api/v1/admin/competitors'))).competitors.find(p => p.id === linked.competitorId).name).toBe('P1');
    eligibility = (await ok(c.get('/api/v1/admin/series/events'))).events.find(x => x.id === e.id);
    expect(eligibility.unlinkedPlayers).toHaveLength(0);
    const series = await ok(c.post('/api/v1/admin/series', body));
    const data = await ok(c.get('/api/v1/admin/series/' + series.id));
    const { aggregateSeries } = await import('../../public/admin/engine/series.js');
    expect(aggregateSeries(data.rows, [10, 7]).map(p => p.points).sort((a, b) => a - b)).toEqual([7, 10]);
    expect((await new Client(base).get('/api/v1/admin/series/events')).status).toBe(401);
  });

  it('名簿の新規登録と関連付けは一括で行い、不正入力や重複選手を拒否する', async () => {
    const e = await create();
    const before = (await ok(c.get('/api/v1/admin/competitors'))).competitors.length;
    const path = e.path + '/players/' + e.players[0].id + '/competitor';
    for (const body of [{}, { createCompetitor: 'true' }, { createCompetitor: true, competitorId: 'wrong' }]) expect((await c.put(path, body)).status).toBe(400);
    expect((await c.put(e.path + '/players/missing/competitor', { createCompetitor: true })).status).toBe(404);
    expect((await ok(c.get('/api/v1/admin/competitors'))).competitors).toHaveLength(before);
    const linked = await ok(c.put(path, { createCompetitor: true }));
    const resend = await c.put(path, { createCompetitor: true });
    expect(resend.status).toBe(409); expect(resend.data.error.code).toBe('competitor_already_linked');
    const duplicate = await c.put(e.path + '/players/' + e.players[1].id + '/competitor', { competitorId: linked.competitorId });
    expect(duplicate.status).toBe(409);
    expect(duplicate.data.error.code).toBe('competitor_already_registered');
    expect((await ok(c.get('/api/v1/admin/competitors'))).competitors).toHaveLength(before + 1);
    expect((await e.snap()).players[1].competitorId).toBeNull();
  });

  it('集計対象の不存在・未終了・最終順位欠落を競合メッセージにせず案内する', async () => {
    const e = await create(1);
    await ok(c.put(e.path + '/players/' + e.players[0].id + '/competitor', { createCompetitor: true }));
    const body = { name: '条件試験', points: [10], eventIds: [e.id] };
    expect((await c.post('/api/v1/admin/series', body)).data.error.code).toBe('series_events_not_finished');
    expect((await c.post('/api/v1/admin/series', { ...body, eventIds: ['missing'] })).data.error.code).toBe('series_events_missing');
    await ok(c.post(e.path + '/finish', e.ranks(await e.snap())));
    const backup = await ok(c.get(e.path + '/export'));
    backup.tables.ranking_entries = [];
    backup.tables.ranking_snapshots = [];
    const restored = await ok(c.post('/api/v1/admin/events/import', { backup, confirm: true }));
    const eligibility = (await ok(c.get('/api/v1/admin/series/events'))).events.find(x => x.id === restored.eventId);
    expect(eligibility).toMatchObject({ state: 'finished', hasFinalRanking: false, unlinkedPlayers: [] });
    const result = await c.post('/api/v1/admin/series', { ...body, eventIds: [restored.eventId] });
    expect(result.status).toBe(409); expect(result.data.error.code).toBe('series_final_ranking_missing');
  });

  it('共通名簿から2大会に登録し、終了大会の順位ポイントを同名の別人ごとに集計する', async () => {
    const roster = [];
    for (let i = 0; i < 2; i++) roster.push((await ok(c.post('/api/v1/admin/competitors', { name: '同名選手' }))).competitor);
    const events = [];
    for (let i = 0; i < 2; i++) {
      const e = await create(0);
      const players = await ok(c.post(e.path + '/players', { players: roster.map(p => ({ competitorId: p.id })) }));
      expect(players.players).toHaveLength(2);
      expect((await c.post(e.path + '/players', { players: [{ competitorId: roster[0].id }] })).status).toBe(409);
      await e.publish(await e.draft());
      const s = await e.snap(), m = s.matches[0];
      const winner = s.players.find(p => p.competitorId === roster[i].id).id;
      await ok(c.put(e.path + '/matches/' + m.id + '/result', { reason: 'castle', outcome: m.a === winner ? 'A' : 'B', matchVersion: m.version }));
      await ok(c.post(e.path + '/rounds/1/close', e.ranks(await e.snap())));
      await ok(c.post(e.path + '/finish', e.ranks(await e.snap())));
      events.push(e.id);
    }
    const exported = await ok(c.get('/api/v1/admin/events/' + events[0] + '/export'));
    const restored = await ok(c.post('/api/v1/admin/events/import', { backup: exported, confirm: true }));
    const restoredSnap = await ok(c.get('/api/v1/admin/events/' + restored.eventId + '/snapshot'));
    expect(restoredSnap.players.map(p => p.competitorId).sort()).toEqual(roster.map(p => p.id).sort());
    const legacy = structuredClone(exported);
    legacy.schemaVersion = 1;
    delete legacy.tables.event_timers;
    delete legacy.competitors;
    for (const p of legacy.tables.players) delete p.competitor_id;
    expect((await c.post('/api/v1/admin/events/import', { backup: legacy, confirm: true })).status).toBe(201);
    const series = await ok(c.post('/api/v1/admin/series', { name: '年間', points: [10, 7], eventIds: events }));
    const data = await ok(c.get('/api/v1/admin/series/' + series.id));
    const { aggregateSeries } = await import('../../public/admin/engine/series.js');
    expect(aggregateSeries(data.rows, [10, 7]).map(p => [p.points, p.rank])).toEqual([[17, 1], [17, 1]]);
    expect((await c.post('/api/v1/admin/series', { name: '重複', points: [10], eventIds: [events[0], events[0]] })).status).toBe(400);
    expect((await c.post('/api/v1/admin/series', { name: '不正', points: [-1], eventIds: events })).status).toBe(400);
    const unfinished = await create();
    expect((await c.post('/api/v1/admin/series', { name: '未終了', points: [10], eventIds: [unfinished.id] })).status).toBe(409);
    expect((await new Client(base).get('/api/v1/admin/series/' + series.id)).status).toBe(401);
  });
});

describe('大会参加申込と承認', () => {
  const c = admin2;
  const ok = async p => { const r = await p; expect(r.status, JSON.stringify(r.data)).toBeLessThan(300); return r.data; };
  const token = () => crypto.randomUUID().replaceAll('-', '') + crypto.randomUUID().replaceAll('-', '');
  const state = (e, t, client = new Client(base)) => client.req('GET', `/api/v1/common/events/${e.id}/application`, undefined, { Authorization: 'Bearer ' + t });
  const apply = (e, t, name = '申込選手') => new Client(base).post(`/api/v1/common/events/${e.id}/applications`, { name, receiptToken: t });
  const create = async () => {
    const { id } = await ok(c.post('/api/v1/admin/events', { name: '申込試験', tiebreakTop: 0 }));
    const path = '/api/v1/admin/events/' + id;
    const snap = () => ok(c.get(path + '/snapshot'));
    const open = async value => ok(c.put(path + '/registration', { open: value, expectedVersion: (await snap()).registration.version }));
    return { id, path, snap, open };
  };

  it('申込ページを配信し、既定は受付停止、管理者だけ受付を開始できる', async () => {
    const e = await create();
    expect((await fetch(base + '/apply/?event=' + e.id)).status).toBe(200);
    const info = await ok(new Client(base).get(`/api/v1/common/events/${e.id}/registration`));
    expect(info.open).toBe(false);
    expect((await apply(e, token())).status).toBe(409);
    expect((await new Client(base).put(e.path + '/registration', { open: true, expectedVersion: 0 })).status).toBe(401);
    await e.open(true);
    expect((await ok(new Client(base).get(`/api/v1/common/events/${e.id}/registration`))).open).toBe(true);
    expect((await c.put(e.path + '/registration', { open: false, expectedVersion: 0 })).status).toBe(409);
    expect((await apply(e, token(), ' ')).status).toBe(400);
    expect((await apply(e, 'invalid')).status).toBe(400);
    expect((await apply(e, token(), 'x'.repeat(51))).status).toBe(400);
  });

  it('申込と再送では参加者を追加せず、申込だけの更新も管理端末へ通知する', async () => {
    const e = await create(); await e.open(true);
    const before = await e.snap(), t = token();
    const first = await ok(apply(e, t));
    expect(await ok(apply(e, t))).toEqual(first);
    expect((await apply(e, t, '別名')).status).toBe(409);
    const after = await e.snap();
    expect(after.players).toHaveLength(0);
    expect(after.applications).toHaveLength(1);
    expect(after.revision).toBe(before.revision);
    const update = await ok(c.get(e.path + '/snapshot?since=' + before.revision + '&draftVersions=' + encodeURIComponent(before.draftKey)));
    expect(update.unchanged).not.toBe(true);
    expect(update.applications[0].state).toBe('pending');
    const applicant = await ok(state(e, t));
    expect(applicant.code).toBeNull(); expect(applicant.player).toBeNull();
    expect((await new Client(base).req('POST', `/api/v1/common/events/${e.id}/application/claim`, {}, { Authorization: 'Bearer ' + t })).status).toBe(409);
    await e.open(false);
    expect((await apply(e, token())).status).toBe(409);
    expect(await ok(apply(e, t))).toEqual(first);
    await ok(c.post(`${e.path}/applications/${first.applicationId}/approve`));
    expect((await e.snap()).players).toHaveLength(1);
  });

  it('確認情報なし・他の申込者・他大会からは名前やコードを閲覧できない', async () => {
    const e = await create(), other = await create(); await e.open(true);
    const t = token(); await ok(apply(e, t, '本人だけの名前'));
    expect((await new Client(base).get(`/api/v1/common/events/${e.id}/application`)).status).toBe(401);
    expect((await new Client(base).get(`/api/v1/common/events/${e.id}/application?receiptToken=${t}`)).status).toBe(401);
    expect((await state(e, token())).status).toBe(404);
    expect((await state(other, t)).status).toBe(404);
    expect(JSON.stringify(await ok(new Client(base).get(`/api/v1/common/events/${e.id}/registration`)))).not.toContain('本人だけの名前');
  });

  it('2管理者が同時承認しても1名だけ追加し、本人がコードを受け取り対戦画面へログインできる', async () => {
    const e = await create(); await e.open(true);
    const t = token(), { applicationId } = await ok(apply(e, t));
    const approvePath = `${e.path}/applications/${applicationId}/approve`;
    expect((await new Client(base).post(approvePath)).status).toBe(401);
    const beforeRoster = (await ok(c.get('/api/v1/admin/competitors'))).competitors;
    const responses = await Promise.all([c, admin].map(client => client.post(approvePath, { createCompetitor: true })));
    expect(responses.filter(r => r.status === 201)).toHaveLength(1);
    expect(responses.every(r => [200, 201, 409].includes(r.status))).toBe(true);
    expect((await e.snap()).players).toHaveLength(1);
    const newRoster = (await ok(c.get('/api/v1/admin/competitors'))).competitors.filter(p => !beforeRoster.some(old => old.id === p.id));
    expect(newRoster).toHaveLength(1);
    expect(newRoster[0].name).toBe('申込選手');
    expect((await e.snap()).players[0].competitorId).toBe(newRoster[0].id);
    expect((await c.post(approvePath)).status).toBe(200);
    expect((await ok(c.get('/api/v1/admin/competitors'))).competitors).toHaveLength(beforeRoster.length + 1);
    const own = await ok(state(e, t));
    expect(own.code).toBe(responses.find(r => r.status === 201).data.player.code);
    expect(own.application.state).toBe('approved');
    const client = new Client(base);
    const claim = await client.req('POST', `/api/v1/common/events/${e.id}/application/claim`, {}, { Authorization: 'Bearer ' + t });
    expect(claim.status).toBe(200);
    expect(claim.headers.get('set-cookie')).toMatch(/HttpOnly; Secure; SameSite=Strict/);
    expect((await client.get(`/api/v1/player/events/${e.id}/state`)).status).toBe(200);
    expect((await client.post(approvePath)).status).toBe(401);
    const anotherDevice = new Client(base);
    expect((await anotherDevice.post('/api/v1/player/join', { eventId: e.id, code: own.code })).status).toBe(200);
    await ok(c.post(`${e.path}/players/${(await e.snap()).players[0].id}/reissue-code`));
    expect((await ok(state(e, t))).credentialUnavailable).toBe(true);
    expect((await ok(state(e, t))).code).toBeNull();
    expect((await client.req('POST', `/api/v1/common/events/${e.id}/application/claim`, {}, { Authorization: 'Bearer ' + t })).status).toBe(409);
  });

  it('見送り理由は本人に表示され、参加者登録・後からの承認は行われない', async () => {
    const e = await create(); await e.open(true);
    const t = token(), { applicationId } = await ok(apply(e, t));
    await ok(c.post(`${e.path}/applications/${applicationId}/reject`, { note: '定員の都合' }));
    const own = await ok(state(e, t));
    expect(own.application).toMatchObject({ state: 'rejected', note: '定員の都合' });
    expect((await e.snap()).players).toHaveLength(0);
    expect((await c.post(`${e.path}/applications/${applicationId}/approve`)).status).toBe(409);
  });

  it('64名上限直前に別々の申込を同時承認しても定員を超えない', async () => {
    const e = await create(); await e.open(true);
    await ok(c.post(e.path + '/players', { players: Array.from({ length: 63 }, (_, i) => ({ name: '既存' + i })) }));
    const ids = await Promise.all([token(), token()].map(async t => (await ok(apply(e, t))).applicationId));
    const beforeRoster = (await ok(c.get('/api/v1/admin/competitors'))).competitors;
    const responses = await Promise.all(ids.map(id => c.post(`${e.path}/applications/${id}/approve`, { createCompetitor: true })));
    expect(responses.map(r => r.status).sort()).toEqual([201, 409]);
    const s = await e.snap();
    expect(s.players).toHaveLength(64);
    expect(s.applications.filter(a => a.state === 'approved')).toHaveLength(1);
    expect(s.applications.filter(a => a.state === 'pending')).toHaveLength(1);
    expect((await ok(c.get('/api/v1/admin/competitors'))).competitors).toHaveLength(beforeRoster.length + 1);
    const pending = s.applications.find(a => a.state === 'pending');
    expect((await c.post(`${e.path}/applications/${pending.id}/approve`, { createCompetitor: true })).status).toBe(409);
    expect((await ok(c.get('/api/v1/admin/competitors'))).competitors).toHaveLength(beforeRoster.length + 1);
  });

  it('名簿の新規登録と既存選手の指定を混在させず、同名の別人を自動で統合しない', async () => {
    const e = await create(); await e.open(true);
    const name = '同名の申込選手';
    const { competitor } = await ok(c.post('/api/v1/admin/competitors', { name }));
    const { applicationId } = await ok(apply(e, token(), name));
    const path = `${e.path}/applications/${applicationId}/approve`;
    for (const body of [{ createCompetitor: 'true' }, { createCompetitor: true, competitorId: competitor.id }, { competitorId: false }]) {
      expect((await c.post(path, body)).status).toBe(400);
    }
    expect((await e.snap()).players).toHaveLength(0);
    const approved = await ok(c.post(path, { createCompetitor: true }));
    const player = (await e.snap()).players.find(p => p.id === approved.player.id);
    expect(player.competitorId).not.toBe(competitor.id);
    expect((await ok(c.get('/api/v1/admin/competitors'))).competitors.find(p => p.id === player.competitorId).name).toBe(name);
  });

  it('申込履歴を復元し、確認用の秘密を含めず、復元先の受付は閉じる', async () => {
    const e = await create(); await e.open(true);
    const t = token(), { applicationId } = await ok(apply(e, t));
    await ok(c.post(`${e.path}/applications/${applicationId}/approve`));
    await ok(apply(e, token(), '未承認'));
    const exported = await ok(c.get(e.path + '/export'));
    expect(exported.tables.applications).toHaveLength(2);
    expect(JSON.stringify(exported)).not.toContain(t);
    expect(JSON.stringify(exported)).not.toContain('receipt_hash');
    const restored = await ok(c.post('/api/v1/admin/events/import', { backup: exported, confirm: true }));
    const s = await ok(c.get(`/api/v1/admin/events/${restored.eventId}/snapshot`));
    expect(s.registration.open).toBe(false);
    expect(s.applications.map(a => a.state).sort()).toEqual(['approved', 'pending']);
    expect(s.applications.find(a => a.state === 'approved').playerId).toBe(s.players[0].id);
    expect((await state({ id: restored.eventId }, t)).status).toBe(404);
    // 復元した保留申込も運営が承認し、コードを本人へ渡せる。
    const approved = await ok(c.post(`/api/v1/admin/events/${restored.eventId}/applications/${s.applications.find(a => a.state === 'pending').id}/approve`));
    expect(approved.player.code).toMatch(/^[2-9A-Z]{5}-[2-9A-Z]{5}$/);
  });

  it('申込から登録した参加者の削除は承認を取り消し、旧確認情報では入場できない', async () => {
    const e = await create(); await e.open(true);
    const t = token(), { applicationId } = await ok(apply(e, t));
    const approved = await ok(c.post(`${e.path}/applications/${applicationId}/approve`));
    await ok(c.del(e.path + '/players/' + approved.player.id));
    expect((await e.snap()).players).toHaveLength(0);
    expect((await ok(state(e, t))).application.state).toBe('rejected');
  });

  it('大会開始後の承認は途中参加の確認を必要とする', async () => {
    const e = await create(); await e.open(true);
    const { applicationId } = await ok(apply(e, token()));
    await ok(c.post(e.path + '/players', { players: [{ name: 'A' }, { name: 'B' }] }));
    const s = await e.snap();
    const gen = generatePairings({ players: s.players, matches: [], roundNumber: 1, seed: 1 });
    const d = await ok(c.put(e.path + '/rounds/1/draft', { ...gen, sourceRevision: s.revision, expectedVersion: 0, expectedDraftId: null }));
    await ok(c.post(e.path + '/rounds/1/publish', { draftVersion: d.version }));
    const path = `${e.path}/applications/${applicationId}/approve`;
    const r = await c.post(path, { confirmLate: false });
    expect([r.status, r.data.error.code]).toEqual([409, 'late_entry_confirmation']);
    await ok(c.post(path, { confirmLate: true }));
  });

  it('終了した大会は新規申込・承認・受付開始を拒否する', async () => {
    const e = await create(); await e.open(true);
    const { applicationId } = await ok(apply(e, token()));
    await ok(c.post(e.path + '/players', { players: [{ name: '優勝者' }] }));
    const s = await e.snap();
    await ok(c.post(e.path + '/finish', { sourceRevision: s.revision, ranking: { entries: toSnapshotEntries(computeStandings(s, { cutoff: 0 })) } }));
    expect((await ok(new Client(base).get(`/api/v1/common/events/${e.id}/registration`))).open).toBe(false);
    expect((await apply(e, token())).status).toBe(409);
    expect((await c.post(`${e.path}/applications/${applicationId}/approve`)).status).toBe(409);
    expect((await c.put(e.path + '/registration', { open: true, expectedVersion: (await e.snap()).registration.version })).status).toBe(409);
  });

  it('承認時に共通名簿へ関連付け、古い組み合わせ下書きの公開を拒否する', async () => {
    const e = await create(); await e.open(true);
    await ok(c.post(e.path + '/players', { players: [{ name: '既存A' }, { name: '既存B' }] }));
    const s = await e.snap();
    const gen = generatePairings({ players: s.players, matches: [], roundNumber: 1, seed: 1 });
    const draft = await ok(c.put(e.path + '/rounds/1/draft', { ...gen, sourceRevision: s.revision, expectedVersion: 0, expectedDraftId: null }));
    const { competitor } = await ok(c.post('/api/v1/admin/competitors', { name: '共通名簿の選手' }));
    const { applicationId } = await ok(apply(e, token(), '大会用の名前'));
    const approved = await ok(c.post(`${e.path}/applications/${applicationId}/approve`, { competitorId: competitor.id }));
    const player = (await e.snap()).players.find(p => p.id === approved.player.id);
    expect(player).toMatchObject({ name: '大会用の名前', competitorId: competitor.id });
    expect((await c.post(e.path + '/rounds/1/publish', { draftVersion: draft.version })).status).toBe(409);
  });
});
