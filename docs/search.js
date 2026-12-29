// Searching and filtering. No page code in here, so it also runs under Node for tests.

// Nellis Auction's public, search-only key: its own site sends this to every visitor.
const APP_ID = 'GL1QVP8R29';
const SEARCH_KEY = 'd22f83c614aa8eda28fa9eadda0d07b9';
const INDEX = 'nellisauction-prd';
const ENDPOINT = `https://${APP_ID.toLowerCase()}-dsn.algolia.net/1/indexes/*/queries`;
const MAX_QUERIES_PER_REQUEST = 50;

export const LOCATIONS = [
  'Dallas, TX', 'Houston, TX', 'Las Vegas, NV', 'Phoenix, AZ', 'Philadelphia, PA', 'Denver, CO',
];
export const BABY_LABEL = 'Top baby items';

const NEGATIVE_KEYWORDS = [
  'toy', 'turtles', 'figure', 'costume', 'pacifier', 'bottle', 'nipple', 'shirt',
  'pants', 'clothes', 'shoes', 'diaper', 'wipes', 'action figure', 'megazord',
];

const FIRE_PIT_PARTS =
  /\b(wheel kit|gas log|ignitor|burn pot|spark screen|glass wind guard|poker|tongs|heat deflector|pit ring|ring liner|pit liner)\b/;

export const OTHER_CATEGORY = 'Other finds';

// Same categories and order as nellis_action.py; the first match wins. Words match from
// their start, so "tent" doesn't match "content". "car" must be a whole word, not "carpet".
const CATEGORIES = [
  ['Bikes', 'bike|bicycle|thule|kuat|yakima|shotgun|retrospec|burley|hamax|allen|instep'],
  ['Car seats', 'fit360|revolve360|emme 360|one4life|onefit|car seat|nuna|gracco|graco'],
  ['Baby', 'chicco|uppababy|minu|joolz|bugaboo|ergobaby|stroller|baby|babies|crib|toy organizer|bed rail|brezza|warmer|toddler|child proof'],
  ['Car', 'dash cam|highlander|pacifica|cars?\\b'],
  ['Phone and electronics', 'pixel|power bank|phone|power strip|cable management|router'],
  ['Camping', 'camping|yeti|sleeping bag|coleman|igloo|tents?\\b|wagon'],
  ['Holiday and seasonal', 'christmas|new year'],
  ['Home and outdoor', 'ninja|dyson|eufy|giraffe|greenworks|fire pit|fire table|carpet cleaner|cleaner|outlet cover|outlet box'],
].map(([name, keys]) => [name, new RegExp(`\\b(?:${keys})`)]);

export function categoryOf(title, products = []) {
  const text = normalize([...products, title].join(' | '));
  return CATEGORIES.find(([, pattern]) => pattern.test(text))?.[0] ?? OTHER_CATEGORY;
}

const normalize = text => String(text ?? '').toLowerCase().replace(/[\u2018\u2019]/g, "'");
const words = text => normalize(text).split(/\s+/).filter(Boolean);

function isFirePitAccessory(t) {
  if (/\b(kindle|tablet|tablets)\b/.test(t) || FIRE_PIT_PARTS.test(t)) return true;
  if (!/\b(cover|mat)\b/.test(t) || /\bwith (cover|mat)\b/.test(t)) return false;
  if (/\bfire pit (cover|mat)\b/.test(t) || /\b(cover|mat) for\b/.test(t)) return true;
  return !['table', 'burner', 'btu', 'stove', 'wood burning', 'propane', 'gas'].some(k => t.includes(k));
}

/** Same exclusions as nellis_action.py, except a word you put in the product name is never excluded. */
export function isExcluded(title, product = '') {
  let t = normalize(title);
  const wanted = words(product);
  if (t.includes('carpet') && t.includes('cleaner')) {
    const blocked = ['pet', 'portable'].filter(w => !wanted.includes(w));
    if (blocked.some(w => new RegExp(`\\b${w}\\b`).test(t))) return true;
  }
  const wantsAccessory = wanted.some(w => ['cover', 'mat'].includes(w)) || FIRE_PIT_PARTS.test(normalize(product));
  if (!wantsAccessory && t.includes('fire') && (t.includes('pit') || t.includes('table')) && isFirePitAccessory(t)) {
    return true;
  }
  t = t.replaceAll('toy organizer', '').replaceAll('toyota', '');
  if (t.includes('warmer')) t = t.replaceAll('bottle', '');
  const singular = w => w.replace(/s$/, '');
  const wantedForms = new Set(wanted.map(singular));
  return NEGATIVE_KEYWORDS.some(k => t.includes(k) && !words(k).every(w => wantedForms.has(singular(w))));
}

