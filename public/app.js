'use strict';
const $ = s => document.querySelector(s);
const api = async p => { const r = await fetch(p); if (!r.ok) throw new Error('Server error ' + r.status); return r.json(); };
let B = null, teams = {}, players = {}, currentGW = 1, selGW = 1, lastScores = {}, lastUpdate = 0, detailFixture = null;

const badge = t => `https://resources.premierleague.com/premierleague25/badges/${t.code}.svg`;
const shirt = p => `https://fantasy.premierleague.com/dist/img/shirts/shirt_${players[p].team_code}${players[p].element_type === 1 ? '_1' : ''}-66.png`;
const shirtOf = p => `https://fantasy.premierleague.com/dist/img/shirts/shirt_${p.team_code}${p.element_type === 1 ? '_1' : ''}-66.png`;
const shirtImg = p => `<img class="pimg" src="${shirtOf(p)}" alt="">`;
const photoOf = p => `https://resources.premierleague.com/premierleague/photos/players/110x140/p${p.code}.png`;
const money = v => '£' + (v / 10).toFixed(1) + 'm';

async function loadBootstrap() {
  B = await api('/api/bootstrap');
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

async function refresh() {
  try {
    const [fixtures, live] = await Promise.all([api('/api/fixtures/' + selGW), api('/api/live/' + selGW)]);
    const pts = {}, bps = {}, mins = {};
    for (const e of live.elements) { pts[e.id] = e.stats.total_points; bps[e.id] = e.stats.bps; mins[e.id] = e.stats.minutes; }
    renderMatches(fixtures, pts, bps);
    if (detailFixture) renderDetail(detailFixture, fixtures, live, pts, bps, mins);
    lastUpdate = Date.now();
    const anyStarted = fixtures.some(f => f.started);
    $('#status').textContent = selGW === currentGW
      ? (anyStarted ? '● LIVE — Gameweek ' + selGW : 'Gameweek ' + selGW + ' — starts ' + new Date(B.events.find(e => e.id === selGW).deadline_time).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }))
      : 'Gameweek ' + selGW;
    const dlEv = B.events.find(e => e.id === currentGW);
    if (dlEv) { deadlineAt = dlEv.deadline_time; deadlineGW = currentGW; tickCountdown(); if (!countdownTimer) countdownTimer = setInterval(tickCountdown, 1000); }
  } catch (e) { $('#status').textContent = 'Could not load data — retrying…'; }
}

