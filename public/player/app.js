// Copyright (C) 2026 g-xtort
// SPDX-License-Identifier: LGPL-3.0-or-later
// 対戦者画面：個別コードで本人認証 → 自分の卓番号・相手・結果報告／承認・履歴・公開順位。
// マッチングエンジンは搭載しない。サーバから公開情報だけを取得する。
import { ApiError, Poller, get, newKey, post } from '../shared/api.js';
import { REASONS, computeScores, reasonLabel } from '../shared/rules.js';
import { badge, dialog, fmtTime, h, mount, toast } from '../shared/ui.js';

const root = document.getElementById('app');
const params = new URLSearchParams(location.search);
let eventId = params.get('event');
let eventInfo = null;
let state = null;
let tab = 'home';
let lastFetch = null;
let fetchError = null;
let rankings = null;
let rankingKey = null;
let pairings = null;
let poller = null;
let pairingsLoading = false;
let rankingsLoading = false;

async function boot() {
  try {
    if (!eventId) {
      const listing = await get('/common/events');
      if (listing.events.length > 1) {
        mount(root, h('main', { class: 'narrow' }, h('h1', {}, '参加する大会を選択'), listing.events.map(e => h('p', {}, h('a', { href: '?event=' + encodeURIComponent(e.id) }, e.name + (e.state === 'finished' ? '（終了）' : ''))))));
        return;
      }
      const cur = { event: listing.events[0] };
      if (!cur.event) return renderMessage('大会がまだ作成されていません', '運営から案内されたURLを開いてください。');
      eventId = cur.event.id;
      history.replaceState(null, '', `?event=${encodeURIComponent(eventId)}`);
    }
    eventInfo = (await get(`/common/events/${encodeURIComponent(eventId)}`)).event;
  } catch (e) {
    return renderMessage('大会情報を取得できません', e.message, true);
  }
  document.title = `${eventInfo.name}｜参加者`;
  try {
    await fetchState(true);
  } catch (e) {
    if (e instanceof ApiError && (e.status === 401 || e.status === 403)) return renderJoin();
    return renderMessage('接続できません', e.message, true);
  }
  startPolling();
}

async function fetchState(full = false) {
  const q = !full && state ? `?since=${state.revision}` : '';
  const data = await get(`/player/events/${encodeURIComponent(eventId)}/state${q}`);
  lastFetch = new Date();
  fetchError = null;
  if (!data.unchanged) {
    state = data;
    // 大会終了後は自動更新を止める（手動更新は可能）
    if (poller) poller.setInterval(state.event.state === 'finished' ? 0 : 30000);
  }
  render();
}

function startPolling() {
  if (poller) return;
  poller = new Poller(() => fetchState(), {
    interval: state?.event.state === 'finished' ? 0 : 30000,
    onError: (e) => {
      fetchError = e;
      if (e instanceof ApiError && (e.status === 401 || e.status === 403)) {
        poller.stop();
        poller = null;
        return renderJoin('セッションが無効になりました。参加コードを再入力してください。');
      }
      render();
    },
  });
  poller.start();
}

