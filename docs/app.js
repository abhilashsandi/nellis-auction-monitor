import { findItems, LOCATIONS, BABY_LABEL, OTHER_CATEGORY } from './search.js';
import { addBids, isOverLimit, percentOff, relayUrl } from './bids.js';
import { isSort, searchItems, sortItems } from './view.js';

const $ = id => document.getElementById(id);
const STORAGE_KEY = 'nellis-watchlist';
const money = new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' });
const clock = new Intl.DateTimeFormat('en-US', { weekday: 'short', hour: 'numeric', minute: '2-digit' });

let settings = loadSettings();
let items = null;        // null until the first successful run
let ranFor = null;       // products and location the results belong to
let filter = null;       // product whose results are shown, or null for all
let running = false;
let bidState = '';       // '', 'loading' or 'done'
let missingBids = 0;
let slowDown = false;
const collapsed = new Set(); // pickup locations you have closed

function loadSettings() {
  let saved = {};
  try { saved = JSON.parse(localStorage.getItem(STORAGE_KEY)) || {}; } catch { /* unreadable or blocked: use defaults */ }
  return {
    products: Array.isArray(saved.products)
      ? saved.products.filter(p => typeof p === 'string' && p.trim())
      : [],
    location: LOCATIONS.includes(saved.location) ? saved.location : LOCATIONS[0],
    baby: saved.baby === true,
    dealsOnly: saved.dealsOnly !== false,
    sort: isSort(saved.sort) ? saved.sort : 'closing',
    grouped: saved.grouped !== false,
  };
}

function save() {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(settings));
    return true;
  } catch {
    return false;
  }
}

function el(tag, props = {}, ...children) {
  const node = Object.assign(document.createElement(tag), props);
  node.append(...children);
  return node;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;
const stillOpen = () => (items || []).filter(item => item.closesAt > Date.now());
const hiddenByBid = item => settings.dealsOnly && isOverLimit(item);
const openItems = () => stillOpen().filter(item => !hiddenByBid(item));

// ---------- Watched products ----------

function say(text, undo) {
  $('list-message').replaceChildren(text);
  if (undo) $('list-message').append(' ', el('button', { type: 'button', className: 'link', textContent: 'Undo', onclick: undo }));
}

function change(products, text, undo) {
  settings.products = products;
  say(save() ? text : `${text} This browser is blocking storage, so the change will be lost when you close the page.`, undo);
  if (filter && filter !== BABY_LABEL && !products.includes(filter)) filter = null;
  render();
}

function removeProduct(product) {
  const before = [...settings.products];
  const index = before.indexOf(product);
  const position = [...$('products').children].findIndex(li => li.contains(document.activeElement));
  change(before.filter(p => p !== product), `Removed ${product}.`, () => {
    if (settings.products.some(p => p.toLowerCase() === product.toLowerCase())) return say(`${product} is already on your list.`);
    const restored = [...settings.products];
    restored.splice(index, 0, product);
    change(restored, `Put back ${product}.`);
  });
  const next = $('products').children[Math.min(Math.max(position, 0), settings.products.length - 1)];
  (next?.querySelector('.remove') || $('new-product')).focus({ preventScroll: true });
}

function renderProducts() {
  const counts = new Map();
  for (const item of openItems()) for (const p of item.products) counts.set(p, (counts.get(p) || 0) + 1);

  const tag = (product, removable) => {
    const searched = items && (ranFor.products.includes(product) || product === BABY_LABEL);
    const count = counts.get(product) || 0;
    const name = count
      ? el('button', { type: 'button', className: 'name', title: `Show only ${product}`, onclick: () => setFilter(filter === product ? null : product) },
          product, el('b', { textContent: count }))
      : el('span', { className: 'name', textContent: product });
    if (count) name.setAttribute('aria-pressed', String(filter === product));
    const li = el('li', { className: count ? 'tag hit' : searched ? 'tag none' : 'tag' }, name);
    if (removable) {
      const remove = el('button', { type: 'button', className: 'remove', textContent: '×', onclick: () => removeProduct(product) });
      remove.setAttribute('aria-label', `Remove ${product}`);
      li.append(remove);
    }
    return li;
  };

  // Products with matches come first, so a long list doesn't hide them.
  const ordered = [...settings.products].sort((a, b) => counts.has(b) - counts.has(a));
  $('products').replaceChildren(...ordered.map(p => tag(p, true)));
  if (counts.has(BABY_LABEL)) $('products').append(tag(BABY_LABEL, false));
  $('product-count').textContent = settings.products.length;
  $('copy').hidden = !settings.products.length;
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // The clipboard API is missing on http pages and can be blocked, so fall back to selecting the text.
    const box = el('textarea', { value: text, readOnly: true });
    box.style.cssText = 'position:fixed;top:0;opacity:0';
    document.body.append(box);
    box.select();
    const copied = document.execCommand('copy');
    box.remove();
    $('copy').focus({ preventScroll: true });
    return copied;
  }
}

