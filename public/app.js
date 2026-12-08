// Customer ordering site: menu, item choices, cart and checkout.
import { api, esc, money, store } from '/shared.js';
import { formatTime, hoursText, noticeText, t, translatePage } from '/i18n.js';

translatePage();

// Anonymous visit counting for the owner's dashboard: no cookies, nothing about the customer.
// "src" lets a link say where it was shared, for example volcanostreetfood.com/?src=insta
function track(kind, page = '') {
  try {
    const app = window.matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
    const body = JSON.stringify({
      kind,
      page,
      referrer: kind === 'view' ? document.referrer : '',
      src: new URLSearchParams(location.search).get('src') || '',
      lang: document.documentElement.lang,
      app,
    });
    const blob = new Blob([body], { type: 'application/json' });
    if (!navigator.sendBeacon || !navigator.sendBeacon('/api/visit', blob)) {
      fetch('/api/visit', { method: 'POST', headers: { 'content-type': 'application/json' }, body, keepalive: true }).catch(() => {});
    }
  } catch {
    /* counting must never get in the way of ordering */
  }
}

// ---------- where the customer orders: downstairs or the rooftop ----------

// "street" is Volcano Street Food (downstairs). "rooftop" is Volcano Experience, the sushi rooftop.
// The choice is in the address (?venue=rooftop), so the rooftop QR code opens straight on the sushi menu.
const VENUES = {
  street: { logo: '/img/logo.png', logoAlt: 'Volcano Street Food', title: 'Volcano Street Food | Order for pickup' },
  rooftop: { logo: '/img/logo-experience.webp', logoAlt: 'Volcano Experience', title: 'Volcano Experience | Rooftop sushi' },
};
let venue = new URLSearchParams(location.search).get('venue') === 'rooftop' ? 'rooftop' : 'street';

// Each venue keeps its own cart and last order, so sushi and burgers never mix in one order.
// Name and phone are shared.
const keyFor = (base) => (venue === 'rooftop' ? `${base}_rooftop` : base);
const CART_KEY = () => keyFor('volcano_cart_v1');
const CUSTOMER_KEY = 'volcano_customer_v1';
const LAST_ORDER_KEY = () => keyFor('volcano_last_order_v1');
const LAST_CART_KEY = () => keyFor('volcano_last_cart_v1');
const menuUrl = () => (venue === 'rooftop' ? '/api/menu?venue=rooftop' : '/api/menu');

const $ = (id) => document.getElementById(id);
const state = { menu: [], items: new Map(), specials: [], upcoming: [], info: null, availability: null, cart: store.get(CART_KEY(), []), section: null };

// Logo, wording and colours for the chosen venue.
function applyVenue() {
  const v = VENUES[venue];
  document.body.dataset.venue = venue;
  document.title = v.title;
  const logo = document.querySelector('.hero .logo');
  logo.src = v.logo;
  logo.alt = v.logoAlt;
  // Each venue has its own motto.
  $('hero-title').innerHTML = venue === 'rooftop' ? 'Premium flavors.<br>Street energy.' : 'Eruption of flavors';
  $('hero-sub').textContent = t(venue === 'rooftop' ? 'rooftop.sub' : 'hero.sub');
  $('about-1').textContent = t(venue === 'rooftop' ? 'rooftop.about_1' : 'foot.about_1');
  $('copyright').textContent = `© 2026 ${v.logoAlt}`;
  $('about-2').textContent = t(venue === 'rooftop' ? 'rooftop.about_2' : 'foot.about_2');
  for (const button of document.querySelectorAll('[data-venue]')) button.setAttribute('aria-pressed', String(button.dataset.venue === venue));
  updateFire();
}

// Live fire in the rooftop header (fire.js). Street Food keeps its drawn lava drip.
// The drawn flames in the CSS stay underneath until the live fire is running.
let header = { venue: null, stop: null };
function updateFire() {
  if (header.venue === venue) return;
  const drip = document.querySelector('.drip');
  if (typeof header.stop === 'function') header.stop();
  drip.classList.remove('is-burning', 'is-live');
  const mine = { venue, stop: null };
  header = mine;
  if (venue !== 'rooftop') return;
  import('/fire.js')
    .then((m) => m.startFire)
    .then((start) => {
      if (header !== mine) return; // switched again while loading
      mine.stop = start(drip);
      drip.classList.add('is-live', 'is-burning');
    })
    .catch(() => {
      /* the drawn drip or flames stay as they are */
    });
}

function switchVenue(next) {
  if (next === venue) return;
  venue = next;
  const url = new URL(location.href);
  if (venue === 'rooftop') url.searchParams.set('venue', 'rooftop');
  else url.searchParams.delete('venue');
  url.hash = '';
  history.replaceState(null, '', url);
  state.cart = store.get(CART_KEY(), []);
  state.section = null;
  state.menu = [];
  state.specials = [];
  $('spotlight').hidden = true;
  document.body.classList.remove('has-special');
  applyVenue();
  $('menu').setAttribute('aria-busy', 'true');
  $('menu').innerHTML = `<p class="loading">${t('menu.loading')}</p>`;
  $('cats').innerHTML = '';
  track('view', venue === 'rooftop' ? 'rooftop' : 'menu');
  load();
}

document.querySelector('.venues').addEventListener('click', (event) => {
  const button = event.target.closest('[data-venue]');
  if (button) switchVenue(button.dataset.venue);
});
applyVenue();
track('view', venue === 'rooftop' ? 'rooftop' : 'menu');

// The server sends the real sections. "Popular" is added in front when there are best sellers to show.
function withPopular(menu, popular) {
  const byId = new Map(menu.flatMap((c) => c.items).map((i) => [i.id, i]));
  const items = (popular || []).map((id) => byId.get(id)).filter(Boolean);
  if (items.length < 3) return menu;
  return [{ slug: 'popular', name: t('menu.popular'), note: t('menu.popular_note'), items }, ...menu];
}

