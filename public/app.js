'use strict';
// Speed wins kept invisible only (owner audit 2026-12-14): edge caching,
// trimmed payloads, parallel load. No slow-connection mode, no visible
// behaviour change — ticker always moves, refresh always live.
// Visitor-proofing (2026-12-14): refresh timers pause while the tab is
// hidden — nobody sees a hidden tab, so it must not burn requests. On
// return, one immediate refresh makes it live again. No visible change.
const every = (fn, ms) => setInterval(() => { if (!document.hidden) fn(); }, ms);
document.addEventListener('visibilitychange', () => { if (!document.hidden && B) { refresh().catch(() => {}); if (typeof currentTabName !== 'undefined' && currentTabName === 'games') renderGames().catch(() => {}); } });
const $ = s => document.querySelector(s);
// Short in-memory cache + request dedupe: tabs and refresh timers ask for the
// same feeds repeatedly — share one download instead of re-fetching the big
// bootstrap/fixtures payloads every time (slowness fix, 2026-12-14).
const apiCache = new Map();
const apiTtl = p => p.includes('fixtures-all') ? 60000 : p.includes('/lineups/') ? 60000
  : p.includes('bootstrap') ? 60000 : p.includes('/livepack/') ? 15000
  : p.includes('/fixtures/') ? 15000 : p.includes('/live/') ? 15000 : 0;
// Static JSON (picks/news/coach/europe) shared + deduped for 30s in memory;
// browser cache headers in _headers do the same across page loads.
const jsonCache = new Map();
// Ideas 3+4 (owner-approved 2026-12-14): pre-made pages + longer device
// memory. Picks/news/coach/europe are the same for everyone, so the device
// keeps a ready copy: tabs render instantly from it, then a quiet background
// revalidation updates the copy (and re-renders the open tab if it changed).
// Fixtures/bootstrap get the same device memory for repeat visits (below).
const lsGet = k => { try { const v = localStorage.getItem(k); return v ? JSON.parse(v) : null; } catch (e) { return null; } };
const lsSet = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* full/private — cache is optional */ } };
const snapKey = p => 'klfp-snap:' + p;
const jsonRevalidating = new Set();
function revalidateJson(p, oldJson) {
  if (jsonRevalidating.has(p)) return;
  jsonRevalidating.add(p);
  fetch(p, { cache: 'no-cache' }).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); }).then(data => {
    jsonCache.set(p, { t: Date.now(), promise: Promise.resolve(data) });
    lsSet(snapKey(p), { t: Date.now(), data });
    if (JSON.stringify(data) !== oldJson && typeof currentTabName !== 'undefined') {
      // Fresh copy differs — refresh the open tab so nobody reads stale news.
      if (p === '/picks.json' && currentTabName === 'picks') { renderPicks.done = false; renderPicks().catch(() => {}); }
      if (p === '/coachnews.json' && currentTabName === 'coach') renderCoach().catch(() => {});
      if (p === '/news.json' && currentTabName === 'teamnews') { renderNewsFeed().catch(() => {}); renderBench().catch(() => {}); }
      if (p === '/news.json' && currentTabName === 'injuries') renderInjuries().catch(() => {});
    }
  }).catch(() => {}).finally(() => jsonRevalidating.delete(p));
}
const fetchJson = p => {
  const hit = jsonCache.get(p);
  if (hit && Date.now() - hit.t < 30000) return hit.promise;
  const snap = lsGet(snapKey(p));
  if (snap && snap.data != null) {
    // Ready copy on the device: render now, revalidate behind the scenes.
    const promise = Promise.resolve(snap.data);
    jsonCache.set(p, { t: snap.t || 0, promise });
    revalidateJson(p, JSON.stringify(snap.data));
    return promise;
  }
  const promise = (async () => { const r = await fetch(p); if (!r.ok) throw new Error(r.status); const data = await r.json(); lsSet(snapKey(p), { t: Date.now(), data }); return data; })();
  jsonCache.set(p, { t: Date.now(), promise });
  promise.catch(() => { if (jsonCache.get(p) && jsonCache.get(p).promise === promise) jsonCache.delete(p); });
  return promise;
};
// Idea 5 (owner-approved 2026-12-14): instead of re-downloading live data
// every poll, remember each feed's ETag — unchanged data answers 304 with a
// near-empty body and the device reuses what it already has.
const api = p => {
  const hit = apiCache.get(p);
  if (hit && Date.now() - hit.t < apiTtl(p)) return hit.promise;
  const promise = (async () => {
    const headers = hit && hit.etag ? { 'If-None-Match': hit.etag } : {};
    const liveRoute = p.includes('/livepack/') || p.includes('/fixtures/') || p.includes('/live/');
    const r = await fetch(p, { headers, cache: liveRoute ? 'no-cache' : 'default' });
    if (r.status === 304 && hit && hit.data != null) {
      apiCache.set(p, { t: Date.now(), promise: Promise.resolve(hit.data), data: hit.data, etag: hit.etag });
      return hit.data;
    }
    if (!r.ok) throw new Error('Server error ' + r.status);
    const data = await r.json();
    apiCache.set(p, { t: Date.now(), promise: Promise.resolve(data), data, etag: r.headers.get('ETag') });
    if (p === '/api/bootstrap' || p === '/api/fixtures-all') lsSet(snapKey(p), { t: Date.now(), data });
    return data;
  })();
  apiCache.set(p, { t: Date.now(), promise, data: hit && hit.data, etag: hit && hit.etag });
  promise.catch(() => { if (apiCache.get(p) && apiCache.get(p).promise === promise) apiCache.delete(p); });
  return promise;
};
let B = null, teams = {}, players = {}, currentGW = 1, selGW = 1, lastScores = {}, lastUpdate = 0, detailFixture = null;
// One-bundle first load (owner-approved 2026-12-14): seed the shared caches
// from the single /api/bundle answer so first paint + ticker + first refresh
// make no further data requests. Any bundle failure falls back to the
// existing separate routes — the site never blanks because of the bundle.
const seedApi = (p, data) => { if (data != null) { apiCache.set(p, { t: Date.now(), promise: Promise.resolve(data), data }); if (p === '/api/bootstrap' || p === '/api/fixtures-all') lsSet(snapKey(p), { t: Date.now(), data }); } };
const seedJson = (p, data) => { if (data != null) { jsonCache.set(p, { t: Date.now(), promise: Promise.resolve(data) }); lsSet(snapKey(p), { t: Date.now(), data }); } };
async function loadBundle() {
  const r = await fetch('/api/bundle');
  if (!r.ok) throw new Error('bundle ' + r.status);
  const b = await r.json();
  if (!b || !b.bootstrap || !b.bootstrap.elements || !b.fixturesAll) throw new Error('bundle shape');
  seedApi('/api/bootstrap', b.bootstrap);
  seedApi('/api/fixtures-all', b.fixturesAll);
  if (b.gw) { seedApi('/api/fixtures/' + b.gw, b.fixtures); seedApi('/api/live/' + b.gw, b.live); }
  seedJson('/picks.json', b.picks);
  seedJson('/news.json', b.news);
  seedJson('/coachnews.json', b.coach);
  return b;
}

const badge = t => `https://resources.premierleague.com/premierleague25/badges/${t.code}.svg`;
const shirt = p => `https://fantasy.premierleague.com/dist/img/shirts/shirt_${players[p].team_code}${players[p].element_type === 1 ? '_1' : ''}-66.png`;
const shirtOf = p => `https://fantasy.premierleague.com/dist/img/shirts/shirt_${p.team_code}${p.element_type === 1 ? '_1' : ''}-66.png`;
const shirtImg = p => `<img decoding='async' class="pimg" style="flex:none" src="${shirtOf(p)}" alt="">`;
// Players whose official photo still shows the old club's kit after a transfer:
// show their current club shirt instead until the photo library catches up.
const PHOTO_SHIRT_ONLY = new Set([244850]); // Rogers — photo still in Aston Villa kit, now at Chelsea (owner chose shirt-only, 2026-12-10)
const photoOf = p => PHOTO_SHIRT_ONLY.has(p.code) ? shirtOf(p) : `https://resources.premierleague.com/premierleague/photos/players/110x140/p${p.code}.png`;
const money = v => '<bdi>£' + (v / 10).toFixed(1) + 'm</bdi>';
const iso = s => '\u2066' + s + '\u2069';


// Idea 4 fast path: on a repeat visit, if the device copy of bootstrap +
// fixtures is still trustworthy, skip the bundle download entirely — only
// the small live/fixtures refresh runs. Trust ends when: copy older than 6h,
// a deadline or the overnight price change (~01:30 UTC) passed since saving,
// or a match is live / kicking off within 3 hours (matchday = fresh data).
function deviceCopy() {
  const boot = lsGet(snapKey('/api/bootstrap'));
  const fx = lsGet(snapKey('/api/fixtures-all'));
  if (!boot || !fx || !boot.data || !boot.data.elements || !Array.isArray(fx.data)) return null;
  const t = Math.min(boot.t || 0, fx.t || 0), now = Date.now();
  if (!t || now - t > 6 * 3600 * 1000) return null;
  for (const e of boot.data.events || []) { const d = new Date(e.deadline_time).getTime(); if (d > t && d <= now) return null; }
  const priceAt = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate(), 1, 30);
  if (t < priceAt && now >= priceAt) return null;
  for (const f of fx.data) {
    if (!f.kickoff_time || f.finished) continue;
    const k = new Date(f.kickoff_time).getTime();
    if (k - now < 3 * 3600 * 1000 && now - k < 3 * 3600 * 1000) return null; // live or soon
  }
  return { bootstrap: boot.data, fixturesAll: fx.data };
}

async function loadBootstrap(data) {
  B = data || await api('/api/bootstrap');
  for (const t of B.teams) teams[t.id] = t;
  for (const e of B.elements) players[e.id] = e;
  let cur = B.events.find(e => e.is_current) || B.events.find(e => !e.finished) || B.events[B.events.length - 1];
  // When the current gameweek is fully finished, open on the next gameweek instead.
  if (cur.finished) { const nxt = B.events.find(e => !e.finished); if (nxt) cur = nxt; }
  currentGW = cur.id; selGW = currentGW;
  const gwEl = $('#gws');
  gwEl.innerHTML = B.events.map(e => `<button data-gw="${e.id}" class="${e.id === selGW ? 'active' : ''}">GW ${e.id}</button>`).join('');
  gwEl.querySelectorAll('button').forEach(b => b.onclick = () => { selGW = +b.dataset.gw; detailFixture = null; gwEl.querySelectorAll('button').forEach(x => x.classList.toggle('active', +x.dataset.gw === selGW)); refresh(); });
}

// The header countdown/pill always target the NEXT future deadline — once a
// deadline passes (games live), they roll straight to the following gameweek
// instead of sitting on "passed" with 00 boxes (owner's rule, 2026-12-13).
function nextDeadlineEvent(nowMs) {
  if (!B || !B.events || !B.events.length) return null;
  const now = nowMs == null ? Date.now() : nowMs;
  return [...B.events].sort((a, b) => new Date(a.deadline_time) - new Date(b.deadline_time))
    .find(e => new Date(e.deadline_time).getTime() > now) || null;
}

// Data retention (owner's rule, 2026-12-14): only the target gameweek and the
// previous gameweek's data remain — anything older is deleted and never shown,
// even if a data file lags behind.
function retentionFloorGW() {
  const nxt = nextDeadlineEvent();
  const target = nxt ? nxt.id : currentGW;
  return target - 1;
}
function retainedGW(gw) { return gw != null && gw >= retentionFloorGW(); }

let liveState = { playing: false, late: false, soon: false, finished: false };
let lastLiveHash = '';
async function refresh() {
  try {
    // One combined shared request per poll (10k/day capacity, 2026-12-14);
    // fall back to the separate routes if the pack ever fails.
    let fixtures, live;
    try { const pack = await api('/api/livepack/' + selGW); fixtures = pack.fixtures; live = pack.live; }
    catch (e) { [fixtures, live] = await Promise.all([api('/api/fixtures/' + selGW), api('/api/live/' + selGW)]); }
    const nowMs = Date.now();
    liveState = {
      playing: fixtures.some(f => f.started && !f.finished && !f.finished_provisional),
      finished: fixtures.length > 0 && fixtures.every(f => f.finished || f.finished_provisional),
      late: fixtures.some(f => f.started && !f.finished && (f.minutes || 0) >= 75),
      soon: fixtures.some(f => !f.started && f.kickoff_time && new Date(f.kickoff_time).getTime() - nowMs < 15 * 60 * 1000 && new Date(f.kickoff_time).getTime() > nowMs),
    };
    // Delta check: if scores/points did not change, skip the re-render —
    // the poll cost a tiny 304 and the page stays exactly as it was.
    const hash = selGW + '|' + fixtures.map(f => f.id + ':' + f.team_h_score + '-' + f.team_a_score + ':' + (f.minutes || 0) + ':' + (f.finished ? 1 : 0) + (f.finished_provisional ? 1 : 0) + (f.started ? 1 : 0)).join(',') + '|' + live.elements.reduce((a, e) => a + e.stats.total_points * 31 + e.stats.bps, 0);
    if (hash === lastLiveHash && !detailFixture) { lastUpdate = Date.now(); return; }
    lastLiveHash = hash;
    const pts = {}, bps = {}, mins = {};
    for (const e of live.elements) { pts[e.id] = e.stats.total_points; bps[e.id] = e.stats.bps; mins[e.id] = e.stats.minutes; }
    renderMatches(fixtures, pts, bps);
    if (detailFixture) {
      // Official team lists only while a match detail is open (60s shared
      // cache in api()) — names any starter missing from the FPL data.
      const luData = await api('/api/lineups/' + selGW).catch(() => null);
      renderDetail(detailFixture, fixtures, live, pts, bps, mins, luData);
    }
    lastUpdate = Date.now();
    const anyStarted = fixtures.some(f => f.started);
    $('#status').textContent = selGW === currentGW
      ? (anyStarted ? tt('st.live') + iso(selGW) : tt('st.gw') + iso(selGW) + tt('st.starts') + iso(new Date(B.events.find(e => e.id === selGW).deadline_time).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })))
      : tt('st.gw') + iso(selGW);
    const dlEv = nextDeadlineEvent() || B.events[B.events.length - 1];
    if (dlEv) { deadlineAt = dlEv.deadline_time; deadlineGW = dlEv.id; tickCountdown(); if (!countdownTimer) countdownTimer = setInterval(tickCountdown, 1000); }
  } catch (e) { $('#status').textContent = tt('err.retry'); }
}

let deadlineAt = null, deadlineGW = 0, countdownTimer = null;
let stageTick = null;
function tickStage() {
  if (!stageTick || !stageTick.el) return;
  const el = stageTick.el;
  let diff = Math.floor((stageTick.target - Date.now()) / 1000);
  const badge = stageTick.stage === 'final' ? tt('p.stageFinal') : tt('p.stageEarly');
  let line;
  // Once that gameweek's own deadline has passed, never keep counting to a
  // stale target — hide the countdown line until fresh picks land.
  if (stageTick.deadline && Date.now() >= stageTick.deadline) line = '';
  else if (stageTick.stage === 'final') line = diff > 0 ? tt('p.deadlineIn') + fmtRem(diff) : '';
  else line = diff > 0 ? tt('p.finalIn') + fmtRem(diff) : tt('p.finalToday');
  el.innerHTML = '<div style="display:flex;flex-direction:column;align-items:flex-start;gap:8px"><span style="display:inline-block;background:#37003c;color:#fff;font-weight:700;padding:6px 12px;border-radius:999px;font-size:14px;white-space:nowrap"><span style="display:inline-block;width:9px;height:9px;border-radius:50%;background:#00ff85;margin-right:7px;vertical-align:1px;animation:klfpPulse 1.2s infinite"></span>' + badge + '</span>' + (line ? '<span style="display:inline-block;background:rgba(255,255,255,.10);border:1px solid rgba(255,255,255,.22);color:#fff;font-weight:600;padding:6px 12px;border-radius:999px;font-size:13.5px;white-space:nowrap;max-width:100%;box-sizing:border-box">⏳ ' + line + '</span>' : '') + '</div>';
}
function fmtRem(diff) {
  const d = Math.floor(diff / 86400); diff -= d * 86400;
  const h = Math.floor(diff / 3600); diff -= h * 3600;
  const m = Math.floor(diff / 60); const s = diff - m * 60;
  return iso(d > 0 ? d + 'd ' + h + 'h ' + m + 'm ' + s + 's' : h + 'h ' + String(m).padStart(2, '0') + 'm ' + String(s).padStart(2, '0') + 's');
}
function tickCountdown() {
  tickStage();
  const pill = $('#deadlinePill');
  if (!deadlineAt) return;
  // Rollover the second a deadline passes, even between data refreshes:
  // jump straight to the next gameweek's deadline while games are live.
  if (new Date(deadlineAt).getTime() <= Date.now()) {
    const nxt = nextDeadlineEvent();
    if (nxt && nxt.deadline_time !== deadlineAt) { deadlineAt = nxt.deadline_time; deadlineGW = nxt.id; }
  }
  const d = new Date(deadlineAt);
  const baseKu = '⏰ کۆتا ڕۆژی ' + iso('GW' + deadlineGW) + ': ';
  const baseEn = '⏰ GW' + deadlineGW + ' deadline: ' + iso(d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }));
  let diff = Math.floor((d - new Date()) / 1000);
  const passed = diff <= 0;
  if (passed) diff = 0;
  const days = Math.floor(diff / 86400); diff -= days * 86400;
  const hrs = Math.floor(diff / 3600); diff -= hrs * 3600;
  const min = Math.floor(diff / 60); const sec = diff - min * 60;
  // Big countdown boxes in the header — same target deadline as the pill.
  const cdTitle = $('#cdTitle');
  if (cdTitle) cdTitle.textContent = passed
    ? tt('cd.passed').replace('{gw}', deadlineGW)
    : tt('cd.title').replace('{gw}', deadlineGW);
  const setNum = (id, v) => { const el = $(id); if (el) el.textContent = String(v).padStart(2, '0'); };
  setNum('#cdDays', days); setNum('#cdHours', hrs); setNum('#cdMinutes', min); setNum('#cdSeconds', sec);
  if (!pill) return;
  if (passed) { pill.textContent = siteLang === 'ku' ? baseKu + 'تێپەڕی' : baseEn + ' — passed'; return; }
  const rem = iso(days > 0 ? days + 'd ' + hrs + 'h ' + min + 'm' : hrs + 'h ' + String(min).padStart(2, '0') + 'm ' + String(sec).padStart(2, '0') + 's');
  pill.textContent = siteLang === 'ku' ? baseKu + rem + ' ماوە' : baseEn + ' — ' + rem + ' left';
}

function bonusFor(fixture, bpsMap) {
  // Provisional bonus from live BPS for this fixture's players, if the match has started.
  if (!fixture.started) return [];
  const ids = [];
  for (const el of B.elements) if (el.team === fixture.team_h || el.team === fixture.team_a) ids.push(el.id);
  const ranked = ids.map(id => [id, bpsMap[id] || 0]).filter(x => x[1] > 0).sort((a, b) => b[1] - a[1]);
  const out = []; let rank = 0, prev = -1;
  for (const [id, v] of ranked) { if (v !== prev) { rank++; prev = v; } if (rank > 3) break; out.push({ id, bps: v, bonus: 4 - rank }); }
  return out;
}

// Started match with null scores (feed lag at kickoff) is 0-0, never null-null;
// not started keeps vs/time. System-wide for every match display.
const scoreText = f => f.started ? `${f.team_h_score ?? 0} - ${f.team_a_score ?? 0}` : 'vs';

function renderMatches(fixtures, pts, bpsMap) {
  const el = $('#matches');
  el.innerHTML = fixtures.map(f => {
    const h = teams[f.team_h], a = teams[f.team_a];
    const score = scoreText(f);
    const key = f.id, flash = lastScores[key] !== undefined && lastScores[key] !== score ? ' flash' : '';
    lastScores[key] = score;
    const bon = bonusFor(f, bpsMap).map(b => `<span>${shirtImg(players[b.id])}<b>${b.bonus}</b> ${players[b.id].web_name} (${b.bps})</span>`).join('');
    const ko = new Date(f.kickoff_time);
    const when = ko.toLocaleDateString([], { day: 'numeric', month: 'short' }) + '<br>' + ko.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `<div class="match${flash}" data-fid="${f.id}"><div class="row">
      <div class="team"><img decoding='async' src="${badge(h)}" alt=""><span>${h.name}</span></div>
      <div class="score">${score}<small>${f.finished ? tt('ft') : f.started ? 'LIVE' : when}</small></div>
      <div class="team right"><span>${a.name}</span><img decoding='async' src="${badge(a)}" alt=""></div></div>
      ${bon ? `<div class="bonus">${bon}</div>` : ''}</div>`;
  }).join('');
  el.querySelectorAll('.match').forEach(m => m.onclick = () => { detailFixture = +m.dataset.fid; refresh(); document.getElementById('detail').scrollIntoView({ behavior: 'smooth' }); });
}

function teamPitch(teamId, liveById, luList) {
  // Formation rows = the actual starting XI only (stats.starts > 0).
  // Bug fixed 2026-12-19: substitutes who came on were merged into the
  // position rows and the old GK+5DEF+5MID+3FWD slice(0,11) then dropped
  // the forwards entirely (5-5-0 pitch, names squeezed). Subs now get
  // their own labelled row under the XI, points/minutes/BPS still visible.
  const played = B.elements.filter(e => e.team === teamId && liveById[e.id] && liveById[e.id].stats.minutes > 0)
    .sort((a, b) => (liveById[b.id].stats.minutes - liveById[a.id].stats.minutes));
  let starters = played.filter(p => liveById[p.id].stats.starts > 0);
  if (starters.length > 11) starters = starters.slice(0, 11); // double-GW cumulative guard
  // Missing-starter placeholders (2026-12-30): a young debutant can start a
  // real match before he exists in the FPL data at all (Ezenwata, Chelsea
  // at Ipswich) — built from FPL elements only, the pitch showed 10 men.
  // The official team list names him and his position, so every unmatched
  // official starter gets a placeholder cell in his real row, club shirt,
  // no invented points. Without a team list, a started match with fewer
  // than 11 FPL players on the pitch gets generic placeholders instead.
  // Either way the XI always shows 11 and substitutes stay substitutes.
  const posRow = { G: 1, D: 2, M: 3, F: 4 };
  let placeholders = [];
  if (starters.length && luList && luList.xi && luList.xi.length === 11) {
    placeholders = luList.xi.filter(p => !luMatch(p, teamId))
      .map(p => ({ placeholder: true, name: p.last || String(p.name || 'Player').split(' ').pop(), full: p.name || 'Player', row: posRow[p.pos] || 3 }));
  } else if (starters.length && played.length < 11) {
    const row = starters.some(p => p.element_type === 1) ? 4 : 1;
    placeholders = Array.from({ length: 11 - played.length }, () => ({ placeholder: true, name: 'Player', full: 'Player', row }));
  }
  if (starters.length + placeholders.length > 11) placeholders = placeholders.slice(0, 11 - starters.length);
  const xiTarget = 11 - placeholders.length;
  if (starters.length < xiTarget) { // starts flag lagging: fill by minutes, never merge blindly
    for (const p of played) { if (starters.length >= xiTarget) break; if (!starters.includes(p)) starters.push(p); }
  }
  const subs = played.filter(p => !starters.includes(p));
  const rows = { 1: [], 2: [], 3: [], 4: [] };
  for (const p of starters) rows[p.element_type].push(p);
  for (const p of placeholders) rows[p.row].push(p);
  const cell = p => {
    if (p.placeholder) return `<div class="player"><img decoding='async' src="https://fantasy.premierleague.com/dist/img/shirts/shirt_${teams[teamId].code}${p.row === 1 ? '_1' : ''}-66.png" alt=""><div class="nm" title="${p.full}">${p.name}</div><span class="pt">–</span><div class="min">—</div></div>`;
    const s = liveById[p.id].stats; return `<div class="player"><img decoding='async' src="${shirt(p.id)}" alt=""><div class="nm" title="${p.web_name}">${p.web_name}</div><span class="pt">${s.total_points}</span><div class="min">${s.minutes}′ · BPS ${s.bps}</div></div>`;
  };
  const xi = [1, 2, 3, 4].map(k => rows[k].length ? `<div class="prow">${rows[k].map(cell).join('')}</div>` : '').join('');
  const bench = subs.length ? `<div class="subslabel">${tt('subs')}</div><div class="prow subsrow">${subs.map(cell).join('')}</div>` : '';
  return xi + bench;
}

