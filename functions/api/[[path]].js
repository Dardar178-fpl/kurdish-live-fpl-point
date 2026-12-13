// Cloudflare Pages Function version of the FPL proxy.
// Handles every /api/* route the site uses.
const API = 'https://fantasy.premierleague.com/api';

async function fpl(path, ttl) {
  // Edge-cache upstream responses so every visitor does not wait on a fresh
  // round-trip to the FPL servers (site-wide slowness fix, 2026-12-14).
  const r = await fetch(API + path, { headers: { 'User-Agent': 'KurdishLiveFPLPoint/1.0' }, cf: { cacheTtl: ttl || 30, cacheEverything: true } });
  if (!r.ok) throw new Error('FPL ' + r.status);
  return r.json();
}
const out = (code, obj) => new Response(JSON.stringify(obj), {
  status: code,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=8' },
});

async function statistico(id) {
  const [entry, history] = await Promise.all([fpl(`/entry/${id}/`), fpl(`/entry/${id}/history/`)]);
  const weeks = history.current || [];
  let captain = 0, vice = 0, benchTotal = 0;
  await Promise.all(weeks.map(w => (async () => {
    try {
      const [picks, live] = await Promise.all([fpl(`/entry/${id}/event/${w.event}/picks/`), fpl(`/event/${w.event}/live/`)]);
      const pts = {};
      for (const e of live.elements) pts[e.id] = e.stats.total_points;
      for (const p of picks.picks) {
        const v = pts[p.element] || 0;
        if (p.is_captain) captain += v * (p.multiplier || 2);
        if (p.is_vice_captain) vice += v;
      }
    } catch (e) { /* week unavailable */ }
  })()));
  for (const w of weeks) benchTotal += w.points_on_bench || 0;
  const sorted = [...weeks].sort((a, b) => b.points - a.points);
  return { entry, current: weeks, captain_points: captain, vice_points: vice, bench_points: benchTotal, best: sorted[0] || null, worst: sorted[sorted.length - 1] || null };
}

// Predicted-points feed for My Team Assistant. Edge-cached hard (30 min) so
// visitor count never multiplies upstream calls, and trimmed to just
// name/team/prPoints per player before it leaves the proxy.
async function solio() {
  const r = await fetch('https://fpl.solioanalytics.com/api/data/latest.json', {
    headers: { 'User-Agent': 'KurdishLiveFPLPoint/1.0' },
    cf: { cacheTtl: 1800, cacheEverything: true },
  });
  if (!r.ok) throw new Error('projections ' + r.status);
  const d = await r.json();
  const best = {};
  for (const key of Object.keys(d)) {
    if (!Array.isArray(d[key])) continue;
    for (const it of d[key]) {
      if (!it || !it.name || !it.team || !isFinite(it.prPoints)) continue;
      const k = it.name + '|' + it.team;
      if (best[k] == null || it.prPoints > best[k].prPoints)
        best[k] = { name: it.name, team: it.team, prPoints: it.prPoints };
    }
  }
  return { gameweek: d.gameweek || null, generatedAt: d.generatedAt || null, projections: Object.values(best) };
}
const outCached = (code, obj) => new Response(JSON.stringify(obj), {
  status: code,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=1800' },
});