// ---------- loading ----------

async function load() {
  const asked = venue;
  try {
    const data = await api(menuUrl());
    // The customer switched venue while this was loading: that load takes over.
    if (asked !== venue) return;
    state.menu = withPopular(data.menu, data.popular);
    state.info = data.info;
    state.availability = data.availability;
    state.items = new Map();
    for (const cat of data.menu) for (const item of cat.items) state.items.set(item.id, item);
    state.specials = [...state.items.values()].filter(isSpecial);
    state.upcoming = data.upcoming || [];
    // Drop cart lines whose item or options have left the menu.
    state.cart = state.cart.filter((line) => {
      const item = state.items.get(line.item_id);
      if (!item) return false;
      const ids = new Set(item.groups.flatMap((g) => g.options.map((o) => o.id)));
      return line.option_ids.every((id) => ids.has(id));
    });
    saveCart();
    renderPage();
  } catch (err) {
    $('menu').innerHTML = `<p class="loading">${esc(err.message)} <button class="link" id="retry" type="button">${t('menu.retry')}</button></p>`;
    $('retry').addEventListener('click', load);
  }
}

function renderPage() {
  const { availability: avail, info } = state;

  const status = $('status');
  status.textContent = avail.can_order ? noticeText(avail) : avail.open_now ? t('status.orders_closed') : t('status.closed_now');
  status.classList.toggle('is-open', avail.can_order && avail.open_now);

  const notice = $('notice');
  notice.hidden = avail.can_order && avail.open_now;
  notice.textContent = noticeText(avail);

  const tel = `tel:${info.phone.replace(/[^\d+]/g, '')}`;
  for (const id of ['phone-link', 'foot-phone']) {
    $(id).href = tel;
    $(id).textContent = info.phone;
  }

  const today = new Date().toLocaleDateString('en-US', { weekday: 'long', timeZone: 'America/Curacao' });
  $('hours').innerHTML = info.hours
    .map((h) => `<dt class="${h.name === today ? 'is-today' : ''}">${t(`day.${h.day}`)}</dt><dd class="${h.name === today ? 'is-today' : ''}">${hoursText(h)}</dd>`)
    .join('');

  const todayHours = info.hours.find((h) => h.name === today);
  $('hero-hours').textContent = todayHours && todayHours.open != null ? t('hero.today', { hours: hoursText(todayHours) }) : t('hero.closed_today');
  // The kitchen sets the wait time, so this is what customers can really expect right now.
  const wait = $('hero-wait');
  wait.hidden = !(avail.can_order && avail.open_now);
  wait.textContent = t(venue === 'rooftop' ? 'rooftop.wait' : 'hero.wait', { n: info.prep_minutes });

  // The menu shows one section at a time. Which one is open is kept in the
  // address (#tacos), so a shared link or the back button lands on the same section.
  renderSpotlight();
  const wanted = state.section || location.hash.slice(1);
  state.section = (state.menu.find((c) => c.slug === wanted) || state.menu[0]).slug;
  renderSection();
  renderCartBar();
  renderTracker();
}

function renderSection() {
  const cat = state.menu.find((c) => c.slug === state.section);
  $('cats').innerHTML = state.menu
    .map(
      (c) =>
        `<button type="button" role="tab" id="tab-${c.slug}" data-section="${c.slug}" class="${isSpecialsSection(c) ? 'is-special' : ''}" aria-selected="${c.slug === cat.slug}" aria-controls="menu">${esc(c.name)}</button>`
    )
    .join('');
  const main = $('menu');
  main.setAttribute('aria-busy', 'false');
  main.setAttribute('aria-labelledby', `tab-${cat.slug}`);
  main.innerHTML = `
    <section class="section">
      <h2>${esc(cat.name)}</h2>
      ${cat.note ? `<p class="section-note">${esc(cat.note)}</p>` : ''}
      ${
        isSpecialsSection(cat)
          ? `<div class="specials">${cat.items.map((item) => specialCard(item)).join('')}</div>${comingUp()}`
          : `<ul class="items">${cat.items.map(itemRow).join('')}</ul>`
      }
    </section>`;
  tickSpecials();
  // Keep the open tab in view inside the tab bar, without moving the page.
  const bar = $('cats');
  const tab = $(`tab-${cat.slug}`);
  bar.scrollLeft = tab.offsetLeft - (bar.clientWidth - tab.offsetWidth) / 2;
}

function openSection(slug, { fromHistory = false } = {}) {
  if (!state.menu.some((c) => c.slug === slug) || slug === state.section) return;
  state.section = slug;
  renderSection();
  if (!fromHistory) history.pushState(null, '', `#${slug}`);
  // Start the new section at its top, just under the tab bar.
  // (The tab bar sticks to the top of the screen, so its resting place is measured from the menu.)
  const top = Math.max(0, Math.round($('menu').getBoundingClientRect().top + scrollY - $('cats').offsetHeight));
  if (scrollY > top) scrollTo(0, top);
}

$('cats').addEventListener('click', (event) => {
  const tab = event.target.closest('[data-section]');
  if (tab) openSection(tab.dataset.section);
});

// Left and right arrow keys move between tabs.
$('cats').addEventListener('keydown', (event) => {
  if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return;
  const index = state.menu.findIndex((c) => c.slug === state.section);
  const next = state.menu[(index + (event.key === 'ArrowRight' ? 1 : -1) + state.menu.length) % state.menu.length];
  openSection(next.slug);
  $(`tab-${next.slug}`).focus();
  event.preventDefault();
});

window.addEventListener('popstate', () => {
  if (!state.menu.length) return;
  const slug = location.hash.slice(1);
  const known = state.menu.some((c) => c.slug === slug);
  openSection(known ? slug : state.menu[0].slug, { fromHistory: true });
});