function statList(fixture, identifier, label) {
  const st = (fixture.stats || []).find(s => s.identifier === identifier);
  if (!st) return '';
  const names = [...(st.h || []), ...(st.a || [])].map(x => `${players[x.element].web_name}${x.value > 1 ? ' ×' + x.value : ''}`);
  return names.length ? `<h3>${label}</h3><ul>${names.map(n => `<li>${n}</li>`).join('')}</ul>` : '';
}

function renderDetail(fid, fixtures, live, pts, bpsMap, mins, luData) {
  const f = fixtures.find(x => x.id === fid); if (!f) return;
  const liveById = {}; for (const e of live.elements) liveById[e.id] = e;
  const h = teams[f.team_h], a = teams[f.team_a];
  const bon = bonusFor(f, bpsMap);
  const defcon = B.elements.filter(e => (e.team === f.team_h || e.team === f.team_a) && liveById[e.id])
    .map(e => [e, liveById[e.id].stats.defensive_contribution]).filter(x => x[1] > 0).sort((x, y) => y[1] - x[1]).slice(0, 10);
  // Official team lists (when out) let the pitch name a starter who is not
  // in the FPL data yet instead of showing 10 men — see teamPitch.
  const lu = luData ? luPairFor(f, luData.matches) : null;
  const luLists = lu && lu.lists && lu.lists.length === 2 ? lu.lists : [null, null];
  $('#detail').innerHTML = `<h2>${h.name} ${scoreText(f)} ${a.name}</h2>
  <div class="pitchwrap"><div class="pitch"><h3>${h.name}</h3>${teamPitch(f.team_h, liveById, luLists[0])}</div>
  <div class="pitch"><h3>${a.name}</h3>${teamPitch(f.team_a, liveById, luLists[1])}</div></div>
  <div class="side">
    ${bon.length ? `<h3>${tt('bonus.prov')}</h3><ul>${bon.map(b => `<li><b>${b.bonus}</b> — ${players[b.id].web_name} (BPS ${b.bps})</li>`).join('')}</ul>` : ''}
    ${statList(f, 'goals_scored', tt('goals'))}${statList(f, 'assists', tt('assists'))}
    ${statList(f, 'yellow_cards', tt('yellow'))}${statList(f, 'red_cards', tt('red'))}
    ${defcon.length ? `<h3>${tt('defcon')}</h3><ul>${defcon.map(x => `<li>${x[0].web_name} (${x[1]})</li>`).join('')}</ul>` : ''}
  </div>`;
}

// ---------- Live Games (scores, minutes, scorers + official watch link) ----------
let gamesTimer = null, gamesDay = 'next', gamesPrev = {}, gamesLoaded = false;
function scorersOf(f, side) {
  const st = (f.stats || []).find(s => s.identifier === 'goals_scored');
  if (!st) return [];
  return (st[side] || []).map(x => players[x.element] ? players[x.element].web_name + (x.value > 1 ? ' ×' + x.value : '') : '').filter(Boolean);
}
async function renderGames() {
  const out = $('#gamesOut');
  try {
    const all = await api('/api/fixtures-all');
    let list, label;
    if (gamesDay === 'next') {
      const nxt = firstOpenGW(all);
      list = all.filter(f => f.event === nxt)
        .sort((a, b) => new Date(a.kickoff_time) - new Date(b.kickoff_time));
      label = tt('g.in') + nxt;
      if (list.length) out.dataset.gwTitle = tt('g.title').replace('{gw}', nxt);
    } else {
      const dayKey = d => d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
      const target = new Date(); target.setDate(target.getDate() + gamesDay);
      list = all.filter(f => f.kickoff_time && dayKey(new Date(f.kickoff_time)) === dayKey(target))
        .sort((a, b) => new Date(a.kickoff_time) - new Date(b.kickoff_time));
      label = gamesDay === 0 ? tt('day.0') : gamesDay === -1 ? tt('day.-1') : tt('day.1');
      delete out.dataset.gwTitle;
    }
    if (!list.length) { out.innerHTML = `<div class="side"><p style="margin:0">${tt('g.none')}${label}.</p></div>`; return; }
    // Live Games must not ride the 60s all-season fixtures cache: around
    // kickoff/full-time, overlay the small per-gameweek feed (15s cache).
    const nowMs = Date.now();
    const needsFresh = list.some(f => f.kickoff_time && !f.finished && Math.abs(new Date(f.kickoff_time).getTime() - nowMs) < 3 * 3600 * 1000);
    if (needsFresh) {
      const freshById = {};
      await Promise.all([...new Set(list.map(f => f.event))].map(async gw => {
        try { for (const f of await api('/api/fixtures/' + gw)) freshById[f.id] = f; } catch (e) { /* keep all-season copy */ }
      }));
      list = list.map(f => freshById[f.id] ? { ...f, ...freshById[f.id] } : f);
    }
    const cards = list.map(f => {
      const h = teams[f.team_h], a = teams[f.team_a];
      const score = scoreText(f);
      const sig = score + '|' + (f.minutes || 0) + '|' + (f.finished ? 1 : 0) + (f.finished_provisional ? 1 : 0);
      const flash = gamesLoaded && gamesPrev[f.id] !== undefined && gamesPrev[f.id] !== sig ? ' flash' : '';
      gamesPrev[f.id] = sig;
      const fullTime = f.finished || f.finished_provisional || (f.started && (f.minutes || 0) >= 90 && Date.now() - new Date(f.kickoff_time).getTime() >= 118 * 60 * 1000);
      const status = fullTime
        ? '<span style="background:#444;color:#fff;border-radius:6px;padding:1px 7px">FULL TIME</span>'
        : f.started
          ? `<span style="background:#c21807;color:#fff;border-radius:6px;padding:1px 7px">● LIVE${f.minutes ? ' ' + f.minutes + '′' : ''}</span>`
          : new Date(f.kickoff_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const hs = scorersOf(f, 'h'), as = scorersOf(f, 'a');
      const scorers = (hs.length || as.length)
        ? `<div style="display:flex;justify-content:space-between;gap:10px;font-size:12.5px;color:var(--muted);padding:2px 6px 8px"><div>${hs.map(n => '⚽ ' + n).join('<br>')}</div><div style="text-align:right">${as.map(n => n + ' ⚽').join('<br>')}</div></div>` : '';
      return `<div class="match${flash}"><div class="row">
        <div class="team"><img decoding='async' src="${badge(h)}" alt=""><span>${h.name}</span></div>
        <div class="score">${score}<small>${status}</small></div>
        <div class="team right"><span>${a.name}</span><img decoding='async' src="${badge(a)}" alt=""></div></div>
        ${scorers}
        <div style="text-align:center;padding:0 0 10px"><a href="https://www.beinsports.com/en/live" target="_blank" rel="noopener" style="display:inline-block;background:var(--purple);color:#fff;text-decoration:none;font-weight:800;font-size:13px;border-radius:999px;padding:7px 16px">${tt('g.watch')}</a><div style="font-size:11.5px;color:var(--muted);margin-top:5px">📅 ${new Date(f.kickoff_time).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} · GW${f.event} · ${tt('g.broadcaster')}</div></div></div>`;
    }).join('');
    gamesLoaded = true;
    out.innerHTML = (out.dataset.gwTitle ? `<h3 style="margin:4px 0 10px">${out.dataset.gwTitle}</h3>` : '') + `<p class="note" style="text-align:left">${ttEn('g.live')}${new Date().toLocaleTimeString()}</b>.</p>` + cards;
  } catch (e) { out.innerHTML = '<div class="err">' + tt('err.games') + '</div>'; }
}
document.querySelectorAll('#gamesDays button').forEach(b => b.onclick = () => {
  gamesDay = b.dataset.day === 'next' ? 'next' : +b.dataset.day;
  document.querySelectorAll('#gamesDays button').forEach(x => x.classList.toggle('active', x === b));
  renderGames();
});

// ---------- Weekly Picks ----------
function fixtureDifficulty(allFixtures, gwFrom, gwTo) {
  // teamId -> average difficulty of their matches in that GW range (lower = easier)
  const sum = {}, cnt = {};
  for (const f of allFixtures) {
    if (!f.event || f.event < gwFrom || f.event > gwTo) continue;
    sum[f.team_h] = (sum[f.team_h] || 0) + f.team_h_difficulty; cnt[f.team_h] = (cnt[f.team_h] || 0) + 1;
    sum[f.team_a] = (sum[f.team_a] || 0) + f.team_a_difficulty; cnt[f.team_a] = (cnt[f.team_a] || 0) + 1;
  }
  const out = {}; for (const t in sum) out[t] = sum[t] / cnt[t];
  return out;
}
function firstOpenGW(all) {
  // First gameweek that still has a match to play. FPL's own "finished" flag lags hours
  // behind the final whistle, so a week counts as done when every one of its matches is
  // finished or provisionally finished (90 minutes played, final score in).
  let gw = (B.events.find(e => e.is_current) || B.events.find(e => !e.finished) || B.events[B.events.length - 1]).id;
  while (gw < 38) {
    const gwFx = all.filter(f => f.event === gw);
    if (!gwFx.length || gwFx.some(f => !(f.finished || f.finished_provisional))) break;
    gw++;
  }
  return gw;
}
function nextFixtureText(allFixtures, gw, teamId) {
  const f = allFixtures.find(x => x.event === gw && (x.team_h === teamId || x.team_a === teamId));
  if (!f) return '—';
  return f.team_h === teamId ? teams[f.team_a].short_name + ' (H)' : teams[f.team_h].short_name + ' (A)';
}
function pickSquad(scoreFn, counts, budget, seedList, protectNames) {
  // Greedy by score with max 3 per team and a HARD budget: before taking a player we
  // always keep enough money in reserve to fill the remaining slots at the cheapest
  // prices for those positions — a suggested team must never cost more than £100.0m.
  const eligible = e => (e.status !== 'u' && e.status !== 'i') || e.chance_of_playing_next_round > 25;
  const sorted = [...B.elements].filter(eligible).sort((a, b) => scoreFn(b) - scoreFn(a));
  // Reserve prices use the cheapest player NOT already in the squad — using the squad
  // member himself as the 'floor' understates the true cost of the next slot and used
  // to jam the squad, triggering repair swaps that ate the stars (Haaland, GW15).
  // Reserve a realistic STARTER price per open slot, not the cheapest body in the game:
  // cheapest-price reserve let an expensive seeded core starve the forward slots into
  // £4.2m non-players (GW16 Wildcard). A regular = 450+ minutes this season.
  const cheapestExcl = (t, starter = true) => { let m = Infinity, reg = Infinity; for (const e of B.elements) { if (e.element_type !== t || !eligible(e) || squad.includes(e)) continue; if (e.now_cost < m) m = e.now_cost; if ((e.minutes || 0) >= 450 && e.now_cost < reg) reg = e.now_cost; } return starter && reg !== Infinity ? reg : (m === Infinity ? 40 : m); };
  const reserveFor = (need, starter = true) => Object.entries(need).reduce((s, [t, n]) => s + n * cheapestExcl(+t, starter), 0);
  const squad = [], perTeam = {}, defClubs = {}; let cost = 0;
  const need = { ...counts };
  // Daryan's whole-system rule (My Team, 2026-12-12; Weekly Picks, 2026-12-14):
  // never two defenders from the same club — one conceded goal kills both.
  // GK + defender from the same club is fine. Applies to seeded core too:
  // the GW16 core seeded De Cuyper + Vuskovic (both Brighton) with no check.
  const doubleDef = p => p.element_type === 2 && defClubs[p.team];
  const tryTake = (p, seedPhase = false) => {
    if (!need[p.element_type] || squad.includes(p)) return false;
    if ((perTeam[p.team] || 0) >= 3) return false;
    if (doubleDef(p)) return false;
    const needAfter = { ...need, [p.element_type]: need[p.element_type] - 1 };
    // Expert-core seeding reserves only the true cheapest floor for remaining slots:
    // starter-price reserve during seeding blocked core forwards (GW16 final:
    // Calvert-Lewin in wildcardCore but invisible in the 15, £76.4m seeded before him).
    // Greedy fill still reserves starter prices so non-core slots are not fodder.
    if (cost + p.now_cost + reserveFor(needAfter, !seedPhase) > budget) return false;
    squad.push(p); perTeam[p.team] = (perTeam[p.team] || 0) + 1; if (p.element_type === 2) defClubs[p.team] = 1; cost += p.now_cost; need[p.element_type]--;
    return true;
  };
  // The expert core is seeded FIRST, in core order, before the greedy loop: the cores
  // ARE the consensus, and the model's job is to complete the squad around them inside
  // the budget — never to squeeze them out (the GW15 bug: Haaland and Raya vanished).
  // tryTake still enforces position counts, the 3-per-team cap and the budget reserve,
  // so a core name that cannot fit is skipped gracefully, in priority order.
  // Seeding never displaces: a name that cannot fit is skipped, and the greedy
  // fill spends the leftover money on the best available players instead. (An
  // earlier displacement retry sacrificed B.Fernandes to fit Isak — a priority
  // inversion.) Priority is NOT the core list's written order: cores are written
  // grouped by position (GK, DEF, MID, FWD), so list-order seeding spent the
  // budget on defenders/midfielders first and starved the forwards last —
  // GW16 Wildcard seeded £77.5m of core, then the budget reserve blocked
  // Calvert-Lewin, Thiago and expert-backed Barry (by £0.7m), none of whom
  // appeared in the 15 despite being in the core. So: the two captain seeds
  // go first, then the rest of the core seeds by score (expert-consensus boost
  // + model), so the strongest core names claim their places before the money
  // runs out, whichever position they play.
  if (seedList) {
    // Duplicate web_names exist (Palmer the midfielder and Palmer the goalkeeper):
    // a seeded name means the outfield player when both exist.
    const seedPlayers = seedList.map(n => { const c = sorted.filter(x => x.web_name === n); return c.find(x => x.element_type > 1) || c[0]; }).filter(Boolean);
    const ordered = [...seedPlayers.slice(0, 2), ...seedPlayers.slice(2).sort((a, b) => scoreFn(b) - scoreFn(a))];
    for (const p of ordered) tryTake(p, true);
  }
  for (const p of sorted) tryTake(p);
  // Any slot still open: fill cheapest-first, still always inside the budget.
  for (const p of [...B.elements].filter(eligible).sort((a, b) => a.now_cost - b.now_cost)) tryTake(p, true); // true-floor reserve: a full 15 inside £100m beats starter-price reserve
  // Last resort (per-team cap blocked everything): relax the cap, keep the budget
  // and keep the no-double-defence rule — it is a hard rule, not a preference.
  if (Object.values(need).some(n => n > 0)) {
    for (const p of [...B.elements].filter(eligible).sort((a, b) => a.now_cost - b.now_cost)) {
      if (!need[p.element_type] || squad.includes(p) || doubleDef(p)) continue;
      const needAfter = { ...need, [p.element_type]: need[p.element_type] - 1 };
      if (cost + p.now_cost + reserveFor(needAfter, false) > budget) continue;
      squad.push(p); cost += p.now_cost; need[p.element_type]--;
    }
  }
  // Repair: a slot can still be open when the cheapest player at a position was already
  // IN the squad (the true floor for the next slot is then higher than the reserve).
  // Free money by downgrading the squad member whose cheaper same-position replacement
  // loses the least score, then fill — the squad always ends full AND inside the budget.
  let guard = 0;
  while (Object.values(need).some(n => n > 0) && guard++ < 40) {
    let filled = false;
    for (const p of [...B.elements].filter(eligible).sort((a, b) => a.now_cost - b.now_cost)) {
      if (!need[p.element_type] || squad.includes(p) || doubleDef(p)) continue;
      if (cost + p.now_cost > budget) continue;
      squad.push(p); perTeam[p.team] = (perTeam[p.team] || 0) + 1; if (p.element_type === 2) defClubs[p.team] = 1; cost += p.now_cost; need[p.element_type]--; filled = true;
    }
    if (filled) continue;
    let bestSwap = null;
    for (const outP of squad) {
      if ((seedList && seedList.slice(0, 2).includes(outP.web_name)) || (protectNames && protectNames.includes(outP.web_name) && outP.element_type > 1)) continue; // captains never swapped out; other core may downgrade so the 15 fits £100m
      const alt = B.elements.filter(e => e.element_type === outP.element_type && !squad.includes(e) && eligible(e) && e.now_cost < outP.now_cost && !(e.element_type === 2 && squad.some(q => q !== outP && q.element_type === 2 && q.team === e.team))).sort((a, b) => scoreFn(b) - scoreFn(a))[0];
      if (!alt) continue;
      const loss = (scoreFn(outP) - scoreFn(alt)) / (outP.now_cost - alt.now_cost);
      if (!bestSwap || loss < bestSwap.loss) bestSwap = { outP, alt, loss };
    }
    if (!bestSwap) break;
    squad[squad.indexOf(bestSwap.outP)] = bestSwap.alt;
    cost -= bestSwap.outP.now_cost - bestSwap.alt.now_cost;
    perTeam[bestSwap.outP.team]--; perTeam[bestSwap.alt.team] = (perTeam[bestSwap.alt.team] || 0) + 1;
    if (bestSwap.outP.element_type === 2) delete defClubs[bestSwap.outP.team];
    if (bestSwap.alt.element_type === 2) defClubs[bestSwap.alt.team] = 1;
  }
  return { squad, cost };
}
// If a captain-guarantee swap pushed a squad over budget, downgrade the player whose
// cheaper same-position replacement loses the least score, until it fits again.
function trimToBudget(squadObj, scoreFn, budget, protect) {
  let guard = 0;
  while (squadObj.cost > budget && guard++ < 30) {
    let bestSwap = null;
    for (const outP of squadObj.squad) {
      if (protect && outP === protect) continue;
      const alt = B.elements.filter(e => e.element_type === outP.element_type && !squadObj.squad.includes(e) && e.now_cost < outP.now_cost && !(e.element_type === 2 && squadObj.squad.some(q => q !== outP && q.element_type === 2 && q.team === e.team)))
        .sort((a, b) => scoreFn(b) - scoreFn(a))[0];
      if (!alt) continue;
      const saving = outP.now_cost - alt.now_cost;
      const loss = (scoreFn(outP) - scoreFn(alt)) / saving;
      if (!bestSwap || loss < bestSwap.loss) bestSwap = { outP, alt, saving, loss };
    }
    if (!bestSwap) break;
    squadObj.squad[squadObj.squad.indexOf(bestSwap.outP)] = bestSwap.alt;
    squadObj.cost -= bestSwap.saving;
  }
}
// Daryan's rule (2026-12-25): Free Hit and Wildcard suggestions are FULL 15-player
// squads built on the full £100.0m — never an 11 with money left unused. After the
// greedy build, spend leftover budget on same-position upgrades (best score gain
// first) until no affordable upgrade improves the squad. Seeded expert-core names
// are never upgraded away; club cap and no-double-defence still hold.
function upgradeSquad(squadObj, scoreFn, budget, seedList) {
  const eligible = e => (e.status !== 'u' && e.status !== 'i') || e.chance_of_playing_next_round > 25;
  let guard = 0;
  while (guard++ < 30) {
    let best = null;
    for (const outP of squadObj.squad) {
      if (seedList && seedList.includes(outP.web_name)) continue;
      for (const inP of B.elements) {
        if (inP.element_type !== outP.element_type || squadObj.squad.includes(inP) || !eligible(inP)) continue;
        const extra = inP.now_cost - outP.now_cost;
        if (extra <= 0 || squadObj.cost + extra > budget) continue;
        const gain = scoreFn(inP) - scoreFn(outP);
        if (gain <= 0) continue;
        if (squadObj.squad.filter(q => q !== outP && q.team === inP.team).length >= 3) continue;
        if (inP.element_type === 2 && squadObj.squad.some(q => q !== outP && q.element_type === 2 && q.team === inP.team)) continue;
        if (!best || gain > best.gain) best = { outP, inP, extra, gain };
      }
    }
    if (!best) break;
    squadObj.squad[squadObj.squad.indexOf(best.outP)] = best.inP;
    squadObj.cost += best.extra;
  }
  return squadObj;
}
// Best valid XI from a 15: who starts follows the full score (expert consensus
// included), formation judged on the un-boosted base score. #1 captain starts.
function bestXIFor(squad, scoreFn, baseFn, topCap) {
  const byScore = (a, b) => scoreFn(b) - scoreFn(a);
  const pool = t => squad.filter(p => p.element_type === t).sort(byScore);
  const [gkP, defP, midP, fwdP] = [pool(1), pool(2), pool(3), pool(4)];
  let best = null;
  for (const [d, m, f] of [[3, 4, 3], [3, 5, 2], [4, 4, 2], [4, 3, 3], [5, 3, 2], [5, 4, 1], [4, 5, 1]]) {
    const xi = [gkP[0], ...defP.slice(0, d), ...midP.slice(0, m), ...fwdP.slice(0, f)];
    if (xi.length < 11 || xi.includes(undefined)) continue;
    const tot = xi.reduce((s, p) => s + baseFn(p), 0);
    if (!best || tot > best.tot) best = { xi, tot };
  }
  if (topCap && squad.includes(topCap) && best && !best.xi.includes(topCap)) {
    const samePos = best.xi.filter(p => p.element_type === topCap.element_type).sort((a, b) => scoreFn(a) - scoreFn(b));
    if (samePos.length) best.xi[best.xi.indexOf(samePos[0])] = topCap;
  }
  const bench = squad.filter(p => !best.xi.includes(p)).sort((a, b) => (a.element_type - b.element_type) || byScore(a, b));
  return { xi: best.xi, bench };
}
const ADBOARD = '<header class="adboard"><span class="adside"><img decoding="async" class="adlion" src="header-lion.png" alt=""><span class="adword">Fantasy</span></span><span class="goalnet"></span><span class="adside"><span class="adword">Fantasy</span><img decoding="async" class="adlion" src="header-lion.png" alt=""></span></header>';
function squadHtml(title, squad, cost, scoreFn, fxFn, bench) {
  const rows = { 1: [], 2: [], 3: [], 4: [] };
  for (const p of squad) rows[p.element_type].push(p);
  const posName = { 1: tt('pos.1'), 2: tt('pos.2'), 3: tt('pos.3'), 4: tt('pos.4') };
  const cell = p => `<div class="player"><img decoding='async' src="${shirtOf(p)}" alt=""><div class="nm">${p.web_name}</div>${fxFn ? `<span class="fx">${fxFn(p)}</span>` : ''}<div class="min">${money(p.now_cost)} · <span style="white-space:nowrap">${tt('form.lbl')} <bdi>${p.form}</bdi></span></div></div>`;
  const pitch = [1, 2, 3, 4].map(k => rows[k].length ? `<div class="prow">${rows[k].map(cell).join('')}</div>` : '').join('');
  const benchHtml = bench && bench.length ? `<div class="benchstrip"><h3>${tt('subs')}</h3><div class="prow">${bench.map(cell).join('')}</div></div>` : '';
  let h = `<div class="pitch" style="margin-bottom:12px">${ADBOARD}${pitch}</div>${benchHtml}<div class="side"><h3 class="ctitle">${title}${tt('total.word')}${money(cost)}</h3>`;
  const listRows = { 1: [], 2: [], 3: [], 4: [] };
  for (const p of squad.concat(bench || [])) listRows[p.element_type].push(p);
  for (const k of [1, 2, 3, 4]) if (listRows[k].length) h += `<h3>${posName[k]}</h3>${listRows[k].map(p => `<div style="display:flex;gap:9px;align-items:center;margin:6px 0">${shirtImg(p)}<div>${p.web_name} (${teams[p.team].short_name}) — ${money(p.now_cost)}<span style="white-space:nowrap">${tt('form.word')}<bdi>${p.form}</bdi></span>${bench && bench.includes(p) ? tt('sub.tag') : ''}</div></div>`).join('')}`;
  return h + '</div>';
}
async function renderPicks() {
  const all = await api('/api/fixtures-all');
  // Expert consensus collected weekly from Google/web, YouTube, TikTok, X, Facebook & Instagram.
  let picks = null;
  try { picks = await fetchJson('/picks.json'); } catch (e) { /* stats-only fallback */ }
  const gw = (picks && picks.gameweek) || currentGW;
  const gwEv = B.events.find(e => e.id === gw);
  // Stage banner: Early vs Final suggestion, with a live countdown to the next step.
  const stageEl = $('#picksStage');
  if (stageEl && picks && gwEv) {
    const dl = new Date(gwEv.deadline_time);
    const upd = Date.UTC(dl.getUTCFullYear(), dl.getUTCMonth(), dl.getUTCDate() - 1, 9, 30); // final update lands midday 12:30 local, the day before the deadline
    stageTick = { el: stageEl, stage: picks.stage === 'final' ? 'final' : 'early', target: picks.stage === 'final' ? dl.getTime() : upd, deadline: dl.getTime() };
    tickStage();
  }
  $('#picksGw').textContent = tt('st.gw') + iso(gw) + (gwEv ? tt('p.deadline') + iso(new Date(gwEv.deadline_time).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + new Date(gwEv.deadline_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })) : tt('p.nextdl'));
  const diff1 = fixtureDifficulty(all, gw, gw);            // this week only
  const diff5 = fixtureDifficulty(all, gw, gw + 4);        // next 5 weeks
  const played = Math.max(1, currentGW - 1);
  const reliability = p => Math.min(1, (p.minutes || 0) / (played * 90));
  const boost = (list, p) => { if (!list) return 0; const i = list.indexOf(p.web_name); return i < 0 ? 0 : (list.length - i) * 1.1; };
  // The expert captain ranking steers the model too: the site's #1 captain must never end up benched.
  const capBoost = p => { if (!picks || !picks.captains) return 0; const i = picks.captains.indexOf(p.web_name); return i < 0 ? 0 : (picks.captains.length - i) * 2; };
  // Attacking ceiling (Daryan's close-call rule): a midfielder/forward who regularly
  // gets goal involvements can outscore a defender's safer floor, so xGI per 90 earns
  // a capped bonus in both scores. Easy/hard runs already enter via diff1/diff5.
  const ceiling = p => p.element_type >= 3 && (p.minutes || 0) >= 270 ? Math.min(1.2, (parseFloat(p.expected_goal_involvements) || 0) / (p.minutes / 90)) * 2 : 0;
  const base1 = p => (parseFloat(p.ep_next) || 0) * 2 + parseFloat(p.form) + (6 - (diff1[p.team] || 3)) * 1.2 + reliability(p) * 2 + ceiling(p);
  const base5 = p => parseFloat(p.form) * 1.5 + parseFloat(p.points_per_game) + (6 - (diff5[p.team] || 3)) * 1.5 + reliability(p) * 2 + (parseFloat(p.ep_next) || 0) + ceiling(p);
  const score1 = p => base1(p) + boost(picks && picks.freeHitCore, p) + capBoost(p);
  const score5 = p => base5(p) + boost(picks && picks.wildcardCore, p) + capBoost(p);
  // Captains: expert consensus order first (from picks.json), with the stats model as backup.
  let caps = [];
  if (picks && picks.captains) caps = picks.captains.map(n => B.elements.find(p => p.web_name === n)).filter(Boolean);
  if (caps.length < 5) {
    const extra = [...B.elements].filter(p => p.element_type >= 3 && !caps.includes(p)).sort((a, b) => score1(b) - score1(a));
    caps = caps.concat(extra).slice(0, 5);
  } else caps = caps.slice(0, 5);
  // Daryan's rule (2026-12-09): the named sources are NEVER shown on the site — visitors
  // see only the generic "collected by our team" note, not where the picks come from.
  const srcHtml = picks ? `<div class="side" style="margin-top:16px"><p class="note" style="text-align:left">${picks.note}${ttEn('p.collected')}${picks.updated}.</p></div>` : '';
  $('#captains').innerHTML = `<h2 class="ctitle">${tt('p.caps')}${gw}</h2><div class="side" dir="ltr">${caps.map((p, i) => `<div style="display:flex;gap:9px;align-items:flex-start;margin:8px 0">${shirtImg(p)}<div style="flex:1;min-width:0"><b>${i + 1}. ${p.web_name}</b> (${teams[p.team].short_name}) vs ${nextFixtureText(all, gw, p.team)} — ${ttEn('p.form')} ${p.form}, ${ttEn('p.exp')} ${p.ep_next}, ${money(p.now_cost)}${picks && picks.captains && picks.captains.includes(p.web_name) ? ttEn('p.consensus') : ''}</div></div>`).join('')}</div>`;
  $('#consensusBox').innerHTML = srcHtml;
  const topCap = picks && picks.captains && picks.captains.length ? B.elements.find(p => p.web_name === picks.captains[0]) : null;
  // Full 15-player squads on the full £100.0m for BOTH chips (Daryan, 2026-12-25):
  // best XI on the pitch, other 4 as substitutes, leftover budget spent on upgrades.
  const fhSeed = picks ? [...picks.captains.slice(0, 2), ...picks.freeHitCore.filter(n => !picks.captains.slice(0, 2).includes(n))] : null;
  const fh = upgradeSquad(pickSquad(score1, { 1: 2, 2: 5, 3: 5, 4: 3 }, 1000, fhSeed, picks && picks.captains), score1, 1000, fhSeed);
  if (topCap && !fh.squad.includes(topCap)) {
    const samePos = fh.squad.filter(p => p.element_type === topCap.element_type).sort((a, b) => score1(a) - score1(b));
    if (samePos.length) { const outP = samePos[0]; fh.squad[fh.squad.indexOf(outP)] = topCap; fh.cost += topCap.now_cost - outP.now_cost; }
    if (fh.cost > 1000) trimToBudget(fh, score1, 1000, topCap);
  }
  const fhBest = bestXIFor(fh.squad, score1, base1, topCap);
  $('#freehit').innerHTML = squadHtml(tt('p.fhTitle') + iso('GW' + gw), fhBest.xi, fh.cost, score1, p => nextFixtureText(all, gw, p.team), fhBest.bench);
  const wcSeed = picks ? [...picks.captains.slice(0, 2), ...picks.wildcardCore.filter(n => !picks.captains.slice(0, 2).includes(n))] : null;
  const wc = upgradeSquad(pickSquad(score5, { 1: 2, 2: 5, 3: 5, 4: 3 }, 1000, wcSeed, picks && picks.captains), score5, 1000, wcSeed);
  const wcBest = bestXIFor(wc.squad, score5, base5, topCap);
  $('#wildcard').innerHTML = squadHtml(tt('p.wcTitle') + iso('GW' + gw + '–' + (gw + 4)), wcBest.xi, wc.cost, score5, p => nextFixtureText(all, gw, p.team), wcBest.bench);
}

