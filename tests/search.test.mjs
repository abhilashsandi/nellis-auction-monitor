// Run with: node --test tests/search.test.mjs
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { categoryOf, findItems, isExcluded, titleMatches } from '../docs/search.js';

const now = Date.now();
const hit = (id, title, extra = {}) => ({
  objectID: id, 'Lead Description': title, 'Suggested Retail': 100, 'Time Remaining': now / 1000 + 3600,
  'Item Condition': 'New', 'Is Damaged': 'No', 'Is Functional': 'Yes', 'Missing Parts': 'No', ...extra,
});
const fakeFetch = lists => {
  const sizes = [];
  const fn = async (_url, { body }) => {
    const { requests } = JSON.parse(body);
    sizes.push(requests.length);
    return { ok: true, json: async () => ({ results: requests.map(r => ({ hits: lists[new URLSearchParams(r.params).get('query')] || [] })) }) };
  };
  return Object.assign(fn, { sizes });
};

test('every word must be in the title', () => {
  assert.ok(titleMatches('Thule T2 Hitch Bike Rack', 'thule bike rack'));
  assert.ok(!titleMatches('Thule cargo box', 'thule bike rack'));
  assert.ok(titleMatches('Burley D\u2019Lite X', "burley d'lite x"));
});

test('exclusions follow the email script', () => {
  assert.ok(isExcluded('Baby Doll Toy Stroller', 'stroller'));
  assert.ok(!isExcluded('Toyota Grand Highlander mats', 'grand highlander'));
  assert.ok(!isExcluded('Baby Brezza Bottle Warmer', 'brezza warmer'));
  assert.ok(isExcluded('Bissell Pet Carpet Cleaner', 'carpet cleaner'));
  assert.ok(!isExcluded('Bissell Carpet Cleaner', 'carpet cleaner'));
  assert.ok(isExcluded('Round Fire Pit Cover 36 inch', 'fire pit'));
  assert.ok(!isExcluded('Propane Fire Pit Table with Cover', 'fire pit'));
});

test('a word in the product name is not excluded', () => {
  assert.ok(!isExcluded('Hydro Flask Water Bottle', 'water bottle'));
  assert.ok(!isExcluded('Fire Pit Cover', 'fire pit cover'));
  assert.ok(!isExcluded('Running Shoes', 'shoe'));
});

test('drops used, damaged and untested items, and merges duplicates', async () => {
  const lists = {
    thule: [hit('1', 'Thule Bike Rack'), hit('2', 'Thule used', { 'Item Condition': 'Used' }),
      hit('3', 'Thule broken', { 'Is Damaged': 'Yes' }), hit('4', 'Thule untested', { 'Is Functional': 'Untested' })],
    'bike rack': [hit('1', 'Thule Bike Rack')],
  };
  const items = await findItems({ products: ['thule', 'bike rack'], location: 'Dallas, TX', now, fetchFn: fakeFetch(lists) });
  assert.deepEqual(items.map(i => [i.id, i.products]), [['1', ['thule', 'bike rack']]]);
});

test('long lists are split to fit the search limit', async () => {
  const fetchFn = fakeFetch({});
  await findItems({ products: Array.from({ length: 120 }, (_, i) => `p${i}`), location: 'Dallas, TX', includeBaby: true, now, fetchFn });
  assert.deepEqual(fetchFn.sizes, [50, 50, 21]);
});

test('baby items: four priciest plus anything at $300 or more', async () => {
  const lists = { '': [350, 320, 310, 305, 301, 299, 50].map((p, i) => hit(String(i), 'Crib', { 'Suggested Retail': p })) };
  const items = await findItems({ products: [], location: 'Dallas, TX', includeBaby: true, now, fetchFn: fakeFetch(lists) });
  assert.equal(items.length, 5);
});

test('reports a failed search', async () => {
  await assert.rejects(findItems({ products: ['x'], location: 'Dallas, TX', fetchFn: async () => ({ ok: false, status: 403 }) }), /403/);
});

test('categories follow the email script without partial-word mistakes', () => {
  assert.equal(categoryOf('Hitch Rack', ['thule']), 'Bikes');
  assert.equal(categoryOf('Infant insert', ['car seat']), 'Car seats');
  assert.equal(categoryOf('Folding Stroller'), 'Baby');
  assert.equal(categoryOf('Bissell Carpet Cleaner'), 'Home and outdoor');
  assert.equal(categoryOf('Car Phone Mount'), 'Car');
  assert.equal(categoryOf('Content Challenge Cards'), 'Other finds');
});