// ---------- specials ----------
// A special is a dish sold only on certain weekdays (days) or until a date (ends_on).
// It gets a poster of its own: big photo, price sticker and a burning fuse that shows
// how much time is left to order it.

const isSpecial = (item) => !!(item.days || item.ends_on);
const isSpecialsSection = (cat) => /(^|-)specials$/.test(cat.slug);

// The clock in Curaçao (UTC-4 all year), whatever the phone is set to.
function curacaoNow() {
  const d = new Date(Date.now() - 240 * 60_000);
  return { weekday: d.getUTCDay(), minutes: d.getUTCHours() * 60 + d.getUTCMinutes(), date: d.toISOString().slice(0, 10) };
}

const duration = (minutes) => (minutes >= 60 ? t('special.hm', { h: Math.floor(minutes / 60), m: minutes % 60 }) : t('special.m', { m: Math.max(1, minutes) }));

// What the fuse says for this special right now: the wording and how much of the fuse is left (0 to 1).
function specialClock(item) {
  const now = curacaoNow();
  const hours = (state.info.hours || []).find((h) => h.day === now.weekday);
  const open = hours && hours.open != null ? hours.open : null;
  const close = hours && hours.close != null ? hours.close : null;
  const daysLeft = item.ends_on ? Math.round((Date.parse(item.ends_on) - Date.parse(now.date)) / 86_400_000) : 0;
  if (!item.days && daysLeft > 0) {
    return { text: daysLeft === 1 ? t('special.day_left') : t('special.days_left', { n: daysLeft }), left: Math.min(1, (daysLeft + 1) / 21) };
  }
  // Sold today only (a day special, or the last day of a dated one): the fuse burns through tonight's opening hours.
  if (open == null) return { text: '', left: 1 };
  if (now.minutes < open) return { text: t('special.tonight', { time: formatTime(open) }), left: 1 };
  if (now.minutes >= close) return { text: '', left: 0.04 };
  const left = close - now.minutes;
  return { text: t(item.days ? 'special.left_today' : 'special.last_day', { time: duration(left) }), left: Math.max(0.04, left / (close - open)) };
}

function specialCard(item, { lead = false } = {}) {
  const clock = specialClock(item);
  const [, amount] = money(item.from_cents).split(' ');
  const photo = item.photo
    ? `<span class="special-photo"><img src="${esc(item.photo.large)}" alt="" ${lead ? 'fetchpriority="high"' : 'loading="lazy"'}></span>`
    : '';
  return `
    <button class="special ${item.photo ? '' : 'no-photo'} ${item.available ? '' : 'is-out'}" type="button" data-item="${item.id}" data-special="${item.id}" ${item.available ? '' : 'disabled'}>
      ${photo}
      <span class="special-sticker" aria-hidden="true">${item.available ? `<b class="${amount.length > 3 ? 'is-long' : ''}">${esc(amount)}</b><small>XCG</small>` : `<small>${t('menu.sold_out')}</small>`}</span>
      <span class="special-body">
        <span class="special-tag">${t(item.days ? 'special.today' : 'special.limited')}</span>
        <span class="special-name">${esc(item.name)}</span>
        ${item.description ? `<span class="special-desc">${esc(item.description)}</span>` : ''}
        <span class="visually-hidden">${money(item.from_cents)}.</span>
        <span class="fuse" aria-hidden="true"><span class="fuse-spark"><i></i><i></i><i></i></span></span>
        <span class="special-foot">
          <span class="special-left" data-left>${esc(clock.text)}</span>
          ${item.available ? `<span class="special-cta">${t('special.cta')}</span>` : ''}
        </span>
      </span>
    </button>`;
}

// The other days' specials, as a row to look forward to. They cannot be ordered today.
function comingUp() {
  if (!state.upcoming.length) return '';
  return `
    <div class="coming">
      <h3>${t('special.coming')}</h3>
      <ul>${state.upcoming
        .map(
          (u) => `
        <li>
          ${u.photo ? `<img src="${esc(u.photo.small)}" alt="" loading="lazy" width="84" height="84">` : ''}
          <span><b>${u.days_ahead === 1 ? t('special.tomorrow') : t(`day.${u.weekday}`)}</b>${esc(u.name)}<em>${money(u.price_cents)}</em></span>
        </li>`
        )
        .join('')}</ul>
    </div>`;
}

// The special takes the place of the big photo at the top of the page.
function renderSpotlight() {
  const host = $('spotlight');
  const lead = state.specials.find((i) => i.available) || state.specials[0];
  document.body.classList.toggle('has-special', !!lead);
  host.hidden = !lead;
  host.innerHTML = lead ? specialCard(lead, { lead: true }) : '';
}

// Keeps the countdown and the fuse of every special on screen up to date.
function tickSpecials() {
  for (const card of document.querySelectorAll('[data-special]')) {
    const item = state.items.get(Number(card.dataset.special));
    if (!item) continue;
    const clock = specialClock(item);
    card.querySelector('[data-left]').textContent = clock.text;
    card.querySelector('.fuse').style.setProperty('--left', clock.left);
  }
}
setInterval(tickSpecials, 30_000);

$('spotlight').addEventListener('click', (event) => {
  const card = event.target.closest('[data-item]');
  if (card) openItem(Number(card.dataset.item));
});

function itemRow(item) {
  const price = `${item.has_price_range ? `<small>${t('menu.from')}</small> ` : ''}${money(item.from_cents)}`;
  const photo = item.photo ? `<img class="item-photo" src="${esc(item.photo.small)}" alt="" loading="lazy" width="100" height="100">` : '';
  return `
    <li>
      <button class="item ${item.available ? '' : 'is-out'}" type="button" data-item="${item.id}" ${item.available ? '' : 'disabled'}>
        <span class="item-body">
          <span class="item-name">${esc(item.name)}</span>
          ${item.description ? `<span class="item-desc">${esc(item.description)}</span>` : ''}
          <span class="item-price">${item.available ? price : `<span class="badge">${t('menu.sold_out')}</span>`}</span>
        </span>
        <span class="item-side">${photo}<span class="item-add" aria-hidden="true">+</span></span>
      </button>
    </li>`;
}