// ---------- Injuries & News ----------


async function renderBan() {
  const out = $('#banOut'); if (!out) return;
  try {
    const fresh = B && B.elements ? B : await api('/api/bootstrap');
    const card = e => {
      const t = fresh.teams.find(x => x.id === e.team);
      return `<div class="newscard"><img class="face" src="${photoOf(e)}" alt="" onerror="this.onerror=null;this.src='${shirtOf(e, fresh)}'"><div><div><b>${e.web_name}</b> <span class="src">${t ? t.short_name : ''}</span></div><div>🟨 × ${e.yellow_cards} — one more booking = a ban</div></div></div>`;
    };
    const group = (list, title) => list.length ? '<h2 style="margin-top:14px">' + title + '</h2>' + list.sort((x, y) => parseFloat(y.selected_by_percent) - parseFloat(x.selected_by_percent)).map(card).join('') : '';
    const four = fresh.elements.filter(e => e.yellow_cards === 4);
    const nine = fresh.elements.filter(e => e.yellow_cards === 9);
    out.innerHTML = group(nine, '🟨 One card from a 2-match ban (9 yellows)') + group(four, '🟨 One card from a 1-match ban (4 yellows)') || '<div class="err">No players are one card from a ban right now.</div>';
    if (!four.length && !nine.length) out.innerHTML = '<div class="newscard"><div>✅ No players are one yellow card from a ban right now.</div></div>';
  } catch (e) { if (!out.dataset.done) out.innerHTML = '<div class="err">' + tt('err.retry') + '</div>'; }
  out.dataset.done = '1';
}

async function renderTarget() {
  const out = $('#targetOut'); if (!out) return;
  try {
    const fresh = B && B.elements ? B : await api('/api/bootstrap');
    const all = await api('/api/fixtures-all');
    const gw = firstOpenGW(all);
    const fdr = fixtureDifficulty(all, gw, gw + 4);
    const posName = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };
    const ranked = [...fresh.teams].sort((x, y) => (fdr[x.id] || 3) - (fdr[y.id] || 3));
    out.innerHTML = '<h2 style="margin-top:4px">Easiest fixture runs — GW' + gw + ' to GW' + (gw + 4) + '</h2>' + ranked.map((t, i) => {
      const fx = all.filter(f => f.event >= gw && f.event <= gw + 4 && (f.team_h === t.id || f.team_a === t.id))
        .sort((x, y) => x.event - y.event).slice(0, 5)
        .map(f => {
          const home = f.team_h === t.id;
          const opp = fresh.teams.find(x => x.id === (home ? f.team_a : f.team_h));
          const d = home ? f.team_h_difficulty : f.team_a_difficulty;
          return `<span class="flag d${d}">${opp ? opp.short_name : '?'} (${home ? 'H' : 'A'})</span>`;
        }).join(' ');
      const best = fresh.elements.filter(e => e.team === t.id && e.status !== 'i' && e.status !== 's' && e.status !== 'u' && e.minutes >= 200)
        .sort((x, y) => (parseFloat(y.ep_next || 0) * 2 + parseFloat(y.form)) - (parseFloat(x.ep_next || 0) * 2 + parseFloat(x.form)))[0];
      const avg = fdr[t.id] || 3;
      return `<div class="newscard"><img decoding='async' class="face" src="https://resources.premierleague.com/premierleague/badges/50/t${t.code}.png" alt="" style="object-fit:contain;background:#fff"><div><div><b>${i + 1}. ${t.name}</b> <span class="flag d${Math.max(1, Math.min(5, Math.round(avg)))}">avg ${avg.toFixed(1)}</span></div><div style="margin:3px 0">${fx}</div>${best ? `<div>⭐ Best pick: <b>${best.web_name}</b> <span class="src">${posName[best.element_type]} · £${(best.now_cost / 10).toFixed(1)}m · Form ${best.form}</span></div>` : ''}</div></div>`;
    }).join('');
  } catch (e) { if (!out.dataset.done) out.innerHTML = '<div class="err">' + tt('err.retry') + '</div>'; }
  out.dataset.done = '1';
}

async function renderSwings() {
  const out = $('#swingsOut'); if (!out) return;
  try {
    const fresh = B && B.teams ? B : await api('/api/bootstrap');
    const all = await api('/api/fixtures-all');
    const gw = firstOpenGW(all);
    const nowF = fixtureDifficulty(all, gw, gw + 2);
    const laterF = fixtureDifficulty(all, gw + 3, gw + 5);
    const turnGw = gw + 3;
    const flags = (tid, g1, g2) => all.filter(f => f.event >= g1 && f.event <= g2 && (f.team_h === tid || f.team_a === tid))
      .sort((x, y) => x.event - y.event)
      .map(f => {
        const home = f.team_h === tid;
        const opp = fresh.teams.find(x => x.id === (home ? f.team_a : f.team_h));
        const d = home ? f.team_h_difficulty : f.team_a_difficulty;
        return `<span class="flag d${d}">${opp ? opp.short_name : '?'} (${home ? 'H' : 'A'})</span>`;
      }).join(' ');
    const card = (t, s) => {
      const swing = s.later - s.now;
      const good = swing < 0;
      return `<div class="newscard"><img decoding='async' class="face" src="https://resources.premierleague.com/premierleague/badges/50/t${t.code}.png" alt="" style="object-fit:contain;background:#fff"><div><div><b>${t.name}</b> <span class="flag ${s.now <= 2.5 ? 'd2' : s.now >= 3.5 ? 'd5' : 'd3'}">now ${s.now.toFixed(1)}</span> → <span class="flag ${s.later <= 2.5 ? 'd2' : s.later >= 3.5 ? 'd5' : 'd3'}">from GW${turnGw} ${s.later.toFixed(1)}</span></div><div style="margin:3px 0">${flags(t.id, gw, gw + 2)} <span class="src">then</span> ${flags(t.id, gw + 3, gw + 5)}</div><div>${good ? '💚 Fixtures turn <b>easy</b> — the time to buy their players is before GW' + turnGw + '.' : '🔴 Fixtures turn <b>hard</b> — plan ahead, their players get risky from GW' + turnGw + '.'}</div></div></div>`;
    };
    const rows = fresh.teams.map(t => ({ t, now: nowF[t.id], later: laterF[t.id] }))
      .filter(r => r.now && r.later)
      .map(r => ({ ...r, swing: r.later - r.now }));
    const easy = rows.filter(r => r.swing <= -0.4).sort((x, y) => x.swing - y.swing);
    const hard = rows.filter(r => r.swing >= 0.4).sort((x, y) => y.swing - x.swing);
    let html = '';
    html += '<h2 style="margin-top:4px">💚 Turning easy from GW' + turnGw + '</h2>' + (easy.length ? easy.map(r => card(r.t, r)).join('') : '<p class="note" style="text-align:left">No team\'s fixtures turn much easier in that window.</p>');
    html += '<h2 style="margin-top:18px">🔴 Turning hard from GW' + turnGw + '</h2>' + (hard.length ? hard.map(r => card(r.t, r)).join('') : '<p class="note" style="text-align:left">No team\'s fixtures turn much harder in that window.</p>');
    out.innerHTML = html;
  } catch (e) { if (!out.dataset.done) out.innerHTML = '<div class="err">' + tt('err.retry') + '</div>'; }
  out.dataset.done = '1';
}

// ---------- My Team Assistant ----------
function estimateFT(history) {
  const chipGw = {};
  for (const c of (history.chips || [])) chipGw[c.event] = c.name;
  let ft = 1;
  const weeks = [...(history.current || [])].sort((x, y) => x.event - y.event);
  for (const w of weeks) {
    const chip = chipGw[w.event];
    if (chip === 'wildcard' || chip === 'freehit') { ft = 1; continue; }
    const used = Math.max(0, (w.event_transfers || 0) - Math.floor((w.event_transfers_cost || 0) / 4));
    ft = Math.min(5, Math.max(0, ft - used) + 1);
  }
  return ft;
}

