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
// Idea 5 (owner-approved 2026-12-14): ETag on every JSON answer. A phone
// that already has this exact data sends If-None-Match and gets a near-empty
// 304 back instead of re-downloading the whole feed — live polling becomes
// almost free when nothing changed.
const etagOf = body => {
  let h = 5381;
  for (let i = 0; i < body.length; i++) h = ((h << 5) + h + body.charCodeAt(i)) >>> 0;
  return '"' + body.length.toString(36) + '-' + h.toString(36) + '"';
};
const out = (code, obj, maxAge, req) => {
  const body = JSON.stringify(obj);
  const etag = etagOf(body);
  const cc = 'public, max-age=' + (maxAge || 8) + ', s-maxage=' + (maxAge || 8) + ', stale-while-revalidate=30';
  if (req && code === 200 && req.headers.get('If-None-Match') === etag)
    return new Response(null, { status: 304, headers: { ETag: etag, 'Cache-Control': cc } });
  return new Response(body, {
    status: code,
    headers: { 'Content-Type': 'application/json', 'Cache-Control': cc, ETag: etag },
  });
};


// Payload trimming (site-wide slowness, 2026-12-14): bootstrap-static is
// 1.8MB raw / 109 fields per player; the site + assistant test page use
// ~40. Return only used fields (plus a small safety margin) so phones on
// slow connections download ~70% less. Field list audited against app.js
// and assistant-test-85c3e37e.html — add here before using a new field.
const pick = (o, ks) => { const r = {}; for (const k of ks) if (o[k] !== undefined) r[k] = o[k]; return r; };
const EL_FIELDS = ['id','code','web_name','first_name','second_name','team','team_code','element_type','now_cost','cost_change_event','cost_change_event_fall','cost_change_start','form','ep_next','points_per_game','total_points','minutes','starts','goals_scored','assists','clean_sheets','saves','bonus','bps','yellow_cards','red_cards','defensive_contribution','expected_goals','expected_assists','expected_goal_involvements','goals_conceded','ict_index','value_form','selected_by_percent','transfers_in_event','transfers_out_event','status','news','chance_of_playing_next_round','chance_of_playing_this_round'];
const TEAM_FIELDS = ['id','code','name','short_name','position','played','win','draw','loss','points','form','strength','strength_overall_home','strength_overall_away','unavailable'];
const EV_FIELDS = ['id','name','deadline_time','finished','is_current','is_next','average_entry_score','top_element'];
function trimBootstrap(b) {
  return {
    events: (b.events || []).map(e => pick(e, EV_FIELDS)),
    teams: (b.teams || []).map(t => pick(t, TEAM_FIELDS)),
    elements: (b.elements || []).map(e => pick(e, EL_FIELDS)),
    total_players: b.total_players,
  };
}
const FIX_FIELDS = ['id','code','event','finished','finished_provisional','kickoff_time','minutes','started','team_h','team_a','team_h_score','team_a_score','team_h_difficulty','team_a_difficulty'];
function trimFixtures(list, statIds) {
  return (list || []).map(f => {
    const r = pick(f, FIX_FIELDS);
    r.stats = (f.stats || []).filter(s => statIds.includes(s.identifier));
    return r;
  });
}
const LIVE_FIELDS = ['total_points','bps','minutes','starts','goals_scored','assists','clean_sheets','bonus','defensive_contribution','saves','yellow_cards','red_cards','goals_conceded','own_goals','penalties_saved','penalties_missed'];
function trimLive(d) {
  return { elements: (d.elements || []).map(e => ({ id: e.id, stats: pick(e.stats || {}, LIVE_FIELDS) })) };
}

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

// One-bundle first load (owner-approved 2026-12-14): the phone asks once,
// the server packs everything the first paint + ticker need into one answer
// — trimmed bootstrap, fixtures-all, current-GW fixtures + live, and the
// small static picks/news/settings files. Edge-cached shared (see
// onRequest), so a crowd reuses one bundle instead of seven requests each.
// Existing separate routes stay for refreshes, tabs and the test page, and
// the client falls back to them if the bundle ever fails.
async function bundle(origin) {
  const statik = async p => {
    try {
      const r = await fetch(origin + p, { cf: { cacheTtl: 30, cacheEverything: true } });
      return r.ok ? await r.json() : null;
    } catch (e) { return null; }
  };
  const [rawBoot, rawFx, picks, news, coach, settings] = await Promise.all([
    fpl('/bootstrap-static/', 60),
    fpl('/fixtures/', 60),
    statik('/picks.json'),
    statik('/news.json'),
    statik('/coachnews.json'),
    statik('/settings.json'),
  ]);
  const bootstrap = trimBootstrap(rawBoot);
  const fixturesAll = trimFixtures(rawFx, ['goals_scored']);
  // Same current-gameweek rule as the client (loadBootstrap + alignCurrentGW):
  // FPL's current event, rolled forward once every match is finished.
  let cur = bootstrap.events.find(e => e.is_current) || bootstrap.events.find(e => !e.finished) || bootstrap.events[bootstrap.events.length - 1];
  if (cur.finished) { const nxt = bootstrap.events.find(e => !e.finished); if (nxt) cur = nxt; }
  let gw = cur.id;
  while (gw < 38) {
    const gwFx = fixturesAll.filter(f => f.event === gw);
    if (!gwFx.length || gwFx.some(f => !(f.finished || f.finished_provisional))) break;
    gw++;
  }
  const fixtures = trimFixtures(rawFx.filter(f => f.event === gw), ['goals_scored', 'assists', 'yellow_cards', 'red_cards']);
  let live = null;
  try { live = trimLive(await fpl(`/event/${gw}/live/`, 8)); } catch (e) { /* client refresh will retry via /api/live */ }
  return { gw, bootstrap, fixturesAll, fixtures, live, picks, news, coach, settings };
}

