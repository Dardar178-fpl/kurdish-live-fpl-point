'use strict';
// Vercel serverless version of the FPL proxy (Render version lives in server.js).
// vercel.json rewrites /api/<path> -> /api/index.js?path=<path>
const API = 'https://fantasy.premierleague.com/api';

async function fpl(path) {
  const r = await fetch(API + path, { headers: { 'User-Agent': 'KurdishLiveFPLPoint/1.0' } });
  if (!r.ok) throw new Error('FPL ' + r.status);
  return r.json();
}
const send = (res, code, obj) => {
  res.statusCode = code;
  res.setHeader('Content-Type', 'application/json');
  res.setHeader('Cache-Control', 's-maxage=8, stale-while-revalidate=20');
  res.end(JSON.stringify(obj));
};

async function statistico(id) {
  const [entry, history] = await Promise.all([
    fpl(`/entry/${id}/`),
    fpl(`/entry/${id}/history/`),
  ]);
  const weeks = history.current || [];
  let captain = 0, vice = 0, benchTotal = 0;
  const jobs = weeks.map(w => (async () => {
    try {
      const [picks, live] = await Promise.all([
        fpl(`/entry/${id}/event/${w.event}/picks/`),
        fpl(`/event/${w.event}/live/`),
      ]);
      const pts = {};
      for (const e of live.elements) pts[e.id] = e.stats.total_points;
      for (const p of picks.picks) {
        const v = pts[p.element] || 0;
        if (p.is_captain) captain += v * (p.multiplier || 2);
        if (p.is_vice_captain) vice += v;
      }
    } catch (e) { /* week unavailable */ }
  })());
  await Promise.all(jobs);
  for (const w of weeks) benchTotal += w.points_on_bench || 0;
  const sorted = [...weeks].sort((a, b) => b.points - a.points);
  return {
    entry, current: weeks, captain_points: captain, vice_points: vice,
    bench_points: benchTotal,
    best: sorted[0] || null, worst: sorted[sorted.length - 1] || null,
  };
}

module.exports = async (req, res) => {
  try {
    const u = new URL(req.url, 'http://localhost');
    const path = (u.searchParams.get('path') || '').replace(/^\/+|\/+$/g, '');
    const seg = path.split('/');
    if (path === 'bootstrap') return send(res, 200, await fpl('/bootstrap-static/'));
    if (path === 'fixtures-all') return send(res, 200, await fpl('/fixtures/'));
    if (seg[0] === 'fixtures' && seg[1]) return send(res, 200, await fpl(`/fixtures/?event=${seg[1]}`));
    if (seg[0] === 'live' && seg[1]) return send(res, 200, await fpl(`/event/${seg[1]}/live/`));
    if (seg[0] === 'entry' && seg[1]) return send(res, 200, await fpl(`/entry/${seg[1]}/`));
    if (seg[0] === 'league' && seg[1]) return send(res, 200, await fpl(`/leagues-classic/${seg[1]}/standings/`));
    if (seg[0] === 'statistico' && seg[1]) return send(res, 200, await statistico(seg[1]));
    return send(res, 404, { error: 'unknown route', path });
  } catch (e) {
    return send(res, 502, { error: String(e.message || e) });
  }
};