// ---------- item dialog ----------

const itemDialog = $('item-dialog');
let draft = null;

function openItem(id) {
  const item = state.items.get(id);
  if (!item || !item.available) return;
  track('dish', String(id));
  draft = { item, quantity: 1, chosen: new Set() };

  const groups = item.groups
    .map((g) => {
      const single = g.max === 1 && g.min === 1;
      const rule = g.min === 0 ? t('item.optional') : g.max > 1 ? t('item.choose_n', { n: g.max }) : t('item.choose_one');
      return `
        <fieldset class="group" data-group="${g.id}">
          <legend>${esc(g.name)} <span class="group-rule">${rule}</span></legend>
          ${g.options
            .map(
              (o) => `
            <label class="choice ${o.available ? '' : 'is-out'}">
              <input type="${single ? 'radio' : 'checkbox'}" name="g${g.id}" value="${o.id}" ${o.available ? '' : 'disabled'}>
              <span>${esc(o.name)}${o.available ? '' : ` ${t('menu.sold_out_short')}`}</span>
              ${choicePrice(item, g, o)}
            </label>`
            )
            .join('')}
        </fieldset>`;
    })
    .join('');

  const close = `<button class="sheet-close" type="button" data-close aria-label="${t('item.close')}">×</button>`;
  itemDialog.innerHTML = `
    <div class="sheet-scroll">
      ${item.photo ? `<div class="sheet-photo-wrap"><img class="sheet-photo ${/\/img\/drink-/.test(item.photo.large) ? 'is-packshot' : ''}" src="${esc(item.photo.large)}" alt="${esc(item.name)}">${close}</div>` : ''}
      <div class="sheet-head"><h2 id="item-title">${esc(item.name)}</h2>${item.photo ? '' : close}</div>
      ${item.description ? `<p class="sheet-desc">${esc(item.description)}</p>` : ''}
      ${groups}
      <div class="field">
        <label for="item-note">${t('item.note')} <span class="hint">${t('item.optional')}</span></label>
        <input id="item-note" maxlength="120" placeholder="${t('item.note_example')}" autocomplete="off">
      </div>
    </div>
    <div class="sheet-foot">
      <div class="qty" role="group" aria-label="${t('item.quantity')}">
        <button type="button" data-qty="-1" aria-label="${t('item.less')}">−</button>
        <output id="item-qty" aria-live="polite">1</output>
        <button type="button" data-qty="1" aria-label="${t('item.more')}">+</button>
      </div>
      <button class="btn btn-primary" type="button" id="item-add"></button>
    </div>`;
  updateDraft();
  itemDialog.showModal();
}

// Required groups show the full price per choice; optional extras show what they add.
function choicePrice(item, group, option) {
  if (group.min > 0 && item.price_cents === 0 && option.price_cents > 0) {
    return `<span class="choice-price">${money(option.price_cents)}</span>`;
  }
  return option.price_cents > 0 ? `<span class="choice-price">+ ${money(option.price_cents)}</span>` : '';
}

function draftStatus() {
  const { item, chosen } = draft;
  let unit = item.price_cents;
  let missing = null;
  for (const g of item.groups) {
    const picked = g.options.filter((o) => chosen.has(o.id));
    unit += picked.reduce((sum, o) => sum + o.price_cents, 0);
    if (picked.length < g.min && !missing) {
      missing = g.max > 1 ? t('item.missing_more', { n: g.min - picked.length }) : t('item.missing', { name: g.name.toLowerCase() });
    }
  }
  return { unit, missing };
}

function updateDraft() {
  const { unit, missing } = draftStatus();
  $('item-qty').textContent = draft.quantity;
  itemDialog.querySelector('[data-qty="-1"]').disabled = draft.quantity <= 1;
  itemDialog.querySelector('[data-qty="1"]').disabled = draft.quantity >= 20;
  const button = $('item-add');
  button.disabled = Boolean(missing);
  button.textContent = missing || t('item.add', { price: money(unit * draft.quantity) });
  // Grey out the remaining boxes once a "choose N" group is full.
  for (const g of draft.item.groups) {
    if (g.max <= 1 && g.min === 1) continue;
    const boxes = [...itemDialog.querySelectorAll(`input[name="g${g.id}"]`)];
    const full = boxes.filter((b) => b.checked).length >= g.max;
    for (const b of boxes) {
      const option = g.options.find((o) => o.id === Number(b.value));
      b.disabled = !option.available || (g.max > 1 && full && !b.checked);
    }
  }
}

itemDialog.addEventListener('change', (event) => {
  const input = event.target.closest('input[type="radio"], input[type="checkbox"]');
  if (!input || !draft) return;
  const group = draft.item.groups.find((g) => `g${g.id}` === input.name);
  // An optional "pick at most one" group behaves like a radio you can switch off.
  if (input.type === 'checkbox' && group.max === 1 && input.checked) {
    for (const other of itemDialog.querySelectorAll(`input[name="${input.name}"]`)) {
      if (other !== input) other.checked = false;
    }
  }
  for (const o of group.options) draft.chosen.delete(o.id);
  for (const box of itemDialog.querySelectorAll(`input[name="${input.name}"]:checked`)) draft.chosen.add(Number(box.value));
  updateDraft();
});

// A dish opened from the order sheet returns there, whether it was added or not.
itemDialog.addEventListener('close', () => {
  if (!backToCart) return;
  backToCart = false;
  form.error = '';
  renderCart();
  cartDialog.showModal();
});