// ---------- 参加（本人認証） ----------
function renderJoin(message) {
  const code = h('input', { type: 'text', id: 'code', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', placeholder: 'XXXXX-XXXXX', style: { fontSize: '1.3rem', letterSpacing: '.08em', textTransform: 'uppercase' } });
  const err = h('div', { class: 'notice danger', hidden: !message, role: 'alert' }, message ?? '');
  const btn = h('button', { class: 'primary big', type: 'submit' }, '参加する');
  mount(root, h('div', { class: 'narrow' },
    h('form', {
      class: 'card stack',
      onsubmit: async (e) => {
        e.preventDefault();
        err.hidden = true;
        btn.disabled = true;
        try {
          await post('/player/join', { eventId, code: code.value });
          code.value = '';
          rankings = null; rankingKey = null; pairings = null;
          await fetchState(true);
          startPolling();
        } catch (ex) {
          err.textContent = ex.message;
          err.hidden = false;
        } finally {
          btn.disabled = false;
        }
      },
    },
    h('h1', {}, eventInfo?.name ?? '大会'),
    h('p', {}, '運営から配布された個別の参加コードを入力してください。'),
    err,
    h('div', { class: 'field' }, h('label', { for: 'code' }, '参加コード'), code),
    btn,
    h('p', { class: 'muted' }, 'コードは本人確認用です。他の人に見せないでください。紛失した場合は運営に再発行を依頼してください。'),
    ),
  ));
  code.focus();
}

function renderMessage(title, text, retry = false) {
  mount(root, h('div', { class: 'narrow' }, h('div', { class: 'card' },
    h('h1', {}, title), h('p', {}, text),
    retry ? h('button', { class: 'primary', onclick: () => boot() }, '再試行') : null,
  )));
}

// ---------- メイン ----------
function render() {
  if (!state) return;
  const ev = state.event;
  const tabs = [['home', '自分の対戦'], ['pairings', '組み合わせ'], ['rankings', '順位'], ['history', '履歴']];
  const statusLine = fetchError
    ? h('div', { class: 'notice danger', role: 'alert' }, `通信できません（最終取得 ${fmtTime(lastFetch)}）。表示は古い可能性があります。`, h('button', { class: 'small', onclick: () => poller?.now(), style: { marginLeft: '8px' } }, '再試行'))
    : null;
  mount(root,
    h('header', { class: 'appbar' }, h('div', { class: 'inner' },
      h('span', { class: 'title' }, ev.name),
      h('small', {}, `予定 ${ev.plannedRounds || '未定'} 回戦`),
      h('span', { class: 'grow' }),
      h('small', { class: 'muted' }, `更新 ${fmtTime(lastFetch)}`),
      h('button', { class: 'small', onclick: () => manualRefresh() }, '更新'),
    )),
    h('nav', { class: 'tabs', 'aria-label': 'メニュー' }, tabs.map(([k, label]) => h('a', {
      href: '#', class: tab === k ? 'active' : '', 'aria-current': tab === k ? 'page' : null,
      onclick: (e) => { e.preventDefault(); tab = k; render(); },
    }, label))),
    h('main', { class: 'narrow' },
      statusLine,
      tab === 'home' ? renderHome() : tab === 'pairings' ? renderPairings() : tab === 'rankings' ? renderRankings() : renderHistory(),
    ),
  );
}

async function manualRefresh() {
  await poller?.now();
  if (tab === 'rankings') loadRankings(true);
  if (tab === 'pairings') loadPairings(true);
}

function myResultText(m) {
  if (!m.result) return '';
  if (m.result.reason === 'bye') return '不戦勝（10点）';
  const r = m.result;
  const win = r.outcome === 'draw' ? '引き分け' : r.outcome === m.seat ? '勝ち' : '負け';
  return `${reasonLabel(r.reason)}で${win}（あなた ${r.myScore}点 / 相手 ${r.opponentScore}点）`;
}

/** 申告（席A/B基準）を自分視点の文に変換 */
function reportText(m, rep) {
  const mine = rep.outcome === 'draw' ? 'draw' : rep.outcome === m.seat ? 'win' : 'lose';
  const s = computeScores(rep.reason, rep.outcome);
  const myScore = m.seat === 'A' ? s.scoreA : s.scoreB;
  const opScore = m.seat === 'A' ? s.scoreB : s.scoreA;
  const label = { win: 'あなたの勝ち', lose: 'あなたの負け', draw: '引き分け' }[mine];
  return `${reasonLabel(rep.reason)}・${label}（あなた ${myScore}点 / 相手 ${opScore}点）`;
}

function renderHome() {
  const ev = state.event;
  const me = state.me;
  const m = state.current;
  const meLine = h('p', { class: 'muted', style: { textAlign: 'center' } }, `No.${me.number} ${me.name}`,
    me.status !== 'active' ? h('span', {}, ' ', badge({ withdrawn: '棄権', disqualified: '失格', expelled: '退場' }[me.status] ?? me.status, 'danger')) : null);

  if (ev.state === 'finished') {
    return h('div', {},
      h('div', { class: 'card', style: { textAlign: 'center' } }, h('h2', {}, '大会は終了しました'), h('p', {}, '最終順位が公開されています。'), h('button', { class: 'primary', onclick: () => { tab = 'rankings'; render(); } }, '最終順位を見る')),
      meLine, m ? matchCard(m) : null,
    );
  }
  if (!m) {
    return h('div', {}, meLine, h('div', { class: 'card', style: { textAlign: 'center' } },
      h('h2', {}, ev.currentRound === 0 ? '組み合わせの公開をお待ちください' : '次の回戦の公開をお待ちください'),
      h('p', { class: 'muted' }, '公開されるとこの画面に卓番号と対戦相手が表示されます。'),
    ));
  }
  return h('div', {}, meLine, matchCard(m));
}

function matchCard(m) {
  const head = h('div', { class: 'table-no' },
    h('div', { class: 'label' }, `第${m.roundNumber}回戦`),
    m.bye ? h('div', { class: 'value', style: { fontSize: '2.4rem' } }, '不戦勝') : [h('div', { class: 'label' }, '卓番号'), h('div', { class: 'value', 'aria-label': `卓番号 ${m.table}` }, m.table)],
  );
  if (m.bye) {
    return h('div', { class: 'card' }, head, h('p', { style: { textAlign: 'center' } }, '今回は対戦がありません（不戦勝 10点）。次の回戦の公開をお待ちください。'));
  }
  let action;
  if (m.roundState === 'closed' || m.state === 'confirmed') {
    action = h('div', { class: 'notice ok' }, h('strong', {}, '結果確定：'), myResultText(m), m.result?.byAdmin ? h('div', {}, h('small', {}, '運営が確定しました')) : null);
  } else if (m.state === 'unreported') {
    action = h('div', { class: 'stack' },
      h('p', { style: { textAlign: 'center' } }, badge('未報告'), ' 試合が終わったら結果を入力してください。'),
      h('button', { class: 'primary big', onclick: () => resultForm(m) }, '結果を入力'));
  } else if (m.state === 'pending' && m.pendingReport?.by === 'me') {
    action = h('div', { class: 'stack' },
      h('div', { class: 'notice warn' }, h('strong', {}, '相手の確認待ち'), h('div', {}, `あなたの申告：${reportText(m, m.pendingReport)}`)),
      h('button', { onclick: () => resultForm(m, m.pendingReport) }, '申告を修正'));
  } else if (m.state === 'pending' && m.pendingReport?.by === 'opponent') {
    action = h('div', { class: 'stack' },
      h('div', { class: 'notice info' }, h('strong', {}, '相手が結果を申告しました。内容を確認してください。'), h('div', { style: { fontSize: '1.1rem', marginTop: '6px' } }, reportText(m, m.pendingReport))),
      h('button', { class: 'primary big', onclick: () => confirmReport(m) }, 'この内容で承認する'),
      h('button', { class: 'big', onclick: () => resultForm(m, null, true) }, '内容が違う（自分の結果を申告）'));
  } else if (m.state === 'disputed') {
    action = h('div', { class: 'notice danger' }, h('strong', {}, '結果が一致しません（運営確認待ち）'), h('div', {}, '運営スタッフに申し出てください。'),
      m.myLatestReport ? h('div', {}, h('small', {}, `あなたの申告：${reportText(m, m.myLatestReport)}`)) : null);
  }
  return h('div', { class: 'card' },
    head,
    h('div', { class: 'vs' }, '対戦相手'),
    h('div', { class: 'vs', style: { fontSize: '1.4rem', marginBottom: '12px' } }, `No.${m.opponent.number} ${m.opponent.name}`),
    action,
    h('p', { class: 'muted', style: { textAlign: 'center', marginTop: '10px' } }, `状態の更新：${fmtTime(m.updatedAt)}`),
  );
}

function resultForm(m, initial = null, dispute = false) {
  let reason = initial?.reason ?? null;
  let mine = initial ? (initial.outcome === 'draw' ? 'draw' : initial.outcome === m.seat ? 'win' : 'lose') : null;
  const reasons = Object.entries(REASONS).filter(([, d]) => d.playerReportable);
  const reasonBox = h('div', { class: 'grid', style: { gridTemplateColumns: 'repeat(auto-fit, minmax(130px, 1fr))' } });
  const outcomeBox = h('div', { class: 'segmented' });
  const preview = h('div', { class: 'scorepreview' });
  const draw = () => {
    reasonBox.replaceChildren(...reasons.map(([k, d]) => h('button', { type: 'button', 'aria-pressed': reason === k ? 'true' : 'false', onclick: () => { reason = k; draw(); } }, d.label)));
    const canDraw = reason && REASONS[reason].draw;
    if (!canDraw && mine === 'draw') mine = null;
    outcomeBox.replaceChildren(...[['win', '自分の勝ち'], ['lose', '相手の勝ち'], ...(canDraw ? [['draw', '引き分け']] : [])].map(([v, label]) =>
      h('button', { type: 'button', 'aria-pressed': mine === v ? 'true' : 'false', onclick: () => { mine = v; draw(); } }, label)));
    if (reason && mine) {
      const s = computeScores(reason, toOutcome(m, mine));
      const my = m.seat === 'A' ? s.scoreA : s.scoreB;
      const op = m.seat === 'A' ? s.scoreB : s.scoreA;
      preview.replaceChildren(h('div', {}, 'あなた', h('strong', {}, my)), h('div', {}, '相手', h('strong', {}, op)));
    } else {
      preview.replaceChildren(h('div', {}, 'あなた', h('strong', {}, '—')), h('div', {}, '相手', h('strong', {}, '—')));
    }
  };
  draw();
  dialog({
    title: dispute ? '自分の結果を申告（異議）' : '結果の入力',
    body: h('div', {},
      dispute ? h('div', { class: 'notice warn' }, '相手の申告と異なる結果を送ると「不一致」となり、運営が裁定します。') : null,
      h('div', { class: 'field' }, h('label', {}, '終了理由'), reasonBox),
      h('div', { class: 'field' }, h('label', {}, '勝敗'), outcomeBox),
      h('div', { class: 'field' }, h('label', {}, '得点（自動計算）'), preview),
      h('p', { class: 'muted' }, '反則・不戦勝などの裁定が必要な場合は運営に申し出てください。'),
    ),
    buttons: [{ label: '送信する', value: true, primary: true }],
    onSubmit: async () => {
      if (!reason || !mine) throw new Error('終了理由と勝敗を選択してください');
      try {
        const res = await post(`/player/events/${encodeURIComponent(eventId)}/matches/${m.id}/reports`, {
          reason, outcome: toOutcome(m, mine), matchVersion: m.version, idempotencyKey: newKey(),
        });
        toast({ pending: '送信しました。相手の確認を待っています。', confirmed: '結果が確定しました。', disputed: '相手の申告と一致しないため、運営確認待ちになりました。' }[res.state] ?? '送信しました');
      } catch (e) {
        await afterError(e);
        throw e;
      }
      await poller?.now();
      return true;
    },
  });
}

function toOutcome(m, mine) {
  if (mine === 'draw') return 'draw';
  const other = m.seat === 'A' ? 'B' : 'A';
  return mine === 'win' ? m.seat : other;
}

async function confirmReport(m) {
  try {
    await post(`/player/events/${encodeURIComponent(eventId)}/matches/${m.id}/confirm`, { reportId: m.pendingReport.id, matchVersion: m.version, idempotencyKey: newKey() });
    toast('承認しました。結果が確定しました。');
  } catch (e) {
    await afterError(e);
    toast(e.message, { error: true });
  }
  await poller?.now();
}

async function afterError(e) {
  // 古い画面からの送信：最新状態へ誘導（成功と誤認させない）
  if (e.status === 409 || e.status === 0) await poller?.now();
}

// ---------- 組み合わせ・順位・履歴 ----------
async function loadPairings(force = false) {
  if (pairingsLoading || (pairings?.error && !force)) return;
  if (pairings && !force && pairings.round === state.event.currentRound && pairings.rev === state.revision) return;
  pairingsLoading = true;
  // 取得中に大会が更新されたら再取得できるよう、取得開始時点の版を記録する。
  const round = state.event.currentRound, rev = state.revision;
  try {
    const data = await get(`/player/events/${encodeURIComponent(eventId)}/pairings`);
    pairings = { round, rev, list: data.pairings };
  } catch (e) {
    pairings = { error: e.message };
  } finally { pairingsLoading = false; }
  render();
}

function renderPairings() {
  loadPairings();
  if (!pairings) return h('p', { class: 'muted' }, '読み込み中…');
  if (pairings.error) return h('div', { class: 'notice danger' }, pairings.error);
  if (!pairings.list.length) return h('div', { class: 'card' }, h('p', {}, '公開中の組み合わせはありません。'));
  return h('div', { class: 'card' },
    h('h2', {}, `第${pairings.list[0].roundNumber}回戦の組み合わせ`),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '卓'), h('th', {}, '対戦'), h('th', {}, '状態'))),
      h('tbody', {}, pairings.list.map((p) => h('tr', {},
        h('td', { class: 'num' }, p.table ?? '—'),
        h('td', {}, `${p.a.number}. ${p.a.name}`, h('br'), p.b ? `${p.b.number}. ${p.b.name}` : '（不戦勝）'),
        h('td', {}, p.confirmed ? badge('確定', 'ok') : badge('未確定')),
      ))),
    )),
  );
}