async function analyseTeam(id) {
  const out = $('#myteamOut');
  out.innerHTML = '<p class="note" style="text-align:left">Reading your team…</p>';
  try {
    const fresh = B && B.elements ? B : await api('/api/bootstrap');
    const all = await api('/api/fixtures-all');
    const entry = await api('/api/entry/' + id);
    const lastGW = entry.current_event;
    const targetGW = firstOpenGW(all);
    const [picksData, transfers, history] = await Promise.all([
      api('/api/picks/' + id + '/' + lastGW),
      api('/api/transfers/' + id).catch(() => []),
      api('/api/history/' + id).catch(() => ({ current: [], chips: [] })),
    ]);
    // Current squad: last gameweek's picks, with this week's transfers applied.
    let bank = (picksData.entry_history && picksData.entry_history.bank) || 0;
    const squadIds = new Set(picksData.picks.map(p => p.element));
    const boughtPrice = {};
    for (const t of [...transfers].sort((x, y) => (x.time < y.time ? -1 : 1))) {
      boughtPrice[t.element_in] = t.element_in_cost;
      if (t.event === targetGW) {
        squadIds.delete(t.element_out); squadIds.add(t.element_in);
        bank += (t.element_out_cost || 0) - (t.element_in_cost || 0);
      }
    }
    const el = eid => fresh.elements.find(e => e.id === eid);
    const squad = [...squadIds].map(el).filter(Boolean);
    if (squad.length < 11) throw new Error('squad not found');
    const sellPrice = p => {
      const buy = boughtPrice[p.id] != null ? boughtPrice[p.id] : (p.now_cost - (p.cost_change_start || 0));
      return p.now_cost <= buy ? p.now_cost : buy + Math.floor((p.now_cost - buy) / 2);
    };
    // Fixture difficulty per team: next match, and average of next 3.
    const teamFx = {};
    for (const t of fresh.teams) {
      const mine = all.filter(f => f.event >= targetGW && (f.team_h === t.id || f.team_a === t.id)).sort((x, y) => x.event - y.event);
      const d = f => (f.team_h === t.id ? f.team_h_difficulty : f.team_a_difficulty);
      teamFx[t.id] = { next: mine[0] ? d(mine[0]) : 3, next3: mine.slice(0, 3).length ? mine.slice(0, 3).reduce((s, f) => s + d(f), 0) / mine.slice(0, 3).length : 3, fx: mine[0] || null };
    }
    // European midweek before the target gameweek (rotation risk for non-nailed players).
    let euTeams = new Set();
    try { const eu = await fetchJson('/europe.json'); euTeams = new Set((eu.items || []).filter(it => it.gw === targetGW).map(it => it.team)); } catch (e) { /* optional */ }
    const unavailable = p => p.status === 'i' || p.status === 's' || p.status === 'u' || (p.chance_of_playing_next_round != null && p.chance_of_playing_next_round <= 25);
    const score = p => {
      if (unavailable(p)) return -50;
      let s = (+p.ep_next || 0) + (+p.form || 0) * 0.6 + (3.2 - teamFx[p.team].next) * 0.9 + (3.2 - teamFx[p.team].next3) * 0.4;
      if (p.minutes >= 900 && p.starts >= 10) s += 0.5; else if (p.minutes >= 450) s += 0.15; else if (p.minutes < 300) s -= 0.8;
      if (p.chance_of_playing_next_round === 50) s -= 1.5; else if (p.chance_of_playing_next_round === 75) s -= 0.5;
      if (euTeams.has((fresh.teams.find(t => t.id === p.team) || {}).name) && !(p.minutes >= 900 && p.starts >= 10)) s -= 0.3;
      return s;
    };
    const tScore = p => {
      if (unavailable(p)) return -50;
      let s = (+p.ep_next || 0) * 0.7 + (+p.points_per_game || 0) * 0.8 + (+p.form || 0) * 0.5 + (3.2 - teamFx[p.team].next3) * 0.9;
      if (p.minutes >= 900 && p.starts >= 10) s += 0.5; else if (p.minutes >= 450) s += 0.15; else if (p.minutes < 300) s -= 0.8;
      return s;
    };
    const byType = { 1: [], 2: [], 3: [], 4: [] };
    for (const p of squad) byType[p.element_type].push(p);
    for (const k of [1, 2, 3, 4]) byType[k].sort((x, y) => score(y) - score(x));
    let bestXI = null;
    for (let d = 3; d <= 5; d++) for (let m = 2; m <= 5; m++) for (let f = 1; f <= 3; f++) {
      if (d + m + f !== 10) continue;
      const xi = [byType[1][0], ...byType[2].slice(0, d), ...byType[3].slice(0, m), ...byType[4].slice(0, f)];
      if (xi.some(p => !p)) continue;
      const total = xi.reduce((s, p) => s + score(p), 0);
      if (!bestXI || total > bestXI.total) bestXI = { xi, total };
    }
    const xiSet = new Set(bestXI.xi.map(p => p.id));
    const restOut = squad.filter(p => !xiSet.has(p.id) && p.element_type !== 1).sort((x, y) => score(y) - score(x));
    const restGk = squad.filter(p => !xiSet.has(p.id) && p.element_type === 1);
    const bench = [...restGk, ...restOut];
    const capScore = p => score(p) + (+p.points_per_game || 0) * 0.45;
    const xiSorted = [...bestXI.xi].sort((x, y) => capScore(y) - capScore(x) || (+y.ep_next || 0) - (+x.ep_next || 0));
    let captain = xiSorted[0];
    let vice = xiSorted.find(p => p.element_type !== 1 && p !== captain) || xiSorted[1];
    let capFromConsensus = false;
    try {
      const pk = await fetchJson('/picks.json');
      if (pk && pk.gameweek === targetGW && Array.isArray(pk.captains) && pk.captains.length) {
        const inXI = pk.captains.map(n => bestXI.xi.find(p => p.web_name === n)).filter(Boolean);
        if (inXI.length) {
          captain = inXI[0]; capFromConsensus = true;
          vice = (inXI[1] && inXI[1] !== captain) ? inXI[1] : (xiSorted.find(p => p.element_type !== 1 && p !== captain) || xiSorted[1]);
        }
      }
    } catch (e) { /* picks.json optional */ }
    const fxText = p => { const f = teamFx[p.team].fx; if (!f) return ''; const home = f.team_h === p.team; const opp = fresh.teams.find(t => t.id === (home ? f.team_a : f.team_h)); return (opp ? opp.short_name : '?') + (home ? ' (H)' : ' (A)'); };
    const ft = estimateFT(history);
    const teamName = entry.name || 'Your team';
    const mgr = ((entry.player_first_name || '') + ' ' + (entry.player_last_name || '')).trim();
    let html = `<div class="newscard"><div><b>${teamName}</b>${mgr ? ' — ' + mgr : ''}<br><span class="src">Gameweek ${targetGW} plan · Bank ${money(bank)} · About ${ft} free transfer${ft === 1 ? '' : 's'} · Squad value ${money((picksData.entry_history && picksData.entry_history.value) || 0)}</span></div></div>`;
    html += `<h2 style="margin-top:16px">✅ Suggested starting XI</h2>`;
    html += squadHtml('Suggested XI', bestXI.xi, bestXI.xi.reduce((s, p) => s + p.now_cost, 0), score, fxText, bench);
    html += `<div class="newscard"><div>👑 <b>Captain: ${captain.web_name}</b> (${(fresh.teams.find(t => t.id === captain.team) || {}).short_name || ''}) vs ${fxText(captain)} — expected ${captain.ep_next} pts, form ${captain.form}${capFromConsensus ? ' · also our experts\' #1 captain pick this week' : ''}<br>🛡️ <b>Vice-captain: ${vice.web_name}</b> — steps in if the captain does not play.</div></div>`;
    // Bench notes for notable omissions.
    const xiMinOut = Math.min(...bestXI.xi.filter(p => p.element_type !== 1).map(p => score(p)));
    const benchNotes = bench.filter(p => p.element_type !== 1 && ((+p.form || 0) >= 4 || p.now_cost >= 65)).map(p => {
      const reason = unavailable(p) ? 'he is a doubt/unavailable this week'
        : ((+p.ep_next || 0) < 2.5 && teamFx[p.team].next <= 3) ? 'a good fixture (' + fxText(p) + '), but the official expected points are low (' + p.ep_next + ') after some quiet games — a close call, your choice'
        : teamFx[p.team].next >= 4 ? 'a hard fixture this week (' + fxText(p) + ', difficulty ' + teamFx[p.team].next + ')'
        : (+p.form || 0) < 2.5 ? 'his form has dropped off (form ' + p.form + ')'
        : (score(p) > xiMinOut - 1.2) ? 'a close call — the starters just edge him this week'
        : 'his numbers rate just below the starters this week';
      return `<div>🪑 <b>${p.web_name}</b> benched — ${reason}.</div>`;
    }).join('');
    if (benchNotes) html += `<div class="newscard"><div>${benchNotes}</div></div>`;
    // Transfer engine: a sequential plan — each chosen move is applied to the squad
    // (player out, player in, bank and club counts updated) before the next is picked,
    // so the same replacement can never be suggested twice and the money stays honest.
    const planState = { ids: new Set(squadIds), bank, clubs: {} };
    for (const p of squad) planState.clubs[p.team] = (planState.clubs[p.team] || 0) + 1;
    const bestMove = () => {
      let best = null;
      for (const outId of planState.ids) {
        const outP = el(outId); if (!outP) continue;
        const budget = sellPrice(outP) + planState.bank;
        const rep = fresh.elements.filter(e => e.element_type === outP.element_type && !planState.ids.has(e.id) && !unavailable(e) && e.now_cost <= budget && ((planState.clubs[e.team] || 0) - (e.team === outP.team ? 1 : 0)) < 3)
          .sort((x, y) => score(y) - score(x))[0];
        if (!rep) continue;
        const gain = score(rep) - score(outP);
        const mustSell = unavailable(outP);
        if (gain >= 1.0 || (mustSell && gain > -0.5)) {
          if (!best || (mustSell && !best.mustSell) || (mustSell === best.mustSell && gain > best.gain)) best = { outP, rep, gain, mustSell };
        }
      }
      return best;
    };
    const plan = [];
    for (let step = 0; step < Math.max(1, ft); step++) {
      const mv = bestMove();
      if (!mv) break;
      plan.push(mv);
      planState.ids.delete(mv.outP.id); planState.ids.add(mv.rep.id);
      planState.bank += sellPrice(mv.outP) - mv.rep.now_cost;
      planState.clubs[mv.outP.team]--; planState.clubs[mv.rep.team] = (planState.clubs[mv.rep.team] || 0) + 1;
    }
    for (const mv of plan) {
      const chosenGain = tScore(mv.rep) - tScore(mv.outP);
      let alt = null;
      for (const other of squad) {
        if (other.element_type !== mv.outP.element_type || other.id === mv.outP.id) continue;
        if (plan.some(m2 => m2 !== mv && m2.outP.id === other.id)) continue;
        const g = tScore(mv.rep) - tScore(other);
        if (g >= 1.0 && g >= chosenGain - 1.0 && (!alt || g > alt.gain)) alt = { outP: other, gain: g };
      }
      mv.alt = alt;
    }
    const hitMove = plan.length ? (() => { const mv = bestMove(); return (mv && mv.gain >= 2.2 && mv.outP.element_type !== 1) ? mv : null; })() : null;
    const whyOut = p => unavailable(p) ? 'injured, suspended or a strong doubt' : (p.minutes < 300 ? 'barely plays — just ' + p.minutes + ' minutes all season' : (teamFx[p.team].next >= 4 ? 'form ' + p.form + ' and a hard fixture (' + fxText(p) + ', difficulty ' + teamFx[p.team].next + ')' : 'a quiet run of form (' + p.form + ') — the money works harder elsewhere'));
    const moveCard = (mv, label) => `<div class="newscard"><img decoding='async' class="face" src="${photoOf(mv.rep)}" onerror="this.onerror=null;this.src='${shirtOf(mv.rep)}'" alt=""><div><div>${label}</div><div>❌ <b>SELL ${mv.outP.web_name}</b> (${(fresh.teams.find(t => t.id === mv.outP.team) || {}).short_name || ''}) — ${whyOut(mv.outP)} · sells for ${money(sellPrice(mv.outP))}</div><div>✅ <b>BUY ${mv.rep.web_name}</b> (${(fresh.teams.find(t => t.id === mv.rep.team) || {}).short_name || ''}) — form ${mv.rep.form}, expected ${mv.rep.ep_next} pts, next: ${fxText(mv.rep)} (difficulty ${teamFx[mv.rep.team].next}) · costs ${money(mv.rep.now_cost)}</div>${mv.alt ? `<div>🔀 <b>Close alternative:</b> SELL ${mv.alt.outP.web_name} instead — over the next 3 weeks he rates almost as high to sell. Your call.</div>` : ''}</div></div>`;
    html += '<h2 style="margin-top:16px">🔁 Transfers</h2>';
    if (!plan.length) {
      html += '<div class="newscard"><div>✅ <b>No transfer needed this week.</b> No player you can afford clearly beats what you already own — keep your free transfer and let it roll to next week.</div></div>';
    } else {
      plan.forEach((mv, i) => { html += moveCard(mv, i === 0 ? '⭐ <b>Your free transfer this week:</b>' : '⭐ <b>Free transfer ' + (i + 1) + ' of ' + ft + ':</b>'); });
      if (hitMove) html += moveCard(hitMove, '⚠️ <b>Only if you want a −4 hit:</b> one more upgrade big enough to be worth it —');
    }
    html += '<p class="note" style="text-align:left">Advice is calculated in your browser from the official FPL data — form, expected points, fixtures, minutes and availability. It suggests the plan; the transfers themselves are made in the official FPL app.</p>';
    out.innerHTML = html;
    try { localStorage.setItem('klfp-myteam-id', String(id)); } catch (e) { /* private mode */ }
  } catch (e) {
    out.innerHTML = '<div class="err">Could not load that team — check the Team ID and try again. Your ID is the number in your FPL team page link.</div>';
  }
}

async function renderMyTeam() {
  const btn = $('#teamGo');
  if (btn && !btn.dataset.bound) {
    btn.dataset.bound = '1';
    btn.onclick = () => { const v = ($('#teamIdInput').value || '').trim(); if (v) analyseTeam(v); };
    let saved = '';
    try { saved = localStorage.getItem('klfp-myteam-id') || ''; } catch (e) { /* private mode */ }
    if (saved) { $('#teamIdInput').value = saved; analyseTeam(saved); }
  }
}

async function renderPlanner() {
  const out = $('#plannerOut'); if (!out) return;
  try {
    const fresh = B && B.teams ? B : await api('/api/bootstrap');
    const all = await api('/api/fixtures-all');
    const gw = firstOpenGW(all);
    const byGw = {};
    for (const f of all) {
      if (!f.event || f.event < gw) continue;
      (byGw[f.event] = byGw[f.event] || []).push(f);
    }
    const name = id => { const t = fresh.teams.find(x => x.id === id); return t ? t.short_name : '?'; };
    let html = '', any = false;
    for (let g = gw; g <= 38; g++) {
      const fx = byGw[g] || [];
      const count = {};
      for (const f of fx) {
        (count[f.team_h] = count[f.team_h] || []).push(name(f.team_a) + ' (H)');
        (count[f.team_a] = count[f.team_a] || []).push(name(f.team_h) + ' (A)');
      }
      const doubles = Object.keys(count).filter(id => count[id].length === 2);
      const blanks = fresh.teams.filter(t => !count[t.id]);
      if (!doubles.length && !blanks.length) continue;
      any = true;
      html += '<h2 style="margin-top:14px">Gameweek ' + g + '</h2>';
      if (doubles.length) html += '<div class="newscard"><div>⚡ <b>Double gameweek:</b> ' + doubles.map(id => '<b>' + name(+id) + '</b> — ' + count[id].join(' + ')).join(' · ') + '</div></div>';
      if (blanks.length) html += '<div class="newscard"><div>🚫 <b>Blank gameweek:</b> ' + blanks.map(t => '<b>' + t.short_name + '</b>').join(', ') + ' — no match this week</div></div>';
    }

    try {
      const eu = await fetchJson('/europe.json');
      const byGwEu = {};
      for (const it of (eu.items || [])) { if (it.gw >= gw) (byGwEu[it.gw] = byGwEu[it.gw] || []).push(it); }
      const euGws = Object.keys(byGwEu).sort((x, y) => x - y);
      if (euGws.length) {
        html += '<p class="note" style="text-align:left;margin-top:16px">These clubs have a European match in the midweek before that gameweek — tired legs and rotated line-ups are common, so their FPL stars carry extra bench risk that week.</p>';
        const card = it => { const tm = fresh.teams.find(x => x.name === it.team); return '<div class="newscard">' + (tm ? '<img decoding="async" class="face" src="https://resources.premierleague.com/premierleague/badges/50/t' + tm.code + '.png" alt="" style="object-fit:contain;background:#fff">' : '') + '<div><img decoding="async" src="/trophy.png" alt="" style="height:15px;vertical-align:-2px"> <b>' + it.team + '</b> — ' + (it.home ? 'vs ' : 'at ') + it.opp + ' · ' + it.comp + ' · ' + it.date + '</div></div>'; };
        for (const g of euGws) {
          const ucl = byGwEu[g].filter(it => it.comp === 'Champions League');
          const rest = byGwEu[g].filter(it => it.comp !== 'Champions League');
          html += '<h2 style="margin-top:14px">Gameweek ' + g + '</h2>' + ucl.map(card).join('');
          if (rest.length) html += '<h2 style="margin-top:14px"><img decoding="async" src="/trophy.png" alt="" style="height:20px;vertical-align:-3px"> Also playing in Europe — rotation risk</h2>' + rest.map(card).join('');
        }
        html += '<p class="note" style="text-align:left">European league-phase fixtures, checked ' + (eu.updated || '') + '. Knockout-round fixtures will be added after the draws.</p>';
      }
    } catch (e) { /* europe.json optional */ }
    out.innerHTML = html;
  } catch (e) { if (!out.dataset.done) out.innerHTML = '<div class="err">' + tt('err.retry') + '</div>'; }
  out.dataset.done = '1';
}

async function renderClean() {
  const out = $('#cleanOut'); if (!out) return;
  try {
    const fresh = B && B.elements ? B : await api('/api/bootstrap');
    const all = await api('/api/fixtures-all');
    const gw = firstOpenGW(all);
    const fdr = fixtureDifficulty(all, gw, gw + 3);
    const S = {};
    for (const t of fresh.teams) S[t.id] = { id: t.id, p: 0, cs: 0, gc: 0 };
    for (const f of all) {
      if (!(f.finished || f.finished_provisional) || f.team_h_score === null || f.team_a_score === null) continue;
      S[f.team_h].p++; S[f.team_a].p++;
      S[f.team_h].gc += f.team_a_score; S[f.team_a].gc += f.team_h_score;
      if (f.team_a_score === 0) S[f.team_h].cs++;
      if (f.team_h_score === 0) S[f.team_a].cs++;
    }
    const posName = { 1: 'GK', 2: 'DEF' };
    const ranked = Object.values(S).filter(s => s.p > 0)
      .map(s => ({ s, score: (s.cs / s.p) * 100 + (6 - (fdr[s.id] || 3)) * 8 }))
      .sort((x, y) => y.score - x.score).slice(0, 10);
    out.innerHTML = '<h2 style="margin-top:4px">Strongest defences — and their next 4 fixtures</h2>' + ranked.map(({ s }, i) => {
      const t = fresh.teams.find(x => x.id === s.id);
      const fx = all.filter(f => f.event >= gw && f.event <= gw + 3 && (f.team_h === s.id || f.team_a === s.id))
        .sort((x, y) => x.event - y.event).slice(0, 4)
        .map(f => {
          const home = f.team_h === s.id;
          const opp = fresh.teams.find(x => x.id === (home ? f.team_a : f.team_h));
          const d = home ? f.team_h_difficulty : f.team_a_difficulty;
          return `<span class="flag d${d}">${opp ? opp.short_name : '?'} (${home ? 'H' : 'A'})</span>`;
        }).join(' ');
      const best = fresh.elements.filter(e => e.team === s.id && (e.element_type === 1 || e.element_type === 2) && e.status !== 'i' && e.status !== 's' && e.status !== 'u')
        .sort((x, y) => y.total_points - x.total_points)[0];
      return `<div class="newscard"><img decoding='async' class="face" src="https://resources.premierleague.com/premierleague/badges/50/t${t.code}.png" alt="" style="object-fit:contain;background:#fff"><div><div><b>${i + 1}. ${t.name}</b></div><div>🧤 ${s.cs} clean sheets in ${s.p} matches (${Math.round(s.cs / s.p * 100)}%) · ⚽ ${(s.gc / s.p).toFixed(1)} goals conceded per game</div><div style="margin:3px 0">${fx}</div>${best ? `<div>⭐ Best defensive pick: <b>${best.web_name}</b> <span class="src">${posName[best.element_type]} · £${(best.now_cost / 10).toFixed(1)}m · ${best.total_points} pts</span></div>` : ''}</div></div>`;
    }).join('');
  } catch (e) { if (!out.dataset.done) out.innerHTML = '<div class="err">' + tt('err.retry') + '</div>'; }
  out.dataset.done = '1';
}

async function renderDiff() {
  const out = $('#diffOut'); if (!out) return;
  try {
    const fresh = B && B.elements ? B : await api('/api/bootstrap');
    const all = await api('/api/fixtures-all');
    const gw = firstOpenGW(all);
    const fdr = fixtureDifficulty(all, gw, gw + 2);
    const posName = { 1: 'GK', 2: 'DEF', 3: 'MID', 4: 'FWD' };
    const returnsOk = e => {
      const ga = e.goals_scored + e.assists;
      if (e.element_type === 3 || e.element_type === 4) return ga >= 3;
      if (e.element_type === 2) return ga + e.clean_sheets >= 4;
      return e.clean_sheets >= 3;
    };
    const gems = fresh.elements.filter(e => {
      const own = parseFloat(e.selected_by_percent);
      return own < 5 && e.status !== 'i' && e.status !== 's' && e.status !== 'u'
        && (e.chance_of_playing_next_round == null || e.chance_of_playing_next_round >= 75)
        && parseFloat(e.form) >= 4.0 && e.minutes >= 270 && returnsOk(e);
    }).map(e => {
      const form = parseFloat(e.form), ep = parseFloat(e.ep_next || 0), own = parseFloat(e.selected_by_percent);
      const ease = 6 - (fdr[e.team] || 3);
      return { e, score: form * 2 + ep + ease * 1.5 + (5 - own) * 0.3 };
    }).sort((x, y) => y.score - x.score).slice(0, 12);
    if (!gems.length) { out.innerHTML = '<div class="newscard"><div>No hidden gems qualify right now — check back after the next matches.</div></div>'; return; }
    out.innerHTML = '<h2 style="margin-top:4px">Top hidden gems for GW' + gw + '</h2>' + gems.map(({ e, score }) => {
      const t = fresh.teams.find(x => x.id === e.team);
      const avg = fdr[e.team] || 3;
      return `<div class="newscard"><img class="face" src="${photoOf(e)}" alt="" onerror="this.onerror=null;this.src='${shirtOf(e, fresh)}'"><div><div><b>${e.web_name}</b> <span class="src">${t ? t.short_name : ''} · ${posName[e.element_type]} · £${(e.now_cost / 10).toFixed(1)}m</span></div><div>📈 Form ${e.form} · ⚽ ${e.goals_scored} goals · 🎯 ${e.assists} assists · 👥 Owned by only ${e.selected_by_percent}%</div><div>⚽ Next: ${nextFixtureText(all, gw, e.team)}</div><div>Fixture run (next 3): <span class="flag d${Math.max(1, Math.min(5, Math.round(avg)))}">${avg.toFixed(1)}</span> · Gem score ${score.toFixed(1)}</div></div></div>`;
    }).join('');
  } catch (e) { if (!out.dataset.done) out.innerHTML = '<div class="err">' + tt('err.retry') + '</div>'; }
  out.dataset.done = '1';
}

let coachTimer = null;
async function renderCoach() {
  const out = $('#coachOut'); if (!out) return;
  try {
    const cn = await fetchJson('/coachnews.json');
    if (cn && retainedGW(cn.gameweek) && cn.items && cn.items.length) {
      const crest = name => { const t = B.teams.find(x => x.name === name); return t ? 'https://resources.premierleague.com/premierleague/badges/50/t' + t.code + '.png' : ''; };
      out.innerHTML = '<h2 style="margin-top:4px">🎙️ What the coaches said — GW' + cn.gameweek + '</h2>' + cn.items.map(it => {
        const cr = crest(it.club);
        return '<div class="newscard">' + (cr ? '<img decoding="async" class="face" src="' + cr + '" alt="" style="object-fit:contain;background:#fff">' : '') + '<div><div><b>' + it.club + '</b> — ' + it.coach + '</div><div>' + it.text + '</div>' + (it.players && it.players.length ? '<div class="src">👥 ' + it.players.join(', ') + '</div>' : '') + '</div></div>';
      }).join('');
    } else {
      const ev = cn && B.events.find(e => e.id === cn.gameweek);
      const when = ev ? new Date(new Date(ev.deadline_time).getTime() - 86400000).toLocaleDateString([], { weekday: 'long', day: 'numeric', month: 'long' }) : '';
      out.innerHTML = '<div class="newscard"><div>🎙️ The GW' + ((cn && cn.gameweek) || '') + ' coach roundup lands <b>' + when + '</b> — the day before the deadline, right after the manager press conferences. This page will then carry what every coach said about his players, club by club.</div></div>';
    }
    if (cn && cn.lastWeek && retainedGW(cn.lastWeek.gameweek) && cn.lastWeek.items && cn.lastWeek.items.length) {
      const crest2 = name => { const t = B.teams.find(x => x.name === name); return t ? 'https://resources.premierleague.com/premierleague/badges/50/t' + t.code + '.png' : ''; };
      out.innerHTML += '<h2 style="margin-top:22px">🗓️ Last week — GW' + cn.lastWeek.gameweek + ': what the coaches said</h2>' + cn.lastWeek.items.map(it => {
        const cr = crest2(it.club);
        return '<div class="newscard">' + (cr ? '<img decoding="async" class="face" src="' + cr + '" alt="" style="object-fit:contain;background:#fff">' : '') + '<div><div><b>' + it.club + '</b> — ' + it.coach + '</div><div>' + it.text + '</div>' + (it.players && it.players.length ? '<div class="src">👥 ' + it.players.join(', ') + '</div>' : '') + '</div></div>';
      }).join('');
    }
  } catch (e) { if (!out.dataset.done) out.innerHTML = '<div class="err">' + tt('err.retry') + '</div>'; }
  out.dataset.done = '1';
}

