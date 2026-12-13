// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// テスト環境専用。既存管理者を変更せず、一時管理者と固有名の試験データを作成・削除する。
import assert from 'node:assert/strict';
import { randomUUID, randomBytes, pbkdf2Sync } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { performance } from 'node:perf_hooks';
import { Client, key } from '../tests/e2e/client.js';
import { generatePairings } from '../public/admin/engine/pairing.js';
import { computeStandings, toSnapshotEntries } from '../public/admin/engine/standings.js';
import { aggregateSeries } from '../public/admin/engine/series.js';

if (process.env.TCG_REMOTE_TEST !== '1' || !process.env.TCG_TEST_URL) throw new Error('TCG_REMOTE_TEST=1 と TCG_TEST_URL を明示してください');
const base = new URL(process.env.TCG_TEST_URL).origin;
if (!base.startsWith('https://')) throw new Error('HTTPSのテスト環境が必要です');
const runId = randomUUID();
const prefix = 'CF-test-' + runId + '-';
const dir = process.env.TCG_TEST_ARTIFACTS || `.wrangler/cloudflare-tests/${runId}`;
mkdirSync(dir, { recursive: true });
const adminId = randomUUID(), username = 'cf-test-' + runId;
const password = randomBytes(24).toString('base64url'), salt = randomBytes(16);
const hash = pbkdf2Sync(password, salt, 50000, 32, 'sha256').toString('hex');
const sqlQuote = s => "'" + s.replaceAll("'", "''") + "'";
const selectEvents = `SELECT id FROM events WHERE name LIKE ${sqlQuote(prefix + '%')}`;
const selectSeries = `SELECT id FROM ranking_series WHERE name LIKE ${sqlQuote(prefix + '%')}`;
const cleanup = [
  `DELETE FROM series_events WHERE series_id IN (${selectSeries})`,
  `DELETE FROM ranking_series WHERE id IN (${selectSeries})`,
  `DELETE FROM ranking_entries WHERE snapshot_id IN (SELECT id FROM ranking_snapshots WHERE event_id IN (${selectEvents}))`,
  ...['ranking_snapshots', 'result_reports', 'match_results'].map(t => `DELETE FROM ${t} WHERE event_id IN (${selectEvents})`),
  `DELETE FROM match_seats WHERE round_id IN (SELECT id FROM rounds WHERE event_id IN (${selectEvents}))`,
  ...['matches', 'rounds', 'penalties', 'ranking_decisions', 'participant_credentials', 'event_timers', 'applications', 'event_registrations'].map(t => `DELETE FROM ${t} WHERE event_id IN (${selectEvents})`),
  `DELETE FROM sessions WHERE event_id IN (${selectEvents}) OR subject_id = ${sqlQuote(adminId)}`,
  `DELETE FROM players WHERE event_id IN (${selectEvents})`,
  `DELETE FROM audit_logs WHERE event_id IN (${selectEvents}) OR actor_id = ${sqlQuote(adminId)}`,
  `DELETE FROM idempotency_keys WHERE EXISTS (SELECT 1 FROM events WHERE name LIKE ${sqlQuote(prefix + '%')} AND instr(idempotency_keys.scope, events.id) > 0)`,
  `DELETE FROM events WHERE id IN (${selectEvents})`,
  `DELETE FROM competitors WHERE name LIKE ${sqlQuote(prefix + '%')}`,
  `DELETE FROM admin_accounts WHERE id = ${sqlQuote(adminId)}`,
].join(';\n') + ';\n';
writeFileSync(dir + '/cleanup-' + runId + '.sql', cleanup);
writeFileSync(dir + '/temporary-admin-' + runId + '.sql', `INSERT INTO admin_accounts(id, username, password_hash, password_salt, password_iterations, created_at) VALUES (${[adminId, username, hash, salt.toString('base64')].map(sqlQuote).join(',')},50000,${sqlQuote(new Date().toISOString())});`);
const manifest = { runId, base, prefix, adminId, username, password };
writeFileSync(dir + '/test-session.json', JSON.stringify(manifest));
function d1(file) {
  const result = spawnSync(process.execPath, ['node_modules/wrangler/bin/wrangler.js', 'd1', 'execute', 'DB', '--remote', '--file', file, '--yes', '--json'], { encoding: 'utf8', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } });
  if (result.status !== 0) throw new Error('D1処理失敗 ' + (result.stderr || result.stdout).slice(-1000));
}
const results = [], requests = [];
const rawFetch = globalThis.fetch;
globalThis.fetch = async (url, options = {}) => {
  const start = performance.now();
  const response = await rawFetch(url, { ...options, signal: AbortSignal.timeout(30000) });
  requests.push({ path: new URL(url).pathname.replace(/[0-9a-f]{8}-[0-9a-f-]{27,}/g, ':id'), method: options.method ?? 'GET', status: response.status, ms: Math.round(performance.now() - start) });
  return response;
};
const admin = new Client(base), admin2 = new Client(base);
const ok = async promise => { const r = await promise; assert.ok(r.status < 300, `HTTP ${r.status}: ${JSON.stringify(r.data).slice(0, 300)}`); return r.data; };
const expectStatus = async (promise, status) => { const r = await promise; assert.equal(r.status, status, JSON.stringify(r.data).slice(0, 300)); return r.data; };
async function test(name, fn) {
  const start = performance.now();
  await fn();
  results.push({ name, status: 'passed', ms: Math.round(performance.now() - start) });
  console.log('PASS ' + name);
}
async function create(count, suffix, options = {}) {
  const { id } = await ok(admin.post('/api/v1/admin/events', { name: prefix + suffix, tiebreakTop: 0, ...options }));
  const path = '/api/v1/admin/events/' + id;
  const players = count ? (await ok(admin.post(path + '/players', { players: Array.from({ length: count }, (_, i) => ({ name: '選手' + (i + 1) })) }))).players : [];
  const snapshot = () => ok(admin.get(path + '/snapshot'));
  const ranking = (s, decisions = []) => ({ sourceRevision: s.revision, ranking: { entries: toSnapshotEntries(computeStandings({ ...s, matches: s.matches.filter(m => !m.draft), decisions }, { cutoff: s.event.tiebreakTop })) }, decisions, idempotencyKey: key() });
  const save = async (n = 1) => {
    const s = await snapshot(), old = s.rounds.find(r => r.number === n);
    const gen = generatePairings({ players: s.players, matches: s.matches.filter(m => !m.draft), roundNumber: n, seed: n });
    const body = { ...gen, sourceRevision: s.revision, expectedVersion: old?.version ?? 0, expectedDraftId: old?.id ?? null, rematchApproved: true };
    return { body, data: await ok(admin.put(path + '/rounds/' + n + '/draft', body)) };
  };
  const publish = (d, n = 1) => ok(admin.post(path + '/rounds/' + n + '/publish', { draftVersion: d.data.version, idempotencyKey: key() }));
  return { id, path, players, snapshot, ranking, save, publish };
}
let cleanupPassed = false, failure;
try {
  d1(dir + '/temporary-admin-' + runId + '.sql');
  await test('HTTPS配信・バージョン・静的画面', async () => {
    const info = await ok(new Client(base).get('/api/v1/common/server-info'));
    assert.equal(info.appVersion, '0.3.3'); assert.equal(info.schemaVersion, 3);
    for (const path of ['/', '/admin/', '/player/', '/vendor/qrcode.mjs', '/admin/views/timer.js', '/admin/views/series.js']) assert.equal((await fetch(base + path)).status, 200);
    for (const path of ['/', '/admin/', '/player/', '/apply/', '/legal/']) {
      const res = await fetch(base + path);
      assert.equal(res.status, 200);
      assert.ok((await res.text()).includes('aria-label="ライセンス情報"'));
    }
    for (const [source, target] of [['COPYING', 'COPYING.txt'], ['COPYING.LESSER', 'COPYING.LESSER.txt'], ['THIRD_PARTY_NOTICES.md', 'THIRD_PARTY_NOTICES.txt']]) {
      const res = await fetch(base + '/legal/' + target);
      assert.equal(res.status, 200);
      assert.equal(await res.text(), readFileSync(new URL('../' + source, import.meta.url), 'utf8'));
    }
    const matching = await fetch(base + '/vendor/networkx-matching.js');
    assert.equal(matching.status, 200);
    assert.ok((await matching.text()).includes('SPDX-License-Identifier: BSD-3-Clause'));
  });
  await test('既定5万回PBKDF2の管理者ログイン・セッション', async () => {
    for (const c of [admin, admin2]) await ok(c.post('/api/v1/admin/login', { username, password }));
    assert.equal((await ok(admin.get('/api/v1/admin/me'))).admin.username, username);
  });
  await test('申込URL・受付開始・名前登録・承認・本人の対戦画面ログイン', async () => {
    const e = await create(0, 'applications');
    assert.equal((await fetch(base + '/apply/?event=' + e.id)).status, 200);
    await ok(admin.put(e.path + '/registration', { open: true, expectedVersion: 0 }));
    const token = randomBytes(32).toString('hex');
    const publicClient = new Client(base);
    const { applicationId } = await ok(publicClient.post('/api/v1/common/events/' + e.id + '/applications', { name: prefix + '申込', receiptToken: token }));
    assert.equal((await e.snapshot()).players.length, 0);
    await expectStatus(publicClient.post(e.path + '/applications/' + applicationId + '/approve'), 401);
    await ok(admin.post(e.path + '/applications/' + applicationId + '/approve', { createCompetitor: true }));
    const player = (await e.snapshot()).players[0];
    const roster = (await ok(admin.get('/api/v1/admin/competitors'))).competitors;
    assert.equal(roster.find(p => p.id === player.competitorId)?.name, prefix + '申込');
    const headers = { Authorization: 'Bearer ' + token };
    const status = await ok(publicClient.req('GET', '/api/v1/common/events/' + e.id + '/application', undefined, headers));
    assert.equal(status.application.state, 'approved'); assert.ok(status.code);
    await ok(publicClient.req('POST', '/api/v1/common/events/' + e.id + '/application/claim', {}, headers));
    await ok(publicClient.get('/api/v1/player/events/' + e.id + '/state'));
    await expectStatus(new Client(base).get('/api/v1/common/events/' + e.id + '/application'), 401);
  });
  const a = await create(9, 'nine');
  await test('並行大会・旧下書きの上書きと削除拒否', async () => {
    await create(0, 'parallel');
    const one = await a.save(), two = await a.save();
    const stale = { ...one.body, expectedVersion: one.data.version, expectedDraftId: one.data.roundId };
    await expectStatus(admin2.put(a.path + '/rounds/1/draft', stale), 409);
    await expectStatus(admin2.del(a.path + '/rounds/1/draft', stale), 409);
    const published = await Promise.all([admin, admin2].map(c => c.post(a.path + '/rounds/1/publish', { draftVersion: two.data.version, idempotencyKey: key() })));
    assert.deepEqual(published.map(r => r.status).sort(), [200, 409]);
  });
  await test('棄権後の4回戦維持・取消後の不正再公開拒否', async () => {
    await ok(admin.patch(a.path + '/players/' + a.players[0].id, { status: 'withdrawn', reason: 'test' }));
    assert.equal((await a.snapshot()).event.lockedRounds, 4);
    await ok(admin.post(a.path + '/rounds/1/unpublish', { reason: 'test' }));
    await expectStatus(admin.post(a.path + '/rounds/1/publish', { draftVersion: (await a.snapshot()).rounds[0].version }), 400);
  });
  await test('タイマーの開始・永続化・停止・競合・大会分離', async () => {
    const t = await ok(admin.post(a.path + '/timer', { action: 'start', expectedVersion: 0 }));
    assert.ok(t.timer.started_at);
    await expectStatus(admin2.post(a.path + '/timer', { action: 'pause', expectedVersion: 0 }), 409);
    const p = await ok(admin2.post(a.path + '/timer', { action: 'pause', expectedVersion: 1 }));
    assert.ok(p.timer.elapsed_ms > 0); assert.equal(p.timer.started_at, null);
    assert.deepEqual((await ok(admin.get(a.path + '/timer'))).timer, p.timer);
  });
  const small = await create(2, 'ranking-dice', { tiebreakTop: 3 });
  const p = new Client(base);
  await test('認可・CSRF・参加者の大会所属とコード認証', async () => {
    await expectStatus(new Client(base).get(small.path + '/snapshot'), 401);
    const evil = new Client(base, { origin: 'https://example.org' }); evil.cookies = new Map(admin.cookies);
    await expectStatus(evil.post('/api/v1/admin/events', { name: prefix + 'evil' }), 403);
    await ok(p.post('/api/v1/player/join', { eventId: small.id, code: small.players[0].code }));
    await expectStatus(p.get(a.path + '/snapshot'), 401);
    await expectStatus(p.get('/api/v1/player/events/' + a.id + '/state'), 403);
    assert.equal((await ok(admin.get(small.path + '/timer'))).timer.version, 0);
  });
  await test('結果訂正・順位再公開の通常同期・JSONのダイス復元', async () => {
    await small.publish(await small.save());
    let s = await small.snapshot(), m = s.matches[0];
    await ok(admin.put(small.path + '/matches/' + m.id + '/result', { matchVersion: m.version, reason: 'castle', outcome: 'A' }));
    await ok(admin.post(small.path + '/rounds/1/close', small.ranking(await small.snapshot())));
    s = await small.snapshot(); m = s.matches[0];
    await ok(admin.put(small.path + '/matches/' + m.id + '/result', { matchVersion: m.version, reason: 'timeout', outcome: 'draw', note: 'test' }));
    s = await small.snapshot();
    await ok(admin.post(small.path + '/rankings', small.ranking(s)));
    const state = await ok(p.get('/api/v1/player/events/' + small.id + '/state?since=' + s.revision));
    assert.notEqual(state.unchanged, true); assert.equal(state.ranking.invalidated, false);
    const ids = small.players.map(x => x.id), decisions = [{ playerIds: ids, order: ids, rolls: [{ [ids[0]]: 6, [ids[1]]: 2 }], reason: 'test' }];
    await ok(admin.post(small.path + '/finish', small.ranking(await small.snapshot(), decisions)));
    const backup = await ok(admin.get(small.path + '/export'));
    const restored = await ok(admin.post('/api/v1/admin/events/import', { backup, confirm: true }));
    const snapshot = await ok(admin.get('/api/v1/admin/events/' + restored.eventId + '/snapshot'));
    assert.deepEqual(snapshot.decisions[0].playerIds.map(id => snapshot.decisions[0].rolls[0][id]), [6, 2]);
  });
  await test('総合ランキングの未連携案内・新規名簿への関連付け・再集計', async () => {
    const e = await create(0, 'series-unlinked');
    const player = (await ok(admin.post(e.path + '/players', { players: [{ name: prefix + '未' }] }))).players[0];
    await ok(admin.post(e.path + '/finish', e.ranking(await e.snapshot())));
    const body = { name: prefix + 'repaired', points: [10], eventIds: [e.id] };
    const blocked = await expectStatus(admin.post('/api/v1/admin/series', body), 409);
    assert.equal(blocked.error.code, 'series_unlinked_players');
    assert.equal(blocked.error.events[0].unlinkedPlayers[0].id, player.id);
    const status = (await ok(admin.get('/api/v1/admin/series/events'))).events.find(x => x.id === e.id);
    assert.equal(status.hasFinalRanking, true); assert.equal(status.unlinkedPlayers.length, 1);
    const linked = await ok(admin.put(e.path + '/players/' + player.id + '/competitor', { createCompetitor: true }));
    assert.equal((await expectStatus(admin.put(e.path + '/players/' + player.id + '/competitor', { createCompetitor: true }), 409)).error.code, 'competitor_already_linked');
    assert.equal((await ok(admin.get('/api/v1/admin/series/events'))).events.find(x => x.id === e.id).unlinkedPlayers.length, 0);
    const series = await ok(admin.post('/api/v1/admin/series', body));
    const data = await ok(admin.get('/api/v1/admin/series/' + series.id));
    assert.equal(data.rows.length, 1); assert.equal(data.rows[0].competitorId, linked.competitorId);
    assert.equal(aggregateSeries(data.rows, [10])[0].points, 10);
  });
  await test('共通名簿・2大会の順位ポイント・同名選手の区別', async () => {
    const roster = [];
    for (let i = 0; i < 2; i++) roster.push((await ok(admin.post('/api/v1/admin/competitors', { name: prefix + 'same' }))).competitor);
    const eventIds = [];
    for (let i = 0; i < 2; i++) {
      const e = await create(0, 'series-' + i);
      await ok(admin.post(e.path + '/players', { players: roster.map(x => ({ competitorId: x.id })) }));
      await e.publish(await e.save());
      const s = await e.snapshot(), m = s.matches[0], winner = s.players.find(x => x.competitorId === roster[i].id).id;
      await ok(admin.put(e.path + '/matches/' + m.id + '/result', { matchVersion: m.version, reason: 'castle', outcome: m.a === winner ? 'A' : 'B' }));
      await ok(admin.post(e.path + '/rounds/1/close', e.ranking(await e.snapshot())));
      await ok(admin.post(e.path + '/finish', e.ranking(await e.snapshot())));
      eventIds.push(e.id);
    }
    const series = await ok(admin.post('/api/v1/admin/series', { name: prefix + 'series', points: [10, 7], eventIds }));
    const data = await ok(admin.get('/api/v1/admin/series/' + series.id));
    assert.deepEqual(aggregateSeries(data.rows, [10, 7]).map(x => [x.points, x.rank]), [[17, 1], [17, 1]]);
  });
  await test('64名・32卓・6回戦・同時報告・冪等承認・最終確定', async () => {
    const e = await create(64, 'load64');
    const clients = new Map();
    for (let i = 0; i < 64; i += 8) await Promise.all(e.players.slice(i, i + 8).map(async x => { const c = new Client(base); await ok(c.post('/api/v1/player/join', { eventId: e.id, code: x.code })); clients.set(x.id, c); }));
    const rounds = [];
    for (let n = 1; n <= 6; n++) {
      await e.publish(await e.save(n), n);
      let s = await e.snapshot();
      const matches = s.matches.filter(m => m.roundNumber === n);
      const submissions = matches.flatMap(m => [m.a, m.b].map(pid => ({ client: clients.get(pid), path: '/api/v1/player/events/' + e.id + '/matches/' + m.id + '/reports', body: { reason: 'castle', outcome: 'A', matchVersion: m.version, idempotencyKey: key() } })));
      const reports = await Promise.all(submissions.map(x => x.client.post(x.path, x.body)));
      assert.ok(reports.every(r => r.status === 200), JSON.stringify(reports.filter(r => r.status !== 200).map(r => ({ status: r.status, data: r.data }))));
      assert.equal(reports.filter(r => r.data.state === 'pending').length, 32);
      assert.equal(reports.filter(r => r.data.state === 'confirmed').length, 32);
      s = await e.snapshot();
      const current = s.matches.filter(m => m.roundNumber === n);
      assert.ok(current.every(m => m.state === 'confirmed'));
      const first = submissions[0];
      assert.deepEqual(await ok(first.client.post(first.path, first.body)), reports[0].data);
      await ok(admin.post(e.path + '/rounds/' + n + '/close', e.ranking(await e.snapshot())));
      rounds.push({ round: n, success: 64, expectedConflict: 0 });
    }
    const s = await e.snapshot();
    assert.equal(s.matches.filter(m => m.state === 'confirmed').length, 192);
    assert.equal(e.ranking(s).ranking.entries.reduce((sum, x) => sum + x.points, 0), 2112);
    await ok(admin.post(e.path + '/finish', e.ranking(s)));
    const backup = await ok(admin.get(e.path + '/export'));
    assert.equal(backup.tables.match_results.length, 192);
    assert.equal(backup.tables.result_reports.length, 384);
    for (const m of s.matches) assert.equal(backup.tables.result_reports.filter(r => r.match_id === m.id).length, 2);
    await ok(admin.post('/api/v1/admin/events/import', { backup, confirm: true }));
    manifest.rounds = rounds;
  });
} catch (e) {
  failure = e;
  console.error('FAIL ' + e.message);
} finally {
  try { d1(dir + '/cleanup-' + runId + '.sql'); cleanupPassed = true; console.log('PASS 一時管理者・試験データの削除'); }
  catch (e) { console.error('CLEANUP FAILED ' + e.message); failure ??= e; }
  const times = requests.map(x => x.ms).sort((a, b) => a - b);
  const report = { runId, base, testedAt: new Date().toISOString(), results, failure: failure?.message ?? null, cleanupPassed, requestCount: requests.length, p50ms: times[Math.floor(times.length * .5)], p95ms: times[Math.floor(times.length * .95)], maxMs: times.at(-1), statuses: Object.fromEntries([...new Set(requests.map(x => x.status))].map(s => [s, requests.filter(x => x.status === s).length])), rounds: manifest.rounds ?? [], requests };
  writeFileSync(dir + '/remote-test-results.json', JSON.stringify(report, null, 2));
  console.log(JSON.stringify({ passed: results.length, failure: report.failure, cleanupPassed, requests: requests.length, p95ms: report.p95ms, statuses: report.statuses }));
  console.log('Artifacts ' + dir);
}
if (failure) process.exitCode = 1;