$('copy').addEventListener('click', async () => {
  const { products } = settings;
  say(await copyText(products.join('\n'))
    ? `Copied ${plural(products.length, 'product')}. Paste them into the box above on any device.`
    : "Couldn't copy your list. Allow clipboard access for this page, then try again.");
});

$('add-form').addEventListener('submit', event => {
  event.preventDefault();
  const input = $('new-product');
  const have = new Set(settings.products.map(p => p.toLowerCase()));
  const added = [];
  let repeats = 0;
  for (const part of input.value.split(/[\n,]+/)) {
    const product = part.trim().replace(/\s+/g, ' ').slice(0, 80);
    if (!product) continue;
    if (have.has(product.toLowerCase())) { repeats++; continue; }
    have.add(product.toLowerCase());
    added.push(product);
  }
  if (!added.length) {
    if (repeats) say(repeats === 1 ? 'That product is already on your list.' : 'Those products are already on your list.');
    return;
  }
  input.value = '';
  const what = added.length === 1 ? added[0] : plural(added.length, 'product');
  const skipped = repeats ? ` Skipped ${plural(repeats, 'repeat')}.` : '';
  change([...added, ...settings.products], `Added ${what}.${skipped}${items ? ' Press Run to search again.' : ''}`);
});

$('new-product').addEventListener('keydown', event => {
  // Enter adds; Shift+Enter starts a new line.
  if (event.key === 'Enter' && !event.shiftKey && !event.isComposing) {
    event.preventDefault();
    $('add-form').requestSubmit();
  }
});

// ---------- Results ----------

function setFilter(product) {
  filter = product;
  render();
  $('results-title').focus({ preventScroll: true });
  $('results-title').scrollIntoView({ block: 'start' });
}