itemDialog.addEventListener('click', (event) => {
  // Only the × closes a dish; tapping the dark area around it does nothing, so choices are not lost by accident.
  if (event.target.closest('[data-close]')) return itemDialog.close();
  const step = event.target.closest('[data-qty]');
  if (step) {
    draft.quantity = Math.min(20, Math.max(1, draft.quantity + Number(step.dataset.qty)));
    return updateDraft();
  }
  if (event.target.closest('#item-add') && !draftStatus().missing) {
    addToCart({
      item_id: draft.item.id,
      option_ids: [...draft.chosen].sort((a, b) => a - b),
      note: $('item-note').value.trim(),
      quantity: draft.quantity,
    });
    itemDialog.close();
  }
});

// ---------- cart ----------

function saveCart() {
  store.set(CART_KEY(), state.cart);
}

function addToCart(line) {
  const same = state.cart.find(
    (l) => l.item_id === line.item_id && l.note === line.note && l.option_ids.join() === line.option_ids.join()
  );
  if (same) same.quantity = Math.min(20, same.quantity + line.quantity);
  else state.cart.push(line);
  saveCart();
  renderCartBar(true);
  showAdded(line);
}

// Says out loud what just happened, so nobody wonders whether the tap worked.
let toastTimer = null;
function showAdded(line) {
  const toast = $('toast');
  toast.textContent = t('cart.added', { item: `${line.quantity} × ${state.items.get(line.item_id).name}` });
  toast.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => {
    toast.hidden = true;
  }, 2600);
}

function lineDetails(line) {
  const item = state.items.get(line.item_id);
  const options = item.groups.flatMap((g) => g.options).filter((o) => line.option_ids.includes(o.id));
  const unit = item.price_cents + options.reduce((sum, o) => sum + o.price_cents, 0);
  return { item, options, unit, alcohol: item.alcohol || options.some((o) => o.alcohol) };
}

function cartSummary() {
  let count = 0;
  let total = 0;
  let alcohol = false;
  for (const line of state.cart) {
    const d = lineDetails(line);
    count += line.quantity;
    total += d.unit * line.quantity;
    alcohol = alcohol || d.alcohol;
  }
  return { count, total, alcohol };
}

function renderCartBar(bump = false) {
  if (state.items.size) renderAgain();
  const { count, total } = cartSummary();
  const bar = $('cartbar');
  bar.hidden = count === 0;
  $('cartbar-count').textContent = count;
  $('cartbar-total').textContent = money(total);
  bar.setAttribute('aria-label', `${t('cart.view')}: ${count}, ${money(total)}`);
  if (bump) {
    bar.classList.remove('bump');
    void bar.offsetWidth;
    bar.classList.add('bump');
  }
}

const cartDialog = $('cart-dialog');
let backToCart = false; // the dish sheet was opened from the order sheet
const form = { error: '', sending: false };

// While a dish or the order is open, the menu behind it stays put: no scrolling it on any phone,
// only the open sheet moves, until the customer adds, closes or cancels.
{
  let lockedAt = null;
  let cartWasOpen = false;
  const update = () => {
    if (cartDialog.open && !cartWasOpen) track('cart', 'order');
    cartWasOpen = cartDialog.open;
    const open = document.querySelector('dialog.sheet[open]');
    if (open && lockedAt === null) {
      lockedAt = window.scrollY;
      document.documentElement.classList.add('sheet-open');
      document.body.style.top = `-${lockedAt}px`;
    } else if (!open && lockedAt !== null) {
      document.documentElement.classList.remove('sheet-open');
      document.body.style.top = '';
      window.scrollTo(0, lockedAt);
      lockedAt = null;
    }
  };
  const watch = new MutationObserver(update);
  document.querySelectorAll('dialog.sheet').forEach((d) => watch.observe(d, { attributes: true, attributeFilter: ['open'] }));
}

