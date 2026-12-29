// Searching and sorting items that are already on the page. No page code, so it also runs in tests.
import { percentOff } from './bids.js';

// Each sort gives a value (undefined when unknown, which always goes last) and a direction.
const SORTS = {
  closing: [item => item.closesAt, 1],
  discount: [item => percentOff(item) ?? undefined, -1],
  'bid-low': [item => item.bid, 1],
  'bid-high': [item => item.bid, -1],
  bids: [item => (item.bid === undefined ? undefined : item.bidCount), -1],
  'retail-high': [item => item.retail || undefined, -1],
  'retail-low': [item => item.retail || undefined, 1],
  name: [item => item.title, 1],
};

export const isSort = name => Object.hasOwn(SORTS, name);

export function sortItems(items, name) {
  const [valueOf, direction] = SORTS[isSort(name) ? name : 'closing'];
  return [...items].sort((a, b) => {
    const x = valueOf(a);
    const y = valueOf(b);
    if (x === undefined || y === undefined) return (x === undefined) - (y === undefined) || a.closesAt - b.closesAt;
    const order = typeof x === 'string' ? x.localeCompare(y, 'en', { sensitivity: 'base', numeric: true }) : x - y;
    return order * direction || a.closesAt - b.closesAt;
  });
}

/** Keeps items containing every typed word in their title, category, pickup location or matched products. */
export function searchItems(items, text) {
  const plain = value => value.toLowerCase().replace(/[\u2018\u2019]/g, "'");
  const words = plain(text).split(/\s+/).filter(Boolean);
  if (!words.length) return items;
  return items.filter(item => {
    const haystack = plain([item.title, item.category, item.place, ...item.products].join(' '));
    return words.every(word => haystack.includes(word));
  });
}