async function loadRankings(force = false) {
  if (rankingsLoading || (rankings?.error && !force)) return;
  const key = state.ranking ? `${state.ranking.roundNumber}:${state.ranking.publishedAt}:${state.ranking.invalidated}` : 'none';
  if (rankings && !force && rankingKey === key) return;
  rankingsLoading = true;
  rankingKey = key;
  try {
    rankings = await get(`/player/events/${encodeURIComponent(eventId)}/rankings`);
  } catch (e) {
    rankings = { error: e.message };
  } finally { rankingsLoading = false; }
  render();
}

function renderRankings() {
  loadRankings();
  if (!rankings) return h('p', { class: 'muted' }, '読み込み中…');
  if (rankings.error) return h('div', { class: 'notice danger' }, rankings.error);
  if (!rankings.snapshot) return h('div', { class: 'card' }, h('p', {}, '公開されている順位はまだありません。'));
  const s = rankings.snapshot;
  return h('div', { class: 'card' },
    h('h2', {}, s.isFinal ? '最終順位' : `暫定順位（第${s.roundNumber}回戦終了時点）`),
    s.invalidated ? h('div', { class: 'notice warn' }, '結果の訂正があったため、この順位は再集計中です。') : null,
    !s.isFinal ? h('p', { class: 'muted' }, '途中順位は暫定です。') : null,
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '順位'), h('th', {}, '名前'), h('th', { class: 'num' }, '得点'), h('th', { class: 'num' }, 'オポ'), h('th', { class: 'num hide-sm' }, '勝-敗-分'))),
      h('tbody', {}, rankings.entries.map((e) => h('tr', { class: e.number === state.me.number ? 'mine' : '', style: e.number === state.me.number ? { fontWeight: 800 } : null },
        h('td', { class: 'num' }, e.rank, e.tiedWith > 1 ? '=' : ''),
        h('td', {}, `${e.number}. ${e.name}`, e.status && e.status !== 'active' ? h('small', { class: 'muted' }, `（${{ withdrawn: '棄権', disqualified: '失格', expelled: '退場' }[e.status] ?? e.status}）`) : null),
        h('td', { class: 'num' }, e.points),
        h('td', { class: 'num' }, e.oppPct === null ? '—' : `${Number(e.oppPct).toFixed(1)}%`),
        h('td', { class: 'num hide-sm' }, e.record ? `${e.record.wins}-${e.record.losses}-${e.record.draws}` : ''),
      ))),
    )),
    h('p', { class: 'muted' }, `公開 ${fmtTime(s.publishedAt)}`),
  );
}