function renderCart() {
  const { count, total, alcohol } = cartSummary();
  const avail = state.availability;
  const customer = store.get(CUSTOMER_KEY, {});
  const head = `<div class="sheet-head"><h2 id="cart-title">${t('cart.title')}</h2><button class="sheet-close" type="button" data-close aria-label="${t('item.close')}">×</button></div>`;

  if (count === 0) {
    cartDialog.innerHTML = `${head}<p class="empty">${t('cart.empty')}</p>`;
    return;
  }

  const lines = state.cart
    .map((line, index) => {
      const d = lineDetails(line);
      const details = [...d.options.map((o) => o.name), line.note && t('cart.note', { note: line.note })].filter(Boolean).join(', ');
      return `
        <li class="line">
          <span class="line-name">${esc(d.item.name)}</span>
          <span class="line-price">${money(d.unit * line.quantity)}</span>
          ${details ? `<span class="line-opts">${esc(details)}</span>` : ''}
          <span class="line-actions">
            <span class="qty small" role="group" aria-label="${t('item.quantity')}: ${esc(d.item.name)}">
              <button type="button" data-line="${index}" data-step="-1" aria-label="${t('item.less')}">−</button>
              <output>${line.quantity}</output>
              <button type="button" data-line="${index}" data-step="1" aria-label="${t('item.more')}" ${line.quantity >= 20 ? 'disabled' : ''}>+</button>
            </span>
            <button class="link" type="button" data-line="${index}" data-remove>${t('cart.remove')}</button>
          </span>
        </li>`;
    })
    .join('');

  let checkout;
  if (!avail.can_order) {
    checkout = `<p class="error">${esc(noticeText(avail))}</p><p class="empty">${t('cart.saved')}</p>`;
  } else {
    const times = [
      avail.asap ? `<option value="asap">${t('cart.asap', { n: avail.asap.minutes })}</option>` : '',
      ...avail.slots.map((s) => `<option value="${s.at}">${s.label}</option>`),
    ].join('');
    checkout = `
      <form class="checkout" id="checkout" novalidate>
        <h3>${t('cart.details')}</h3>
        <div class="field">
          <label for="c-time">${t(venue === 'rooftop' ? 'rooftop.time' : 'cart.time')}</label>
          <select id="c-time" name="pickup" required>${times}</select>
        </div>
        <div class="field">
          <label for="c-name">${t('cart.name')}</label>
          <input id="c-name" name="name" required maxlength="60" autocomplete="name" value="${esc(customer.name || '')}">
        </div>
        <div class="field">
          <label for="c-phone">${t('cart.phone')} <span class="hint">${t('cart.phone_hint')}</span></label>
          <input id="c-phone" name="phone" type="tel" required maxlength="20" autocomplete="tel" inputmode="tel" value="${esc(customer.phone || '')}">
        </div>
        <div class="field">
          <label for="c-notes">${t('cart.kitchen_note')} <span class="hint">${t('item.optional')}</span></label>
          <textarea id="c-notes" name="notes" maxlength="300"></textarea>
        </div>
        ${alcohol ? `<label class="check"><input type="checkbox" name="age" required> ${t('cart.age')}</label>` : ''}
        ${
          state.info.online_payment
            ? `<fieldset class="group pay-choice">
                <legend>${t('cart.payment')}</legend>
                <label class="choice"><input type="radio" name="payment" value="sentoo" checked> <span>${t('cart.pay_online')}<br><small>${t('cart.pay_online_hint')}</small></span></label>
                <label class="choice"><input type="radio" name="payment" value="cash"> <span>${t('cart.pay_cash_pickup')}</span></label>
                <label class="choice"><input type="radio" name="payment" value="card"> <span>${t('cart.pay_card_pickup')}</span></label>
              </fieldset>
              ${state.info.payment_test ? `<p class="pay-note">${t('cart.pay_test')}</p>` : ''}`
            : `<fieldset class="group pay-choice">
                <legend>${t('cart.pay_how')}</legend>
                <label class="choice"><input type="radio" name="payment" value="cash"> <span>${t('cart.pay_cash')}</span></label>
                <label class="choice"><input type="radio" name="payment" value="card"> <span>${t('cart.pay_card')}</span></label>
              </fieldset>`
        }
        ${form.error ? `<p class="error" role="alert">${esc(form.error)}</p>` : ''}
      </form>`;
  }

  cartDialog.innerHTML = `
    <div class="sheet-scroll">
      ${head}
      <ul class="lines">${lines}</ul>
      ${extrasRow()}
      <div class="total"><span>${t('cart.total')}</span><span>${money(total)}</span></div>
      ${checkout}
    </div>
    ${
      avail.can_order
        ? `<div class="sheet-foot"><button class="btn btn-primary" type="submit" form="checkout" ${form.sending ? 'disabled' : ''}>${form.sending ? t('cart.placing') : submitLabel(total)}</button></div>`
        : ''
    }`;
}

// A drink or a side the customer has not picked yet, offered once in the order sheet.
function extrasRow() {
  const inCart = new Set(state.cart.map((l) => l.item_id));
  const offers = state.menu
    .filter((c) => c.slug === 'beverages' || c.slug === 'sides')
    .flatMap((c) => c.items)
    .filter((i) => i.available && !i.alcohol && !inCart.has(i.id) && i.groups.every((g) => g.min === 0 || g.options.some((o) => o.available)));
  // Drinks first when the order has none, otherwise sides first.
  const hasDrink = state.menu.some((c) => c.slug === 'beverages' && c.items.some((i) => inCart.has(i.id)));
  const drinks = (state.menu.find((c) => c.slug === 'beverages') || { items: [] }).items;
  offers.sort((a, b) => (drinks.includes(a) === drinks.includes(b) ? 0 : drinks.includes(a) === !hasDrink ? -1 : 1));
  if (offers.length === 0 || !state.availability.can_order) return '';
  return `<div class="extras">
    <h3>${t('cart.extras')}</h3>
    <div class="extras-row">
      ${offers
        .slice(0, 8)
        .map(
          (i) => `<button class="extra" type="button" data-extra="${i.id}">
            <span class="extra-name">${esc(i.name)}</span>
            <span class="extra-price">${i.has_price_range ? `${t('menu.from')} ` : ''}${money(i.from_cents)} <b aria-hidden="true">+</b></span>
          </button>`
        )
        .join('')}
    </div>
  </div>`;
}

// The button says what will happen next: straight to the kitchen, or on to payment first.
function submitLabel(total) {
  const chosen = cartDialog.querySelector('input[name="payment"]:checked');
  const online = state.info.online_payment && (!chosen || chosen.value === 'sentoo');
  return online ? t('cart.to_payment', { price: money(total) }) : t('cart.place', { price: money(total) });
}

function keepFormValues(render) {
  const old = cartDialog.querySelector('#checkout');
  const values = old ? Object.fromEntries(new FormData(old)) : null;
  render();
  const fresh = cartDialog.querySelector('#checkout');
  if (!values || !fresh) return;
  const relabel = () => {
    const button = cartDialog.querySelector('.sheet-foot .btn');
    if (button && !form.sending) button.textContent = submitLabel(cartSummary().total);
  };
  for (const [name, value] of Object.entries(values)) {
    const field = fresh.elements[name];
    if (!field) continue;
    if (field.type === 'checkbox') field.checked = true;
    else if (name === 'payment') field.value = value;
    else if (field.tagName !== 'SELECT' || [...field.options].some((o) => o.value === value)) field.value = value;
  }
  relabel();
}

cartDialog.addEventListener('change', (event) => {
  if (event.target.name !== 'payment' || form.sending) return;
  const button = cartDialog.querySelector('.sheet-foot .btn');
  if (button) button.textContent = submitLabel(cartSummary().total);
});

$('cartbar').addEventListener('click', () => {
  form.error = '';
  renderCart();
  cartDialog.showModal();
});