let injPrev = {}, injTimer = null, injLastCheck = 0;
async function renderInjuries() {
  const out = $('#injuriesOut'); if (!injPrev.loaded) out.innerHTML = tt('loading');
  try {
    const fresh = await api('/api/bootstrap'); // fresh copy so flags are as new as FPL's feed
    const tmap = {}; for (const t of fresh.teams) tmap[t.id] = t;
    const label = { i: tt('inj.i'), d: tt('inj.d'), s: tt('inj.s'), n: tt('inj.n') };
    const flagged = fresh.elements.filter(e => ['i', 'd', 's', 'n'].includes(e.status))
      // Keep it relevant: all doubtful, plus injured/suspended owned by at least 0.5% of managers.
      .filter(e => e.status === 'd' || parseFloat(e.selected_by_percent) >= 0.5)
      .sort((a, b) => parseFloat(b.selected_by_percent) - parseFloat(a.selected_by_percent));
    const counts = { i: 0, d: 0, s: 0, n: 0 }; for (const e of flagged) counts[e.status]++;
    const chance = e => {
      const c = e.chance_of_playing_next_round;
      if (c === null || c === undefined) return '—';
      const cls = c <= 25 ? 'low' : c <= 50 ? 'mid' : 'high';
      return `<span class="chance ${cls}">${c}%</span>`;
    };
    const rows = flagged.map(e => {
      const sig = e.status + '|' + e.chance_of_playing_next_round + '|' + (e.news || '');
      const changed = injPrev.loaded && injPrev[e.id] !== undefined && injPrev[e.id] !== sig;
      const isNew = injPrev.loaded && injPrev[e.id] === undefined;
      injPrev[e.id] = sig;
      return `<tr${changed || isNew ? ' class="flash"' : ''}>
      <td><img decoding='async' class="pimg" src="${shirtOf(e)}" alt=""><b>${e.web_name}</b>${isNew ? ' <span class="flag f-i">NEW</span>' : ''}<br><small style="color:var(--muted)">${tmap[e.team].name}${tt('inj.owned').replace('{x}', e.selected_by_percent)}</small></td>
      <td><span class="flag f-${e.status}">${label[e.status]}</span></td>
      <td>${chance(e)}</td>
      <td>${e.news || '—'}</td></tr>`;
    }).join('');
    injPrev.loaded = true; injLastCheck = Date.now();
    // Checked injury & suspension stories from news.json (status "out") — published here, with real photos.
    let checkedCards = '';
    try {
      const nj = await fetchJson('/news.json');
      // Injured only on this page — suspended players are published on Team News instead.
      const outs = (retainedGW(nj.gameweek) ? (nj.items || []) : []).filter(it => it.status === 'out' && !/suspend/i.test(it.headline + ' ' + it.source));
      if (outs.length) {
        checkedCards = `<h3 style="margin:14px 0 8px">${tt('inj.checked')}${nj.gameweek}</h3>` + outs.map(it => {
          const p = fresh.elements.find(x => x.web_name === it.player);
          const img = p ? `<img decoding='async' class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt="">` : '';
          const shirtLine = p ? `${shirtImg(p)}<b>${it.player}</b> (${tmap[p.team].short_name})` : `<b>${it.player}</b>`;
          return `<div class="newscard">${img}<div><div>${shirtLine} <span class="flag f-i">${tt('inj.out')}</span> <span class="flag" style="background:#37003c;color:#fff">GW${nj.gameweek}</span></div><div class="hd" dir="auto">${siteLang === 'ku' && it.headline_ku ? it.headline_ku : it.headline}</div><div class="src">${tt('src.word')}${it.source} · ${it.time}</div></div></div>`;
        }).join('') + `<p class="note" style="text-align:left">${ttEn('inj.checkednote')}</p>`;
      }
    } catch (e) { /* news file unavailable — the automatic table still shows */ }
    out.innerHTML = `<p class="note" style="text-align:left"><span style="color:var(--green)">● LIVE</span>${ttEn('inj.intro')}${new Date(injLastCheck).toLocaleTimeString()}${ttEn('inj.intro2')}</p>${checkedCards}<div class="statgrid">
      <div class="stat"><b>${counts.i}</b><span>${tt('inj.t1')}</span></div>
      <div class="stat"><b>${counts.d}</b><span>${tt('inj.t2')}</span></div>
      <div class="stat"><b>${counts.s}</b><span>${tt('inj.t3')}</span></div>
    </div>
    <div class="plwrap"><table class="injtable"><tr><th>${tt('th.player')}</th><th>${tt('th.status')}</th><th>${tt('th.chance')}</th><th>${tt('th.news')}</th></tr>${rows}</table></div>
    <p class="note" style="text-align:left">${ttEn('inj.foot')}</p>`;
  } catch (e) { out.innerHTML = '<div class="err">' + tt('err.inj') + '</div>'; }
}

// ---------- Fixture Difficulty (all remaining weeks) ----------
async function renderFixtures() {
  const out = $('#fixturesOut'); out.innerHTML = tt('loading');
  try {
    const all = await api('/api/fixtures-all');
    const byTeam = {}; // teamId -> gw -> [{txt, diff}]
    for (const f of all) {
      if (!f.event) continue;
      (byTeam[f.team_h] = byTeam[f.team_h] || {})[f.event] = [...((byTeam[f.team_h] || {})[f.event] || []), { txt: teams[f.team_a].short_name + ' (H)', diff: f.team_h_difficulty }];
      (byTeam[f.team_a] = byTeam[f.team_a] || {})[f.event] = [...((byTeam[f.team_a] || {})[f.event] || []), { txt: teams[f.team_h].short_name + ' (A)', diff: f.team_a_difficulty }];
    }
    // Start from the first gameweek that still has a match to play (see firstOpenGW).
    const fdrFrom = firstOpenGW(all);
    const gws = []; for (let g = fdrFrom; g <= 38; g++) gws.push(g);
    const head = `<tr><th style="text-align:left">${tt('th.team')}</th>${gws.map(g => `<th>GW${g}</th>`).join('')}</tr>`;
    const rows = Object.values(teams).sort((a, b) => a.name.localeCompare(b.name)).map(t => {
      // Double gameweeks merge into one cell showing both opponents.
      const merged = gws.map(g => {
        const fx = (byTeam[t.id] || {})[g];
        if (!fx) return '<td class="dnone">—</td>';
        if (fx.length === 1) return `<td class="d${fx[0].diff}">${fx[0].txt}</td>`;
        return `<td class="d${Math.max(...fx.map(x => x.diff))}">${fx.map(x => x.txt).join('<br>')}</td>`;
      });
      return `<tr><td class="teamcell"><img decoding='async' src="${badge(t)}" alt="">${t.name}</td>${merged.join('')}</tr>`;
    }).join('');
    out.innerHTML = `<div class="fdrwrap"><table class="fdr">${head}${rows}</table></div>`;
  } catch (e) { out.innerHTML = '<div class="err">' + tt('err.fx') + '</div>'; }
}

// ---------- Team News (checked news + live confirmed benches) ----------
let newsTimer = null, benchPrev = {}, benchLoaded = false;
async function renderNewsFeed() {
  const out = $('#newsFeed');
  let news = null;
  try { news = await fetchJson('/news.json'); } catch (e) { /* no news file yet */ }
  if (!news) { out.innerHTML = '<p class="note" style="text-align:left">No news file yet.</p>'; return; }
  // Injured players (status "out", not suspended) live on the Injuries page.
  // Suspended players appear here, in their own group at the bottom (under Back).
  const isSusp = it => it.status === 'suspended' || (it.status === 'out' && /suspend/i.test(it.headline + ' ' + it.source));
  let items = (retainedGW(news.gameweek) ? (news.items || []) : []).filter(it => it.status !== 'out' || isSusp(it));
  // Reality check (Daryan's rule): once the live feed shows a "doubt" or "bench" player
  // actually STARTED his match, the news went the opposite way — remove his card at once.
  try {
    const live = await api('/api/live/' + currentGW);
    const startedIds = new Set(live.elements.filter(e => e.stats && e.stats.starts === 1).map(e => e.id));
    if (startedIds.size) items = items.filter(it => {
      if (it.status !== 'doubt' && it.status !== 'bench') return true;
      const p = B.elements.find(x => x.web_name === it.player);
      return !(p && startedIds.has(p.id));
    });
  } catch (e) { /* live feed unavailable — show the published news as-is */ }
  // Confirmed not-playing cards (automatic): once official lineups drop (~1h before
  // kickoff), popular players on the bench / not in the squad get a card at the top
  // of the groups. A doubt/bench news card disappears if he is confirmed starting.
  let confCards = [];
  try {
    const conf = await confirmedNotPlaying(news);
    if (conf.startedIds.size) items = items.filter(it => {
      if (it.status !== 'doubt' && it.status !== 'bench') return true;
      const p = B.elements.find(x => x.web_name === it.player);
      return !(p && conf.startedIds.has(p.id));
    });
    confCards = conf.cards;
  } catch (e) { /* lineups unavailable — news as-is */ }
  // Big banner: when the NEXT gameweek's bench news will be published (main check is
  // 2.5 hours before the deadline, then live updates until the deadline itself).
  let banner = '';
  const dlEv = B.events.find(e => e.id === currentGW);
  if (dlEv) {
    const dl = new Date(dlEv.deadline_time);
    const pub = new Date(dl.getTime() - 2.5 * 3600 * 1000);
    const fmt = d => '<bdi>' + d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) + '</bdi>';
    const liveNow = new Date() >= pub && new Date() <= dl;
    banner = `<div class="side" style="text-align:center;padding:16px;margin-bottom:14px"><div style="font-size:19px;font-weight:800">${tt(liveNow ? 'n.title.live' : 'n.title.pub').replace('{gw}', currentGW)}</div><div style="margin-top:6px">${tt('n.main')}<b>${fmt(pub)}</b>${tt('n.until')}${currentGW}${tt('n.deadlineat')}<b>${fmt(dl)}</b>${tt('n.yourtime')}</div></div>`;
  }
  const confHtml = confirmedGroupHtml(confCards, news.gameweek);
  if (!items.length && !confCards.length) {
    out.innerHTML = banner + `<div class="side"><p style="margin:0">${tt('n.none').replace('{gw}', news.gameweek)}</p><p class="note" style="text-align:left;margin:8px 0 0">${news.note}${ttEn('n.lastchecked')}${news.updated}.</p></div>`;
    return;
  }
  const badgeFor = s => ({ bench: '<span class="flag f-i">' + tt('b.bench') + '</span>', start: '<span class="flag f-d" style="background:#0a7d3b;color:#fff">' + tt('b.start') + '</span>', back: '<span class="flag" style="background:#0a7d3b;color:#fff">' + tt('b.back') + '</span>', doubt: '<span class="flag f-d">' + tt('b.doubt') + '</span>', suspended: '<span class="flag f-s">' + tt('b.susp') + '</span>' }[s] || '');
  const groupOf = it => isSusp(it) ? 'suspended' : it.status;
  const cardFor = it => {
    const p = B.elements.find(x => x.web_name === it.player);
    const img = p ? `<img decoding='async' class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt="">` : '';
    const shirtLine = p ? `${shirtImg(p)}<b>${it.player}</b> (${teams[p.team].short_name})` : `<b>${it.player}</b>`;
    return `<div class="newscard">${img}<div><div>${shirtLine} ${badgeFor(groupOf(it))} <span class="flag" style="background:#37003c;color:#fff">GW${news.gameweek}</span></div><div class="hd" dir="auto">${siteLang === 'ku' && it.headline_ku ? it.headline_ku : it.headline}</div><div class="src">${tt('src.word')}${it.source} · ${it.time}</div></div></div>`;
  };
  // Grouped like a table: one headed section per status — bench, starts, doubts, back.
  const groups = [
    ['bench', tt('g.bench')],
    ['start', tt('g.start')],
    ['doubt', tt('g.doubt')],
    ['back', tt('g.back')],
    ['suspended', tt('g.susp')],
  ];
  out.innerHTML = banner + `<p class="note" style="text-align:left;margin-top:0">${ttEn('n.allfor').replaceAll('{gw}', news.gameweek)}</p>` + confHtml + groups.map(([st, title]) => {
    const g = items.filter(it => groupOf(it) === st);
    if (!g.length) return '';
    return `<h3 style="margin:16px 0 8px">${title} <span style="color:var(--muted);font-size:13px">(${g.length})</span></h3>` + g.map(cardFor).join('');
  }).join('') + `<p class="note" style="text-align:left">${news.note}${ttEn('n.lastchecked')}${news.updated}.</p>`;
}
// ---------- Confirmed not-playing (automatic, official team lists) ----------
// Official lineups drop about 1 hour before kickoff. The proxy trims them to
// names/positions; here each name is matched to an FPL player at the same club
// for his real photo — unmatched names show as plain text, never a wrong photo.
const luNorm = s => String(s || '').normalize('NFD').replace(/[̀-ͯ]/g, '').replace(/ø/gi, 'o').replace(/æ/gi, 'ae').replace(/ß/g, 'ss').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\s+/g, ' ').trim();
function luMatch(p, teamId) {
  const disp = luNorm(p.name), full = luNorm((p.first || '') + ' ' + (p.last || ''));
  const lastTok = disp.split(' ').pop();
  let best = null, bestScore = 0, tie = false;
  for (const e of B.elements) {
    if (e.team !== teamId) continue;
    const web = luNorm(e.web_name), eFull = luNorm(e.first_name + ' ' + e.second_name), sec = luNorm(e.second_name);
    let sc = 0;
    if (disp && (disp === eFull || disp === web)) sc = 3;
    else if (full && full === eFull) sc = 3;
    else if (sec && (disp.endsWith(' ' + sec) || sec === lastTok)) sc = 2;
    else if (web && disp.endsWith(' ' + web)) sc = 2;
    if (sc > bestScore) { best = e; bestScore = sc; tie = false; }
    else if (sc === bestScore && sc > 0) tie = true;
  }
  return bestScore >= 2 && !tie ? best : null;
}
// Several matches can share one kickoff time — pair an FPL fixture with its
// official team-list match by kickoff AND club names.
function luPairFor(f, matches) {
  const ko = +new Date(f.kickoff_time);
  const cands = (matches || []).filter(m => m.kickoff === ko);
  if (cands.length <= 1) return cands[0] || null;
  const toks = n => new Set(luNorm(n).split(' ').filter(w => w.length > 2));
  const score = (a, b) => { const A = toks(a), B = toks(b); let n = 0; for (const w of A) if (B.has(w)) n++; return n; };
  let best = null, bestScore = -1;
  for (const m of cands) {
    const sc = score(m.home, teams[f.team_h].name) + score(m.away, teams[f.team_a].name);
    if (sc > bestScore) { bestScore = sc; best = m; }
  }
  return bestScore > 0 ? best : null;
}
async function confirmedNotPlaying(news) {
  const startedIds = new Set(), cards = [];
  const [fixtures, data] = await Promise.all([
    api('/api/fixtures/' + currentGW),
    api('/api/lineups/' + currentGW).catch(() => ({ matches: [] })),
  ]);
  const newsNames = new Set(((news && news.gameweek === currentGW && news.items) || []).map(it => it.player));
  const luPair = f => luPairFor(f, data.matches);
  const now = Date.now(), seen = new Set();
  for (const f of fixtures) {
    const m = luPair(f);
    if (!m || !m.lists) continue;
    const ko = +new Date(f.kickoff_time);
    const fresh = ko > now - 4 * 3600e3 && ko < now + 30 * 3600e3; // today's matches, not old news
    [[f.team_h, f.team_a, m.lists[0]], [f.team_a, f.team_h, m.lists[1]]].forEach(([teamId, oppId, list]) => {
      if (!list) return;
      const xiIds = new Set(), squadIds = new Set();
      for (const p of list.xi) { const e = luMatch(p, teamId); if (e) { xiIds.add(e.id); squadIds.add(e.id); startedIds.add(e.id); } }
      const benchEls = [];
      for (const p of list.subs) { const e = luMatch(p, teamId); if (e) { squadIds.add(e.id); benchEls.push(e); } }
      if (!fresh) return;
      const notable = e => parseFloat(e.selected_by_percent) >= 2 || newsNames.has(e.web_name);
      for (const e of benchEls) {
        if (!notable(e) || newsNames.has(e.web_name) || seen.has(e.id)) continue; // no double card
        seen.add(e.id); cards.push({ p: e, kind: 'bench', opp: teams[oppId].short_name });
      }
      // Not in the matchday squad at all — only when the official list is complete,
      // and never for a player already known injured/suspended or in our news.
      if (list.xi.length === 11 && list.subs.length >= 5) {
        for (const e of B.elements) {
          if (e.team !== teamId || squadIds.has(e.id) || seen.has(e.id)) continue;
          if (!notable(e) || newsNames.has(e.web_name)) continue;
          if (e.status === 'i' || e.status === 's' || e.status === 'u') continue;
          seen.add(e.id); cards.push({ p: e, kind: 'out', opp: teams[oppId].short_name });
        }
      }
    });
  }
  cards.sort((a, b) => parseFloat(b.p.selected_by_percent) - parseFloat(a.p.selected_by_percent));
  return { startedIds, cards };
}
function confirmedGroupHtml(cards, gw) {
  if (!cards.length) return '';
  const show = cards.slice(0, 12), more = cards.length - show.length;
  const card = c => {
    const p = c.p;
    const badge = c.kind === 'bench'
      ? '<span class="flag f-i">' + tt('cb.benchbadge') + '</span>'
      : '<span class="flag f-s">' + tt('cb.outbadge') + '</span>';
    const text = (c.kind === 'bench' ? tt('cb.benchtext') : tt('cb.outtext')).replace('{opp}', c.opp);
    return `<div class="newscard"><img decoding='async' class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt=""><div><div>${shirtImg(p)}<b>${p.web_name}</b> (${teams[p.team].short_name}) ${badge} <span class="flag" style="background:#37003c;color:#fff">GW${gw}</span></div><div class="hd" dir="auto">${text}</div><div class="src">${tt('bn.owned').replace('{x}', p.selected_by_percent)}</div></div></div>`;
  };
  return `<h3 style="margin:16px 0 8px">${tt('g.confirmedbench')} <span style="color:var(--muted);font-size:13px">(${cards.length})</span></h3>`
    + show.map(card).join('')
    + (more > 0 ? `<p class="note" style="text-align:left">+${more} ${tt('cb.more')}</p>` : '');
}
async function renderBench() {
  const out = $('#benchOut');
  try {
    let fixtures, live;
    try { const pack = await api('/api/livepack/' + currentGW); fixtures = pack.fixtures; live = pack.live; }
    catch (e) { [fixtures, live] = await Promise.all([api('/api/fixtures/' + currentGW), api('/api/live/' + currentGW)]); }
    const startedTeams = new Set();
    for (const f of fixtures) if (f.started) { startedTeams.add(f.team_h); startedTeams.add(f.team_a); }
    if (!startedTeams.size) {
      out.innerHTML = `<div class="side"><p style="margin:0">${tt('bn.none').replace('GW{gw}', iso('GW' + currentGW))}</p></div>`;
      return;
    }
    const liveById = {}; for (const e of live.elements) liveById[e.id] = e;
    const benched = [], cameOn = [];
    for (const p of B.elements) {
      if (!startedTeams.has(p.team)) continue;
      if (parseFloat(p.selected_by_percent) < 2) continue; // popular players only
      const s = liveById[p.id] && liveById[p.id].stats; if (!s) continue;
      if (s.starts === 0 && s.minutes === 0) benched.push(p);
      else if (s.starts === 0 && s.minutes > 0) cameOn.push(p);
    }
    benched.sort((a, b) => parseFloat(b.selected_by_percent) - parseFloat(a.selected_by_percent));
    cameOn.sort((a, b) => parseFloat(b.selected_by_percent) - parseFloat(a.selected_by_percent));
    const card = (p, tag) => {
      const sig = tag + p.id, isNew = benchLoaded && !benchPrev[sig]; benchPrev[sig] = 1;
      return `<div class="newscard${isNew ? ' flash' : ''}"><img decoding='async' class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt=""><div><div>${shirtImg(p)}<b>${p.web_name}</b> (${teams[p.team].short_name}) ${tag === 'bench' ? '<span class="flag f-i">' + tt('bn.didnot') + '</span>' : '<span class="flag f-d">' + tt('bn.cameon') + '</span>'}</div><div class="src">${tt('bn.owned').replace('{x}', p.selected_by_percent)}</div></div></div>`;
    };
    benchLoaded = true;
    out.innerHTML = `<p class="note" style="text-align:left"><span style="color:var(--green)">● LIVE</span>${ttEn('bn.live').replace('{gw}', currentGW)}${new Date().toLocaleTimeString()}</b>.</p>`
      + (benched.length ? benched.map(p => card(p, 'bench')).join('') : '<div class="side"><p style="margin:0">' + tt('bn.nobench') + '</p></div>')
      + (cameOn.length ? `<h3 style="margin:16px 0 8px">${tt('bn.subs')}</h3>` + cameOn.map(p => card(p, 'sub')).join('') : '');
  } catch (e) { out.innerHTML = '<div class="err">' + tt('err.bench') + '</div>'; }
}

// ---------- League Table ----------
let tableTimer = null;
async function renderTable() {
  const out = $('#tableOut');
  try {
    const all = await api('/api/fixtures-all');
    const S = {};
    for (const t of B.teams) S[t.id] = { id: t.id, p: 0, w: 0, d: 0, l: 0, gf: 0, ga: 0, pts: 0, form: [] };
    const playedFx = all.filter(f => f.started && f.team_h_score !== null && f.team_a_score !== null)
      .sort((a, b) => (a.event - b.event) || (new Date(a.kickoff_time) - new Date(b.kickoff_time)));
    let anyLive = false;
    for (const f of playedFx) {
      const H = S[f.team_h], A = S[f.team_a], hs = f.team_h_score, as = f.team_a_score;
      H.p++; A.p++; H.gf += hs; H.ga += as; A.gf += as; A.ga += hs;
      if (hs > as) { H.w++; A.l++; H.pts += 3; } else if (hs < as) { A.w++; H.l++; A.pts += 3; } else { H.d++; A.d++; H.pts++; A.pts++; }
      if (f.finished || f.finished_provisional) { H.form.push(hs > as ? 'W' : hs < as ? 'L' : 'D'); A.form.push(as > hs ? 'W' : as < hs ? 'L' : 'D'); }
      else anyLive = true;
    }
    const rows = Object.values(S).sort((a, b) => b.pts - a.pts || (b.gf - b.ga) - (a.gf - a.ga) || b.gf - a.gf || teams[a.id].name.localeCompare(teams[b.id].name));
    const dots = s => s.form.slice(-5).map(r => `<span class="fdot ${r.toLowerCase()}">${r}</span>`).join('') || '—';
    out.innerHTML = `<p class="note" dir="ltr" style="text-align:left">${ttEn('tb.note')}${anyLive ? ttEn('tb.live') : ttEn('tb.nolive')}${ttEn('tb.lastchecked')}${new Date().toLocaleTimeString()}</b>.</p>`
      + `<div class="plwrap" dir="ltr"><table class="pltable"><tr><th>#</th><th>${ttEn('th.team')}</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GF</th><th>GA</th><th>GD</th><th>Pts</th><th>${ttEn('th.form')}</th></tr>`
      + rows.map((s, i) => {
          const t = teams[s.id], pos = i + 1;
          const cls = pos <= 4 ? 'ucl' : pos === 5 ? 'uel' : pos >= 18 ? 'rel' : '';
          const gd = s.gf - s.ga;
          return `<tr class="${cls}"><td><b>${pos}</b></td><td class="teamcell"><img decoding='async' src="https://resources.premierleague.com/premierleague/badges/50/t${t.code}.png" onerror="this.style.display='none'" alt="">${t.name}</td><td>${s.p}</td><td>${s.w}</td><td>${s.d}</td><td>${s.l}</td><td>${s.gf}</td><td>${s.ga}</td><td>${gd > 0 ? '+' + gd : gd}</td><td><b>${s.pts}</b></td><td style="white-space:nowrap">${dots(s)}</td></tr>`;
        }).join('')
      + `</table></div>`
      + `<p class="note" dir="ltr" style="text-align:left">${ttEn('tb.legend')}</p>`;
  } catch (e) { out.innerHTML = '<div class="err">' + tt('err.table') + '</div>'; }
}