let deadlineAt = null, deadlineGW = 0, countdownTimer = null;
function tickCountdown() {
  const pill = $('#deadlinePill');
  if (!pill || !deadlineAt) return;
  const d = new Date(deadlineAt);
  const base = '⏰ GW' + deadlineGW + ' deadline: ' + d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  let diff = Math.floor((d - new Date()) / 1000);
  if (diff <= 0) { pill.textContent = base + ' — passed'; return; }
  const days = Math.floor(diff / 86400); diff -= days * 86400;
  const hrs = Math.floor(diff / 3600); diff -= hrs * 3600;
  const min = Math.floor(diff / 60); const sec = diff - min * 60;
  pill.textContent = base + ' — ' + (days > 0 ? days + 'd ' + hrs + 'h ' + min + 'm left' : hrs + 'h ' + String(min).padStart(2, '0') + 'm ' + String(sec).padStart(2, '0') + 's left');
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

function renderMatches(fixtures, pts, bpsMap) {
  const el = $('#matches');
  el.innerHTML = fixtures.map(f => {
    const h = teams[f.team_h], a = teams[f.team_a];
    const score = f.started ? `${f.team_h_score} - ${f.team_a_score}` : 'vs';
    const key = f.id, flash = lastScores[key] !== undefined && lastScores[key] !== score ? ' flash' : '';
    lastScores[key] = score;
    const bon = bonusFor(f, bpsMap).map(b => `<span>${shirtImg(players[b.id])}<b>${b.bonus}</b> ${players[b.id].web_name} (${b.bps})</span>`).join('');
    const ko = new Date(f.kickoff_time);
    const when = ko.toLocaleDateString([], { day: 'numeric', month: 'short' }) + '<br>' + ko.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `<div class="match${flash}" data-fid="${f.id}"><div class="row">
      <div class="team"><img src="${badge(h)}" alt=""><span>${h.name}</span></div>
      <div class="score">${score}<small>${f.finished ? 'Full time' : f.started ? 'LIVE' : when}</small></div>
      <div class="team right"><span>${a.name}</span><img src="${badge(a)}" alt=""></div></div>
      ${bon ? `<div class="bonus">${bon}</div>` : ''}</div>`;
  }).join('');
  el.querySelectorAll('.match').forEach(m => m.onclick = () => { detailFixture = +m.dataset.fid; refresh(); document.getElementById('detail').scrollIntoView({ behavior: 'smooth' }); });
}

function teamPitch(teamId, liveById) {
  const played = B.elements.filter(e => e.team === teamId && liveById[e.id] && liveById[e.id].stats.minutes > 0);
  const byPos = { 1: [], 2: [], 3: [], 4: [] };
  for (const p of played) byPos[p.element_type].push(p);
  for (const k in byPos) byPos[k].sort((a, b) => (liveById[b.id].stats.starts - liveById[a.id].stats.starts) || (liveById[b.id].stats.minutes - liveById[a.id].stats.minutes));
  const starters = [byPos[1][0], ...byPos[2].slice(0, 5), ...byPos[3].slice(0, 5), ...byPos[4].slice(0, 3)].filter(Boolean).slice(0, 11);
  // Ensure exactly the 11 with most minutes if formation slicing missed someone
  const rows = { 1: [], 2: [], 3: [], 4: [] };
  for (const p of starters) rows[p.element_type].push(p);
  const cell = p => { const s = liveById[p.id].stats; return `<div class="player"><img src="${shirt(p.id)}" alt=""><div class="nm">${p.web_name}</div><span class="pt">${s.total_points}</span><div class="min">${s.minutes}′ · BPS ${s.bps}</div></div>`; };
  return [1, 2, 3, 4].map(k => rows[k].length ? `<div class="prow">${rows[k].map(cell).join('')}</div>` : '').join('');
}

function statList(fixture, identifier, label) {
  const st = (fixture.stats || []).find(s => s.identifier === identifier);
  if (!st) return '';
  const names = [...(st.h || []), ...(st.a || [])].map(x => `${players[x.element].web_name}${x.value > 1 ? ' ×' + x.value : ''}`);
  return names.length ? `<h3>${label}</h3><ul>${names.map(n => `<li>${n}</li>`).join('')}</ul>` : '';
}

function renderDetail(fid, fixtures, live, pts, bpsMap, mins) {
  const f = fixtures.find(x => x.id === fid); if (!f) return;
  const liveById = {}; for (const e of live.elements) liveById[e.id] = e;
  const h = teams[f.team_h], a = teams[f.team_a];
  const bon = bonusFor(f, bpsMap);
  const defcon = B.elements.filter(e => (e.team === f.team_h || e.team === f.team_a) && liveById[e.id])
    .map(e => [e, liveById[e.id].stats.defensive_contribution]).filter(x => x[1] > 0).sort((x, y) => y[1] - x[1]).slice(0, 10);
  $('#detail').innerHTML = `<h2>${h.name} ${f.started ? f.team_h_score + ' - ' + f.team_a_score : 'vs'} ${a.name}</h2>
  <div class="pitchwrap"><div class="pitch"><h3>${h.name}</h3>${teamPitch(f.team_h, liveById)}</div>
  <div class="pitch"><h3>${a.name}</h3>${teamPitch(f.team_a, liveById)}</div></div>
  <div class="side">
    ${bon.length ? `<h3>Bonus Points (provisional)</h3><ul>${bon.map(b => `<li><b>${b.bonus}</b> — ${players[b.id].web_name} (BPS ${b.bps})</li>`).join('')}</ul>` : ''}
    ${statList(f, 'goals_scored', 'Goals')}${statList(f, 'assists', 'Assists')}
    ${statList(f, 'yellow_cards', 'Yellow cards')}${statList(f, 'red_cards', 'Red cards')}
    ${defcon.length ? `<h3>Defensive Contributions</h3><ul>${defcon.map(x => `<li>${x[0].web_name} (${x[1]})</li>`).join('')}</ul>` : ''}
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
      label = 'in Gameweek ' + nxt;
      if (list.length) out.dataset.gwTitle = '📅 Gameweek ' + nxt + ' — all matches, with dates & times';
    } else {
      const dayKey = d => d.getFullYear() + '-' + d.getMonth() + '-' + d.getDate();
      const target = new Date(); target.setDate(target.getDate() + gamesDay);
      list = all.filter(f => f.kickoff_time && dayKey(new Date(f.kickoff_time)) === dayKey(target))
        .sort((a, b) => new Date(a.kickoff_time) - new Date(b.kickoff_time));
      label = gamesDay === 0 ? 'today' : gamesDay === -1 ? 'yesterday' : 'tomorrow';
      delete out.dataset.gwTitle;
    }
    if (!list.length) { out.innerHTML = `<div class="side"><p style="margin:0">No Premier League matches ${label}. ⚽</p></div>`; return; }
    const cards = list.map(f => {
      const h = teams[f.team_h], a = teams[f.team_a];
      const score = f.started ? `${f.team_h_score} - ${f.team_a_score}` : 'vs';
      const sig = score + '|' + (f.minutes || 0) + '|' + (f.finished ? 1 : 0);
      const flash = gamesLoaded && gamesPrev[f.id] !== undefined && gamesPrev[f.id] !== sig ? ' flash' : '';
      gamesPrev[f.id] = sig;
      const status = f.finished
        ? '<span style="background:#444;color:#fff;border-radius:6px;padding:1px 7px">FULL TIME</span>'
        : f.started
          ? `<span style="background:#c21807;color:#fff;border-radius:6px;padding:1px 7px">● LIVE${f.minutes ? ' ' + f.minutes + '′' : ''}</span>`
          : new Date(f.kickoff_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
      const hs = scorersOf(f, 'h'), as = scorersOf(f, 'a');
      const scorers = (hs.length || as.length)
        ? `<div style="display:flex;justify-content:space-between;gap:10px;font-size:12.5px;color:var(--muted);padding:2px 6px 8px"><div>${hs.map(n => '⚽ ' + n).join('<br>')}</div><div style="text-align:right">${as.map(n => n + ' ⚽').join('<br>')}</div></div>` : '';
      return `<div class="match${flash}"><div class="row">
        <div class="team"><img src="${badge(h)}" alt=""><span>${h.name}</span></div>
        <div class="score">${score}<small>${status}</small></div>
        <div class="team right"><span>${a.name}</span><img src="${badge(a)}" alt=""></div></div>
        ${scorers}
        <div style="text-align:center;padding:0 0 10px"><a href="https://www.beinsports.com/en/live" target="_blank" rel="noopener" style="display:inline-block;background:var(--purple);color:#fff;text-decoration:none;font-weight:800;font-size:13px;border-radius:999px;padding:7px 16px">📺 Watch on beIN Sports</a><div style="font-size:11.5px;color:var(--muted);margin-top:5px">📅 ${new Date(f.kickoff_time).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} · GW${f.event} · Official Premier League broadcaster for our region</div></div></div>`;
    }).join('');
    gamesLoaded = true;
    out.innerHTML = (out.dataset.gwTitle ? `<h3 style="margin:4px 0 10px">${out.dataset.gwTitle}</h3>` : '') + `<p class="note" style="text-align:left"><span style="color:var(--green)">● LIVE</span> — re-checked every 10 seconds. Last checked <b>${new Date().toLocaleTimeString()}</b>.</p>` + cards;
  } catch (e) { out.innerHTML = '<div class="err">Live games could not load right now — retrying…</div>'; }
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
    sum[f.team_h] = (sum[f.team_h] || 0) + f.team_a_difficulty; cnt[f.team_h] = (cnt[f.team_h] || 0) + 1;
    sum[f.team_a] = (sum[f.team_a] || 0) + f.team_h_difficulty; cnt[f.team_a] = (cnt[f.team_a] || 0) + 1;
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
function pickSquad(scoreFn, counts, budget) {
  // Greedy by score with max 3 per team and budget; then fill any gaps with cheapest reliable players.
  const sorted = [...B.elements].filter(e => e.status !== 'u' && e.status !== 'i' || e.chance_of_playing_next_round > 25).sort((a, b) => scoreFn(b) - scoreFn(a));
  const squad = [], perTeam = {}; let cost = 0;
  const need = { ...counts };
  for (const p of sorted) {
    if (!need[p.element_type]) continue;
    if ((perTeam[p.team] || 0) >= 3) continue;
    if (cost + p.now_cost > budget) continue;
    squad.push(p); perTeam[p.team] = (perTeam[p.team] || 0) + 1; cost += p.now_cost; need[p.element_type]--;
  }
  for (const p of [...B.elements].sort((a, b) => a.now_cost - b.now_cost)) {
    if (!need[p.element_type]) continue;
    if ((perTeam[p.team] || 0) >= 3 || squad.includes(p)) continue;
    if (cost + p.now_cost > budget + 30) continue;
    squad.push(p); perTeam[p.team] = (perTeam[p.team] || 0) + 1; cost += p.now_cost; need[p.element_type]--;
  }
  // Last resort: never return a short squad — fill leftover slots with the cheapest players left.
  for (const p of [...B.elements].sort((a, b) => a.now_cost - b.now_cost)) {
    if (!need[p.element_type]) continue;
    if ((perTeam[p.team] || 0) >= 3 || squad.includes(p)) continue;
    squad.push(p); perTeam[p.team] = (perTeam[p.team] || 0) + 1; cost += p.now_cost; need[p.element_type]--;
  }
  return { squad, cost };
}
function squadHtml(title, squad, cost, scoreFn, fxFn, bench) {
  const rows = { 1: [], 2: [], 3: [], 4: [] };
  for (const p of squad) rows[p.element_type].push(p);
  const posName = { 1: 'Goalkeepers', 2: 'Defenders', 3: 'Midfielders', 4: 'Forwards' };
  const cell = p => `<div class="player"><img src="${shirtOf(p)}" alt=""><div class="nm">${p.web_name}</div>${fxFn ? `<span class="fx">${fxFn(p)}</span>` : ''}<div class="min">${money(p.now_cost)} · Form ${p.form}</div></div>`;
  const pitch = [1, 2, 3, 4].map(k => rows[k].length ? `<div class="prow">${rows[k].map(cell).join('')}</div>` : '').join('');
  const benchHtml = bench && bench.length ? `<div class="benchstrip"><h3>🪑 Substitutes</h3><div class="prow">${bench.map(cell).join('')}</div></div>` : '';
  let h = `<div class="pitch" style="margin-bottom:12px">${pitch}</div>${benchHtml}<div class="side"><h3>${title} — total ${money(cost)}</h3>`;
  const listRows = { 1: [], 2: [], 3: [], 4: [] };
  for (const p of squad.concat(bench || [])) listRows[p.element_type].push(p);
  for (const k of [1, 2, 3, 4]) if (listRows[k].length) h += `<h3>${posName[k]}</h3><ul>${listRows[k].map(p => `<li>${shirtImg(p)}${p.web_name} (${teams[p.team].short_name}) — ${money(p.now_cost)} · Form ${p.form}${bench && bench.includes(p) ? ' · 🪑 sub' : ''}</li>`).join('')}</ul>`;
  return h + '</div>';
}
async function renderPicks() {
  const all = await api('/api/fixtures-all');
  // Expert consensus collected weekly from Google/web, YouTube, TikTok, X, Facebook & Instagram.
  let picks = null;
  try { picks = await (await fetch('/picks.json')).json(); } catch (e) { /* stats-only fallback */ }
  const gw = (picks && picks.gameweek) || currentGW;
  const gwEv = B.events.find(e => e.id === gw);
  $('#picksGw').textContent = 'Gameweek ' + gw + (gwEv ? ' — deadline ' + new Date(gwEv.deadline_time).toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + new Date(gwEv.deadline_time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) : ' (next deadline)');
  const diff1 = fixtureDifficulty(all, gw, gw);            // this week only
  const diff5 = fixtureDifficulty(all, gw, gw + 4);        // next 5 weeks
  const played = Math.max(1, currentGW - 1);
  const reliability = p => Math.min(1, (p.minutes || 0) / (played * 90));
  const boost = (list, p) => { if (!list) return 0; const i = list.indexOf(p.web_name); return i < 0 ? 0 : (list.length - i) * 1.1; };
  // The expert captain ranking steers the model too: the site's #1 captain must never end up benched.
  const capBoost = p => { if (!picks || !picks.captains) return 0; const i = picks.captains.indexOf(p.web_name); return i < 0 ? 0 : (picks.captains.length - i) * 2; };
  const score1 = p => (parseFloat(p.ep_next) || 0) * 2 + parseFloat(p.form) + (6 - (diff1[p.team] || 3)) * 1.2 + reliability(p) * 2 + boost(picks && picks.freeHitCore, p) + capBoost(p);
  const score5 = p => parseFloat(p.form) * 1.5 + parseFloat(p.points_per_game) + (6 - (diff5[p.team] || 3)) * 1.5 + reliability(p) * 2 + (parseFloat(p.ep_next) || 0) + boost(picks && picks.wildcardCore, p) + capBoost(p);
  // Captains: expert consensus order first (from picks.json), with the stats model as backup.
  let caps = [];
  if (picks && picks.captains) caps = picks.captains.map(n => B.elements.find(p => p.web_name === n)).filter(Boolean);
  if (caps.length < 5) {
    const extra = [...B.elements].filter(p => p.element_type >= 3 && !caps.includes(p)).sort((a, b) => score1(b) - score1(a));
    caps = caps.concat(extra).slice(0, 5);
  } else caps = caps.slice(0, 5);
  const srcHtml = picks ? `<div class="side" style="margin-top:16px"><h3>Sources checked this week</h3><ul>${picks.sources.map(s => `<li>${s}</li>`).join('')}</ul><p class="note" style="text-align:left">${picks.note} Last collected: ${picks.updated}.</p></div>` : '';
  $('#captains').innerHTML = `<h2>👑 Best Captain Options — GW${gw}</h2><div class="side"><ul>${caps.map((p, i) => `<li>${shirtImg(p)}<b>${i + 1}. ${p.web_name}</b> (${teams[p.team].short_name}) vs ${nextFixtureText(all, gw, p.team)} — Form ${p.form}, expected pts ${p.ep_next}, ${money(p.now_cost)}${picks && picks.captains && picks.captains.includes(p.web_name) ? ' · ⭐ Expert consensus' : ''}</li>`).join('')}</ul></div>`;
  $('#consensusBox').innerHTML = srcHtml;
  const topCap = picks && picks.captains && picks.captains.length ? B.elements.find(p => p.web_name === picks.captains[0]) : null;
  const fh = pickSquad(score1, { 1: 1, 2: 4, 3: 4, 4: 2 }, 1000);
  // Guarantee: the #1 captain is always in the Free Hit XI (swap out the weakest player in his position).
  if (topCap && !fh.squad.includes(topCap)) {
    const samePos = fh.squad.filter(p => p.element_type === topCap.element_type).sort((a, b) => score1(a) - score1(b));
    if (samePos.length) { const outP = samePos[0]; fh.squad[fh.squad.indexOf(outP)] = topCap; fh.cost += topCap.now_cost - outP.now_cost; }
  }
  // Best valid formation may vary; the XI above uses 4-4-2 as a balanced default.
  $('#freehit').innerHTML = squadHtml('Best XI (4-4-2) for GW' + gw, fh.squad, fh.cost, score1, p => nextFixtureText(all, gw, p.team));
  const wc = pickSquad(score5, { 1: 2, 2: 5, 3: 5, 4: 3 }, 1000);
  // Show the Wildcard like a real FPL team: best starting XI on the pitch, the other 4 as substitutes below.
  const byScore5 = (a, b) => score5(b) - score5(a);
  const pool = t => wc.squad.filter(p => p.element_type === t).sort(byScore5);
  const [gkP, defP, midP, fwdP] = [pool(1), pool(2), pool(3), pool(4)];
  let bestXI = null;
  for (const [d, m, f] of [[3, 4, 3], [3, 5, 2], [4, 4, 2], [4, 3, 3], [5, 3, 2], [5, 4, 1], [4, 5, 1]]) {
    const xi = [gkP[0], ...defP.slice(0, d), ...midP.slice(0, m), ...fwdP.slice(0, f)];
    const tot = xi.reduce((s, p) => s + score5(p), 0);
    if (!bestXI || tot > bestXI.tot) bestXI = { xi, tot };
  }
  // Guarantee: if the #1 captain is in the 15 he starts — swap out the weakest XI player in his position.
  if (topCap && wc.squad.includes(topCap) && !bestXI.xi.includes(topCap)) {
    const samePos = bestXI.xi.filter(p => p.element_type === topCap.element_type).sort((a, b) => score5(a) - score5(b));
    if (samePos.length) { const outP = samePos[0]; bestXI.xi[bestXI.xi.indexOf(outP)] = topCap; }
  }
  const wcBench = wc.squad.filter(p => !bestXI.xi.includes(p)).sort((a, b) => (a.element_type - b.element_type) || byScore5(a, b));
  $('#wildcard').innerHTML = squadHtml('Best 15 for GW' + gw + '–' + (gw + 4), bestXI.xi, wc.cost, score5, p => nextFixtureText(all, gw, p.team), wcBench);
}

// ---------- Injuries & News ----------
let injPrev = {}, injTimer = null, injLastCheck = 0;
async function renderInjuries() {
  const out = $('#injuriesOut'); if (!injPrev.loaded) out.innerHTML = 'Loading…';
  try {
    const fresh = await api('/api/bootstrap'); // fresh copy so flags are as new as FPL's feed
    const tmap = {}; for (const t of fresh.teams) tmap[t.id] = t;
    const label = { i: '🤕 Injured', d: '❓ Doubtful', s: '⛔ Suspended', n: 'Unavailable' };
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
      <td><img class="pimg" src="${shirtOf(e)}" alt=""><b>${e.web_name}</b>${isNew ? ' <span class="flag f-i">NEW</span>' : ''}<br><small style="color:var(--muted)">${tmap[e.team].name} · owned by ${e.selected_by_percent}%</small></td>
      <td><span class="flag f-${e.status}">${label[e.status]}</span></td>
      <td>${chance(e)}</td>
      <td>${e.news || '—'}</td></tr>`;
    }).join('');
    injPrev.loaded = true; injLastCheck = Date.now();
    // Checked injury & suspension stories from news.json (status "out") — published here, with real photos.
    let checkedCards = '';
    try {
      const nj = await (await fetch('/news.json')).json();
      // Injured only on this page — suspended players are published on Team News instead.
      const outs = (nj.items || []).filter(it => it.status === 'out' && !/suspend/i.test(it.headline + ' ' + it.source));
      if (outs.length) {
        checkedCards = `<h3 style="margin:14px 0 8px">🚨 Checked injury news — GW${nj.gameweek}</h3>` + outs.map(it => {
          const p = fresh.elements.find(x => x.web_name === it.player);
          const img = p ? `<img class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt="">` : '';
          const shirtLine = p ? `${shirtImg(p)}<b>${it.player}</b> (${tmap[p.team].short_name})` : `<b>${it.player}</b>`;
          return `<div class="newscard">${img}<div><div>${shirtLine} <span class="flag f-i">🚨 OUT — INJURED</span> <span class="flag" style="background:#37003c;color:#fff">GW${nj.gameweek}</span></div><div class="hd">${it.headline}</div><div class="src">Source: ${it.source} · ${it.time}</div></div></div>`;
        }).join('') + `<p class="note" style="text-align:left">Checked by our team from press conferences and the platforms. The automatic official list is below.</p>`;
      }
    } catch (e) { /* news file unavailable — the automatic table still shows */ }
    out.innerHTML = `<p class="note" style="text-align:left"><span style="color:var(--green)">● LIVE</span> — this page re-checks FPL automatically every 30 seconds while you keep it open. Last checked <b id="injWhen">${new Date(injLastCheck).toLocaleTimeString()}</b>. Any row that <b>flashes</b> just changed — a status, a chance % or the news was updated by FPL.</p>${checkedCards}<div class="statgrid">
      <div class="stat"><b>${counts.i}</b><span>🤕 Injured (popular)</span></div>
      <div class="stat"><b>${counts.d}</b><span>❓ Doubtful</span></div>
      <div class="stat"><b>${counts.s}</b><span>⛔ Suspended (popular)</span></div>
    </div>
    <table><tr><th>Player</th><th>Status</th><th>Chance</th><th>Latest news</th></tr>${rows}</table>
    <p class="note" style="text-align:left">Source: official Fantasy Premier League feed, refreshed from FPL every time you open this tab. Players owned by very few managers (under 0.5%) are hidden to keep the list useful — doubtful players are always shown.</p>`;
  } catch (e) { out.innerHTML = '<div class="err">Injury news could not load right now — try again in a moment.</div>'; }
}