function renderHistory() {
  const list = [state.current, ...state.history].filter(Boolean);
  if (!list.length) return h('div', { class: 'card' }, h('p', {}, '対戦履歴はまだありません。'));
  return h('div', { class: 'card' },
    h('h2', {}, '対戦履歴'),
    h('div', { class: 'table-wrap' }, h('table', {},
      h('thead', {}, h('tr', {}, h('th', { class: 'num' }, '回戦'), h('th', { class: 'num' }, '卓'), h('th', {}, '相手'), h('th', {}, '結果'))),
      h('tbody', {}, list.map((m) => h('tr', {},
        h('td', { class: 'num' }, m.roundNumber),
        h('td', { class: 'num' }, m.table ?? '—'),
        h('td', {}, m.bye ? '（不戦勝）' : `${m.opponent.number}. ${m.opponent.name}`),
        h('td', {}, m.result ? myResultText(m) : badge({ unreported: '未報告', pending: '確認待ち', disputed: '不一致' }[m.state] ?? m.state, 'warn')),
      ))),
    )),
    h('button', { style: { marginTop: '12px' }, onclick: async () => {
      await post('/common/logout', { kind: 'player' }).catch(() => {});
      poller?.stop();
      poller = null;
      state = null;
      rankings = null; rankingKey = null; pairings = null;
      renderJoin();
    } }, 'この端末からログアウト'),
  );
}

boot();