// ---------- Player Stats (season leaders) ----------
let statsTimer = null;
async function renderStats() {
  const out = $('#leadersOut');
  try {
    const fresh = await api('/api/bootstrap');
    const els = fresh.elements;
    const cats = [
      ['<img decoding="async" class="trophyicon" src="/trophy.png" alt="">' + tt('s.scorers'), 'goals_scored'],
      [tt('s.assists'), 'assists'],
      [tt('s.cs'), 'clean_sheets'],
      [tt('s.saves'), 'saves'],
      [tt('s.bonus'), 'bonus'],
      [tt('s.points'), 'total_points'],
    ];
    const board = ([title, key]) => {
      const top = els.filter(p => (p[key] || 0) > 0).sort((a, b) => (b[key] - a[key]) || (b.total_points - a.total_points)).slice(0, 10);
      return `<div class="side"><h3 style="margin-top:0">${title}</h3>` + top.map((p, i) => `<div class="srow"><span class="rk">${i + 1}</span><img decoding='async' class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt=""><div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost)}</span></div><span class="val">${p[key]}</span></div>`).join('') + `</div>`;
    };
    out.innerHTML = `<p class="note" style="text-align:left">${ttEn('g.live')}${new Date().toLocaleTimeString()}</b>.</p><div class="statsgrid">${cats.map(board).join('')}</div><p class="note" style="text-align:left">${ttEn('s.foot')}</p>`;
  } catch (e) { out.innerHTML = '<div class="err">' + tt('err.stats') + '</div>'; }
}

// ---------- Price Changes & Transfers ----------
let pricesTimer = null;
async function renderPrices() {
  const out = $('#pricesOut');
  try {
    const fresh = await api('/api/bootstrap');
    const els = fresh.elements;
    const compact = n => '<bdi>' + (n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : '' + n) + '</bdi>';
    const face = p => `<img decoding='async' class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt="">`;
    const board = (title, list, rowFn, emptyMsg) => `<div class="side"><h3 style="margin-top:0">${title}</h3>` + (list.length ? list.map(rowFn).join('') : `<p style="margin:0">${emptyMsg}</p>`) + `</div>`;
    const rises = els.filter(p => p.cost_change_event > 0).sort((a, b) => b.cost_change_event - a.cost_change_event || b.transfers_in_event - a.transfers_in_event).slice(0, 15);
    const falls = els.filter(p => p.cost_change_event_fall > 0).sort((a, b) => b.cost_change_event_fall - a.cost_change_event_fall || b.transfers_out_event - a.transfers_out_event).slice(0, 15);
    const topIn = els.filter(p => p.transfers_in_event > 0).sort((a, b) => b.transfers_in_event - a.transfers_in_event).slice(0, 10);
    const topOut = els.filter(p => p.transfers_out_event > 0).sort((a, b) => b.transfers_out_event - a.transfers_out_event).slice(0, 10);
    const riseRow = p => `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost - p.cost_change_event)} → ${money(p.now_cost)}${tt('pr.overnight')}</span></div><span class="val"><bdi>+${(p.cost_change_event / 10).toFixed(1)}</bdi></span></div>`;
    const fallRow = p => `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost + p.cost_change_event_fall)} → ${money(p.now_cost)}${tt('pr.overnight')}</span></div><span class="val down"><bdi>−${(p.cost_change_event_fall / 10).toFixed(1)}</bdi></span></div>`;
    const watchRise = els.filter(p => !p.cost_change_event && !p.cost_change_event_fall && (p.transfers_in_event - p.transfers_out_event) > 20000).sort((a, b) => (b.transfers_in_event - b.transfers_out_event) - (a.transfers_in_event - a.transfers_out_event)).slice(0, 8);
    const watchFall = els.filter(p => !p.cost_change_event && !p.cost_change_event_fall && (p.transfers_out_event - p.transfers_in_event) > 20000).sort((a, b) => (b.transfers_out_event - b.transfers_in_event) - (a.transfers_out_event - a.transfers_in_event)).slice(0, 8);
    const watchRow = p => { const net = p.transfers_in_event - p.transfers_out_event; return `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost)}${tt('pr.in')}${compact(p.transfers_in_event)}${tt('pr.out')}${compact(p.transfers_out_event)}</span></div><span class="val${net < 0 ? ' down' : ''}"><bdi>${net >= 0 ? '+' : '−'}${Math.abs(net) >= 1000 ? (Math.abs(net) / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : Math.abs(net)}</bdi></span></div>`; };
    const inRow = p => `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost)}${tt('pr.net')}<bdi>${p.transfers_in_event - p.transfers_out_event >= 0 ? '+' : ''}${(p.transfers_in_event - p.transfers_out_event).toLocaleString()}</bdi></span></div><span class="val">${compact(p.transfers_in_event)}</span></div>`;
    const outRow = p => `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost)}${tt('pr.net')}<bdi>${(p.transfers_in_event - p.transfers_out_event).toLocaleString()}</bdi></span></div><span class="val down">${compact(p.transfers_out_event)}</span></div>`;
    out.innerHTML = `<p class="note" style="text-align:left"><span style="color:var(--green)">● LIVE</span>${ttEn('pr.live').replace('{gw}', currentGW)}${new Date().toLocaleTimeString()}</b>.</p><p class="note" style="text-align:left">${ttEn('pr.when').replace('{time}', new Date(Date.UTC(2026, 0, 1, 1, 30)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }))}</p>`
      + `<div class="statsgrid">`
      + board(`${tt('pr.rises')}${currentGW} (${els.filter(p => p.cost_change_event > 0).length})`, rises, riseRow, tt('pr.norise'))
      + board(`${tt('pr.falls')}${currentGW} (${els.filter(p => p.cost_change_event_fall > 0).length})`, falls, fallRow, tt('pr.nofall'))
      + board(tt('pr.watchrise'), watchRise, watchRow, tt('pr.nowatchrise'))
      + board(tt('pr.watchfall'), watchFall, watchRow, tt('pr.nowatchfall'))
      + board(tt('pr.topin'), topIn, inRow, tt('pr.notransfers'))
      + board(tt('pr.topout'), topOut, outRow, tt('pr.notransfers'))
      + `</div><p class="note" style="text-align:left">${ttEn('pr.foot')}</p>`;
  } catch (e) { out.innerHTML = '<div class="err">' + tt('err.prices') + '</div>'; }
}

// ---------- Team of the Week ----------
let totwDone = false;
async function renderTOTW() {
  const out = $('#totwOut');
  try {
    const all = await api('/api/fixtures-all');
    let gw = 0;
    for (let g = 1; g <= 38; g++) {
      const fx = all.filter(f => f.event === g);
      if (fx.length && fx.every(f => f.finished || f.finished_provisional)) gw = g;
    }
    if (!gw) { out.innerHTML = '<div class="side"><p style="margin:0">' + tt('tw.none') + '</p></div>'; return; }
    const live = await api('/api/live/' + gw);
    const pts = {}, det = {};
    for (const el of live.elements) { pts[el.id] = el.stats.total_points; det[el.id] = el.stats; }
    const byPos = { 1: [], 2: [], 3: [], 4: [] };
    for (const p of B.elements) if ((pts[p.id] || 0) > 0 || (det[p.id] && det[p.id].minutes > 0)) byPos[p.element_type].push(p);
    for (const k of [1, 2, 3, 4]) byPos[k].sort((a, b) => (pts[b.id] || 0) - (pts[a.id] || 0));
    let best = null;
    for (let d = 3; d <= 5; d++) for (let m = 2; m <= 5; m++) for (let f = 1; f <= 3; f++) {
      if (d + m + f !== 10) continue;
      const xi = [byPos[1][0], ...byPos[2].slice(0, d), ...byPos[3].slice(0, m), ...byPos[4].slice(0, f)];
      if (xi.some(x => !x)) continue;
      const tot = xi.reduce((s, p) => s + (pts[p.id] || 0), 0);
      if (!best || tot > best.tot) best = { xi, tot, d, m, f };
    }
    if (!best) { out.innerHTML = '<div class="side"><p style="margin:0">' + tt('tw.fail') + '</p></div>'; return; }
    const star = [...best.xi].sort((a, b) => (pts[b.id] || 0) - (pts[a.id] || 0))[0];
    const line = p => { const s = det[p.id] || {}; const bits = []; if (s.goals_scored) bits.push(s.goals_scored + tt(s.goals_scored > 1 ? 'tw.goals' : 'tw.goal')); if (s.assists) bits.push(s.assists + tt(s.assists > 1 ? 'tw.assists' : 'tw.assist')); if (s.clean_sheets) bits.push(tt('tw.cs')); if (s.bonus) bits.push(tt('tw.bonus') + s.bonus); return bits.join(' · ') || teams[p.team].name; };
    const cell = p => `<div class="player"><img decoding='async' src="${shirtOf(p)}" alt=""><div class="nm">${p.web_name}</div><span class="fx">${pts[p.id] || 0}${tt('tw.pts')}</span><div class="min">${line(p)}</div></div>`;
    const rows = { 1: [], 2: [], 3: [], 4: [] };
    for (const p of best.xi) rows[p.element_type].push(p);
    const pitch = [1, 2, 3, 4].map(k => rows[k].length ? `<div class="prow">${rows[k].map(cell).join('')}</div>` : '').join('');
    out.innerHTML = `<div class="side" style="text-align:center;margin-bottom:14px"><div style="font-size:19px;font-weight:800">${tt('tw.title').replace('{gw}', iso(gw))}</div><div style="margin-top:6px">${tt('tw.formation')}<bdi>${best.d}-${best.m}-${best.f}</bdi>${tt('tw.total')}${best.tot}${tt('tw.points')}${star.web_name}</b> (${pts[star.id]}${tt('tw.pts')})</div></div>`
      + `<div class="pitch" style="margin-bottom:12px">${ADBOARD}${pitch}</div>`
      + `<div class="side"><h3 style="margin-top:0">${tt('tw.full')}</h3><ul>${[1, 2, 3, 4].flatMap(k => rows[k]).map(p => `<li>${shirtImg(p)}<b>${p.web_name}</b> (${teams[p.team].short_name}) — <b>${pts[p.id] || 0}${tt('tw.pts')}</b> · ${line(p)}</li>`).join('')}</ul><p class="note" style="text-align:left">${ttEn('tw.foot')}</p></div>`;
  } catch (e) { out.innerHTML = '<div class="err">' + tt('err.totw') + '</div>'; }
}

// ---------- Statistico & Leagues ----------
$('#goStats').onclick = async () => {
  const id = $('#teamId').value.trim(); if (!id) return;
  const out = $('#statsOut'); out.innerHTML = tt('loading');
  try {
    const s = await api('/api/statistico/' + id);
    const rows = s.current.map(w => `<tr><td>GW ${w.event}</td><td>${w.points}</td><td>${w.total_points}</td><td>${w.overall_rank ? w.overall_rank.toLocaleString() : '—'}</td><td>${w.points_on_bench}</td></tr>`).join('');
    out.innerHTML = `<h2>${s.entry.name} — ${s.entry.player}</h2>
    <div class="statgrid">
      <div class="stat"><b>${s.entry.summary_overall_points}</b><span>${tt('ss.total')}</span></div>
      <div class="stat"><b>${s.entry.summary_overall_rank ? s.entry.summary_overall_rank.toLocaleString() : '—'}</b><span>${tt('ss.rank')}</span></div>
      <div class="stat"><b>${s.captain_points}</b><span>${tt('ss.cap')}</span></div>
      <div class="stat"><b>${s.vice_points}</b><span>${tt('ss.vice')}</span></div>
      <div class="stat"><b>${s.bench_points}</b><span>${tt('ss.bench')}</span></div>
      <div class="stat"><b>${s.best ? s.best.points + ' (GW' + s.best.event + ')' : '—'}</b><span>${tt('ss.best')}</span></div>
      <div class="stat"><b>${s.worst ? s.worst.points + ' (GW' + s.worst.event + ')' : '—'}</b><span>${tt('ss.worst')}</span></div>
    </div>
    <table><tr><th>${tt('th.week')}</th><th>${tt('th.points')}</th><th>${tt('th.total')}</th><th>${tt('th.rank')}</th><th>${tt('th.bench')}</th></tr>${rows}</table>`;
  } catch (e) { out.innerHTML = `<div class="err">${tt('err.teamid')}</div>`; }
};
$('#goLeague').onclick = async () => {
  const id = $('#leagueId').value.trim(); if (!id) return;
  const out = $('#leagueOut'); out.innerHTML = tt('loading');
  try {
    const s = await api('/api/league/' + id);
    const rows = (s.standings.results || []).slice(0, 50).map(r => `<tr><td>${r.rank}</td><td>${r.entry_name}</td><td>${r.player_name}</td><td>${r.event_total}</td><td>${r.total}</td></tr>`).join('');
    out.innerHTML = `<h2>${s.league.name}</h2><table><tr><th>#</th><th>${tt('lg.team')}</th><th>${tt('lg.manager')}</th><th>${tt('lg.thisweek')}</th><th>${tt('lg.total')}</th></tr>${rows}</table>`;
  } catch (e) { out.innerHTML = `<div class="err">${tt('err.league')}</div>`; }
};