// ---------- Fixture Difficulty (all remaining weeks) ----------
async function renderFixtures() {
  const out = $('#fixturesOut'); out.innerHTML = 'Loading…';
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
    const head = `<tr><th style="text-align:left">Team</th>${gws.map(g => `<th>GW${g}</th>`).join('')}</tr>`;
    const rows = Object.values(teams).sort((a, b) => a.name.localeCompare(b.name)).map(t => {
      // Double gameweeks merge into one cell showing both opponents.
      const merged = gws.map(g => {
        const fx = (byTeam[t.id] || {})[g];
        if (!fx) return '<td class="dnone">—</td>';
        if (fx.length === 1) return `<td class="d${fx[0].diff}">${fx[0].txt}</td>`;
        return `<td class="d${Math.max(...fx.map(x => x.diff))}">${fx.map(x => x.txt).join('<br>')}</td>`;
      });
      return `<tr><td class="teamcell"><img src="${badge(t)}" alt="">${t.name}</td>${merged.join('')}</tr>`;
    }).join('');
    out.innerHTML = `<div class="fdrwrap"><table class="fdr">${head}${rows}</table></div>`;
  } catch (e) { out.innerHTML = '<div class="err">Fixtures could not load right now — try again in a moment.</div>'; }
}

// ---------- Team News (checked news + live confirmed benches) ----------
let newsTimer = null, benchPrev = {}, benchLoaded = false;
async function renderNewsFeed() {
  const out = $('#newsFeed');
  let news = null;
  try { news = await (await fetch('/news.json')).json(); } catch (e) { /* no news file yet */ }
  if (!news) { out.innerHTML = '<p class="note" style="text-align:left">No news file yet.</p>'; return; }
  // Injured players (status "out", not suspended) live on the Injuries page.
  // Suspended players appear here, in their own group at the bottom (under Back).
  const isSusp = it => it.status === 'suspended' || (it.status === 'out' && /suspend/i.test(it.headline + ' ' + it.source));
  let items = (news.items || []).filter(it => it.status !== 'out' || isSusp(it));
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
  // Big banner: when the NEXT gameweek's bench news will be published (main check is
  // 2.5 hours before the deadline, then live updates until the deadline itself).
  let banner = '';
  const dlEv = B.events.find(e => e.id === currentGW);
  if (dlEv) {
    const dl = new Date(dlEv.deadline_time);
    const pub = new Date(dl.getTime() - 2.5 * 3600 * 1000);
    const fmt = d => d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' }) + ' · ' + d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const liveNow = new Date() >= pub && new Date() <= dl;
    banner = `<div class="side" style="text-align:center;padding:16px;margin-bottom:14px"><div style="font-size:19px;font-weight:800">📰 GW${currentGW} bench news ${liveNow ? 'is LIVE — updating now' : 'is published on deadline day'}</div><div style="margin-top:6px">Main update: <b>${fmt(pub)}</b> — then live updates until the GW${currentGW} deadline at <b>${fmt(dl)}</b> (your time).</div></div>`;
  }
  if (!items.length) {
    out.innerHTML = banner + `<div class="side"><p style="margin:0">No confirmed bench news for GW${news.gameweek} yet.</p><p class="note" style="text-align:left;margin:8px 0 0">${news.note} Last checked: ${news.updated}.</p></div>`;
    return;
  }
  const badgeFor = s => ({ bench: '<span class="flag f-i">🚨 ON THE BENCH</span>', start: '<span class="flag f-d" style="background:#0a7d3b;color:#fff">✅ STARTS</span>', back: '<span class="flag" style="background:#0a7d3b;color:#fff">✅ BACK</span>', doubt: '<span class="flag f-d">❓ DOUBT</span>', suspended: '<span class="flag f-s">⛔ SUSPENDED</span>' }[s] || '');
  const groupOf = it => isSusp(it) ? 'suspended' : it.status;
  const cardFor = it => {
    const p = B.elements.find(x => x.web_name === it.player);
    const img = p ? `<img class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt="">` : '';
    const shirtLine = p ? `${shirtImg(p)}<b>${it.player}</b> (${teams[p.team].short_name})` : `<b>${it.player}</b>`;
    return `<div class="newscard">${img}<div><div>${shirtLine} ${badgeFor(groupOf(it))} <span class="flag" style="background:#37003c;color:#fff">GW${news.gameweek}</span></div><div class="hd">${it.headline}</div><div class="src">Source: ${it.source} · ${it.time}</div></div></div>`;
  };
  // Grouped like a table: one headed section per status — bench, starts, doubts, back.
  const groups = [
    ['bench', '🚨 On the bench'],
    ['start', '✅ Starts'],
    ['doubt', '❓ Doubts — may not start'],
    ['back', '✅ Back — available again'],
    ['suspended', '⛔ Suspended'],
  ];
  out.innerHTML = banner + `<p class="note" style="text-align:left;margin-top:0">📰 All the news below is for <b>Gameweek ${news.gameweek}</b> — every card is tagged GW${news.gameweek}.</p>` + groups.map(([st, title]) => {
    const g = items.filter(it => groupOf(it) === st);
    if (!g.length) return '';
    return `<h3 style="margin:16px 0 8px">${title} <span style="color:var(--muted);font-size:13px">(${g.length})</span></h3>` + g.map(cardFor).join('');
  }).join('') + `<p class="note" style="text-align:left">${news.note} Last checked: ${news.updated}.</p>`;
}
async function renderBench() {
  const out = $('#benchOut');
  try {
    const [fixtures, live] = await Promise.all([api('/api/fixtures/' + currentGW), api('/api/live/' + currentGW)]);
    const startedTeams = new Set();
    for (const f of fixtures) if (f.started) { startedTeams.add(f.team_h); startedTeams.add(f.team_a); }
    if (!startedTeams.size) {
      out.innerHTML = `<div class="side"><p style="margin:0">No matches have kicked off yet in GW${currentGW}. The confirmed benches appear here automatically as soon as the first match starts — keep this page open, it re-checks every 30 seconds.</p></div>`;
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
      return `<div class="newscard${isNew ? ' flash' : ''}"><img class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt=""><div><div>${shirtImg(p)}<b>${p.web_name}</b> (${teams[p.team].short_name}) ${tag === 'bench' ? '<span class="flag f-i">🚨 DID NOT START</span>' : '<span class="flag f-d">↪️ CAME ON AS SUB</span>'}</div><div class="src">Owned by ${p.selected_by_percent}% of managers</div></div></div>`;
    };
    benchLoaded = true;
    out.innerHTML = `<p class="note" style="text-align:left"><span style="color:var(--green)">● LIVE</span> — GW${currentGW} official lineups, re-checked every 30 seconds. Last checked <b>${new Date().toLocaleTimeString()}</b>.</p>`
      + (benched.length ? benched.map(p => card(p, 'bench')).join('') : '<div class="side"><p style="margin:0">No popular player has been benched so far in the matches that started. 🎉</p></div>')
      + (cameOn.length ? `<h3 style="margin:16px 0 8px">Came on as substitutes</h3>` + cameOn.map(p => card(p, 'sub')).join('') : '');
  } catch (e) { out.innerHTML = '<div class="err">Confirmed benches could not load right now — retrying…</div>'; }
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
    out.innerHTML = `<p class="note" style="text-align:left"><span style="color:var(--green)">● LIVE</span> — re-checked every 10 seconds. ${anyLive ? '<b>Matches are being played right now — this table uses the live scores.</b>' : 'No matches live right now — the table shows the latest results.'} Last checked <b>${new Date().toLocaleTimeString()}</b>.</p>`
      + `<div class="plwrap"><table class="pltable"><tr><th>#</th><th>Team</th><th>P</th><th>W</th><th>D</th><th>L</th><th>GF</th><th>GA</th><th>GD</th><th>Pts</th><th>Form</th></tr>`
      + rows.map((s, i) => {
          const t = teams[s.id], pos = i + 1;
          const cls = pos <= 4 ? 'ucl' : pos === 5 ? 'uel' : pos >= 18 ? 'rel' : '';
          const gd = s.gf - s.ga;
          return `<tr class="${cls}"><td><b>${pos}</b></td><td class="teamcell"><img src="https://resources.premierleague.com/premierleague/badges/50/t${t.code}.png" onerror="this.style.display='none'" alt="">${t.name}</td><td>${s.p}</td><td>${s.w}</td><td>${s.d}</td><td>${s.l}</td><td>${s.gf}</td><td>${s.ga}</td><td>${gd > 0 ? '+' + gd : gd}</td><td><b>${s.pts}</b></td><td style="white-space:nowrap">${dots(s)}</td></tr>`;
        }).join('')
      + `</table></div>`
      + `<p class="note" style="text-align:left"><span style="color:#2f7bff">▌</span> Champions League (1–4) &nbsp; <span style="color:#ff8a00">▌</span> Europa League (5) &nbsp; <span style="color:#e33">▌</span> Relegation (18–20). Form = last five finished matches, oldest first. Built from the official FPL results feed.</p>`;
  } catch (e) { out.innerHTML = '<div class="err">The league table could not load right now — retrying…</div>'; }
}

