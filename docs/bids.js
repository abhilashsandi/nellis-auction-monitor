// Current bids come from the relay in /relay, because Nellis doesn't let other sites read them.
// This is the deployed relay's address. If it is empty, the site works without bids.
const RELAY_URL = 'https://nellis-bid-relay.sandiabhilash.workers.dev';

const isLocal = ['localhost', '127.0.0.1'].includes(globalThis.location?.hostname);
export const relayUrl = isLocal ? 'http://localhost:8787' : RELAY_URL;

export const MAX_BID_SHARE = 0.33; // same deal rule as the email
const SEARCHES_PER_REQUEST = 4;
const IDS_PER_REQUEST = 10;
const MAX_SINGLE_ITEMS = 30; // Nellis limits request rates, so only a few items are looked up one by one

const LOCATION_IDS = {
  'Las Vegas, NV': 1, 'Phoenix, AZ': 2, 'Houston, TX': 5, 'Philadelphia, PA': 6, 'Denver, CO': 7, 'Dallas, TX': 8,
};

const chunk = (list, size) =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

/** Picks a short list of products whose searches together cover every item. */
export function pickSearches(items, products) {
  const left = new Set(items);
  const picked = [];
  while (left.size) {
    const counts = new Map();
    for (const item of left) for (const p of item.products) if (products.includes(p)) counts.set(p, (counts.get(p) || 0) + 1);
    if (!counts.size) break;
    const [best] = [...counts].reduce((a, b) => (b[1] > a[1] ? b : a));
    picked.push(best);
    for (const item of left) if (item.products.includes(best)) left.delete(item);
  }
  return picked;
}

/** Adds bid and bidCount to each item it can. Returns how many have none, and whether Nellis asked us to slow down. */
export async function addBids(items, { products, location, url = relayUrl, fetchFn = fetch }) {
  const byId = new Map(items.map(item => [item.id, item]));
  let slowDown = false;

  const load = async params => {
    if (slowDown) return;
    try {
      const response = await fetchFn(`${url}/bids?${params}`, { signal: AbortSignal.timeout(30000) });
      if (response.status === 429) slowDown = true;
      if (!response.ok) throw new Error(`Relay answered with error ${response.status}`);
      const answer = await response.json();
      slowDown ||= answer.slowDown === true;
      for (const [id, found] of Object.entries(answer.bids)) {
        const item = byId.get(id);
        if (!item) continue;
        item.bid = found.bid;
        item.bidCount = found.bids;
        // Late bids extend an auction, so this closing time is the accurate one.
        if (found.closed) item.closesAt = 0;
        else if (found.closesAt) item.closesAt = found.closesAt;
      }
    } catch (error) {
      console.warn(error);
    }
  };
  const loadAll = async list => {
    const queue = [...list];
    await Promise.all([1, 2].map(async () => { while (queue.length) await load(queue.shift()); }));
  };
  const withoutBid = () => items.filter(item => item.bid === undefined);

  await loadAll(chunk(pickSearches(items, products), SEARCHES_PER_REQUEST).map(searches =>
    new URLSearchParams([['location', LOCATION_IDS[location]], ...searches.map(q => ['q', q])])));
  await loadAll(chunk(withoutBid().slice(0, MAX_SINGLE_ITEMS), IDS_PER_REQUEST).map(group =>
    new URLSearchParams({ ids: group.map(item => item.id).join(',') })));
  return { missing: withoutBid().length, slowDown };
}

/** Percent off retail at the current bid, or null when either price is unknown. */
export function percentOff(item) {
  if (item.bid === undefined || !item.retail) return null;
  return Math.max(0, Math.floor(((item.retail - item.bid) / item.retail) * 100));
}

export const isOverLimit = item => item.bid !== undefined && item.retail > 0 && item.bid >= item.retail * MAX_BID_SHARE;
