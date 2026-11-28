// Community star ratings for each link.
// GET  /api/ratings            -> { configured, ratings: {id: {avg, n}} }
// POST /api/ratings {id, stars, device} -> stars is 1-5. One rating per visitor per link;
//                                         rating again replaces your earlier rating.
const { redis, configured, getLinks, linkIds, clientKey, readBody } = require('./_lib');

async function summary() {
  const [out] = await redis([['HGETALL', 'ftl:ratings']]);
  const flat = out.result || [];
  const raw = {};
  for (let i = 0; i < flat.length; i += 2) {
    const [id, kind] = [flat[i].slice(0, flat[i].lastIndexOf(':')), flat[i].slice(flat[i].lastIndexOf(':') + 1)];
    (raw[id] = raw[id] || { sum: 0, n: 0 })[kind] = Number(flat[i + 1]) || 0;
  }
  const ratings = {};
  for (const id in raw) {
    if (raw[id].n > 0) ratings[id] = { avg: Math.round((raw[id].sum / raw[id].n) * 10) / 10, n: raw[id].n };
  }
  return ratings;
}

module.exports = async (req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  if (!configured) return res.status(200).json({ configured: false, ratings: {} });
  try {
    if (req.method === 'GET') {
      res.setHeader('Cache-Control', 'public, s-maxage=30, stale-while-revalidate=300');
      return res.status(200).json({ configured: true, ratings: await summary() });
    }
    if (req.method === 'POST') {
      const { id, stars, device } = await readBody(req);
      const s = Number(stars);
      if (!Number.isInteger(s) || s < 1 || s > 5) return res.status(400).json({ error: 'Pick 1 to 5 stars.' });
      const ids = linkIds(await getLinks());
      if (typeof id !== 'string' || !ids.has(id)) return res.status(400).json({ error: 'Unknown link' });
      const rate = 'ftl:raterate:' + clientKey(req, 'rate');
      const [n] = await redis([['INCR', rate], ['EXPIRE', rate, 3600]]);
      if (Number(n.result) > 40) return res.status(429).json({ error: 'You have rated a lot of links. Try again in an hour.' });
      const who = clientKey(req, 'rating|' + String(device || '').slice(0, 64));
      const votes = 'ftl:ratevotes:' + id;
      const [old] = await redis([['HGET', votes, who]]);
      const prev = Number(old.result) || 0;
      const cmds = [['HSET', votes, who, String(s)], ['HINCRBY', 'ftl:ratings', id + ':sum', s - prev]];
      if (!prev) cmds.push(['HINCRBY', 'ftl:ratings', id + ':n', 1]);
      await redis(cmds);
      const all = await summary();
      return res.status(200).json({ ok: true, rating: all[id] || { avg: s, n: 1 } });
    }
    res.setHeader('Allow', 'GET, POST');
    return res.status(405).end();
  } catch (e) {
    return res.status(502).json({ error: 'Ratings are unavailable right now.' });
  }
};
