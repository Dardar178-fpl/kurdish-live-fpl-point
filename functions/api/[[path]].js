// Cloudflare Pages Function version of the FPL proxy.
// Handles every /api/* route the site uses.
const API = 'https://fantasy.premierleague.com/api';

async function fpl(path) {
  const r = await fetch(API + path, { headers: { 'User-Agent': 'KurdishLiveFPLPoint/1.0' } });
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

export async function onRequest(context) {
  try {
    const url = new URL(context.request.url);
    const path = url.pathname.replace(/^\/api/, '').replace(/^\/+|\/+$/g, '');
    const seg = path.split('/');
    if (path === 'bootstrap') return out(200, await fpl('/bootstrap-static/'));
    if (path === 'fixtures-all') return out(200, await fpl('/fixtures/'));
    if (seg[0] === 'fixtures' && seg[1]) return out(200, await fpl(`/fixtures/?event=${seg[1]}`));
    if (seg[0] === 'live' && seg[1]) return out(200, await fpl(`/event/${seg[1]}/live/`));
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
