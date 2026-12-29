import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addBids, isOverLimit, percentOff, pickSearches } from '../docs/bids.js';
import relay, { readProducts } from '../relay/worker.js';

// Same shape Nellis sends: values can be shared, so currentPrice may point far from its name.
const page = (id, price) => [{ _1: 2 }, 'product', { _3: 4, _5: 6, _7: 8, _9: 10, _11: 12 },
  'id', id, 'currentPrice', price, 'bidCount', 3, 'closeTime', ['D', 1798598700000], 'isClosed', false];
const env = { ALLOWED_ORIGINS: 'https://good.example' };
const ask = (path, origin = 'https://good.example') =>
  relay.fetch(new Request(`https://relay.example${path}`, { headers: { Origin: origin } }), env);

test('reads bids out of a Nellis page', () => {
  assert.deepEqual(readProducts(page(12, 24)), { 12: { bid: 24, bids: 3, closed: false, closesAt: 1798598700000 } });
  assert.deepEqual(readProducts(['nothing here']), {});
});

test('relay refuses other sites and bad requests', async () => {
  assert.equal((await ask('/bids?ids=1', 'https://evil.example')).status, 403);
  assert.equal((await ask('/other')).status, 404);
  const many = Array.from({ length: 11 }, (_, i) => i + 1);
  for (const query of ['', '?ids=../search', `?ids=${many}`, '?q=a', '?q=a&location=99', '?location=8&q=', '?location=8&q=a&q=b&q=c&q=d&q=e', '?ids=1&q=a&location=8']) {
    assert.equal((await ask(`/bids${query}`)).status, 400, query);
  }
});

test('relay searches with the location cookie and reports rate limits', async t => {
  let limited = false;
  const seen = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    seen.push([url, options.headers.Cookie]);
    if (limited) return new Response('', { status: 429 });
    if (url.endsWith('/change-shopping-location')) return new Response(null, { status: 302, headers: { 'Set-Cookie': '__shopping-location=abc; Path=/' } });
    return Response.json(page(12, 0));
  });
  const response = await ask('/bids?location=8&q=bike%20rack');
  assert.equal(response.headers.get('Access-Control-Allow-Origin'), 'https://good.example');
  assert.deepEqual(Object.keys((await response.json()).bids), ['12']);
  assert.deepEqual(seen.at(-1), ['https://nellisauction.com/search.data?query=bike%20rack', '__shopping-location=abc']);
  limited = true;
  assert.equal((await ask('/bids?ids=7')).status, 429);
});

test('picks the fewest searches that cover the items', () => {
  const items = [['a', 'b'], ['b'], ['b', 'c'], ['d'], ['Top baby items']].map(products => ({ products }));
  assert.deepEqual(pickSearches(items, ['a', 'b', 'c', 'd']), ['b', 'd']);
});

test('page searches first, looks up leftovers, and stops when told to slow down', async () => {
  const make = () => ['1', '2', '3'].map(id => ({ id, retail: 100, products: ['x'] }));
  const run = async answers => {
    const calls = [];
    const items = make();
    const result = await addBids(items, { products: ['x'], location: 'Dallas, TX', url: 'r', fetchFn: async address => {
      calls.push(address);
      return answers[calls.length - 1];
    } });
    return { calls, result };
  };
  const ok = (ids, slowDown = false) => ({ ok: true, status: 200, json: async () => ({ slowDown, bids: Object.fromEntries(ids.map(i => [i, { bid: 1, bids: 1 }])) }) });
  const good = await run([ok(['1', '2']), ok(['3'])]);
  assert.deepEqual(good.calls, ['r/bids?location=8&q=x', 'r/bids?ids=3']);
  assert.deepEqual(good.result, { missing: 0, slowDown: false });
  const limited = await run([{ ok: false, status: 429 }]);
  assert.equal(limited.calls.length, 1);
  assert.deepEqual(limited.result, { missing: 3, slowDown: true });
});

test('deal rule and discount match the email', () => {
  assert.ok(isOverLimit({ bid: 33, retail: 100 }));
  assert.ok(!isOverLimit({ bid: 32, retail: 100 }));
  assert.ok(!isOverLimit({ retail: 100 }));
  assert.equal(percentOff({ bid: 24, retail: 146.52 }), 83);
  assert.equal(percentOff({ bid: 200, retail: 100 }), 0);
  assert.equal(percentOff({ bid: 5, retail: 0 }), null);
});
