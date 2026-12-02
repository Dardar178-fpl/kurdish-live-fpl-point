// Kurdish Live FPL Point — tiny zero-dependency server.
// Fetches the official Fantasy Premier League public feed server-side
// (browsers cannot fetch it directly), caches for a few seconds,
// and serves the public website in /public.
const http = require('http');
const fs = require('fs');
const path = require('path');

const PORT = process.env.PORT || 3000;
const FPL = 'https://fantasy.premierleague.com/api';
const cache = new Map(); // url -> {at, data}
const CACHE_MS = 8000;

async function fpl(urlPath) {
  const url = FPL + urlPath;
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_MS) return hit.data;
  const r = await fetch(url, { headers: { 'User-Agent': 'KurdishLiveFPLPoint/1.0' } });
  if (!r.ok) throw new Error('FPL ' + r.status + ' for ' + urlPath);
  const data = await r.json();
  cache.set(url, { at: Date.now(), data });
  return data;
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(body);
}

async function statistico(id) {
  const [entry, history] = await Promise.all([
    fpl(`/entry/${id}/`),
    fpl(`/entry/${id}/history/`),
  ]);
  const finished = (history.current || []).filter(w => w.points !== undefined);
  let capPts = 0, vicePts = 0, benchPts = 0, hits = 0;
  // Captain / vice / bench per finished gameweek, using that week's picks + live points.
  for (const wk of history.current || []) {
    const gw = wk.event;
    try {
      const [picks, live] = await Promise.all([
        fpl(`/entry/${id}/event/${gw}/picks/`),
        fpl(`/event/${gw}/live/`),
      ]);
      const pts = {};
      for (const e of live.elements || []) pts[e.id] = e.stats.total_points;
      for (const p of picks.picks || []) {
        const base = pts[p.element] || 0;
        if (p.is_captain) capPts += base * (p.multiplier || 2);
        if (p.is_vice_captain) vicePts += base;
        if (p.position > 11) benchPts += base;
      }
      hits += (picks.entry_history && picks.entry_history.event_transfers_cost) || 0;
    } catch (e) { /* skip a week that fails */ }
  }
  const totals = history.current || [];
  const best = totals.length ? totals.reduce((a, b) => (b.points > a.points ? b : a)) : null;
  const worst = totals.length ? totals.reduce((a, b) => (b.points < a.points ? b : a)) : null;
  return {
    entry: { id: entry.id, name: entry.name, player: entry.player_first_name + ' ' + entry.player_last_name,
             summary_overall_points: entry.summary_overall_points, summary_overall_rank: entry.summary_overall_rank,
             summary_event_points: entry.summary_event_points },
    current: history.current || [], chips: history.chips || [],
    captain_points: capPts, vice_points: vicePts, bench_points: benchPts, hits_points: hits,
    best: best && { event: best.event, points: best.points },
    worst: worst && { event: worst.event, points: worst.points },
  };
}

const routes = [
  [/^\/api\/bootstrap$/, () => fpl('/bootstrap-static/')],
  [/^\/api\/fixtures\/(\d+)$/, m => fpl(`/fixtures/?event=${m[1]}`)],
  [/^\/api\/fixtures-all$/, () => fpl('/fixtures/')],
  [/^\/api\/live\/(\d+)$/, m => fpl(`/event/${m[1]}/live/`)],
  [/^\/api\/entry\/(\d+)$/, m => fpl(`/entry/${m[1]}/`)],
  [/^\/api\/statistico\/(\d+)$/, m => statistico(m[1])],
  [/^\/api\/league\/(\d+)$/, m => fpl(`/leagues-classic/${m[1]}/standings/`)],
];

const MIME = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon' };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  for (const [re, fn] of routes) {
    const m = url.pathname.match(re);
    if (m) {
      try { sendJson(res, 200, await fn(m)); }
      catch (e) { sendJson(res, 502, { error: String(e.message || e) }); }
      return;
    }
  }
  let file = url.pathname === '/' ? '/index.html' : url.pathname;
  const full = path.join(__dirname, 'public', path.normalize(file).replace(/^(\.\.[\/\\])+/, ''));
  fs.readFile(full, (err, data) => {
    if (err) { res.writeHead(404); res.end('Not found'); return; }
    res.writeHead(200, { 'Content-Type': MIME[path.extname(full)] || 'application/octet-stream' });
    res.end(data);
  });
});
server.listen(PORT, () => console.log('Kurdish Live FPL Point running on port ' + PORT));