function timeLeft(closesAt) {
  const minutes = Math.floor((closesAt - Date.now()) / 60000);
  if (minutes < 1) return 'under a minute';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} hr ${minutes % 60} min`;
  return plural(Math.floor(minutes / 1440), 'day');
}

function bidText(item) {
  if (item.bid === undefined) return bidState === 'loading' ? 'Getting bid…' : 'Bid unavailable';
  return item.bidCount === 0 && item.bid === 0 ? 'No bids yet' : `${money.format(item.bid)} bid`;
}

function discountTier(item) {
  const off = percentOff(item);
  if (off === null) return 'Discount unknown';
  return off >= 80 ? '80% off or more' : off >= 60 ? '60% to 79% off' : 'Under 60% off';
}

function itemRow(item) {
  const photo = el('div', { className: 'photo' });
  if (item.photo) {
    const img = el('img', { src: item.photo, alt: '', loading: 'lazy', width: 88, height: 88 });
    img.addEventListener('error', () => img.remove());
    photo.append(img);
  }
  const facts = [item.condition];
  if (item.works === 'No') facts.push('Not working');
  if (item.missingParts === 'Yes') facts.push('Missing parts');
  const off = percentOff(item);
  return el('li', { className: 'item' },
    photo,
    el('div', { className: 'what' },
      el('a', { href: item.url, target: '_blank', rel: 'noopener noreferrer', textContent: item.title }),
      el('p', { textContent: facts.join(', ') }),
      el('p', { className: 'matched', textContent: `Matched ${item.products.join(', ')}` })),
    el('div', { className: 'numbers' },
      ...(relayUrl ? [el('strong', { className: 'bid', textContent: bidText(item) })] : []),
      ...(off && item.bid > 0 ? [el('span', { className: 'off', textContent: `${off}% off` })] : []),
      el(relayUrl ? 'span' : 'strong', { textContent: item.retail ? `${money.format(item.retail)} retail` : 'Retail price not listed' }),
      el('span', { className: item.closesAt - Date.now() < 3600e3 ? 'left soon' : 'left', textContent: `${timeLeft(item.closesAt)} left` }),
      el('span', { textContent: clock.format(item.closesAt) })));
}

function renderResults() {
  if (!items) {
    if (!running) {
      $('status').className = '';
      $('status').textContent = settings.products.length || settings.baby
        ? 'Press Run to search Nellis for everything on your list.'
        : 'Add the products you want to watch, then press Run.';
    }
    return;
  }
  const all = openItems();
  // Drop items that only matched products you have since removed.
  const kept = all.filter(item => item.products.some(p => p === BABY_LABEL || settings.products.includes(p)));
  const ofProduct = filter ? kept.filter(item => item.products.includes(filter)) : kept;
  const search = $('search').value.trim();
  const shown = sortItems(searchItems(ofProduct, search), $('sort').value);

  const hidden = stillOpen().filter(hiddenByBid).length;
  $('tools').hidden = !kept.length;
  $('deals-box').hidden = !relayUrl;
  $('clear-filter').hidden = !filter;
  if (!running) {
    $('status').className = '';
    $('status').textContent = !kept.length && hidden
      ? `Everything open near ${ranFor.location} is already bid up.`
      : !kept.length
      ? `Nothing on your list is open near ${ranFor.location} right now. New auctions open daily, so try again later or add a broader product name.`
      : search
        ? `${shown.length || 'None'} of ${plural(ofProduct.length, 'item')}${filter ? ` for ${filter}` : ''} match “${search}”.${shown.length ? '' : ' Try fewer words, or add it to your watched products and press Run.'}`
      : filter
        ? `${plural(shown.length, 'item')} for ${filter} near ${ranFor.location}.`
        : `${plural(shown.length, 'item')} near ${ranFor.location}, checked at ${ranFor.time}.`;
    if (bidState === 'loading') $('status').textContent += ' Getting current bids…';
    else if (relayUrl) {
      if (hidden) $('status').textContent += ` Hid ${hidden} with a bid of 33% of retail or more.`;
      if (missingBids) {
        $('status').textContent += missingBids === items.length
          ? " Current bids didn't load."
          : ` Couldn't get the bid for ${plural(missingBids, 'item')}.`;
        $('status').textContent += slowDown
          ? ' Nellis is limiting requests, so wait a few minutes before you press Run again.'
          : ' Open an item to see its bid.';
      }
    }
  }

  const places = [...groupBy(shown, item => item.place || 'Other')].sort(([a], [b]) => a.localeCompare(b));
  $('places').hidden = places.length < 2;
  $('places').replaceChildren(...places.map(([place, group], i) =>
    el('button', { type: 'button', onclick: () => jumpTo(i) }, place, el('b', { textContent: group.length }))));
  $('items').replaceChildren(...places.map(([place, group], i) => placeSection(place, group, i)));
}

function placeSection(place, group, i) {
  const open = !collapsed.has(place);
  const toggle = el('button', { type: 'button', id: `place-${i}`, onclick: () => setOpen(section, place, collapsed.has(place)) },
    `${place} pickup`, el('span', { textContent: plural(group.length, 'item') }));
  toggle.dataset.place = place;
  toggle.setAttribute('aria-expanded', String(open));
  toggle.setAttribute('aria-controls', `place-items-${i}`);
  const categories = settings.grouped
    ? [...groupBy(group, item => item.category)]
        .sort(([a], [b]) => (a === OTHER_CATEGORY) - (b === OTHER_CATEGORY) || a.localeCompare(b))
    : [['', group]];
  const body = el('div', { id: `place-items-${i}`, hidden: !open }, ...categories.flatMap(([name, rows]) => [
    ...(name ? [el('h4', {}, name, el('span', { textContent: rows.length }))] : []),
    ...($('sort').value === 'discount'
      ? [...groupBy(rows, discountTier)].flatMap(([tier, inTier]) => [
          el('h5', { textContent: tier }), el('ul', { className: 'list' }, ...inTier.map(itemRow))])
      : [el('ul', { className: 'list' }, ...rows.map(itemRow))]),
  ]));
  const section = el('section', { className: 'place' }, el('h3', {}, toggle), body);
  return section;
}