// ---------- Player Stats (season leaders) ----------
let statsTimer = null;
async function renderStats() {
  const out = $('#leadersOut');
  try {
    const fresh = await api('/api/bootstrap');
    const els = fresh.elements;
    const cats = [
      ['<img class="trophyicon" src="/trophy.png" alt=""> Top Scorers', 'goals_scored'],
      ['🅰️ Top Assists', 'assists'],
      ['🧱 Clean Sheets', 'clean_sheets'],
      ['🧤 Most Saves', 'saves'],
      ['⭐ Bonus Points', 'bonus'],
      ['👑 Most FPL Points', 'total_points'],
    ];
    const board = ([title, key]) => {
      const top = els.filter(p => (p[key] || 0) > 0).sort((a, b) => (b[key] - a[key]) || (b.total_points - a.total_points)).slice(0, 10);
      return `<div class="side"><h3 style="margin-top:0">${title}</h3>` + top.map((p, i) => `<div class="srow"><span class="rk">${i + 1}</span><img class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt=""><div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost)}</span></div><span class="val">${p[key]}</span></div>`).join('') + `</div>`;
    };
    out.innerHTML = `<p class="note" style="text-align:left"><span style="color:var(--green)">● LIVE</span> — re-checked every 10 seconds. Last checked <b>${new Date().toLocaleTimeString()}</b>.</p><div class="statsgrid">${cats.map(board).join('')}</div><p class="note" style="text-align:left">Source: official Fantasy Premier League feed — the same season totals behind every player's points.</p>`;
  } catch (e) { out.innerHTML = '<div class="err">The player stats could not load right now — retrying…</div>'; }
}

