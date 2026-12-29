import { test } from 'node:test';
import assert from 'node:assert/strict';
import { searchItems, sortItems } from '../docs/view.js';

const items = [
  { id: 'a', title: 'Thule Rack', category: 'Bikes', place: 'Dallas', products: ['thule'], closesAt: 3, retail: 100, bid: 50, bidCount: 9 },
  { id: 'b', title: 'dyson Brush', category: 'Home and outdoor', place: 'Denton', products: ['dyson'], closesAt: 1, retail: 200, bid: 20, bidCount: 2 },
  { id: 'c', title: 'Baby\u2019s Crib', category: 'Baby', place: 'Dallas', products: ['Top baby items'], closesAt: 2, retail: 0 },
];
const order = name => sortItems(items, name).map(i => i.id).join('');

test('sorts, with unknown values last in both directions', () => {
  assert.equal(order('closing'), 'bca');
  assert.equal(order('discount'), 'bac');
  assert.equal(order('bid-low'), 'bac');
  assert.equal(order('bid-high'), 'abc');
  assert.equal(order('bids'), 'abc');
  assert.equal(order('retail-high'), 'bac');
  assert.equal(order('retail-low'), 'abc');
  assert.equal(order('name'), 'cba');
  assert.equal(order('nonsense'), 'bca');
});

test('search needs every word, in any order or field', () => {
  const find = text => searchItems(items, text).map(i => i.id).join('');
  assert.equal(find('  '), 'abc');
  assert.equal(find('RACK thule'), 'a');
  assert.equal(find('dallas'), 'ac');
  assert.equal(find("baby's"), 'c');
  assert.equal(find('thule dyson'), '');
});