function setOpen(section, place, open) {
  if (open) collapsed.delete(place); else collapsed.add(place);
  section.querySelector('h3 button').setAttribute('aria-expanded', String(open));
  section.lastElementChild.hidden = !open;
  // Collapsing from partway down would otherwise leave you somewhere else on the page.
  if (section.getBoundingClientRect().top < 0) section.scrollIntoView({ block: 'start' });
}

function groupBy(list, keyOf) {
  const groups = new Map();
  for (const item of list) {
    const key = keyOf(item);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(item);
  }
  return groups;
}

function jumpTo(index) {
  const toggle = $(`place-${index}`);
  const section = toggle.closest('section');
  setOpen(section, toggle.dataset.place, true);
  toggle.focus({ preventScroll: true });
  section.scrollIntoView({ block: 'start' });
}

function render() {
  renderProducts();
  renderResults();
}

/** Redraws without losing your place if you had tabbed to a location heading or an item. */
function renderKeepingFocus() {
  const { href, dataset: { place } } = document.activeElement;
  render();
  const again = place
    ? [...document.querySelectorAll('[data-place]')].find(b => b.dataset.place === place)
    : href && [...document.querySelectorAll('.what a')].find(a => a.href === href);
  if (again) again.focus({ preventScroll: true });
}

async function run() {
  if (running) return;
  if (!settings.products.length && !settings.baby) {
    $('status').textContent = 'Your list is empty. Add a product to search for.';
    $('new-product').focus();
    return;
  }
  running = true;
  const wanted = { products: [...settings.products], location: settings.location };
  $('run').disabled = true;
  $('run').textContent = 'Searching…';
  $('status').className = '';
  $('status').textContent = `Searching near ${wanted.location}…`;
  try {
    const found = await findItems({ ...wanted, includeBaby: settings.baby });
    items = found;
    ranFor = { ...wanted, time: new Date().toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }) };
    filter = null;
    running = false;
    missingBids = 0;
    slowDown = false;
    bidState = relayUrl && found.length ? 'loading' : '';
    render();
    if (matchMedia('(max-width: 859px)').matches) $('results-title').scrollIntoView({ block: 'start' });
    if (bidState) {
      ({ missing: missingBids, slowDown } = await addBids(found, wanted));
      bidState = 'done';
      renderKeepingFocus();
    }
  } catch (error) {
    console.error(error);
    $('status').className = 'error';
    $('status').textContent = `The search didn't finish. ${navigator.onLine ? 'Nellis may be busy or may have changed its search. Try again in a minute.' : 'You appear to be offline. Reconnect, then press Run.'}`;
  } finally {
    running = false;
    $('run').disabled = false;
    $('run').textContent = 'Run';
  }
}

// ---------- Start ----------

$('location').append(...LOCATIONS.map(name => el('option', { value: name, textContent: name })));
$('location').value = settings.location;
$('baby').checked = settings.baby;
$('location').addEventListener('change', () => { settings.location = $('location').value; save(); });
$('baby').addEventListener('change', () => { settings.baby = $('baby').checked; save(); if (!items) renderResults(); });
if (!relayUrl) for (const option of $('sort').querySelectorAll('[data-needs-bids]')) option.remove();
$('sort').value = settings.sort;
if (!$('sort').value) $('sort').value = 'closing';
$('sort').addEventListener('change', () => { settings.sort = $('sort').value; save(); renderResults(); });
$('grouped').checked = settings.grouped;
$('grouped').addEventListener('change', () => { settings.grouped = $('grouped').checked; save(); renderResults(); });
$('search').addEventListener('input', renderResults);
$('deals').checked = settings.dealsOnly;
$('deals').addEventListener('change', () => { settings.dealsOnly = $('deals').checked; save(); render(); });
if (!relayUrl) {
  $('bid-note').textContent = "Nellis doesn't share current bids with other sites, so open an item to see its bid.";
}
$('clear-filter').addEventListener('click', () => setFilter(null));
$('run').addEventListener('click', run);
setInterval(() => {
  // Keep times current, but never rebuild a row someone is tabbing through.
  if (!items || running) return;
  const focused = document.activeElement;
  if (!focused.dataset.place && ($('items').contains(focused) || $('products').contains(focused) || $('places').contains(focused))) return;
  renderKeepingFocus();
}, 30000);
render();