// Tabs — the open tab is remembered (URL hash + localStorage), so refreshing the
// browser keeps you on the same page instead of bouncing back to Live Points.
const TABNAMES = ['live', 'games', 'picks', 'myteam', 'diff', 'target', 'swings', 'injuries', 'teamnews', 'coach', 'fixtures', 'table', 'planner', 'clean', 'stats', 'ban', 'prices', 'totw', 'statistico', 'leagues', 'guide'];
let currentTabName = 'live';
async function openTab(name) {
  if (name === 'myteam' && !MYTEAM_ENABLED) name = 'live';
  currentTabName = name;
  const b = document.querySelector(`nav button[data-tab="${name}"]`);
  if (!b) return;
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x === b));
  try { localStorage.setItem('klfp-tab', name); } catch (e) { /* private mode */ }
  try { history.replaceState(null, '', '#' + name); } catch (e) { /* ignore */ }
  for (const t of TABNAMES) $('#tab-' + t).hidden = t !== b.dataset.tab;
  if (b.dataset.tab === 'picks' && !renderPicks.done) { renderPicks.done = true; try { await renderPicks(); } catch (e) { $('#captains').innerHTML = '<div class="err">' + tt('err.picks') + '</div>'; } }
  if (injTimer) { clearInterval(injTimer); injTimer = null; }
  if (coachTimer) { clearInterval(coachTimer); coachTimer = null; }
  if (newsTimer) { clearInterval(newsTimer); newsTimer = null; }
  if (gamesTimer) { clearInterval(gamesTimer); gamesTimer = null; }
  if (tableTimer) { clearInterval(tableTimer); tableTimer = null; }
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  if (pricesTimer) { clearInterval(pricesTimer); pricesTimer = null; }
  if (b.dataset.tab === 'games') { try { await renderGames(); } catch (e) { /* handled inside */ } gamesTimer = every(renderGames, 20000); }
  if (b.dataset.tab === 'injuries') { try { await renderInjuries(); } catch (e) { /* handled inside */ } injTimer = every(renderInjuries, 30000); }
  if (b.dataset.tab === 'coach') { try { await renderCoach(); } catch (e) { /* handled inside */ } coachTimer = every(renderCoach, 30000); }
  if (b.dataset.tab === 'fixtures') { try { await renderFixtures(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'table') { try { await renderTable(); } catch (e) { /* handled inside */ } tableTimer = every(renderTable, LIVE_REFRESH_MS); }
  if (b.dataset.tab === 'clean') { try { await renderClean(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'stats') { try { await renderStats(); } catch (e) { /* handled inside */ } statsTimer = every(renderStats, LIVE_REFRESH_MS); }
  if (b.dataset.tab === 'myteam') { try { await renderMyTeam(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'diff') { try { await renderDiff(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'target') { try { await renderTarget(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'swings') { try { await renderSwings(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'planner') { try { await renderPlanner(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'ban') { try { await renderBan(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'prices') { try { await renderPrices(); } catch (e) { /* handled inside */ } pricesTimer = every(renderPrices, LIVE_REFRESH_MS); }
  if (b.dataset.tab === 'totw' && !totwDone) { totwDone = true; try { await renderTOTW(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'teamnews') { try { await renderNewsFeed(); await renderBench(); } catch (e) { /* handled inside */ } newsTimer = every(async () => { try { await renderNewsFeed(); } catch (e) { /* keep last render */ } try { await renderBench(); } catch (e) { /* handled inside */ } }, 30000); }
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => openTab(b.dataset.tab));
// If a #tab link is followed while the site is already open, switch to that tab.
window.addEventListener('hashchange', () => { const t = (location.hash || '').replace('#', ''); if (TABNAMES.includes(t) && t !== currentTabName) openTab(t); });
// Clicking the site name/logo in the header goes Home (Live Points), no reload.
const siteTitle = document.querySelector('header h1');
if (siteTitle) { siteTitle.style.cursor = 'pointer'; siteTitle.title = 'Home'; siteTitle.addEventListener('click', () => { openTab('live'); window.scrollTo({ top: 0, behavior: 'smooth' }); }); }
// The saved tab is restored in the init below, AFTER the FPL data has loaded —
// restoring earlier made the restored page sit on "Loading…" with no data yet.
function savedTab() {
  let start = (location.hash || '').replace('#', '');
  if (!TABNAMES.includes(start)) { try { start = localStorage.getItem('klfp-tab') || ''; } catch (e) { start = ''; } }
  return TABNAMES.includes(start) ? start : 'live';
}

// Share button — native share sheet on phones, copy-link fallback elsewhere
const goPickSection = async titleId => {
  await openTab('picks');
  const el = document.getElementById(titleId);
  if (!el) return;
  el.scrollIntoView({ behavior: 'smooth', block: 'start' });
  const box = el.nextElementSibling && el.nextElementSibling.querySelector('.side');
  if (box) {
    box.style.transition = 'box-shadow .45s';
    box.style.boxShadow = '0 0 0 3px var(--green)';
    setTimeout(() => { box.style.boxShadow = ''; }, 1800);
  }
};
const fhPill = $('#fhPill'); if (fhPill) fhPill.addEventListener('click', () => goPickSection('freehitTitle'));
const wcPill = $('#wcPill'); if (wcPill) wcPill.addEventListener('click', () => goPickSection('wildcardTitle'));

const STR = {
  'updated': ['Updated {s}s ago', 'نوێکرایەوە — {s} چرکە لەمەوبەر'],
  'st.live': ['● LIVE — Gameweek ', '● زیندوو — یاری هەفتەی '],
  'st.gw': ['Gameweek ', 'یاری هەفتەی '],
  'st.starts': [' — starts ', ' — دەستپێدەکات لە '],
  'err.retry': ['Could not load data — retrying…', 'نەتوانرا داتاکان باربکرێن — هەوڵدەدرێتەوە…'],
  'loading': ['Loading…', 'تکایە چاوەڕێ بکە…'],
  'ft': ['Full time', 'کۆتایی یاری'],
  'bonus.prov': ['Bonus Points (provisional)', 'خاڵەکانی بۆنەس (کاتی)'],
  'goals': ['Goals', 'گۆڵەکان'], 'assists': ['Assists', 'ئەسیستەکان'],
  'yellow': ['Yellow cards', 'کارتە زەردەکان'], 'red': ['Red cards', 'کارتە سوورەکان'],
  'defcon': ['Defensive Contributions', 'بەشدارییە بەرگرییەکان'],
  'g.none': ['No Premier League matches ', 'هیچ یارییەکی پرێمەرلیگ نییە '],
  'g.in': ['in Gameweek ', 'لە یاری هەفتەی '],
  'g.title': ['📅 Gameweek {gw} — all matches, with dates & times', '📅 یاری هەفتەی {gw} — هەموو یارییەکان، بە بەروار و کاتەکانەوە'],
  'g.watch': ['📺 Watch on beIN Sports', '📺 سەیری بکە لە beIN Sports'],
  'g.broadcaster': ['Official Premier League broadcaster for our region', 'پەخشکاری فەرمی پرێمەرلیگ'],
  'g.live': ['<span style="color:var(--green)">● LIVE</span> — re-checked every 20 seconds. Last checked <b>', '<span style="color:var(--green)">● LIVE</span> — هەموو ٢٠ چرکە جارێک نوێ دەکرێتەوە. دوایین پشکنین <b>'],
  'err.games': ['Live games could not load right now — retrying…', 'یارییە زیندووەکان نەتوانران باربکرێن — هەوڵدەدرێتەوە…'],
  'p.deadline': [' — deadline ', ' — کۆتا ڕۆژ '],
  'p.stageEarly': ['Early Suggestion', '🌱 پێشنیاری سەرەتا'], 'p.stageFinal': ['✅ Final Suggestion', '✅ پێشنیاری کۆتایی'],
  'p.finalIn': ['Final update in ', 'پێشنیاری کۆتایی لە ماوەی '], 'p.finalToday': ['Final update is being prepared today', 'پێشنیاری کۆتایی ئەمڕۆ ئامادە دەکرێت'],
  'p.deadlineIn': ['Deadline in ', 'کۆتا ڕۆژ لە ماوەی '],
  'p.nextdl': [' (next deadline)', ' (کۆتا ڕۆژی داهاتوو)'],
  'p.caps': ['👑 Best Captain Options — GW', '👑 باشترین هەڵبژاردەکانی کاپتن — GW'],
  'p.form': ['Form', 'فۆرم'],
  'p.exp': ['expected pts', 'خاڵی چاوەڕوانکراو'],
  'p.consensus': [' · ⭐ Expert consensus', ' · ⭐ کۆدەنگی شارەزایان'],
  'p.sources': ['Sources checked this week', 'سەرچاوەکانی ئەم هەفتەیە پشکنراون'],
  'p.collected': [' Last collected: ', ' دوایین کۆکردنەوە: '],
  'p.fhTitle': ['Best XI (4-4-2) for ', 'باشترین 11 یاریزان <bdi>(4-4-2)</bdi> بۆ '],
  'p.wcTitle': ['Best 15 for ', 'باشترین 15 یاریزان بۆ '],
  'pos.1': ['Goalkeepers', 'گۆڵپارێزەکان'], 'pos.2': ['Defenders', 'بەرگریکارەکان'],
  'pos.3': ['Midfielders', 'یاریزانانی ناوەڕاست'], 'pos.4': ['Forwards', 'هێرشبەرەکان'],
  'subs': ['🪑 Substitutes', '🪑 یەدەگەکان'],
  'sub.tag': [' · 🪑 sub', ' · 🪑 یەدەگ'],
  'total.word': [' — total ', ' — کۆی گشتی '],
  'form.word': [' · Form ', ' · فۆرم '], 'form.lbl': ['Form', 'فۆرم'],
  'inj.i': ['🤕 Injured', '🤕 پێکراوە'], 'inj.d': ['❓ Doubtful', '❓ گومانلێکراو'],
  'inj.s': ['⛔ Suspended', '⛔ سڕکراوە'], 'inj.n': ['Unavailable', 'بەردەست نییە'],
  'inj.owned': [' · owned by {x}%', ' · خاوەندارێتی {x}٪'],
  'inj.checked': ['🚨 Checked injury news — GW', '🚨 هەواڵی پێکانی پشکنراو — GW'],
  'inj.out': ['🚨 OUT — INJURED', '🚨 دەرەوەیە — پێکراوە'],
  'src.word': ['Source: ', 'سەرچاوە: '],
  'inj.checkednote': ['Checked by our team from press conferences and the platforms. The automatic official list is below.', 'لەلایەن تیمەکەمانەوە لە کۆنگرە ڕۆژنامەوانییەکان و پلاتفۆرمەکانەوە پشکنراوە. لیستە فەرمییە ئۆتۆماتیکییەکە لە خوارەوەیە.'],
  'inj.intro': [' — this page re-checks FPL automatically every 30 seconds while you keep it open. Last checked <b id="injWhen">', ' — ئەم پەڕەیە هەموو 30 چرکە جارێک بە ئۆتۆماتیکی FPL نوێ دەکاتەوە تا پەڕەکە کراوە بێت. دوایین پشکنین <b id="injWhen">'],
  'inj.intro2': ['</b>. Any row that <b>flashes</b> just changed — a status, a chance % or the news was updated by FPL.', '</b>. هەر ڕیزێک کە <b>دەدرەوشێتەوە</b> تازە گۆڕاوە — دۆخێک، هەڵی ٪ یان هەواڵەکە لەلایەن FPL ـەوە نوێ کراوەتەوە.'],
  'inj.t1': ['🤕 Injured (popular)', '🤕 پێکراوە (بەناوبانگەکان)'],
  'inj.t2': ['❓ Doubtful', '❓ گومانلێکراو'],
  'inj.t3': ['⛔ Suspended (popular)', '⛔ سڕکراوە (بەناوبانگەکان)'],
  'th.player': ['Player', 'یاریزان'], 'th.status': ['Status', 'دۆخ'], 'th.chance': ['Chance', 'هەل'], 'th.news': ['Latest news', 'دوایین هەواڵ'],
  'inj.foot': ['Source: official Fantasy Premier League feed, refreshed from FPL every time you open this tab. Players owned by very few managers (under 0.5%) are hidden to keep the list useful — doubtful players are always shown.', 'سەرچاوە: خۆراکی فەرمی فانتاسی پرێمەرلیگ، لە کاتی کردنەوەی ئەم تابە لە FPL ـەوە نوێ دەکرێتەوە. ئەو یاریزانانەی خاوەندارێتییان زۆر کەمە (کەمتر لە ٠.٥٪) دەشاردرێنەوە بۆ ئەوەی لیستەکە بەسوود بێت — یاریزانە گومانلێکراوەکان هەمیشە دەردەکەون.'],
  'err.inj': ['Injury news could not load right now — try again in a moment.', 'هەواڵی پێکان نەتوانرا باربکرێت — تکایە کەمێکی تر هەوڵبدەرەوە.'],
  'n.title.pub': ['📰 GW{gw} bench news is published on deadline day', '📰 هەواڵی یەدەگەکان بۆ GW{gw} لە کۆتا ڕۆژ بڵاودەکرێتەوە'],
  'n.title.live': ['📰 GW{gw} bench news is LIVE — updating now', '📰 هەواڵی یەدەگەکان بۆ GW{gw} زیندووە — ئێستا نوێ دەکرێتەوە'],
  'n.main': ['Main update: ', 'بڵاوکردنەوەی هەواڵ لە ڕۆژی کۆتایی: کاتژمێر '],
  'n.until': [' — then live updates until the GW', ' دەست پێدەکات — پاشان نوێکردنەوەی هەواڵەکان تا کاتژمێرەکانی کۆتایی (هەفتەی '],
  'n.deadlineat': [' deadline at ', ') لە '],
  'n.yourtime': [' (your time).', ' (بە کاتی خۆت) کۆتایی دێت.'],
  'n.none': ['No confirmed bench news for GW{gw} yet.', 'هیچ هەواڵێکی پشتڕاستکراوی یەدەگ نییە بۆ GW{gw} تا ئێستا.'],
  'n.lastchecked': [' Last checked: ', ' دوایین پشکنین: '],
  'b.bench': ['🚨 ON THE BENCH', '🚨 لەسەر کورسی یەدەگ'], 'b.start': ['✅ STARTS', '✅ یاری دەکات'],
  'b.back': ['✅ BACK', '✅ گەڕاوەتەوە'], 'b.doubt': ['❓ DOUBT', '❓ گومانلێکراو'], 'b.susp': ['⛔ SUSPENDED', '⛔ سڕکراوە'],
  'g.confirmedbench': ['⚠️ Confirmed bench — not starting', '⚠️ یەدەگی پشتڕاستکراوە — یاری ناکەن'],
  'cb.benchbadge': ['⚠️ BENCH', '⚠️ یەدەگە'], 'cb.outbadge': ['❌ NOT IN SQUAD', '❌ لە پێکهاتەکەدا نییە'],
  'cb.benchtext': ['⚠️ BENCH — confirmed not starting vs {opp} today. Lineups are out.', '⚠️ یەدەگە — پشتڕاست کراوەتەوە کە ئەمڕۆ بەرامبەر {opp} یاری ناکات. پێکهاتەکان دەرچوون.'],
  'cb.outtext': ['❌ Not in the squad vs {opp} today. Lineups are out.', '❌ ئەمڕۆ بەرامبەر {opp} لە پێکهاتەکەدا نییە. پێکهاتەکان دەرچوون.'],
  'cb.more': ['more confirmed not starting', 'یاریزانی تر پشتڕاست کراوەتەوە یاری ناکەن'],
  'g.bench': ['🚨 On the bench', '🚨 لەسەر کورسی یەدەگ'], 'g.start': ['✅ Starts', '✅ یاری دەکەن'],
  'g.doubt': ['❓ Doubts — may not start', '❓ گومانلێکراوەکان — لەوانەیە یاری نەکەن'],
  'g.back': ['✅ Back — available again', '✅ گەڕاونەتەوە — دیسان بەردەستن'], 'g.susp': ['⛔ Suspended', '⛔ سڕکراوەکان'],
  'n.allfor': ['📰 All the news below is for <b>Gameweek {gw}</b> — every card is tagged GW{gw}.', '📰 هەموو هەواڵەکانی خوارەوە بۆ <b>یاری هەفتەی {gw}</b> ـە — هەموو کارتێک بە GW{gw} نیشانە کراوە.'],
  'bn.none': ['No matches have kicked off yet in GW{gw}. The confirmed benches appear here automatically as soon as the first match starts — keep this page open, it re-checks every 30 seconds.', 'هێشتا هیچ یارییەک لە GW{gw} دەستی پێنەکردووە. یەدەگە پشتڕاستکراوەکان لێرە بە ئۆتۆماتیکی دەردەکەون هەر کە یەکەم یاری دەستپێبکات — ئەم پەڕەیە بە کراوەیی بهێڵە، هەموو 30 چرکە جارێک نوێ دەکرێتەوە.'],
  'bn.didnot': ['🚨 DID NOT START', '🚨 یاری نەکرد'], 'bn.cameon': ['↪️ CAME ON AS SUB', '↪️ وەک یەدەگ هاتە ژوورەوە'],
  'bn.owned': ['Owned by {x}% of managers', 'خاوەندارێتی {x}٪ی بەڕێوەبەران'],
  'bn.live': [' — GW{gw} official lineups, re-checked every 30 seconds. Last checked <b>', ' — پێکهاتە فەرمییەکانی GW{gw}، هەموو ٢٠ چرکە جارێک نوێ دەکرێتەوە. دوایین پشکنین <b>'],
  'bn.nobench': ['No popular player has been benched so far in the matches that started. 🎉', 'تا ئێستا هیچ یاریزانێکی بەناوبانگ لەو یارییانەی دەستیان پێکردووە نەخراوەتە سەر کورسی یەدەگ. 🎉'],
  'bn.subs': ['Came on as substitutes', 'وەک یەدەگ هاتنە ژوورەوە'],
  'err.bench': ['Confirmed benches could not load right now — retrying…', 'یەدەگە پشتڕاستکراوەکان نەتوانران باربکرێن — هەوڵدەدرێتەوە…'],
  'th.team': ['Team', 'تیم'],
  'err.fx': ['Fixtures could not load right now — try again in a moment.', 'یارییەکان نەتوانران باربکرێن — تکایە کەمێکی تر هەوڵبدەرەوە.'],
  'tb.live': ['<b>Matches are being played right now — this table uses the live scores.</b>', '<b>ئێستا یارییەکان بەڕێوەدەچن — ئەم خشتەیە ئەنجامە زیندووەکان بەکاردەهێنێت.</b>'],
  'tb.nolive': ['No matches live right now — the table shows the latest results.', 'ئێستا هیچ یارییەک زیندوو نییە — خشتەکە دوایین ئەنجامەکان پیشان دەدات.'],
  'tb.note': ['<span style="color:var(--green)">● LIVE</span> — re-checked every 10 seconds. ', '<span style="color:var(--green)">● LIVE</span> — هەموو ٢٠ چرکە جارێک نوێ دەکرێتەوە. '],
  'tb.lastchecked': [' Last checked <b>', ' دوایین پشکنین <b>'],
  'th.form': ['Form', 'فۆرم'],
  'tb.legend': ['<span style="color:#2f7bff">▌</span> Champions League (1–4) &nbsp; <span style="color:#ff8a00">▌</span> Europa League (5) &nbsp; <span style="color:#e33">▌</span> Relegation (18–20). Form = last five finished matches, oldest first. Built from the official FPL results feed.', '<span style="color:#2f7bff">▌</span> خولی یانە پاڵەوانەکان (١–٤) &nbsp; <span style="color:#ff8a00">▌</span> لیگای ئەورووپا (٥) &nbsp; <span style="color:#e33">▌</span> دابەزین (١٨–٢٠). فۆرم = دوایین پێنج یاری کۆتاییهاتوو، لە کۆنەوە بۆ نوێ. لە خۆراکی فەرمی ئەنجامەکانی FPL دروستکراوە.'],
  'err.table': ['The league table could not load right now — retrying…', 'خشتەی ڕیزبەندی نەتوانرا باربکرێت — هەوڵدەدرێتەوە…'],
  's.scorers': [' Top Scorers', ' باشترین گۆڵکارەکان'], 's.assists': ['🅰️ Top Assists', '🅰️ باشترین ئەسیستەکان'],
  's.cs': ['🧱 Clean Sheets', '🧱 کلین شیتەکان'], 's.saves': ['🧤 Most Saves', '🧤 زۆرترین سەیڤەکان'],
  's.bonus': ['⭐ Bonus Points', '⭐ خاڵی بۆنەس'], 's.points': ['👑 Most FPL Points', '👑 زۆرترین خاڵی FPL'],
  's.foot': ["Source: official Fantasy Premier League feed — the same season totals behind every player's points.", 'سەرچاوە: خۆراکی فەرمی فانتاسی پرێمەرلیگ — هەمان کۆی وەرز کە لە پشت خاڵی هەموو یاریزانێکەوەیە.'],
  'err.stats': ['The player stats could not load right now — retrying…', 'ئاماری یاریزانان نەتوانرا باربکرێت — هەوڵدەدرێتەوە…'],
  'pr.live': [' — Gameweek {gw} price changes and transfers, re-checked every 10 seconds. Last checked <b>', ' — گۆڕانی نرخ و گواستنەوەکانی یاری هەفتەی {gw}، هەموو ٢٠ چرکە جارێک نوێ دەکرێتەوە. دوایین پشکنین <b>'],
  'pr.when': ['🌙 <b>When do prices change?</b> FPL moves every price once a day in a single overnight batch — about <b>{time} your time</b>. Every rise and fall below happened in one of this gameweek\'s overnight batches (the official feed doesn\'t publish an exact minute for each player).', '🌙 <b>کەی نرخەکان دەگۆڕێن؟</b> FPL هەموو نرخێک ڕۆژانە یەک جار لە یەک کۆمەڵەدا لە نیوەشەودا دەگۆڕێت — نزیکەی <b>{time} بە کاتی خۆت</b>. هەموو بەرزبوونەوە و دابەزینەکانی خوارەوە لە یەکێک لە کۆمەڵە نیوەشەویەکانی ئەم یاری هەفتەییەدا ڕوویانداوە (خۆراکە فەرمییەکە خولەکی ورد بۆ هەر یاریزانێک بڵاو ناکاتەوە).'],
  'pr.overnight': [' · 🌙 overnight', ' · 🌙 لە نیوەشەودا'],
  'pr.rises': ['📈 Price Rises — GW', '📈 بەرزبوونەوەی نرخ — GW'], 'pr.falls': ['📉 Price Falls — GW', '📉 دابەزینی نرخ — GW'],
  'pr.watchrise': ['🔮 Watchlist — likely to rise tonight', 'لیستی چاودێری — لەوانەیە ئەمشەو بەرز بێتەوە'],
  'pr.watchfall': ['🔮 Watchlist — likely to fall tonight', 'لیستی چاودێری — لەوانەیە ئەمشەو دابەزێت'],
  'pr.topin': ['🔥 Most Transferred In — this week', '🔥 زۆرترین کڕدراو — ئەم هەفتەیە'],
  'pr.topout': ['🚪 Most Transferred Out — this week', '🚪 زۆرترین فرۆشراو — ئەم هەفتەیە'],
  'pr.norise': ['No price rises yet this gameweek — changes usually land overnight.', 'تا ئێستا هیچ بەرزبوونەوەی نرخێک نییە لەم یاری هەفتەییەدا — گۆڕانکارییەکان بەزۆری لە نیوەشەودا دێن.'],
  'pr.nofall': ['No price falls yet this gameweek — changes usually land overnight.', 'تا ئێستا هیچ دابەزینێکی نرخ نییە لەم یاری هەفتەییەدا — گۆڕانکارییەکان بەزۆری لە نیوەشەودا دێن.'],
  'pr.nowatchrise': ['Nobody is close to a rise right now.', 'لە ئێستادا کەس نزیک نییە لە بەرزبوونەوە.'],
  'pr.nowatchfall': ['Nobody is close to a fall right now.', 'لە ئێستادا کەس نزیک نییە لە دابەزین.'],
  'pr.notransfers': ['No transfers recorded yet this week.', 'تا ئێستا هیچ گواستنەوەیەک لەم هەفتەیەدا تۆمار نەکراوە.'],
  'pr.in': [' · in ', ' · کڕین '], 'pr.out': [' / out ', ' / فرۆشتن '], 'pr.net': [' · net ', ' · جیاوازی '],
  'pr.foot': ["Source: official Fantasy Premier League feed. A player's price can move more than once in a week — check again before the deadline. FPL's exact price formula is secret: the <b>Watchlist</b> ranks players whose price has not moved yet this gameweek by their net transfers — the bigger the number, the likelier they move tonight.", 'سەرچاوە: خۆراکی فەرمی فانتاسی پرێمەرلیگ. نرخی یاریزانێک دەتوانێت لە هەفتەیەکدا زیاتر لە جارێک بگۆڕێت — پێش کۆتا وادە دووبارە بپشکنە. فۆرمولای وردی نرخی FPL نهێنییە: <b>لیستی چاودێری</b> ئەو یاریزانانە ڕیز دەکات کە نرخەکانیان هێشتا لەم یاری هەفتەییەدا نەگۆڕاوە بەپێی جیاوازی گواستنەوەکانیان — ژمارەکە گەورەتر بێت، ئەگەری گۆڕانی ئەمشەو زیاترە.'],
  'err.prices': ['Price changes could not load right now — retrying…', 'گۆڕانی نرخەکان نەتوانرا باربکرێت — هەوڵدەدرێتەوە…'],
  'tw.title': ['🌟 Gameweek {gw} — Team of the Week', '🌟 یاری هەفتەی {gw} — تیمی هەفتە'],
  'tw.formation': ['Formation <b>', 'پێکهاتە <b>'],
  'tw.total': ['</b> · Total <b>', '</b> · کۆی گشتی <b>'],
  'tw.points': [' points</b> · Player of the Week: <b>', ' خاڵ</b> · یاریزانی هەفتە: <b>'],
  'tw.pts': [' pts', ' خاڵ'],
  'tw.goal': [' goal', ' گۆڵ'], 'tw.goals': [' goals', ' گۆڵ'], 'tw.assist': [' assist', ' ئەسیست'], 'tw.assists': [' assists', ' ئەسیست'],
  'tw.cs': ['clean sheet', 'کلین شیت'], 'tw.bonus': ['bonus ', 'بۆنەس '],
  'tw.full': ['The XI in full', 'یازدە یاریزانەکە بە تەواوی'],
  'tw.foot': ['Source: official Fantasy Premier League feed. The new Team of the Week appears automatically when the next gameweek finishes.', 'سەرچاوە: خۆراکی فەرمی فانتاسی پرێمەرلیگ. تیمی هەفتەی نوێ بە ئۆتۆماتیکی دەردەکەوێت کاتێک یاری هەفتەی داهاتوو کۆتایی دێت.'],
  'tw.none': ['No gameweek has finished yet — the first Team of the Week appears after Gameweek 1.', 'هێشتا هیچ هەفتەیەکی یاری کۆتایی نەهاتووە — یەکەم تیمی هەفتە دوای یاری هەفتەی ١ دەردەکەوێت.'],
  'tw.fail': ['Team of the Week could not be built right now.', 'تیمی هەفتە لە ئێستادا نەتوانرا دروست بکرێت.'],
  'err.totw': ['Team of the Week could not load right now.', 'تیمی هەفتە نەتوانرا باربکرێت.'],
  'ss.total': ['Total points', 'کۆی خاڵەکان'], 'ss.rank': ['Overall rank', 'ڕیزبەندی گشتی'],
  'ss.cap': ['Captain points', 'خاڵی کاپتن'], 'ss.vice': ['Vice-captain points (raw)', 'خاڵی جێگری کاپتن (خاو)'],
  'ss.bench': ['Bench points', 'خاڵی یەدەگ'], 'ss.best': ['Best week', 'باشترین هەفتە'], 'ss.worst': ['Worst week', 'خراپترین هەفتە'],
  'th.week': ['Week', 'هەفتە'], 'th.points': ['Points', 'خاڵ'], 'th.total': ['Total', 'کۆ'], 'th.rank': ['Rank', 'ڕیزبەندی'], 'th.bench': ['Bench', 'یەدەگ'],
  'err.teamid': ['Could not find that Team ID. Check the number and try again.', 'ئەو ژمارەی تیمە نەدۆزرایەوە. ژمارەکە بپشکنە و دووبارە هەوڵبدەرەوە.'],
  'lg.team': ['Team', 'تیم'], 'lg.manager': ['Manager', 'بەڕێوەبەر'], 'lg.thisweek': ['This week', 'ئەم هەفتەیە'], 'lg.total': ['Total', 'کۆ'],
  'err.league': ['Could not load that league. Check the ID — it must be a public classic league.', 'ئەو لیگە نەتوانرا باربکرێت. ژمارەکە بپشکنە — دەبێت لیگێکی کلاسیکی گشتی بێت.'],
  'err.picks': ['Picks could not load right now.', 'هەڵبژاردەکان نەتوانران باربکرێن.'],
  'cd.title': ['⏰ GW{gw} deadline countdown', '⏰ ژمێرەری کۆتا ڕۆژی GW{gw}'],
  'cd.passed': ['⏰ GW{gw} deadline — passed', '⏰ کۆتا ڕۆژی GW{gw} تێپەڕی'],
  'tk.deadline': ['⏰ GW{gw} deadline: ', '⏰ کۆتا ڕۆژی GW{gw}: '],
  'tk.cap': ['👑 GW{gw} captain pick: <b>{n}</b>', '👑 هەڵبژاردەی کاپتن بۆ GW{gw}: <b>{n}</b>'],
  'tk.picks': ['⭐ GW{gw} Free Hit &amp; Wildcard picks are live — see Weekly Picks', '⭐ هەڵبژاردەکانی فری هیت و وایلدکارد بۆ GW{gw} زیندوون — سەیری هەڵبژاردنەکانی هەفتە بکە'],
  'tk.up': ['📈 <b>{n}</b> price up to ', '📈 نرخی <b>{n}</b> بەرز بووەوە بۆ '],
  'tk.down': ['📉 <b>{n}</b> price down to ', '📉 نرخی <b>{n}</b> دابەزی بۆ '],
  'tk.scorer': ['Top scorer this season: <b>{n}</b> ({g})', 'باشترین گۆڵکاری ئەم وەرزە: <b>{n}</b> ({g})'],
  'share.text': ['Live FPL points & bonus, weekly picks, team news and injuries — updated live ⚽', 'خاڵ و بۆنەسی زیندووی FPL، هەڵبژاردنەکانی هەفتە، هەواڵی یەدەگ و پێکان — بە زیندوویی نوێ دەکرێتەوە']
};
function tt(key) { const s = STR[key]; if (!s) return key; return siteLang === 'ku' ? (s[1] || s[0]) : s[0]; }
function ttEn(key) { const s = STR[key]; return s ? s[0] : key; }
const KU = {
  "tagline": "خاڵ و بۆنەس و ئاماری زیندووی فانتاسی پرێمەرلیگ — بۆ هەمووان، بێبەرامبەر",
  "nav.live": "خاڵی یاریزانان",
  "nav.coach": "هەواڵی ڕاهێنەران", "h.coach": "🎙️ هەواڵی ڕاهێنەران — هەواڵی کۆنگرە ڕۆژنامەوانییەکان",
  "nav.ban": "مەترسیی ڕاگرتن", "h.ban": "🟨 یاریزانان نزیک لە ڕاگرتن",
  "nav.diff": "گەوهەرە شاراوەکان", "h.diff": "گەوهەرە شاراوەکان",
  "nav.games": "پەخشی یاریەکان",
  "nav.picks": "هەڵبژاردەکانی هەفتە",
  "nav.injuries": "هەواڵی پێکانی یاریزانان",
  "nav.teamnews": "هەواڵی یەدەگەکان",
  "nav.fixtures": "یارییەکان",
  "nav.table": "خشتەی ڕیزبەندی",
  "nav.target": "ئامانجەکان",
  "nav.swings": "گۆڕانی یارییەکان",   "nav.planner": "چاودێری یارییە دووانەکان", "nav.clean": "پاکی گۆڵ",
  "nav.myteam": "یارمەتیدەری تیمەکەم",
  "nav.guide": "ڕێبەری سەرەتاییەکان",
  "nav.stats": "ئامارەکان",
  "nav.prices": "گۆڕانی نرخەکان",
  "nav.totw": "تیمی هەفتە",
  "nav.statistico": "ئاماری FPL",
  "nav.leagues": "لیگەکان",
  "cd.days": "ڕۆژ", "cd.hours": "کاتژمێر", "cd.minutes": "خولەک", "cd.seconds": "چرکە",
  "pill.fh": "🎯 فری هیت",
  "pill.wc": "🃏 وایلدکارد",
  "pill.install": "📱 دابەزاندنی بەرنامە",
  "pill.share": "<img decoding='async' src=\"/header-lion.png\" alt=\"\" style=\"width:24px;height:24px;border-radius:50%\"> هاوبەشکردن",
  "installNote": "📱 <b>زیادکردن بۆ شاشەی سەرەکی:</b> لە ئایفۆن، دوگمەی <b>هاوبەشکردن</b>ی وێبگەڕەکە بکە، پاشان <b>\"Add to Home Screen\"</b>. لە ئەندرۆید/کرۆم، مێنووی وێبگەڕەکە (⋮) بکە، پاشان <b>\"Install app\"</b>. ماڵپەڕەکە دواتر وەک بەرنامەیەکی ڕاستەقینە بە تەواوی شاشە دەکرێتەوە، بە ئایکۆنی شێرەکە لەسەر شاشەی سەرەکیت.",
  "h.games": "<img decoding='async' class=\"trophyicon\" src=\"/trophy.png\" alt=\"Premier League trophy\">پەخشی یاریەکان — پرێمەرلیگ",
  "h.fh": "🆓 باشترین تیمی فری هیت — ئەم هەفتەیە",
  "h.wc": "🃏 باشترین تیمی وایلدکارد — ٥ هەفتەی داهاتوو",
  "h.injuries": "🤕 هەواڵی پێکانی یاریزانان",
  "h.teamnews": "📰 هەواڵی یەدەگەکان — کێ یاری دەکات و کێ یەدەگە",
  "h.benchlatest": "🚨 دوایین هەواڵەکانی یەدەگ و پێکهاتە",
  "h.benchlive": "✅ یەدەگە پشتڕاستکراوەکان— live",
  "h.fixtures": "📅 ئاستی سەختی یارییەکان — هەموو تیمەکان، هەموو هەفتەکانی داهاتوو",
  "h.table": "🏆 خشتەی ڕیزبەندی پرێمەرلیگ",
  "h.target": "ئاسانترین یارییەکانی داهاتوو",
  "h.swings": "گۆڕانی ئاسانی و سەختی یارییەکان",   "h.planner": "چاودێری یارییە دووانەکان", "h.clean": "چاودێری پاکی گۆڵ",
  "h.myteam": "یارمەتیدەری تیمەکەم",
  "h.guide": "ڕێبەری سەرەتاییەکان — چۆنێتی یاریکردنی فانتاسی",
  "h.stats": "📊 ئاماری یاریزانان — باشترینەکانی وەرز",
  "h.prices": "💸 گۆڕانی نرخ و گواستنەوەکان",
  "h.totw": "🌟 تیمی هەفتە",
  "h.statistico": "شیکردنەوەی وەرزی FPL ـەکەت",
  "h.leagues": "لیگی کلاسیک — باشترین ٥٠ بە زیندوویی",
  "day.-1": "دوێنێ",
  "day.0": "ئەمڕۆ",
  "day.1": "سبەی",
  "day.next": "📅 هەفتەی داهاتوو",
  "note.games": "هەموو یارییەکانی پرێمەرلیگ — دوێنێ، ئەمڕۆ و سبەی — بە <b>ئەنجامی زیندوو، خولەکی یاری و گۆڵکارەکان</b> لە خۆراکی فەرمی FPL، هەموو ٢٠ چرکە جارێک نوێ دەکرێتەوە تا ئەم پەڕەیە کراوە بێت. بۆ سەیرکردنی یارییەک، دوگمەی <b>📺 سەیری بکە لە beIN Sports</b> بکە — beIN پەخشکاری فەرمی پرێمەرلیگە، و دوگمەکە دەتباتە پەڕە زیندووەکەی خودی beIN.",
  "note.picks": "هەموو هەفتەیەک لە <b>دوو شت پێکەوە</b> دروست دەکرێت: (١) کۆدەنگی شارەزایان کە لە ناوەڕۆکی FPL ـی Google و YouTube و TikTok و X و Facebook و Instagram کۆکراوەتەوە، و (٢) داتا فەرمییەکانی FPL — فۆرم، خاڵی چاوەڕوانکراو، خولەک، نرخ و ئاستی سەختی یاری. فری هیت باشترین تیمە بۆ <b>یەک هەفتە تەنها</b>. وایلدکارد باشترین پێکهاتەی ١٥ یاریزانە بۆ <b>٥ هەفتەی داهاتوو</b>. تەنها پێشنیارن — هەڵبژاردنی کۆتایی هەمیشە هی خۆتە.",
  "note.injuries": "هەموو ئەو یاریزانانەی خۆراکی فەرمی FPL لە ئێستادا وەک <b>پێکراو، گومانلێکراو یان سڕکراو</b> نیشانی دەدات — بەپێی ژمارەی ئەو بەڕێوەبەرانە ڕیزکراون کە خاوەندارێتییان دەکەن، بۆیە ناوە گەورەکان یەکەم دێن. <b>هەڵی ٪</b> خەمڵاندنی خودی FPL ـە بۆ یاری هەفتەی داهاتوو، و هێڵی هەواڵەکە دوایین نوێکردنەوەی فەرمییە (جۆری پێکان، گەڕانەوەی چاوەڕوانکراو، سڕکردن). FPL ئەم نیشانانە دوای ڕاگەیاندنی یانەکان و کۆنگرە ڕۆژنامەوانییەکانی بەڕێوەبەرەکان نوێ دەکاتەوە — <b>پێش کۆتا وادە دووبارە بپشکنە</b> پێش ئەوەی تیمەکەت قفڵ بکەیت، بۆ ئەوەی هەرگیز خاڵ لەدەست نەدەیت لەسەر یاریزانێک کە یاری ناکات. لە سەرەوەی ئەم پەڕەیە هەروەها <b>چیرۆکەکانی پێکان دەبینیت کە تیمەکەمان پشکنیونی</b> لە کۆنگرە ڕۆژنامەوانییەکان و پلاتفۆرمەکان — هەر یەکێک بە وێنەی ڕاستەقینەی یاریزانەکە. (یاریزانە سڕکراوەکان لە جیاتی ئەوە لە پەڕەی هەواڵی یەدەگەکان دەردەکەون.)",
  "note.bench": "دوو جۆر هەواڵ لێرەیە. <b>دوایین هەواڵ</b> لەلایەن تیمەکەمانەوە لە X و پلاتفۆرمەکانی تر پێش هەر کۆتا وادەیەک دەپشکنرێت — دزەپێکراو و ڕاپۆرتەکان دەربارەی ئەو یاریزانانەی یاری دەکەن یان لەسەر کورسی یەدەگن، هەر یەکێک بە وێنەی ڕاستەقینەی یاریزانەکە. <b>یەدەگە پشتڕاستکراوەکان</b> بە تەواوی ئۆتۆماتیکییە: هەر کە یارییەکان دەستپێدەکەن، پێکهاتە فەرمییەکان دەزانرێن و ئەم پەڕەیە ئەو یاریزانە بەناوبانگانە ڕیز دەکات کە یارییان <b>نەکردووە</b> — هەموو ٢٠ چرکە جارێک بە زیندوویی نوێ دەکرێتەوە تا پەڕەکە کراوە بێت.",
  "note.fixtures": "یارییەکانی هەموو تیمێک لەم یاری هەفتەییەوە تا کۆتایی وەرز (GW38)، بەپێی هەڵسەنگاندنی فەرمی سەختی FPL ڕەنگ کراون: <span class=\"flag d1\">١ ئاسانترین</span> <span class=\"flag d2\">٢</span> <span class=\"flag d3\">٣</span> <span class=\"flag d4\">٤</span> <span class=\"flag d5\">٥ سەختترین</span>. بۆ بینینی هەموو هەفتەکان بە لایەکدا بسوڕێنە. بە ئۆتۆماتیکی لە یارییە فەرمییەکان دروستکراوە — ئەگەر یارییەک بگوازرێتەوە، خشتەکە خۆی ڕاست دەکاتەوە.",
  "note.table": "ڕیزبەندی تەواوی لیگەکە، لە <b>خۆراکی فەرمی FPL</b> دروستکراوە — هەمان داتای ئەنجامانەی لە پشت خاڵە زیندووەکانەوەیە. لە کاتی یارییەکاندا ئەمە <b>خشتەیەکی زیندووە</b>: گۆڵەکان تیمەکان بەرز و نزم دەکەن هەر کە دەکرێن، و پەڕەکە هەموو ٢٠ چرکە جارێک نوێ دەکرێتەوە تا کراوە بێت.",
  "note.stats": "باشترین یاریزانانی ئەم وەرزەی پرێمەرلیگ، لە <b>خۆراکی فەرمی FPL</b>: باشترین گۆڵکاران، باشترین ئەسیستەکان، کلین شیتەکان، سەیڤەکان، خاڵی بۆنەس و کۆی خاڵی FPL — هەر لیستێک ١٠ی یەکەمە، بە وێنەی ڕاستەقینەی یاریزانەکە. پەڕەکە هەموو ٢٠ چرکە جارێک نوێ دەکرێتەوە تا کراوە بێت.",
  "note.prices": "هەموو بەرزبوونەوە و دابەزینێکی نرخ لەم یاری هەفتەییەدا، لەگەڵ ئەو یاریزانانەی هەمووان دەیانکڕن و دەیانفرۆشن — هەمووی لە <b>خۆراکی فەرمی FPL</b>. نرخەکان بەزۆری لە نیوەشەودا دەگۆڕێن؛ ژمارەی گواستنەوەکان بە درێژایی ڕۆژ نوێ دەکرێنەوە. پەڕەکە هەموو ٢٠ چرکە جارێک نوێ دەکرێتەوە تا کراوە بێت.",
  "note.totw": "بەرزترین ١١ یاریزانی خاڵکۆکەرەوەی دوایین یاری هەفتەی کۆتاییهاتوو، لە باشترین پێکهاتەی دروستدا — بە ئۆتۆماتیکی لە <b>خۆراکی زیندووی فەرمی FPL</b> دروست دەکرێت هەر کە هەفتەیەکی یاری کۆتایی دێت. هەموو هەفتەیەک تیمێکی نوێ لێرە دەردەکەوێت.",
  "note.statistico": "هەر ژمارەیەکی تیمی FPL بنووسە (ئەو ژمارەیەی دوای /entry/ لە ناونیشانی پەڕەی خاڵەکانی FPL ـەکەت).",
  "btn.stats": "ڕاپۆرتەکەم پیشان بدە",
  "btn.league": "لیگەکە پیشان بدە",
  "ph.league": "ژمارەی لیگ",
  "note.bottom": "خاڵەکانی بۆنەس کاتین لە BPS ـی زیندووەوە تا FPL دوای هەر یارییەک پشتڕاستیان دەکاتەوە. داتا: خۆراکی فەرمی فانتاسی پرێمەرلیگ. ئەم پەڕەیە هەموو ٢٠ چرکە جارێک بە ئۆتۆماتیکی نوێ دەکرێتەوە.",
  "footer": "Fantasy Premier League Kurdish — بۆ هەوادارانی FPL دروست کراوە. پەیوەندی بە پرێمەرلیگەوە نییە.<br><span style=\"font-size:11px\">Trophy icon via Wikimedia Commons, CC BY-SA 2.5.</span>"
};
let siteLang = 'en';
const LANG_ENABLED = false; // Kurdish hidden for now (owner's choice) — all translations kept; set true to bring it back
const MYTEAM_ENABLED = false; // My Team Assistant hidden for now (owner's choice, 2026-12-09) — all code kept; set true to bring it back
function applyLang(lang) {
  siteLang = lang;
  if (document.documentElement) { document.documentElement.dir = lang === 'ku' ? 'rtl' : 'ltr'; document.documentElement.lang = lang === 'ku' ? 'ckb' : 'en'; }
  document.querySelectorAll('[data-i18n]').forEach(el => {
    if (el.dataset.en === undefined) el.dataset.en = el.innerHTML;
    el.innerHTML = lang === 'ku' && KU[el.dataset.i18n] ? KU[el.dataset.i18n] : el.dataset.en;
  });
  document.querySelectorAll('[data-i18n-ph]').forEach(el => {
    if (el.dataset.enPh === undefined) el.dataset.enPh = el.getAttribute('placeholder') || '';
    el.setAttribute('placeholder', lang === 'ku' && KU[el.dataset.i18nPh] ? KU[el.dataset.i18nPh] : el.dataset.enPh);
  });
  document.body.classList.toggle('ku', lang === 'ku');
  const b = $('#langBtn'); if (b) b.textContent = lang === 'ku' ? '🌐 English' : '🌐 کوردی';
  try { localStorage.setItem('klfp-lang', lang); } catch (e) { /* private mode */ }
}
const langBtn = $('#langBtn');
if (!LANG_ENABLED && langBtn) langBtn.hidden = true;
if (!MYTEAM_ENABLED) { const mtBtn = document.querySelector('nav button[data-tab="myteam"]'); if (mtBtn) mtBtn.hidden = true; }
if (langBtn) langBtn.addEventListener('click', () => {
  applyLang(siteLang === 'ku' ? 'en' : 'ku');
  if (typeof B !== 'undefined' && B) {
    try { refresh(); } catch (e) { /* not loaded yet */ }
    try { buildTicker(); } catch (e) { /* not loaded yet */ }
    try { renderPicks.done = false; totwDone = false; const y = window.scrollY; openTab(currentTabName).then(() => window.scrollTo(0, y)); } catch (e) { /* not loaded yet */ }
  }
});
try { if (LANG_ENABLED && localStorage.getItem('klfp-lang') === 'ku') applyLang('ku'); } catch (e) { /* private mode */ }
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; const b = $('#installBtn'); if (b) b.hidden = false; });
window.addEventListener('appinstalled', () => { const b = $('#installBtn'); if (b) b.hidden = true; });
const installBtn = $('#installBtn');
if (installBtn) {
  const inStandalone = (window.matchMedia && window.matchMedia('(display-mode: standalone)').matches) || window.navigator.standalone;
  const isMobile = /android|iphone|ipad|ipod/i.test(navigator.userAgent);
  const inAppBrowser = /FBAN|FBAV|FB_IAB|Messenger|Instagram|Telegram|WhatsApp/i.test(navigator.userAgent);
  if (isMobile && !inStandalone) installBtn.hidden = false;
  installBtn.addEventListener('click', async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      const choice = await deferredInstall.userChoice;
      if (choice.outcome === 'accepted') installBtn.hidden = true;
      deferredInstall = null;
    } else {
      const a = $('#inappNote'), n = $('#installNote');
      if (inAppBrowser && /android/i.test(navigator.userAgent)) {
        if (a) a.hidden = false; if (n) n.hidden = true;
        try { location.href = 'intent://kurdish-live-fpl-point.pages.dev/#Intent;scheme=https;package=com.android.chrome;end'; } catch (e) { /* stays here; the note explains the manual way */ }
      }
      else if (inAppBrowser) { if (a) a.hidden = !a.hidden; if (n) n.hidden = true; }
      else { if (n) n.hidden = !n.hidden; if (a) a.hidden = true; }
    }
  });
}
const shareBtn = $('#shareBtn');
if (shareBtn) shareBtn.addEventListener('click', async () => {
  const data = { title: 'Fantasy Premier League Kurdish', text: tt('share.text'), url: 'https://kurdish-live-fpl-point.pages.dev/' };
  const lion = '<img decoding="async" src="/header-lion.png" alt="" style="width:22px;height:22px;border-radius:50%;vertical-align:-6px;margin-right:6px">';
  if (navigator.share) { try { await navigator.share(data); } catch (e) { /* user closed the share sheet */ } }
  else {
    try { await navigator.clipboard.writeText(data.url); shareBtn.innerHTML = lion + ' Link copied!'; }
    catch (e) { shareBtn.innerHTML = lion + ' ' + data.url; }
    setTimeout(() => { shareBtn.innerHTML = lion + ' Share'; }, 2500);
  }
});

// Auto refresh
setInterval(() => { $('#updated').textContent = lastUpdate ? tt('updated').replace('{s}', Math.max(0, Math.round((Date.now() - lastUpdate) / 1000))) : '—'; }, 1000);
// CROWD MODE (owner, 2026-12-14): 20,000 live users target. One shared
// livepack request per poll, 60s while playing, 30s late minutes, 60s
// near kickoff, 2 min quiet, 10 min once every match finished. Points
// can lag up to ~60s — honest trade for crowd capacity. Hidden tabs ask
// nothing. NOTE: pages.dev has no CDN shelf for Function routes (no
// cf-cache-status observed); each poll still invokes the Function, so
// true 20k-simultaneous needs custom domain + Cache Rule (shelf HIT)
// or Workers Paid. Headers are shelf-ready for that day.
// Daryan's older rule still stands: near 60% daily usage, slow further.
const LIVE_REFRESH_MS = 30000;
function scheduleRefresh() {
  const ms = document.hidden ? 60000 : liveState.late ? 30000 : liveState.playing ? LIVE_REFRESH_MS
    : liveState.soon ? 60000 : liveState.finished ? 600000 : 120000;
  setTimeout(() => { if (!document.hidden) refresh().catch(() => {}); scheduleRefresh(); }, ms);
}
async function buildTicker() {
  // Moving headlines strip under the header — our own headlines only: the deadline,
  // this week's captain pick, the biggest price movers, the top scorer, and the
  // latest checked bench/injury news. Rebuilt from the same live data as the pages.
  const track = $('#tickerTrack');
  if (!track || !B) return;
  const items = [];
  const withPhoto = (p, text) => p ? `<img decoding='async' src="${photoOf(p)}" onerror="this.style.display='none'" alt=""><span>${text}</span>` : `<span>${text}</span>`;
  const dlEv = nextDeadlineEvent();
  if (dlEv) { const d = new Date(dlEv.deadline_time); items.push(`<span>${ttEn('tk.deadline').replace('{gw}', dlEv.id)}${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} · ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>`); }
  try {
    const picks = await fetchJson('/picks.json');
    if (picks && picks.captains && picks.captains.length) {
      const cap = B.elements.find(p => p.web_name === picks.captains[0]);
      items.push(withPhoto(cap, ttEn('tk.cap').replace('{gw}', picks.gameweek).replace('{n}', picks.captains[0])));
      items.push(`<span>${ttEn('tk.picks').replace('{gw}', picks.gameweek)}</span>`);
    }
  } catch (e) { /* picks not available */ }
  const riser = [...B.elements].filter(p => p.cost_change_event > 0).sort((a, b) => b.transfers_in_event - a.transfers_in_event)[0];
  if (riser) items.push(withPhoto(riser, ttEn('tk.up').replace('{n}', riser.web_name) + money(riser.now_cost)));
  const faller = [...B.elements].filter(p => p.cost_change_event_fall > 0).sort((a, b) => b.transfers_out_event - a.transfers_out_event)[0];
  if (faller) items.push(withPhoto(faller, ttEn('tk.down').replace('{n}', faller.web_name) + money(faller.now_cost)));
  const scorer = [...B.elements].sort((a, b) => b.goals_scored - a.goals_scored)[0];
  if (scorer && scorer.goals_scored > 0) items.push(`<img decoding='async' class="ttrophy" src="/trophy.png" alt="Premier League trophy"><span>${ttEn('tk.scorer').replace('{n}', scorer.web_name).replace('{g}', scorer.goals_scored)}</span>`);
  try {
    const news = await fetchJson('/news.json');
    // Only the CURRENT gameweek's news goes in the ticker — a past week's news
    // (e.g. GW14 once GW15 is the open week) must never scroll here.
    for (const it of (news.gameweek === currentGW && retainedGW(news.gameweek) ? (news.items || []).slice(0, 8) : [])) {
      const p = B.elements.find(x => x.web_name === it.player);
      const hl = it.headline.length > 95 ? it.headline.slice(0, 95).trim() + '…' : it.headline;
      items.push(withPhoto(p, `GW${news.gameweek} · <b>${it.player}</b> — ${hl}`));
    }
  } catch (e) { /* news not available */ }
  if (!items.length) return;
  const html = items.map(h => `<span class="titem">${h}</span><span class="tsep">●</span>`).join('');
  track.innerHTML = html + html; // duplicated so the loop is seamless
  track.style.animationDuration = Math.max(40, items.length * 10) + 's';
}
async function alignCurrentGW() {
  // FPL keeps the just-finished week flagged "current" for hours after the last match.
  // If every match of that week has been played, roll the site's current week forward
  // to the next gameweek (same rule as the Fixtures and Live Games pages).
  try {
    const all = await api('/api/fixtures-all');
    const open = firstOpenGW(all);
    if (open > currentGW) {
      currentGW = open; selGW = open;
      document.querySelectorAll('#gws button').forEach(x => x.classList.toggle('active', +x.dataset.gw === selGW));
    }
  } catch (e) { /* keep FPL's own current week */ }
}
async function applySettings(data) {
  try {
    const s = data || await (await fetch('/settings.json', { cache: 'no-store' })).json();
    const sb = $('#shareBtn');
    if (s.buttons === 'green' && sb) {
      sb.style.background = '#00e676'; sb.style.color = '#04240f';
      const st = document.createElement('style');
      st.textContent = '.pilllink{border-color:rgba(0,230,118,.65)}.pilllink:hover{background:#00e676;color:#04240f}';
      document.head.appendChild(st);
    }
    if (s.buttons === 'white' && sb) { sb.style.background = '#ffffff'; sb.style.color = '#37003c'; }
    const tag = document.querySelector('[data-i18n="tagline"]');
    if (tag && (s.taglineEn || s.taglineKu)) {
      if (s.taglineEn) tag.dataset.en = s.taglineEn;
      if (s.taglineKu) KU.tagline = s.taglineKu;
      applyLang(siteLang);
    }
  } catch (e) { /* no settings file — built-in look */ }
}
(async () => { try {
  // One-bundle first load: one request packs bootstrap + fixtures + live +
  // picks/news/settings. Fallback: the original separate routes, unchanged.
  const device = deviceCopy();
  if (device) {
    // Repeat visit, trustworthy device copy: no bundle download at all.
    apiCache.set('/api/bootstrap', { t: Date.now(), promise: Promise.resolve(device.bootstrap), data: device.bootstrap });
    apiCache.set('/api/fixtures-all', { t: Date.now(), promise: Promise.resolve(device.fixturesAll), data: device.fixturesAll });
    const savedSettings = lsGet(snapKey('/settings.json'));
    await Promise.all([applySettings(savedSettings && savedSettings.data), loadBootstrap(device.bootstrap)]);
  } else {
    let bundle = null;
    try { bundle = await loadBundle(); } catch (e) { bundle = null; }
    if (bundle) { if (bundle.settings) lsSet(snapKey('/settings.json'), { t: Date.now(), data: bundle.settings }); await Promise.all([applySettings(bundle.settings), loadBootstrap(bundle.bootstrap)]); }
    else { api('/api/fixtures-all').catch(() => {}); await Promise.all([applySettings(), loadBootstrap()]); }
  }
  await alignCurrentGW(); buildTicker(); await refresh(); scheduleRefresh(); const st = savedTab(); if (st !== 'live') openTab(st);
} catch (e) { $('#status').textContent = 'Could not load — check connection'; } })();