// Official confirmed lineups, trimmed hard before leaving the proxy: match,
// kickoff, clubs, formation, and player names/positions only. Edge-cached so
// visitor count never multiplies upstream calls. Lineups appear about an
// hour before kickoff; matches further away return no team lists yet.
async function lineups(gw) {
  const H = { 'User-Agent': 'KurdishLiveFPLPoint/1.0', Origin: 'https://www.premierleague.com' };
  const cf = { cacheTtl: 120, cacheEverything: true };
  const get = async u => { const r = await fetch(u, { headers: H, cf }); if (!r.ok) throw new Error('lineups ' + r.status); return r.json(); };
  const [season, fixtures] = await Promise.all([
    get('https://footballapi.pulselive.com/football/competitions/1/compseasons/current'),
    fpl(`/fixtures/?event=${gw}`, 60),
  ]);
  if (!fixtures.length) return { gameweek: gw, matches: [] };
  const days = fixtures.map(f => f.kickoff_time.slice(0, 10)).sort();
  const list = await get(`https://footballapi.pulselive.com/football/fixtures?comps=1&compSeasons=${season.id}&page=0&pageSize=20&sort=asc&startDate=${days[0]}&endDate=${days[days.length - 1]}`);
  const now = Date.now();
  const trim = p => ({ name: p.name && p.name.display, first: p.name && p.name.first, last: p.name && p.name.last, pos: p.matchPosition || (p.info && p.info.position) || '', shirt: p.matchShirtNumber || (p.info && p.info.shirtNum) || null, captain: !!p.captain });
  const matches = await Promise.all((list.content || []).map(async m => {
    const base = { kickoff: m.kickoff.millis, status: m.status, home: m.teams[0].team.name, away: m.teams[1].team.name, homeScore: m.teams[0].score, awayScore: m.teams[1].score, lists: null };
    if (m.kickoff.millis > now + 2 * 3600 * 1000 || m.kickoff.millis < now - 6 * 3600 * 1000) return base; // lineups not out yet, or match long over (bench news stale) — skip the detail call
    try {
      const d = await get(`https://footballapi.pulselive.com/football/fixtures/${Math.round(m.id)}`);
      if (d.teamLists && d.teamLists.length === 2 && d.teamLists[0].lineup && d.teamLists[0].lineup.length) {
        base.lists = d.teamLists.map(tl => ({ formation: tl.formation && tl.formation.label, xi: (tl.lineup || []).map(trim), subs: (tl.substitutes || []).map(trim) }));
      }
    } catch (e) { /* one match failing never breaks the rest */ }
    return base;
  }));
  return { gameweek: gw, matches };
}
const outLineups = (code, obj) => new Response(JSON.stringify(obj), {
  status: code,
  headers: { 'Content-Type': 'application/json', 'Cache-Control': 'public, max-age=60' },
});

async function route(context) {
  try {
    const url = new URL(context.request.url);
    const path = url.pathname.replace(/^\/api/, '').replace(/^\/+|\/+$/g, '');
    const seg = path.split('/');
    if (path === 'solio') return outCached(200, await solio());
    if (seg[0] === 'lineups' && seg[1] && /^\d+$/.test(seg[1])) return outLineups(200, await lineups(+seg[1]));
    if (path === 'bootstrap') return out(200, await fpl('/bootstrap-static/', 60));
    if (path === 'fixtures-all') return out(200, await fpl('/fixtures/', 60));
    if (seg[0] === 'fixtures' && seg[1]) return out(200, await fpl(`/fixtures/?event=${seg[1]}`, 20));
    if (seg[0] === 'live' && seg[1]) return out(200, await fpl(`/event/${seg[1]}/live/`, 8));
    if (seg[0] === 'entry' && seg[1]) return out(200, await fpl(`/entry/${seg[1]}/`));
    if (seg[0] === 'picks' && seg[1] && seg[2]) return out(200, await fpl(`/entry/${seg[1]}/event/${seg[2]}/picks/`));
    if (seg[0] === 'transfers' && seg[1]) return out(200, await fpl(`/entry/${seg[1]}/transfers/`));
    if (seg[0] === 'history' && seg[1]) return out(200, await fpl(`/entry/${seg[1]}/history/`));
    if (seg[0] === 'league' && seg[1]) return out(200, await fpl(`/leagues-classic/${seg[1]}/standings/`));
    if (seg[0] === 'statistico' && seg[1]) return out(200, await statistico(seg[1]));
    return out(404, { error: 'unknown route', path });
  } catch (e) {
    return out(502, { error: String((e && e.message) || e) });
  }
}

// True edge response cache for the heavy shared feeds: first visitor pays
// the upstream wait, everyone else in that minute gets it instantly
// (site-wide slowness fix, 2026-12-14).
export async function onRequest(context) {
  const pathname = new URL(context.request.url).pathname;
  const secs = (pathname === '/api/bootstrap' || pathname === '/api/fixtures-all') ? 60
    : pathname.startsWith('/api/lineups/') ? 120 : 0;
  if (!secs || context.request.method !== 'GET') return route(context);
  const cache = caches.default;
  const hit = await cache.match(context.request);
  if (hit) return hit;
  const res = await route(context);
  if (res.status === 200) {
    const copy = new Response(res.clone().body, res);
    copy.headers.set('Cache-Control', 'public, max-age=' + secs);
    context.waitUntil(cache.put(context.request, copy));
  }
  return res;
}