async function route(context) {
  try {
    const url = new URL(context.request.url);
    const path = url.pathname.replace(/^\/api/, '').replace(/^\/+|\/+$/g, '');
    const seg = path.split('/');
    if (path === 'solio') return outCached(200, await solio());
    if (seg[0] === 'lineups' && seg[1] && /^\d+$/.test(seg[1])) return outLineups(200, await lineups(+seg[1]));
    if (path === 'bundle') return out(200, await bundle(url.origin), 60, context.request);
    if (path === 'bootstrap') return out(200, trimBootstrap(await fpl('/bootstrap-static/', 60)), 60, context.request);
    if (path === 'fixtures-all') return out(200, trimFixtures(await fpl('/fixtures/', 60), ['goals_scored']), 60, context.request);
    if (seg[0] === 'livepack' && seg[1]) {
      // CROWD MODE 20,000 live users (owner, 2026-12-14): Live Points
      // polling asks ONCE for fixtures+live together, shared 60s edge copy
      // + ETag/304, instead of two requests every poll per watcher.
      const [fx, lv] = await Promise.all([
        fpl(`/fixtures/?event=${seg[1]}`, 60), fpl(`/event/${seg[1]}/live/`, 60)]);
      return out(200, { fixtures: trimFixtures(fx, ['goals_scored','assists','yellow_cards','red_cards']), live: trimLive(lv) }, 55, context.request);
    }
    if (seg[0] === 'fixtures' && seg[1]) return out(200, trimFixtures(await fpl(`/fixtures/?event=${seg[1]}`, 20), ['goals_scored','assists','yellow_cards','red_cards']), 20, context.request);
    if (seg[0] === 'live' && seg[1]) {
      // Matchday crowd protection (owner, 2026-12-14): the assistant test
      // page polls with ?shared=1 — one shared 30s edge copy for every
      // checker, ETag/304 when unchanged. The main site's adaptive live
      // polling keeps the plain route (5s) untouched.
      const shared = url.searchParams.has('shared');
      return out(200, trimLive(await fpl(`/event/${seg[1]}/live/`, shared ? 60 : 8)), shared ? 55 : 5, context.request);
    }
    if (seg[0] === 'entry' && seg[1]) return out(200, await fpl(`/entry/${seg[1]}/`, 60));
    if (seg[0] === 'picks' && seg[1] && seg[2]) return out(200, await fpl(`/entry/${seg[1]}/event/${seg[2]}/picks/`, 60));
    if (seg[0] === 'transfers' && seg[1]) return out(200, await fpl(`/entry/${seg[1]}/transfers/`, 60));
    if (seg[0] === 'history' && seg[1]) return out(200, await fpl(`/entry/${seg[1]}/history/`, 60));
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
  const liveShared = (pathname.startsWith('/api/live/') && new URL(context.request.url).searchParams.has('shared'))
    || pathname.startsWith('/api/livepack/');
  const secs = (pathname === '/api/bootstrap' || pathname === '/api/fixtures-all' || pathname === '/api/bundle') ? 60
    : liveShared ? 60
    : pathname.startsWith('/api/lineups/') ? 60
    // Personal team routes: 60s edge cache per Team ID (URL is the key), so
    // repeat opens / many visitors never multiply upstream calls.
    : /^\/api\/(entry|picks|transfers|history)\//.test(pathname) ? 60 : 0;
  if (!secs || context.request.method !== 'GET') return route(context);
  const cache = caches.default;
  const clientCc = liveShared
    ? 'public, max-age=55, s-maxage=60, stale-while-revalidate=60'
    : 'public, max-age=' + secs + ', s-maxage=' + secs + ', stale-while-revalidate=' + secs;
  const hit = await cache.match(context.request);
  if (hit) {
    const et = hit.headers.get('ETag');
    if (et && context.request.headers.get('If-None-Match') === et)
      return new Response(null, { status: 304, headers: { ETag: et, 'Cache-Control': clientCc } });
    const mine = new Response(hit.body, hit);
    mine.headers.set('Cache-Control', clientCc);
    if (liveShared) { mine.headers.set('CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=60'); mine.headers.set('Cloudflare-CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=60'); }
    return mine;
  }
  const res = await route(context);
  if (res.status === 200) {
    const cc = 'public, max-age=' + secs + ', s-maxage=' + secs + ', stale-while-revalidate=' + secs;
    const copy = new Response(res.clone().body, res);
    copy.headers.set('Cache-Control', cc);
    context.waitUntil(cache.put(context.request, copy));
    const mine = new Response(res.body, res);
    mine.headers.set('Cache-Control', clientCc);
    if (liveShared) { mine.headers.set('CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=60'); mine.headers.set('Cloudflare-CDN-Cache-Control', 'public, s-maxage=60, stale-while-revalidate=60'); }
    return mine;
  }
  return res;
}