// ---------- Price Changes & Transfers ----------
let pricesTimer = null;
async function renderPrices() {
  const out = $('#pricesOut');
  try {
    const fresh = await api('/api/bootstrap');
    const els = fresh.elements;
    const compact = n => n >= 1000 ? (n / 1000).toFixed(1).replace(/\.0$/, '') + 'k' : '' + n;
    const face = p => `<img class="face" src="${photoOf(p)}" onerror="this.onerror=null;this.src='${shirtOf(p)}'" alt="">`;
    const board = (title, list, rowFn, emptyMsg) => `<div class="side"><h3 style="margin-top:0">${title}</h3>` + (list.length ? list.map(rowFn).join('') : `<p style="margin:0">${emptyMsg}</p>`) + `</div>`;
    const rises = els.filter(p => p.cost_change_event > 0).sort((a, b) => b.cost_change_event - a.cost_change_event || b.transfers_in_event - a.transfers_in_event).slice(0, 15);
    const falls = els.filter(p => p.cost_change_event_fall > 0).sort((a, b) => b.cost_change_event_fall - a.cost_change_event_fall || b.transfers_out_event - a.transfers_out_event).slice(0, 15);
    const topIn = els.filter(p => p.transfers_in_event > 0).sort((a, b) => b.transfers_in_event - a.transfers_in_event).slice(0, 10);
    const topOut = els.filter(p => p.transfers_out_event > 0).sort((a, b) => b.transfers_out_event - a.transfers_out_event).slice(0, 10);
    const riseRow = p => `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost - p.cost_change_event)} → ${money(p.now_cost)} · 🌙 overnight</span></div><span class="val">+${(p.cost_change_event / 10).toFixed(1)}</span></div>`;
    const fallRow = p => `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost + p.cost_change_event_fall)} → ${money(p.now_cost)} · 🌙 overnight</span></div><span class="val down">−${(p.cost_change_event_fall / 10).toFixed(1)}</span></div>`;
    const watchRise = els.filter(p => !p.cost_change_event && !p.cost_change_event_fall && (p.transfers_in_event - p.transfers_out_event) > 20000).sort((a, b) => (b.transfers_in_event - b.transfers_out_event) - (a.transfers_in_event - a.transfers_out_event)).slice(0, 8);
    const watchFall = els.filter(p => !p.cost_change_event && !p.cost_change_event_fall && (p.transfers_out_event - p.transfers_in_event) > 20000).sort((a, b) => (b.transfers_out_event - b.transfers_in_event) - (a.transfers_out_event - a.transfers_in_event)).slice(0, 8);
    const watchRow = p => { const net = p.transfers_in_event - p.transfers_out_event; return `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost)} · in ${compact(p.transfers_in_event)} / out ${compact(p.transfers_out_event)}</span></div><span class="val${net < 0 ? ' down' : ''}">${net >= 0 ? '+' : '−'}${compact(Math.abs(net))}</span></div>`; };
    const inRow = p => `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost)} · net ${p.transfers_in_event - p.transfers_out_event >= 0 ? '+' : ''}${(p.transfers_in_event - p.transfers_out_event).toLocaleString()}</span></div><span class="val">${compact(p.transfers_in_event)}</span></div>`;
    const outRow = p => `<div class="srow">${face(p)}<div class="who"><b>${p.web_name}</b><span>${teams[p.team].name} · ${money(p.now_cost)} · net ${(p.transfers_in_event - p.transfers_out_event).toLocaleString()}</span></div><span class="val down">${compact(p.transfers_out_event)}</span></div>`;
    out.innerHTML = `<p class="note" style="text-align:left"><span style="color:var(--green)">● LIVE</span> — Gameweek ${currentGW} price changes and transfers, re-checked every 10 seconds. Last checked <b>${new Date().toLocaleTimeString()}</b>.</p><p class="note" style="text-align:left">🌙 <b>When do prices change?</b> FPL moves every price once a day in a single overnight batch — about <b>${new Date(Date.UTC(2026, 0, 1, 1, 30)).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' })} your time</b>. Every rise and fall below happened in one of this gameweek's overnight batches (the official feed doesn't publish an exact minute for each player).</p>`
      + `<div class="statsgrid">`
      + board(`📈 Price Rises — GW${currentGW} (${els.filter(p => p.cost_change_event > 0).length})`, rises, riseRow, 'No price rises yet this gameweek — changes usually land overnight.')
      + board(`📉 Price Falls — GW${currentGW} (${els.filter(p => p.cost_change_event_fall > 0).length})`, falls, fallRow, 'No price falls yet this gameweek — changes usually land overnight.')
      + board('🔮 Watchlist — likely to rise tonight', watchRise, watchRow, 'Nobody is close to a rise right now.')
      + board('🔮 Watchlist — likely to fall tonight', watchFall, watchRow, 'Nobody is close to a fall right now.')
      + board('🔥 Most Transferred In — this week', topIn, inRow, 'No transfers recorded yet this week.')
      + board('🚪 Most Transferred Out — this week', topOut, outRow, 'No transfers recorded yet this week.')
      + `</div><p class="note" style="text-align:left">Source: official Fantasy Premier League feed. A player's price can move more than once in a week — check again before the deadline. FPL's exact price formula is secret: the <b>Watchlist</b> ranks players whose price has not moved yet this gameweek by their net transfers — the bigger the number, the likelier they move tonight.</p>`;
  } catch (e) { out.innerHTML = '<div class="err">Price changes could not load right now — retrying…</div>'; }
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
    if (!gw) { out.innerHTML = '<div class="side"><p style="margin:0">No gameweek has finished yet — the first Team of the Week appears after Gameweek 1.</p></div>'; return; }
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
    if (!best) { out.innerHTML = '<div class="side"><p style="margin:0">Team of the Week could not be built right now.</p></div>'; return; }
    const star = [...best.xi].sort((a, b) => (pts[b.id] || 0) - (pts[a.id] || 0))[0];
    const line = p => { const s = det[p.id] || {}; const bits = []; if (s.goals_scored) bits.push(s.goals_scored + ' goal' + (s.goals_scored > 1 ? 's' : '')); if (s.assists) bits.push(s.assists + ' assist' + (s.assists > 1 ? 's' : '')); if (s.clean_sheets) bits.push('clean sheet'); if (s.bonus) bits.push('bonus ' + s.bonus); return bits.join(' · ') || teams[p.team].name; };
    const cell = p => `<div class="player"><img src="${shirtOf(p)}" alt=""><div class="nm">${p.web_name}</div><span class="fx">${pts[p.id] || 0} pts</span><div class="min">${line(p)}</div></div>`;
    const rows = { 1: [], 2: [], 3: [], 4: [] };
    for (const p of best.xi) rows[p.element_type].push(p);
    const pitch = [1, 2, 3, 4].map(k => rows[k].length ? `<div class="prow">${rows[k].map(cell).join('')}</div>` : '').join('');
    out.innerHTML = `<div class="side" style="text-align:center;margin-bottom:14px"><div style="font-size:19px;font-weight:800">🌟 Gameweek ${gw} — Team of the Week</div><div style="margin-top:6px">Formation <b>${best.d}-${best.m}-${best.f}</b> · Total <b>${best.tot} points</b> · Player of the Week: <b>${star.web_name}</b> (${pts[star.id]} pts)</div></div>`
      + `<div class="pitch" style="margin-bottom:12px">${pitch}</div>`
      + `<div class="side"><h3 style="margin-top:0">The XI in full</h3><ul>${[1, 2, 3, 4].flatMap(k => rows[k]).map(p => `<li>${shirtImg(p)}<b>${p.web_name}</b> (${teams[p.team].short_name}) — <b>${pts[p.id] || 0} pts</b> · ${line(p)}</li>`).join('')}</ul><p class="note" style="text-align:left">Source: official Fantasy Premier League feed. The new Team of the Week appears automatically when the next gameweek finishes.</p></div>`;
  } catch (e) { out.innerHTML = '<div class="err">Team of the Week could not load right now.</div>'; }
}