/** Every word of the product must appear in the title. */
export function titleMatches(title, product) {
  const t = normalize(title);
  const w = words(product);
  return w.length > 0 && w.every(word => t.includes(word));
}

export const hasGoodGrade = hit =>
  normalize(hit['Item Condition']) !== 'used' &&
  normalize(hit['Is Damaged']) !== 'yes' &&
  normalize(hit['Is Functional']) !== 'untested';

function toItem(hit) {
  const title = hit['Lead Description'] || 'Untitled item';
  const slug = title.replace(/[^a-zA-Z0-9]+/g, '-').replace(/^-|-$/g, '') || 'item';
  const photo = String(hit.Photo ?? '');
  return {
    id: String(hit.objectID),
    title,
    url: `https://www.nellisauction.com/p/${slug}/${encodeURIComponent(hit.objectID)}`,
    photo: photo.startsWith('https://') ? photo : '',
    retail: Number(hit['Suggested Retail']) || 0,
    closesAt: Number(hit['Time Remaining']) * 1000,
    place: hit['Location Name'] || '',
    condition: hit['Item Condition'] || 'Unknown',
    works: hit['Is Functional'] || 'Unknown',
    missingParts: hit['Missing Parts'] || 'Unknown',
    products: [],
  };
}

function buildParams({ query, location, now, category }) {
  const facetFilters = [`Shopping Location:${location}`];
  if (category) facetFilters.push(`Taxonomy Level 1:${category}`);
  return new URLSearchParams({
    query,
    hitsPerPage: '1000',
    facetFilters: JSON.stringify(facetFilters),
    numericFilters: JSON.stringify([`Time Remaining>${Math.floor(now / 1000)}`]),
    attributesToRetrieve: JSON.stringify([
      'Lead Description', 'Suggested Retail', 'Time Remaining', 'Location Name', 'Photo',
      'Item Condition', 'Is Functional', 'Is Damaged', 'Missing Parts',
    ]),
    attributesToHighlight: '[]',
  }).toString();
}

async function runQueries(paramsList, fetchFn) {
  const batches = [];
  for (let i = 0; i < paramsList.length; i += MAX_QUERIES_PER_REQUEST) {
    batches.push(paramsList.slice(i, i + MAX_QUERIES_PER_REQUEST));
  }
  const answers = await Promise.all(batches.map(async batch => {
    const response = await fetchFn(ENDPOINT, {
      method: 'POST',
      headers: { 'X-Algolia-API-Key': SEARCH_KEY, 'X-Algolia-Application-Id': APP_ID },
      body: JSON.stringify({ requests: batch.map(params => ({ indexName: INDEX, params })) }),
      signal: AbortSignal.timeout(20000),
    });
    if (!response.ok) throw new Error(`Nellis search answered with error ${response.status}`);
    return (await response.json()).results;
  }));
  return answers.flat();
}

/** Returns matching open auctions, soonest to close first. item.products lists every product it matched. */
export async function findItems({ products, location, includeBaby, now = Date.now(), fetchFn = fetch }) {
  const paramsList = products.map(query => buildParams({ query, location, now }));
  if (includeBaby) paramsList.push(buildParams({ query: '', location, now, category: 'Baby' }));
  if (!paramsList.length) return [];
  const results = await runQueries(paramsList, fetchFn);

  const found = new Map();
  const add = (hit, label) => {
    const id = String(hit.objectID);
    if (!found.has(id)) found.set(id, toItem(hit));
    found.get(id).products.push(label);
  };

  products.forEach((product, i) => {
    for (const hit of results[i].hits) {
      const title = hit['Lead Description'];
      if (titleMatches(title, product) && !isExcluded(title, product) && hasGoodGrade(hit)) add(hit, product);
    }
  });

  if (includeBaby) {
    // Same rule as the email: the four priciest not already found, plus anything at $300 or more.
    results[products.length].hits
      .filter(hit => !found.has(String(hit.objectID)) && hasGoodGrade(hit) && !isExcluded(hit['Lead Description']))
      .sort((a, b) => (b['Suggested Retail'] || 0) - (a['Suggested Retail'] || 0))
      .filter((hit, i) => i < 4 || hit['Suggested Retail'] >= 300)
      .forEach(hit => add(hit, BABY_LABEL));
  }
  for (const item of found.values()) item.category = categoryOf(item.title, item.products);
  return [...found.values()].sort((a, b) => a.closesAt - b.closesAt);
}