cartDialog.addEventListener('click', (event) => {
  if (event.target === cartDialog || event.target.closest('[data-close]')) return cartDialog.close();
  const extra = event.target.closest('[data-extra]');
  if (extra) {
    const item = state.items.get(Number(extra.dataset.extra));
    if (!item) return;
    if (item.groups.some((g) => g.min > 0)) {
      // It needs a choice (which soda, which flavor): ask, then come back to the order.
      backToCart = true;
      cartDialog.close();
      return openItem(item.id);
    }
    addToCart({ item_id: item.id, option_ids: [], note: '', quantity: 1 });
    return keepFormValues(renderCart);
  }
  const button = event.target.closest('[data-line]');
  if (!button) return;
  const index = Number(button.dataset.line);
  if ('remove' in button.dataset) state.cart.splice(index, 1);
  else {
    state.cart[index].quantity += Number(button.dataset.step);
    if (state.cart[index].quantity <= 0) state.cart.splice(index, 1);
  }
  saveCart();
  renderCartBar();
  keepFormValues(renderCart);
});

// Once the customer starts fixing the form, the old error no longer applies.
cartDialog.addEventListener('input', () => {
  if (!form.error) return;
  form.error = '';
  cartDialog.querySelector('.checkout .error')?.remove();
});

cartDialog.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (form.sending) return;
  const data = new FormData(event.target);
  const name = String(data.get('name') || '').trim();
  const phone = String(data.get('phone') || '').trim();
  const { alcohol } = cartSummary();

  const fail = (message, field) => {
    form.error = message;
    keepFormValues(renderCart);
    const el = field && cartDialog.querySelector(`[name="${field}"]`);
    if (el) el.focus();
    else cartDialog.querySelector('.error')?.scrollIntoView({ block: 'center' });
  };
  if (name.length < 2) return fail(t('cart.err_name'), 'name');
  if (phone.replace(/\D/g, '').length < 7) return fail(t('cart.err_phone'), 'phone');
  if (alcohol && !data.get('age')) return fail(t('cart.err_age'), 'age');
  const payment = ['sentoo', 'cash', 'card'].includes(data.get('payment')) ? data.get('payment') : null;
  if (!payment) return fail(t('cart.err_pay'), 'payment');

  store.set(CUSTOMER_KEY, { name, phone });
  form.sending = true;
  form.error = '';
  keepFormValues(renderCart);
  try {
    const pickup = data.get('pickup');
    const order = await api('/api/orders', {
      method: 'POST',
      body: {
        venue,
        name,
        phone,
        notes: String(data.get('notes') || ''),
        pickup: pickup === 'asap' ? 'asap' : Number(pickup),
        age_confirmed: Boolean(data.get('age')),
        payment,
        items: state.cart,
      },
    });
    store.set(LAST_ORDER_KEY(), { id: order.id, number: order.number, at: Date.now() });
    store.set(LAST_CART_KEY(), state.cart);
    state.cart = [];
    saveCart();
    // Paying online: on to Sentoo's payment page. Sentoo sends the customer back to the order page.
    location.href = order.pay_url || `/order?id=${order.id}`;
  } catch (err) {
    form.sending = false;
    // The menu or opening times may have changed under us: refresh and show why.
    if (err.status === 409) {
      try {
        const data2 = await api(menuUrl());
        state.menu = withPopular(data2.menu, data2.popular);
        state.availability = data2.availability;
        state.items = new Map(data2.menu.flatMap((c) => c.items).map((i) => [i.id, i]));
        state.cart = state.cart.filter((l) => state.items.has(l.item_id));
        saveCart();
        renderPage();
      } catch {
        /* keep what we have */
      }
    }
    fail(err.message);
  }
});

// ---------- last order link ----------

// Lines from the previous order that are still on the menu today.
function lastOrderLines() {
  return store.get(LAST_CART_KEY(), []).filter((line) => {
    const item = state.items.get(line.item_id);
    if (!item || !item.available || !Array.isArray(line.option_ids)) return false;
    const options = new Map(item.groups.flatMap((g) => g.options).map((o) => [o.id, o]));
    return line.option_ids.every((id) => options.has(id) && options.get(id).available);
  });
}

function renderAgain() {
  const lines = lastOrderLines();
  const button = $('again');
  button.hidden = lines.length === 0 || state.cart.length > 0;
  if (button.hidden) return;
  const names = lines.map((l) => `${l.quantity} × ${state.items.get(l.item_id).name}`);
  button.textContent = t('again.button', { items: `${names.slice(0, 3).join(', ')}${names.length > 3 ? t('again.more', { n: names.length - 3 }) : ''}` });
}

$('again').addEventListener('click', () => {
  state.cart = lastOrderLines().map((l) => ({ item_id: l.item_id, option_ids: l.option_ids, note: l.note || '', quantity: l.quantity }));
  saveCart();
  renderCartBar(true);
  form.error = '';
  renderCart();
  cartDialog.showModal();
});

function renderTracker() {
  renderAgain();
  const last = store.get(LAST_ORDER_KEY(), null);
  const link = $('tracker');
  if (!last || Date.now() - last.at > 6 * 3600 * 1000) {
    link.hidden = true;
    return;
  }
  link.hidden = false;
  link.href = `/order?id=${last.id}`;
  link.textContent = t('track.link', { n: last.number });
}

$('menu').addEventListener('click', (event) => {
  const row = event.target.closest('[data-item]');
  if (row) openItem(Number(row.dataset.item));
});

// Coming back with the back button after ordering: show the emptied cart.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) {
    state.cart = store.get(CART_KEY(), []);
    renderCartBar();
    renderTracker();
  }
});

// ---------- "Erupt for a meal": the volcano picks a dish ----------

const pickDialog = $('pick-dialog');
const pickButton = $('erupt-pick');
const calm = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
let lastPick = null;
let picking = false;