// ---------- Statistico & Leagues ----------
$('#goStats').onclick = async () => {
  const id = $('#teamId').value.trim(); if (!id) return;
  const out = $('#statsOut'); out.innerHTML = 'Loading…';
  try {
    const s = await api('/api/statistico/' + id);
    const rows = s.current.map(w => `<tr><td>GW ${w.event}</td><td>${w.points}</td><td>${w.total_points}</td><td>${w.overall_rank ? w.overall_rank.toLocaleString() : '—'}</td><td>${w.points_on_bench}</td></tr>`).join('');
    out.innerHTML = `<h2>${s.entry.name} — ${s.entry.player}</h2>
    <div class="statgrid">
      <div class="stat"><b>${s.entry.summary_overall_points}</b><span>Total points</span></div>
      <div class="stat"><b>${s.entry.summary_overall_rank ? s.entry.summary_overall_rank.toLocaleString() : '—'}</b><span>Overall rank</span></div>
      <div class="stat"><b>${s.captain_points}</b><span>Captain points</span></div>
      <div class="stat"><b>${s.vice_points}</b><span>Vice-captain points (raw)</span></div>
      <div class="stat"><b>${s.bench_points}</b><span>Bench points</span></div>
      <div class="stat"><b>${s.best ? s.best.points + ' (GW' + s.best.event + ')' : '—'}</b><span>Best week</span></div>
      <div class="stat"><b>${s.worst ? s.worst.points + ' (GW' + s.worst.event + ')' : '—'}</b><span>Worst week</span></div>
    </div>
    <table><tr><th>Week</th><th>Points</th><th>Total</th><th>Rank</th><th>Bench</th></tr>${rows}</table>`;
  } catch (e) { out.innerHTML = `<div class="err">Could not find that Team ID. Check the number and try again.</div>`; }
};
$('#goLeague').onclick = async () => {
  const id = $('#leagueId').value.trim(); if (!id) return;
  const out = $('#leagueOut'); out.innerHTML = 'Loading…';
  try {
    const s = await api('/api/league/' + id);
    const rows = (s.standings.results || []).slice(0, 50).map(r => `<tr><td>${r.rank}</td><td>${r.entry_name}</td><td>${r.player_name}</td><td>${r.event_total}</td><td>${r.total}</td></tr>`).join('');
    out.innerHTML = `<h2>${s.league.name}</h2><table><tr><th>#</th><th>Team</th><th>Manager</th><th>This week</th><th>Total</th></tr>${rows}</table>`;
  } catch (e) { out.innerHTML = `<div class="err">Could not load that league. Check the ID — it must be a public classic league.</div>`; }
};

