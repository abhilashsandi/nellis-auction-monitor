// Bid relay (Cloudflare Worker). Browsers can't read bids from nellisauction.com directly,
// so the website asks this instead:
//   GET /bids?location=8&q=stroller&q=dyson   bids for everything those searches find near a location
//   GET /bids?ids=147234762,147165092         bids for single items
// Nellis limits how often one visitor can ask, so prefer searches: one covers up to 120 items.
// It only reads Nellis search and item pages, and only answers the sites in ALLOWED_ORIGINS.

const NELLIS = 'https://nellisauction.com';
const MAX_IDS = 10;
const MAX_SEARCHES = 4; // keeps each call inside the free plan's processing time
const LOCATION_IDS = ['1', '2', '5', '6', '7', '8'];
const locationCookies = new Map();

/** Nellis packs a page's data into one flat list where objects point at other entries by position. */
export function readProducts(data) {
  const key = name => `_${data.indexOf(name)}`;
  const [id, price, count, closed, close] = ['id', 'currentPrice', 'bidCount', 'isClosed', 'closeTime'].map(key);
  const at = ref => (Number.isInteger(ref) && ref >= 0 ? data[ref] : undefined);
  const bids = {};
  if (price === '_-1') return bids;
  for (const entry of data) {
    if (!entry || typeof entry !== 'object' || Array.isArray(entry) || !(price in entry)) continue;
    const bid = at(entry[price]);
    const itemId = at(entry[id]);
    if (typeof bid !== 'number' || itemId === undefined) continue;
    const time = at(entry[close]);
    bids[itemId] = {
      bid,
      bids: Number(at(entry[count])) || 0,
      closed: at(entry[closed]) === true,
      closesAt: Array.isArray(time) && time[0] === 'D' ? new Date(time[1]).getTime() : null,
    };
  }
  return bids;
}

class SlowDown extends Error {}

async function ask(path, options = {}) {
  const response = await fetch(NELLIS + path, {
    redirect: 'manual',
    signal: AbortSignal.timeout(10000),
    ...options,
    headers: { 'User-Agent': 'Mozilla/5.0', ...options.headers },
  });
  if (response.status === 429) {
    await response.body?.cancel();
    throw new SlowDown();
  }
  return response;
}

async function readPage(path, options) {
  const response = await ask(path, options);
  if (response.ok) return readProducts(await response.json());
  await response.body?.cancel();
  throw new Error(`Nellis answered ${response.status}`);
}

/** Chooses a location the way a visitor does, and remembers the cookie Nellis gives back. */
async function cookieFor(location) {
  if (!locationCookies.has(location)) {
    const response = await ask('/change-shopping-location', {
      method: 'POST',
      body: new URLSearchParams({ shoppingLocationId: location, referrer: '/' }),
    });
    await response.body?.cancel();
    const cookie = response.headers.getSetCookie().find(c => c.startsWith('__shopping-location='));
    if (!cookie) throw new Error('Nellis did not accept the location');
    locationCookies.set(location, cookie.split(';')[0]);
  }
  return locationCookies.get(location);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin') ?? '';
    const allowed = (env.ALLOWED_ORIGINS ?? '').split(',').map(s => s.trim()).filter(Boolean);
    const headers = { Vary: 'Origin', 'Cache-Control': 'no-store' };
    const reply = (status, body) => Response.json(body, { status, headers });

    if (!allowed.includes(origin)) return reply(403, { error: 'This site may not use the relay.' });
    headers['Access-Control-Allow-Origin'] = origin;
    const { pathname, searchParams } = new URL(request.url);
    if (request.method !== 'GET' || pathname !== '/bids') return reply(404, { error: 'Not found.' });

    const searches = [...new Set(searchParams.getAll('q'))];
    const location = searchParams.get('location') ?? '';
    const ids = [...new Set((searchParams.get('ids') ?? '').split(',').filter(Boolean))];
    const goodSearches = searches.length > 0 && searches.length <= MAX_SEARCHES && !ids.length &&
      searches.every(q => q.trim() && q.length <= 80) && LOCATION_IDS.includes(location);
    const goodIds = ids.length > 0 && ids.length <= MAX_IDS && !searches.length && ids.every(id => /^\d{1,12}$/.test(id));
    if (!goodSearches && !goodIds) {
      return reply(400, { error: `Send up to ${MAX_SEARCHES} searches with a location, or up to ${MAX_IDS} item numbers.` });
    }

    let jobs;
    try {
      const Cookie = goodSearches ? await cookieFor(location) : '';
      jobs = await Promise.allSettled(goodSearches
        ? searches.map(q => readPage(`/search.data?query=${encodeURIComponent(q)}`, { headers: { Cookie } }))
        : ids.map(id => readPage(`/p/item/${id}.data`)));
    } catch (reason) {
      jobs = [{ status: 'rejected', reason }];
    }
    const bids = Object.assign({}, ...jobs.map(job => job.value));
    const slowDown = jobs.some(job => job.reason instanceof SlowDown);
    if (Object.keys(bids).length || jobs.some(job => job.status === 'fulfilled')) return reply(200, { bids, slowDown });
    return slowDown
      ? reply(429, { error: 'Nellis is limiting requests. Wait a few minutes.' })
      : reply(502, { error: 'Nellis did not return any bids.' });
  },
};
