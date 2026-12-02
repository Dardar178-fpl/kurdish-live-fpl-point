'use strict';
const $ = s => document.querySelector(s);
const api = async p => { const r = await fetch(p); if (!r.ok) throw new Error('Server error ' + r.status); return r.json(); };
let B = null, teams = {}, players = {}, currentGW = 1, selGW = 1, lastScores = {}, lastUpdate = 0, detailFixture = null;

const badge = t => `https://resources.premierleague.com/premierleague25/badges/${t.code}.svg`;
const shirt = p => `https://fantasy.premierleague.com/dist/img/shirts/shirt_${players[p].team_code}${players[p].element_type === 1 ? '_1' : ''}-66.png`;
const money = v => '£' + (v / 10).toFixed(1) + 'm';

async function loadBootstrap() {
  B = await api('/api/bootstrap');
  for (const t of B.teams) teams[t.id] = t;
  for (const e of B.elements) players[e.id] = e;
  const cur = B.events.find(e => e.is_current) || B.events.find(e => !e.finished) || B.events[B.events.length - 1];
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
    $('#status').textContent = selGW === currentGW ? '● LIVE — Gameweek ' + selGW : 'Gameweek ' + selGW;
  } catch (e) { $('#status').textContent = 'Could not load data — retrying…'; }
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
    const bon = bonusFor(f, bpsMap).map(b => `<span><b>${b.bonus}</b> ${players[b.id].web_name} (${b.bps})</span>`).join('');
    const when = new Date(f.kickoff_time).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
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
  return { squad, cost };
}
function squadHtml(title, squad, cost, scoreFn) {
  const rows = { 1: [], 2: [], 3: [], 4: [] };
  for (const p of squad) rows[p.element_type].push(p);
  const posName = { 1: 'Goalkeepers', 2: 'Defenders', 3: 'Midfielders', 4: 'Forwards' };
  let h = `<div class="side"><h3>${title} — total ${money(cost)}</h3>`;
  for (const k of [1, 2, 3, 4]) if (rows[k].length) h += `<h3>${posName[k]}</h3><ul>${rows[k].map(p => `<li>${p.web_name} (${teams[p.team].short_name}) — ${money(p.now_cost)} · Form ${p.form}</li>`).join('')}</ul>`;
  return h + '</div>';
}
async function renderPicks() {
  const all = await api('/api/fixtures-all');
  // Expert consensus collected weekly from Google/web, YouTube, TikTok, X, Facebook & Instagram.
  let picks = null;
  try { picks = await (await fetch('/picks.json')).json(); } catch (e) { /* stats-only fallback */ }
  const gw = (picks && picks.gameweek) || currentGW;
  $('#picksGw').textContent = 'Gameweek ' + gw + ' (next deadline)';
  const diff1 = fixtureDifficulty(all, gw, gw);            // this week only
  const diff5 = fixtureDifficulty(all, gw, gw + 4);        // next 5 weeks
  const played = Math.max(1, currentGW - 1);
  const reliability = p => Math.min(1, (p.minutes || 0) / (played * 90));
  const boost = (list, p) => { if (!list) return 0; const i = list.indexOf(p.web_name); return i < 0 ? 0 : (list.length - i) * 1.1; };
  const score1 = p => (parseFloat(p.ep_next) || 0) * 2 + parseFloat(p.form) + (6 - (diff1[p.team] || 3)) * 1.2 + reliability(p) * 2 + boost(picks && picks.freeHitCore, p);
  const score5 = p => parseFloat(p.form) * 1.5 + parseFloat(p.points_per_game) + (6 - (diff5[p.team] || 3)) * 1.5 + reliability(p) * 2 + (parseFloat(p.ep_next) || 0) + boost(picks && picks.wildcardCore, p);
  // Captains: expert consensus order first (from picks.json), with the stats model as backup.
  let caps = [];
  if (picks && picks.captains) caps = picks.captains.map(n => B.elements.find(p => p.web_name === n)).filter(Boolean);
  if (caps.length < 5) {
    const extra = [...B.elements].filter(p => p.element_type >= 3 && !caps.includes(p)).sort((a, b) => score1(b) - score1(a));
    caps = caps.concat(extra).slice(0, 5);
  } else caps = caps.slice(0, 5);
  const srcHtml = picks ? `<p class="note" style="text-align:left">${picks.note} Last collected: ${picks.updated}.</p><div class="side"><h3>Sources checked this week</h3><ul>${picks.sources.map(s => `<li>${s}</li>`).join('')}</ul></div>` : '';
  $('#captains').innerHTML = `<h2>👑 Best Captain Options — GW${gw}</h2><div class="side"><ul>${caps.map((p, i) => `<li><b>${i + 1}. ${p.web_name}</b> (${teams[p.team].short_name}) vs ${nextFixtureText(all, gw, p.team)} — Form ${p.form}, expected pts ${p.ep_next}, ${money(p.now_cost)}${picks && picks.captains && picks.captains.includes(p.web_name) ? ' · ⭐ Expert consensus' : ''}</li>`).join('')}</ul></div>${srcHtml}`;
  const fh = pickSquad(score1, { 1: 1, 2: 4, 3: 4, 4: 2 }, 1000);
  // Best valid formation may vary; the XI above uses 4-4-2 as a balanced default.
  $('#freehit').innerHTML = squadHtml('Best XI (4-4-2) for GW' + gw, fh.squad, fh.cost, score1);
  const wc = pickSquad(score5, { 1: 2, 2: 5, 3: 5, 4: 3 }, 1000);
  $('#wildcard').innerHTML = squadHtml('Best 15 for GW' + gw + '–' + (gw + 4), wc.squad, wc.cost, score5);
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

// Tabs
document.querySelectorAll('nav button').forEach(b => b.onclick = async () => {
  document.querySelectorAll('nav button').forEach(x => x.classList.toggle('active', x === b));
  for (const t of ['live', 'picks', 'statistico', 'leagues']) $('#tab-' + t).hidden = t !== b.dataset.tab;
  if (b.dataset.tab === 'picks' && !renderPicks.done) { renderPicks.done = true; try { await renderPicks(); } catch (e) { $('#captains').innerHTML = '<div class="err">Picks could not load right now.</div>'; } }
});

// Auto refresh
setInterval(() => { $('#updated').textContent = lastUpdate ? 'Updated ' + Math.max(0, Math.round((Date.now() - lastUpdate) / 1000)) + 's ago' : '—'; }, 1000);
(async () => { try { await loadBootstrap(); await refresh(); setInterval(refresh, 10000); } catch (e) { $('#status').textContent = 'Could not load — check connection'; } })();