// Tabs — the open tab is remembered (URL hash + localStorage), so refreshing the
// browser keeps you on the same page instead of bouncing back to Live Points.
const TABNAMES = ['live', 'games', 'picks', 'injuries', 'teamnews', 'fixtures', 'table', 'stats', 'prices', 'totw', 'statistico', 'leagues'];
async function openTab(name) {
  const b = document.querySelector(`nav button[data-tab="${name}"]`);
  if (!b) return;
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x === b));
  try { localStorage.setItem('klfp-tab', name); } catch (e) { /* private mode */ }
  try { history.replaceState(null, '', '#' + name); } catch (e) { /* ignore */ }
  for (const t of TABNAMES) $('#tab-' + t).hidden = t !== b.dataset.tab;
  if (b.dataset.tab === 'picks' && !renderPicks.done) { renderPicks.done = true; try { await renderPicks(); } catch (e) { $('#captains').innerHTML = '<div class="err">Picks could not load right now.</div>'; } }
  if (injTimer) { clearInterval(injTimer); injTimer = null; }
  if (newsTimer) { clearInterval(newsTimer); newsTimer = null; }
  if (gamesTimer) { clearInterval(gamesTimer); gamesTimer = null; }
  if (tableTimer) { clearInterval(tableTimer); tableTimer = null; }
  if (statsTimer) { clearInterval(statsTimer); statsTimer = null; }
  if (pricesTimer) { clearInterval(pricesTimer); pricesTimer = null; }
  if (b.dataset.tab === 'games') { try { await renderGames(); } catch (e) { /* handled inside */ } gamesTimer = setInterval(renderGames, 30000); }
  if (b.dataset.tab === 'injuries') { try { await renderInjuries(); } catch (e) { /* handled inside */ } injTimer = setInterval(renderInjuries, 30000); }
  if (b.dataset.tab === 'fixtures') { try { await renderFixtures(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'table') { try { await renderTable(); } catch (e) { /* handled inside */ } tableTimer = setInterval(renderTable, LIVE_REFRESH_MS); }
  if (b.dataset.tab === 'stats') { try { await renderStats(); } catch (e) { /* handled inside */ } statsTimer = setInterval(renderStats, LIVE_REFRESH_MS); }
  if (b.dataset.tab === 'prices') { try { await renderPrices(); } catch (e) { /* handled inside */ } pricesTimer = setInterval(renderPrices, LIVE_REFRESH_MS); }
  if (b.dataset.tab === 'totw' && !totwDone) { totwDone = true; try { await renderTOTW(); } catch (e) { /* handled inside */ } }
  if (b.dataset.tab === 'teamnews') { try { await renderNewsFeed(); await renderBench(); } catch (e) { /* handled inside */ } newsTimer = setInterval(async () => { try { await renderNewsFeed(); } catch (e) { /* keep last render */ } try { await renderBench(); } catch (e) { /* handled inside */ } }, 30000); }
}
document.querySelectorAll('nav button').forEach(b => b.onclick = () => openTab(b.dataset.tab));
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
const KU = {
  "tagline": "خاڵ و بۆنوس و ئامارەکانی خولی نایابی فانتازیا ڕاستەوخۆ — بۆ هەمووان، بەخۆڕایی",
  "nav.live": "خاڵە ڕاستەوخۆکان",
  "nav.games": "یارییە ڕاستەوخۆکان",
  "nav.picks": "هەفتانە هەڵبژاردەکان",
  "nav.injuries": "برینداربوون و هەواڵ",
  "nav.teamnews": "بنچ نیوز",
  "nav.fixtures": "ئامێری جێگیر",
  "nav.table": "خشتەی",
  "nav.stats": "ئامارەکان",
  "nav.prices": "گۆڕانی نرخ",
  "nav.totw": "تیپی هەفتە",
  "nav.statistico": "ئاماری FPL",
  "nav.leagues": "خولەکان",
  "pill.fh": "🎯 لێدانی ئازاد",
  "pill.wc": "🃏 وایلدکارد",
  "pill.install": "📱 دامەزراندنی ئەپ",
  "pill.share": "<img src=\"/logo.png\" alt=\"\" style=\"width:24px;height:24px;border-radius:50%\"> بڵاوی بکەنەوە",
  "installNote": "📱 <b>زیادکردن بۆ شاشەی سەرەکیت:</b> لە ئایفۆندا لە وێبگەڕەکەدا دوگمەی <b>Share</b> بکە، پاشان <b>\"Add to Home Screen\"</b> بکە. لە ئەندرۆید یان کرۆمدا، پەنجە بنێ بە مینیوی وێبگەڕەکە، پاشان <b>\"Install app\"</b>. پاشان ماڵپەڕەکە وەک ئەپێکی ڕاستەقینە بە تەواوی شاشە دەکرێتەوە، لەگەڵ ئایکۆنی شێر لەسەر شاشەی سەرەکیت.",
  "h.games": "<img class=\"trophyicon\" src=\"/trophy.png\" alt=\"Premier League trophy\">یارییە ڕاستەوخۆکان — پریمەرلیگ",
  "h.fh": "🆓 باشترین تیمی لێدانی ئازاد — ئەم هەفتەیە",
  "h.wc": "🃏 باشترین تیپی وایلدکارد — 5 هەفتەی داهاتوو",
  "h.injuries": "🤕 پێکان و هەواڵی تیم",
  "h.teamnews": "📰 هەواڵی بنچ — کێ دەستپێدەکات، کێ لەسەر کورسی یەدەگ",
  "h.benchlatest": "🚨 نوێترین هەواڵی بنچ و دەستپێکردن",
  "h.benchlive": "✅ بنکە پشتڕاستکراوەکان — ڕاستەوخۆ",
  "h.fixtures": "📅 سەختی یارییەکان — هەموو تیپەکان، هەموو هەفتەکانی دیکە",
  "h.table": "🏆 خشتەی پریمەرلیگ",
  "h.stats": "📊 ئاماری یاریزانان — پێشەنگی وەرزەکان",
  "h.prices": "💸 گۆڕانکاری و گواستنەوەی نرخ",
  "h.totw": "🌟 تیپی هەفتە",
  "h.statistico": "وەرزی FPL ی تۆ، شیکاری کراوە",
  "h.leagues": "خولی کلاسیک — ڕاستەوخۆ 50 باشترین",
  "day.-1": "دوێنێ",
  "day.0": "ئەمڕۆ",
  "day.1": "سبەی",
  "day.next": "📅 هەفتەی یاری داهاتوو",
  "footer": "Kurdish Live FPL Point — بۆ هاندەرانی FPL دروستکراوە. پەیوەندی بە پریمەرلیگەوە نییە.<br><span style=\"font-size:11px\">Trophy icon via Wikimedia Commons, CC BY-SA 2.5.</span>"
};
let siteLang = 'en';
function applyLang(lang) {
  siteLang = lang;
  document.querySelectorAll('[data-i18n]').forEach(el => {
    if (el.dataset.en === undefined) el.dataset.en = el.innerHTML;
    el.innerHTML = lang === 'ku' && KU[el.dataset.i18n] ? KU[el.dataset.i18n] : el.dataset.en;
  });
  document.body.classList.toggle('ku', lang === 'ku');
  const b = $('#langBtn'); if (b) b.textContent = lang === 'ku' ? '🌐 English' : '🌐 کوردی';
  try { localStorage.setItem('klfp-lang', lang); } catch (e) { /* private mode */ }
}
const langBtn = $('#langBtn');
if (langBtn) langBtn.addEventListener('click', () => applyLang(siteLang === 'ku' ? 'en' : 'ku'));
try { if (localStorage.getItem('klfp-lang') === 'ku') applyLang('ku'); } catch (e) { /* private mode */ }
if ('serviceWorker' in navigator) window.addEventListener('load', () => navigator.serviceWorker.register('/sw.js').catch(() => {}));
let deferredInstall = null;
window.addEventListener('beforeinstallprompt', e => { e.preventDefault(); deferredInstall = e; const b = $('#installBtn'); if (b) b.hidden = false; });
window.addEventListener('appinstalled', () => { const b = $('#installBtn'); if (b) b.hidden = true; });
const installBtn = $('#installBtn');
if (installBtn) {
  if (/iphone|ipad|ipod/i.test(navigator.userAgent) && !window.navigator.standalone) installBtn.hidden = false;
  installBtn.addEventListener('click', async () => {
    if (deferredInstall) {
      deferredInstall.prompt();
      const choice = await deferredInstall.userChoice;
      if (choice.outcome === 'accepted') installBtn.hidden = true;
      deferredInstall = null;
    } else { const n = $('#installNote'); if (n) n.hidden = !n.hidden; }
  });
}
const shareBtn = $('#shareBtn');
if (shareBtn) shareBtn.addEventListener('click', async () => {
  const data = { title: 'Kurdish Live FPL Point', text: 'Live FPL points & bonus, weekly picks, team news and injuries — updated live ⚽', url: 'https://kurdish-live-fpl-point.pages.dev/' };
  const lion = '<img src="/logo.png" alt="" style="width:24px;height:24px;border-radius:50%">';
  if (navigator.share) { try { await navigator.share(data); } catch (e) { /* user closed the share sheet */ } }
  else {
    try { await navigator.clipboard.writeText(data.url); shareBtn.innerHTML = lion + ' Link copied!'; }
    catch (e) { shareBtn.innerHTML = lion + ' ' + data.url; }
    setTimeout(() => { shareBtn.innerHTML = lion + ' Share'; }, 2500);
  }
});

// Auto refresh
setInterval(() => { $('#updated').textContent = lastUpdate ? 'Updated ' + Math.max(0, Math.round((Date.now() - lastUpdate) / 1000)) + 's ago' : '—'; }, 1000);
// Live refresh: 10s while daily Cloudflare usage is comfortable. Daryan's rule (2026-12-06):
// when the day's Requests usage gets close to 60% (60,000 / 100,000), flip this to 30000.
const LIVE_REFRESH_MS = 10000;
async function buildTicker() {
  // Moving headlines strip under the header — our own headlines only: the deadline,
  // this week's captain pick, the biggest price movers, the top scorer, and the
  // latest checked bench/injury news. Rebuilt from the same live data as the pages.
  const track = $('#tickerTrack');
  if (!track || !B) return;
  const items = [];
  const withPhoto = (p, text) => p ? `<img src="${photoOf(p)}" onerror="this.style.display='none'" alt=""><span>${text}</span>` : `<span>${text}</span>`;
  const dlEv = B.events.find(e => e.id === currentGW);
  if (dlEv) { const d = new Date(dlEv.deadline_time); items.push(`<span>⏰ GW${currentGW} deadline: ${d.toLocaleDateString([], { weekday: 'short', day: 'numeric', month: 'short' })} · ${d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</span>`); }
  try {
    const picks = await (await fetch('/picks.json')).json();
    if (picks && picks.captains && picks.captains.length) {
      const cap = B.elements.find(p => p.web_name === picks.captains[0]);
      items.push(withPhoto(cap, `👑 GW${picks.gameweek} captain pick: <b>${picks.captains[0]}</b>`));
      items.push(`<span>⭐ GW${picks.gameweek} Free Hit &amp; Wildcard picks are live — see Weekly Picks</span>`);
    }
  } catch (e) { /* picks not available */ }
  const riser = [...B.elements].filter(p => p.cost_change_event > 0).sort((a, b) => b.transfers_in_event - a.transfers_in_event)[0];
  if (riser) items.push(withPhoto(riser, `📈 <b>${riser.web_name}</b> price up to ${money(riser.now_cost)}`));
  const faller = [...B.elements].filter(p => p.cost_change_event_fall > 0).sort((a, b) => b.transfers_out_event - a.transfers_out_event)[0];
  if (faller) items.push(withPhoto(faller, `📉 <b>${faller.web_name}</b> price down to ${money(faller.now_cost)}`));
  const scorer = [...B.elements].sort((a, b) => b.goals_scored - a.goals_scored)[0];
  if (scorer && scorer.goals_scored > 0) items.push(`<img class="ttrophy" src="/trophy.png" alt="Premier League trophy"><span>Top scorer this season: <b>${scorer.web_name}</b> (${scorer.goals_scored})</span>`);
  try {
    const news = await (await fetch('/news.json')).json();
    // Only the CURRENT gameweek's news goes in the ticker — a past week's news
    // (e.g. GW14 once GW15 is the open week) must never scroll here.
    for (const it of (news.gameweek === currentGW ? (news.items || []).slice(0, 8) : [])) {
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
(async () => { try { await loadBootstrap(); await alignCurrentGW(); buildTicker(); await refresh(); setInterval(refresh, LIVE_REFRESH_MS); const st = savedTab(); if (st !== 'live') openTab(st); } catch (e) { $('#status').textContent = 'Could not load — check connection'; } })();