// A meal for one: not a side, a drink or a platter for the table. Dishes with a photo come up a little more often.
function pickDish() {
  const pool = state.menu
    .filter((c) => !['popular', 'sides', 'beverages', 'mix-platters'].includes(c.slug))
    .flatMap((c) => c.items)
    .filter((i) => i.available && i.id !== lastPick);
  const weighted = pool.flatMap((i) => (i.photo ? [i, i] : [i]));
  if (!weighted.length) return null;
  const item = weighted[Math.floor(Math.random() * weighted.length)];
  lastPick = item.id;
  return item;
}

// Lava bursts up from the button and rains back down, about a second and a half.
function lavaBurst(origin) {
  const layer = document.createElement('canvas');
  layer.className = 'lava-burst';
  layer.setAttribute('aria-hidden', 'true');
  document.body.append(layer);
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  const width = window.innerWidth;
  const height = window.innerHeight;
  layer.width = width * ratio;
  layer.height = height * ratio;
  const ctx = layer.getContext('2d');
  ctx.scale(ratio, ratio);
  const COLORS = ['#ffd35a', '#ffb224', '#ff8a1f', '#f0541e', '#c8351c', '#fff1c2'];
  const power = Math.max(12, Math.sqrt(Math.max(origin.y, 200)) * 0.9);
  const bits = Array.from({ length: 130 }, () => {
    const angle = -Math.PI / 2 + (Math.random() - 0.5) * 1.7;
    const speed = power * (0.4 + Math.random() * 0.8);
    return {
      x: origin.x + (Math.random() - 0.5) * 30,
      y: origin.y,
      vx: Math.cos(angle) * speed,
      vy: Math.sin(angle) * speed,
      r: 2.5 + Math.random() * 7,
      color: COLORS[(Math.random() * COLORS.length) | 0],
      life: 1,
    };
  });
  const start = performance.now();
  let last = start;
  const frame = (now) => {
    const step = Math.min(3, (now - last) / 16.7);
    last = now;
    ctx.clearRect(0, 0, width, height);
    // A glow at the crater for the first moment.
    const t = now - start;
    if (t < 500) {
      const g = ctx.createRadialGradient(origin.x, origin.y, 0, origin.x, origin.y, 160);
      g.addColorStop(0, `rgba(255, 180, 40, ${0.55 * (1 - t / 500)})`);
      g.addColorStop(1, 'rgba(255, 120, 30, 0)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, width, height);
    }
    for (const b of bits) {
      b.vy += 0.42 * step;
      b.x += b.vx * step;
      b.y += b.vy * step;
      b.life -= 0.012 * step;
      if (b.life <= 0) continue;
      ctx.globalAlpha = Math.max(0, b.life);
      ctx.fillStyle = b.color;
      ctx.beginPath();
      ctx.arc(b.x, b.y, b.r * (0.6 + b.life * 0.4), 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    if (t < 1600) requestAnimationFrame(frame);
    else layer.remove();
  };
  requestAnimationFrame(frame);
}

function showPick(item) {
  const price = `${item.has_price_range ? `${t('menu.from')} ` : ''}${money(item.from_cents)}`;
  const close = `<button class="sheet-close" type="button" data-close aria-label="${t('item.close')}">×</button>`;
  pickDialog.innerHTML = `
    <div class="sheet-scroll pick-card">
      ${item.photo ? `<div class="sheet-photo-wrap"><img class="sheet-photo" src="${esc(item.photo.large)}" alt="">${close}</div>` : ''}
      <div class="sheet-head"><div><p class="pick-kicker">${t('pick.kicker')}</p><h2 id="pick-title">${esc(item.name)}</h2></div>${item.photo ? '' : close}</div>
      ${item.description ? `<p class="sheet-desc">${esc(item.description)}</p>` : ''}
      <p class="pick-price">${price}</p>
    </div>
    <div class="sheet-foot">
      <button class="btn btn-quiet" type="button" data-again>${t('pick.again')}</button>
      <button class="btn btn-primary" type="button" data-take="${item.id}">${t('pick.take')}</button>
    </div>`;
  pickDialog.showModal();
}

async function eruptForMeal() {
  if (picking || !state.menu.length) return;
  const item = pickDish();
  if (!item) return;
  picking = true;
  track('pick', String(item.id));
  if (pickDialog.open) pickDialog.close();
  if (calm()) {
    showPick(item);
    picking = false;
    return;
  }
  if (navigator.vibrate) navigator.vibrate([25, 45, 35, 45, 140]);
  // Burst from the button when it is on screen, otherwise from the bottom of the screen.
  const box = pickButton.getBoundingClientRect();
  const visible = box.bottom > 0 && box.top < window.innerHeight;
  const origin = visible ? { x: box.left + box.width / 2, y: box.top + box.height / 2 } : { x: window.innerWidth / 2, y: window.innerHeight - 20 };
  pickButton.classList.add('is-rumbling');
  document.body.classList.add('is-quaking');
  await pause(480);
  pickButton.classList.remove('is-rumbling');
  document.body.classList.remove('is-quaking');
  lavaBurst(origin);
  await pause(520);
  showPick(item);
  picking = false;
}

pickButton.addEventListener('click', eruptForMeal);
pickDialog.addEventListener('click', (event) => {
  if (event.target.closest('[data-close]')) return pickDialog.close();
  if (event.target.closest('[data-again]')) return eruptForMeal();
  const take = event.target.closest('[data-take]');
  if (take) {
    pickDialog.close();
    openItem(Number(take.dataset.take));
  }
});

load();
// Opening status changes through the evening, so refresh it quietly.
setInterval(async () => {
  if (itemDialog.open || cartDialog.open) return;
  try {
    const data = await api(menuUrl());
    const fresh = withPopular(data.menu, data.popular);
    const changed = JSON.stringify(fresh) !== JSON.stringify(state.menu) || data.availability.message !== state.availability.message;
    state.availability = data.availability;
    if (changed) {
      state.menu = fresh;
      state.items = new Map(data.menu.flatMap((c) => c.items).map((i) => [i.id, i]));
      renderPage();
    }
  } catch {
    /* try again next time */
  }
}, 60_000);
