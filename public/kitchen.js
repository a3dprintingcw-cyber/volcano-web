// Kitchen order board. Checks for new orders every few seconds.
import { api, clockTime, esc, money, store } from '/shared.js';
import { requireStaff, signOut } from '/staff-login.js';

// Which kitchen this screen is: Volcano Street Food (downstairs) or Volcano Experience (rooftop).
// Open /kitchen/?venue=rooftop once on the rooftop screen: it then stays the rooftop board.
const VENUE_KEY = 'volcano_kitchen_venue';
const VENUE_LABEL = { street: 'Volcano Street Food', rooftop: 'Volcano Experience' };
const VENUE = (() => {
  const asked = new URLSearchParams(location.search).get('venue');
  let v = asked === 'rooftop' || asked === 'street' ? asked : null;
  try {
    if (v) localStorage.setItem(VENUE_KEY, v);
    else v = localStorage.getItem(VENUE_KEY);
  } catch {
    /* private mode: the address decides */
  }
  return v === 'rooftop' ? 'rooftop' : 'street';
})();


// The rooftop board has its own colours, so nobody mixes up the two screens.
document.body.dataset.venue = VENUE;
// "Add to Home Screen" uses this: the icon opens straight on this kitchen's board.
const manifest = document.createElement('link');
manifest.rel = 'manifest';
manifest.href = `/kitchen/manifest-${VENUE}.webmanifest`;
document.head.appendChild(manifest);
if (VENUE === 'rooftop') document.querySelector('meta[name="theme-color"]')?.setAttribute('content', '#0b0b0b');

const app = document.getElementById('app');
const COLUMNS = [
  { status: 'new', title: 'New', empty: 'No new orders.', next: 'preparing', action: 'Start cooking' },
  { status: 'preparing', title: 'Cooking', empty: 'Nothing on the grill.', next: 'ready', action: 'Mark ready', back: 'new' },
  { status: 'ready', title: 'Ready for pickup', empty: 'Nothing waiting for pickup.', next: 'done', action: 'Picked up', back: 'preparing' },
];
const state = { data: null, seen: null, fresh: new Set(), confirmCancel: null, offline: false, sound: store.get('volcano_sound', true), doneOpen: false, blocked: false };
// Local printing (the Lightspeed way): this screen sends tickets to the printer over the restaurant's
// own network. Only one screen per kitchen should have it on, or tickets print twice.
// Alerts: a notification with sound for every new order, even when the till app is in front.
// Only works once the board is added to the Home Screen and opened from there (iPad rule).
const ALERTS_KEY = `volcano_alerts_${VENUE}`;
const alerts = { on: store.get(ALERTS_KEY, false), note: '' };
const alertsPossible = () => 'Notification' in window && 'PushManager' in window && 'serviceWorker' in navigator;
const keyBytes = (base64url) => Uint8Array.from(atob(base64url.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));

const redraw = () => state.data && render();
async function setAlerts(on) {
  alerts.note = '';
  if (!on) {
    alerts.on = false;
    store.set(ALERTS_KEY, false);
    try {
      const registration = await navigator.serviceWorker.getRegistration('/sw.js');
      const subscription = await registration?.pushManager.getSubscription();
      if (subscription) await api('/api/staff/alerts', { method: 'POST', body: { venue: VENUE, endpoint: subscription.endpoint, on: false } });
    } catch {
      /* already off on this screen */
    }
    return redraw();
  }
  if (!alertsPossible()) {
    alerts.note = 'Add this board to the Home Screen first (Share, then "Add to Home Screen") and open it from that icon.';
    return redraw();
  }
  try {
    if ((await Notification.requestPermission()) !== 'granted') {
      alerts.note = 'Notifications are blocked for this app. Allow them in the iPad Settings, Notifications.';
      return redraw();
    }
    const registration = await navigator.serviceWorker.register('/sw.js');
    await navigator.serviceWorker.ready;
    const { key } = await api('/api/push/key');
    const subscription =
      (await registration.pushManager.getSubscription()) ||
      (await registration.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: keyBytes(key) }));
    await api('/api/staff/alerts', { method: 'POST', body: { venue: VENUE, endpoint: subscription.endpoint, on: true } });
    alerts.on = true;
    store.set(ALERTS_KEY, true);
  } catch (err) {
    if (err.status === 401) return location.reload();
    alerts.on = false;
    store.set(ALERTS_KEY, false);
    alerts.note = `Alerts could not be switched on${err.message ? ` (${err.message})` : ''}.`;
  }
  redraw();
}

const LOCAL_KEY = `volcano_local_print_${VENUE}`;
const local = { on: store.get(LOCAL_KEY, false), busy: false, ok: null, error: '', checkedAt: 0, printed: 0 };
let unlocked = false; // the alarm has been played once after a tap

// The alarm: loud, and it keeps ringing until every new order has been started.
// It plays a sound file through an <audio> element: on an iPad this still sounds when the
// mute switch or Control Centre mute is on (Web Audio does not), and it survives the
// tablet going to sleep. If the browser refuses to play, the board asks for one tap.
const alarm = new Audio('/alarm.wav');
alarm.preload = 'auto';
try {
  // Safari 17+: treat this page's sound as media playback, not as a muted "ambient" sound.
  if (navigator.audioSession) navigator.audioSession.type = 'playback';
} catch {
  /* older browser */
}
function beep() {
  if (!state.sound) return;
  try {
    alarm.currentTime = 0;
    const played = alarm.play();
    if (played && played.then) {
      played.then(
        () => {
          if (state.blocked) {
            state.blocked = false;
            if (state.data) render();
          }
        },
        () => {
          if (!state.blocked) {
            state.blocked = true;
            if (state.data) render();
          }
        }
      );
    }
  } catch {
    /* no sound on this device */
  }
}

const waitingOrders = () => (state.data ? state.data.orders.filter((o) => o.status === 'new').length : 0);
setInterval(() => {
  if (waitingOrders() > 0) beep();
}, 4000);

// The first tap anywhere unlocks sound: play the alarm once silently, so later plays are allowed.
document.addEventListener(
  'pointerdown',
  () => {
    if (!state.sound || (!state.blocked && unlocked)) return;
    unlocked = true;
    try {
      alarm.muted = true;
      alarm.currentTime = 0;
      alarm
        .play()
        .then(() => {
          alarm.pause();
          alarm.muted = false;
          alarm.currentTime = 0;
          if (state.blocked) {
            state.blocked = false;
            if (state.data) render();
          }
          if (waitingOrders() > 0) beep();
        })
        .catch(() => {
          alarm.muted = false;
        });
    } catch {
      alarm.muted = false;
    }
  },
  true
);

// Keep the tablet's screen on while the board is open.
let wakeLock = null;
async function keepAwake() {
  try {
    if (!('wakeLock' in navigator) || document.hidden || wakeLock) return;
    wakeLock = await navigator.wakeLock.request('screen');
    wakeLock.addEventListener('release', () => {
      wakeLock = null;
    });
  } catch {
    /* not allowed right now: tried again when the page is shown */
  }
}
document.addEventListener('visibilitychange', keepAwake);

function pickupLabel(order, serverTime) {
  const minutes = Math.round((order.pickup_at - serverTime) / 60);
  const rel = minutes >= 0 ? `in ${minutes} min` : `${-minutes} min late`;
  return `${clockTime(order.pickup_at)}<small>${order.status === 'ready' ? 'pickup' : rel}</small>`;
}

function card(order, column, serverTime) {
  const late = order.status !== 'ready' && order.pickup_at < serverTime;
  const paid = order.payment_status === 'paid';
  const confirming = state.confirmCancel === order.id;
  return `
    <article class="card ${late ? 'is-late' : ''} ${state.fresh.has(order.id) ? 'is-fresh' : ''}" data-id="${order.id}">
      <div class="card-head">
        <span class="card-number">${order.number}</span>
        ${order.source === 'phone' ? '<span class="tag tag-phone" title="Taken by the phone assistant">Phone</span>' : ''}
        <span class="card-who">${esc(order.customer_name)}<br><a href="tel:${esc(order.phone)}">${esc(order.phone)}</a></span>
        <span class="card-time">${pickupLabel(order, serverTime)}</span>
      </div>
      <ul class="card-lines">
        ${order.items
          .map(
            (l) => `<li>${l.quantity} × ${esc(l.name)}
              ${l.options.length ? `<small>${esc(l.options.join(', '))}</small>` : ''}
              ${l.note ? `<small class="line-note">Note: ${esc(l.note)}</small>` : ''}</li>`
          )
          .join('')}
      </ul>
      ${order.notes ? `<p class="card-note">${esc(order.notes)}</p>` : ''}
      <div class="card-foot">
        <span class="card-total">${money(order.total_cents)}</span>
        ${
          order.payment_method === 'sentoo' && paid
            ? `<span class="tag is-paid">Paid online${state.data.payment_test ? ' (test)' : ''}</span>`
            : `<button class="tag ${paid ? 'is-paid' : ''}" type="button" data-paid="${paid ? '0' : '1'}" aria-pressed="${paid}">${paid ? 'Paid' : 'Not paid'}</button>`
        }
        ${
          order.payment_method === 'cash' || order.payment_method === 'card'
            ? `<button class="tag tag-method" type="button" data-method="${order.payment_method === 'cash' ? 'card' : 'cash'}" title="Tap to switch cash or card">${order.payment_method === 'cash' ? 'Cash' : 'Card'}</button>`
            : ''
        }
        <button class="btn btn-primary" type="button" data-status="${column.next}">${column.action}</button>
      </div>
      <div class="card-foot card-foot-links">
        ${printLinks(order.id)}
        <button class="link" type="button" data-print-here>Print here (tablet)</button>
        ${column.back ? `<button class="link" type="button" data-status="${column.back}">Move back</button>` : ''}
        <button class="link link-end" type="button" data-cancel>${confirming ? 'Tap again to cancel this order' : 'Cancel order'}</button>
      </div>
    </article>`;
}

function render() {
  const { data } = state;
  const finished = data.orders.filter((o) => ['done', 'cancelled'].includes(o.status)).reverse();
  const taken = finished.filter((o) => o.status === 'done');
  // The browser tab shows how many new orders are waiting.
  const fresh = data.orders.filter((o) => o.status === 'new').length;
  document.title = `${fresh ? `(${fresh}) ` : ''}Kitchen board | ${VENUE_LABEL[VENUE]}`;
  app.innerHTML = `
    <header class="staff-bar">
      <h1>${VENUE === 'rooftop' ? 'Rooftop kitchen' : 'Kitchen board'}</h1>
      <span class="venue-pick" role="group" aria-label="Which kitchen">
        <a class="pill ${VENUE === 'street' ? 'is-on' : ''}" href="/kitchen/?venue=street" aria-current="${VENUE === 'street'}">Street Food</a>
        <a class="pill ${VENUE === 'rooftop' ? 'is-on' : ''}" href="/kitchen/?venue=rooftop" aria-current="${VENUE === 'rooftop'}">Experience (rooftop)</a>
      </span>
      <button class="pill ${data.ordering_paused ? 'is-warn' : ''}" type="button" data-pause="${data.ordering_paused ? '0' : '1'}" aria-pressed="${data.ordering_paused}">
        ${data.ordering_paused ? 'Online orders paused. Tap to resume' : 'Pause online orders'}
      </button>
      <span class="wait" role="group" aria-label="Wait time customers are told">
        <button class="pill" type="button" data-prep="-5" aria-label="5 minutes less" ${data.prep_base <= 5 ? 'disabled' : ''}>−</button>
        <span class="wait-value">Wait ${data.prep_minutes} min</span>
        <button class="pill" type="button" data-prep="5" aria-label="5 minutes more" ${data.prep_base >= 120 ? 'disabled' : ''}>+</button>
      </span>
      <button class="pill ${data.busy ? 'is-warn' : ''}" type="button" data-busy="${data.busy ? '0' : '1'}" aria-pressed="${data.busy}" title="Adds ${data.busy_extra} minutes to the wait for the rest of today">
        ${data.busy ? `Busy: +${data.busy_extra} min. Tap to end` : `Busy: +${data.busy_extra} min`}
      </button>
      <button class="pill ${state.sound ? 'is-on' : ''}" type="button" data-sound aria-pressed="${state.sound}">Sound ${state.sound ? 'on' : 'off'}</button>
      <button class="pill ${alerts.on ? 'is-on' : ''}" type="button" data-alerts aria-pressed="${alerts.on}" title="A notification with sound for every new order, even when another app is in front">Alerts ${alerts.on ? 'on' : 'off'}</button>
      ${
        data.printing?.mode === 'local'
          ? `<button class="pill ${local.on ? (local.ok === false ? 'is-warn' : 'is-on') : ''}" type="button" data-local aria-pressed="${local.on}" title="Tickets are sent to the printer from this screen over the restaurant's network">${
              local.on ? (local.ok === false ? 'Printer: not reachable' : local.ok ? 'Printing from this screen' : 'Printing from this screen…') : 'Print from this screen: off'
            }</button>`
          : ''
      }
      <a href="/admin/?venue=${VENUE}">Manager page</a>
      <button class="pill" type="button" data-signout>Sign out</button>
    </header>
    ${
      !state.sound
        ? '<p class="offline" role="alert">The alarm is off. New orders will not make a sound. Tap "Sound off" to switch it on.</p>'
        : state.blocked
          ? '<p class="offline" role="alert">Tap anywhere on this screen once to switch the alarm on.</p>'
          : ''
    }
    ${alerts.note ? `<p class="offline" role="alert">${esc(alerts.note)}</p>` : ''}${printerWarning(data)}
    ${state.offline ? '<p class="offline" role="alert">No connection. Orders on screen may be out of date. Retrying…</p>' : ''}
    <div class="board ${fresh ? 'has-new' : ''}">
      ${COLUMNS.map((column) => {
        const orders = data.orders.filter((o) => o.status === column.status);
        return `<section class="col" aria-label="${column.title}">
          <h2>${column.title} <span>${orders.length}</span></h2>
          <div class="cards">${orders.length ? orders.map((o) => card(o, column, data.server_time)).join('') : `<p class="col-empty">${column.empty}</p>`}</div>
        </section>`;
      }).join('')}
    </div>
    ${/* No amounts here on purpose: sales figures are for the manager page only. */ ''}
    <details class="done" ${state.doneOpen ? 'open' : ''}>
      <summary>Finished today: ${taken.length} picked up${finished.length - taken.length ? `, ${finished.length - taken.length} cancelled` : ''}</summary>
      ${
        finished.length
          ? `<table><thead><tr><th>Order</th><th>Name</th><th>Status</th><th></th></tr></thead><tbody>
            ${finished
              .map(
                (o) => `<tr data-id="${o.id}"><td>${o.number}</td><td>${esc(o.customer_name)}</td>
                <td>${
                  o.status === 'done'
                    ? `Picked up${o.payment_status === 'paid' ? (o.payment_method === 'sentoo' ? ', paid online' : o.payment_method === 'cash' ? ', paid cash' : o.payment_method === 'card' ? ', paid card' : ', paid') : ', not marked paid'}`
                    : o.payment_method === 'sentoo' && o.payment_status === 'paid'
                      ? 'Cancelled. Paid online: refund it in the Sentoo portal'
                      : o.cancelled_by === 'customer'
                        ? 'Cancelled by the customer'
                        : o.cancelled_by === 'payment'
                          ? 'Cancelled, online payment not completed'
                          : 'Cancelled'
                }</td>
                <td>${o.status === 'done' ? printLinks(o.id, ['receipt']) : ''}
                <button class="link" type="button" data-status="ready">Put back on the board</button></td></tr>`
              )
              .join('')}</tbody></table>`
          : '<p class="muted">Nothing finished yet.</p>'
      }
    </details>`;
}

// "Print again": the Star printer prints the kitchen ticket or the customer receipt once more.
const reprinted = new Map(); // "<id>:<kind>" -> message shown for a few seconds
const PRINT_LABELS = { ticket: 'Print ticket again', receipt: 'Print receipt again' };
function printLinks(id, kinds = ['ticket', 'receipt']) {
  return kinds
    .map((kind) => {
      const sent = reprinted.get(`${id}:${kind}`);
      return sent
        ? `<span class="link-sent">${sent}</span>`
        : `<button class="link" type="button" data-reprint="${kind}">${PRINT_LABELS[kind]}</button>`;
    })
    .join('');
}
async function reprint(id, kind) {
  const key = `${id}:${kind}`;
  try {
    await api(`/api/staff/orders/${id}/reprint`, { method: 'POST', body: { kind } });
    reprinted.set(key, kind === 'receipt' ? 'Receipt sent to printer' : 'Ticket sent to printer');
  } catch (err) {
    if (err.status === 401) return location.reload();
    reprinted.set(key, 'Could not reach the printer service. Try again');
  }
  render();
  setTimeout(() => {
    reprinted.delete(key);
    if (state.data) render();
  }, 5000);
}

// Backup printing: the tablet prints the kitchen ticket itself through its own print dialog
// (AirPrint or the Star app), over the restaurant's network. For when the Star printer can't
// reach the website (CloudPRNT offline) but still prints locally, as it does for Lightspeed.
function printHere(id) {
  const order = state.data.orders.find((o) => o.id === id);
  if (!order) return;
  let slip = document.getElementById('print-slip');
  if (!slip) {
    slip = document.createElement('div');
    slip.id = 'print-slip';
    document.body.appendChild(slip);
  }
  const method = order.payment_method === 'sentoo' ? 'PAID ONLINE' : order.payment_method === 'cash' ? 'CASH' : order.payment_method === 'card' ? 'CARD' : '';
  slip.innerHTML = `
    <p class="slip-venue">${VENUE_LABEL[VENUE].toUpperCase()}</p>
    <p class="slip-number">#${order.number}</p>
    <p class="slip-who">${esc(order.customer_name)}</p>
    <p class="slip-time">Pickup ${clockTime(order.pickup_at)}</p>
    ${method ? `<p class="slip-method">${method}${order.payment_status === 'paid' && order.payment_method !== 'sentoo' ? ' (paid)' : ''}</p>` : ''}
    <ul class="slip-lines">
      ${order.items
        .map(
          (l) => `<li><b>${l.quantity} × ${esc(l.name)}</b>
            ${l.options.length ? `<span>${esc(l.options.join(', '))}</span>` : ''}
            ${l.note ? `<span class="slip-note">Note: ${esc(l.note)}</span>` : ''}</li>`
        )
        .join('')}
    </ul>
    ${order.notes ? `<p class="slip-note">${esc(order.notes)}</p>` : ''}
    <p class="slip-phone">${esc(order.phone || '')}</p>`;
  document.body.classList.add('printing');
  const done = () => document.body.classList.remove('printing');
  window.addEventListener('afterprint', done, { once: true });
  setTimeout(() => {
    window.print();
    setTimeout(done, 1500);
  }, 50);
}

// ---------- local printing (the Lightspeed way) ----------
function printerWarning(data) {
  if (data.printing?.mode === 'local') {
    if (location.protocol === 'https:')
      return `<p class="offline" role="alert">To print from this screen, open the board at <b>http://${location.host}${location.pathname}</b> (http, not https). A secure page is not allowed to talk to the printer on the local network without a certificate.</p>`;
    if (!local.on) {
      const seen = data.printing.local_last_seen;
      const stale = !seen || data.server_time * 1000 - seen > 3 * 60_000;
      return stale
        ? '<p class="offline" role="alert">Website orders are not printing: no screen is sending them to the printer. Tap "Print from this screen: off" on the kitchen iPad to switch it on.</p>'
        : '';
    }
    if (local.ok === false)
      return `<p class="offline" role="alert">This screen cannot reach the printer${local.error ? ` (${esc(local.error)})` : ''}. Is the printer on and is this iPad on the Volcano Wi‑Fi? Tickets wait and print as soon as it is back.</p>`;
    return '';
  }
  if (data.printing?.mode === 'box') {
    const seen = data.printing.local_last_seen;
    if (!seen || data.server_time * 1000 - seen > 2 * 60_000)
      return '<p class="offline" role="alert">Website orders are not printing: the kitchen phone is not checking in. Is the phone on, on the Volcano Wi‑Fi and is the black Termux app open? Until it is back, tap "Print here (tablet)" on each order.</p>';
    if (data.printing.local_ok === false)
      return `<p class="offline" role="alert">The kitchen phone cannot reach the printer${data.printing.local_status ? ` (${esc(data.printing.local_status)})` : ''}. Is the printer on? Tickets wait and print as soon as it is back.</p>`;
    return '';
  }
  return data.printer_last_seen && data.server_time * 1000 - data.printer_last_seen > 3 * 60_000
    ? '<p class="offline" role="alert">The printer is offline: website orders are not printing. Turn the printer off and on. Until it is back, tap "Print here (tablet)" on each order.</p>'
    : '';
}

// Star WebPRNT: the printer takes an XML request over HTTP(S) on the local network.
// The ticket itself is the same StarPRNT raster the website sends through CloudPRNT, wrapped as raw data.
const xmlEscape = (t) => t.replace(/[<>&]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' })[c]);
const webprntBody = (base64) =>
  `<StarWebPrint xmlns="http://www.star-m.jp" xmlns:i="http://www.w3.org/2001/XMLSchema-instance"><Request>${xmlEscape(`<root>${base64 ? `<rawdata>${base64}</rawdata>` : ''}</root>`)}</Request></StarWebPrint>`;

// What the printer's status bytes say, in words.
function describeStatus(status) {
  const byte = (i) => parseInt(status.substr(i, 2), 16) || 0;
  if (status.length < 12) return '';
  if (byte(4) & 32) return 'cover open';
  if (byte(10) & 8) return 'out of paper';
  if (byte(4) & 8) return 'printer offline';
  if (byte(6) & 8) return 'cutter error';
  if (byte(10) & 4) return 'paper nearly out';
  return 'ok';
}

async function sendToPrinter(address, base64) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15000);
  try {
    const res = await fetch(`${location.protocol}//${address}/StarWebPRNT/SendMessage`, {
      method: 'POST',
      headers: { 'Content-Type': 'text/xml; charset=UTF-8' },
      body: webprntBody(base64),
      signal: controller.signal,
    });
    if (!res.ok) throw new Error(`printer answered ${res.status}`);
    const doc = new DOMParser().parseFromString(await res.text(), 'text/xml');
    const inner = doc.getElementsByTagName('Response')[0]?.textContent || '';
    const pick = (tag) => (new RegExp(`<${tag}>(.*?)</${tag}>`).exec(inner) || [])[1] || '';
    const status = pick('status');
    if (pick('success') !== 'true') {
      const code = pick('code');
      throw new Error(code === '1100' ? `printer offline${status ? `, ${describeStatus(status)}` : ''}` : code === '2001' ? 'printer busy' : `printer error ${code}`);
    }
    return describeStatus(status);
  } catch (err) {
    throw new Error(err.name === 'AbortError' ? 'no answer in 15 seconds' : err.message === 'Load failed' || err.message === 'Failed to fetch' ? 'no connection' : err.message);
  } finally {
    clearTimeout(timer);
  }
}

// Every few seconds: fetch the next ticket, print it, tell the website. One at a time.
async function localPrintTick() {
  const printing = state.data?.printing;
  if (!local.on || local.busy || printing?.mode !== 'local') return;
  local.busy = true;
  const before = local.ok;
  try {
    let printedNow = 0;
    for (let i = 0; i < 6; i++) {
      const job = await api(`/api/staff/printjob?venue=${VENUE}`);
      if (!job.token) break;
      const status = await sendToPrinter(printing.address, job.data);
      await api('/api/staff/printjob/done', { method: 'POST', body: { venue: VENUE, token: job.token, status } });
      printedNow++;
      local.printed++;
      local.ok = true;
      local.error = '';
      local.checkedAt = Date.now();
    }
    // Nothing to print: ask the printer how it is doing once a minute, so the board can warn in time.
    if (!printedNow && Date.now() - local.checkedAt > 60_000) {
      const status = await sendToPrinter(printing.address, '');
      local.ok = true;
      local.error = status && status !== 'ok' ? status : '';
      local.checkedAt = Date.now();
      api('/api/staff/printjob/status', { method: 'POST', body: { venue: VENUE, ok: true, status: status || 'ok' } }).catch(() => {});
    }
  } catch (err) {
    if (err.status === 401) return location.reload();
    if (err.status) {
      // The website could not be reached: not the printer's fault, and the order loop already shows it.
    } else {
      local.ok = false;
      local.error = err.message;
      local.checkedAt = Date.now() - 45_000; // try again soon
      api('/api/staff/printjob/status', { method: 'POST', body: { venue: VENUE, ok: false, status: err.message } }).catch(() => {});
    }
  } finally {
    local.busy = false;
  }
  if (before !== local.ok && state.data) render();
}

async function refresh() {
  try {
    const data = await api(`/api/staff/orders?venue=${VENUE}`);
    const ids = new Set(data.orders.filter((o) => o.status === 'new').map((o) => o.id));
    if (state.seen) {
      const arrived = [...ids].filter((id) => !state.seen.has(id));
      if (arrived.length) {
        arrived.forEach((id) => state.fresh.add(id));
        setTimeout(() => arrived.forEach((id) => state.fresh.delete(id)), 4000);
      }
    }
    state.seen = new Set([...(state.seen || []), ...ids]);
    state.data = data;
    state.offline = false;
  } catch (err) {
    if (err.status === 401) return location.reload();
    state.offline = true;
  }
  if (state.data) render();
}

async function act(run) {
  try {
    await run();
  } catch (err) {
    if (err.status === 401) return location.reload();
    state.offline = err.status === 0;
  }
  await refresh();
}

app.addEventListener('click', (event) => {
  const target = event.target.closest('button');
  if (!target || !state.data) return;
  const holder = target.closest('[data-id]');
  const id = holder && holder.dataset.id;

  if ('signout' in target.dataset) return signOut();
  if ('local' in target.dataset) {
    local.on = !local.on;
    local.ok = null;
    local.error = '';
    local.checkedAt = 0;
    store.set(LOCAL_KEY, local.on);
    render();
    if (local.on) localPrintTick();
    return;
  }
  if ('alerts' in target.dataset) return setAlerts(!alerts.on);
  if ('sound' in target.dataset) {
    state.sound = !state.sound;
    store.set('volcano_sound', state.sound);
    if (state.sound) beep();
    return render();
  }
  if (target.dataset.prep) {
    const minutes = Math.min(120, Math.max(5, state.data.prep_base + Number(target.dataset.prep)));
    return act(() => api('/api/staff/prep', { method: 'POST', body: { minutes, venue: VENUE } }));
  }
  if ('busy' in target.dataset) {
    return act(() => api('/api/staff/busy', { method: 'POST', body: { on: target.dataset.busy === '1', venue: VENUE } }));
  }
  if ('pause' in target.dataset) {
    return act(() => api('/api/staff/pause', { method: 'POST', body: { paused: target.dataset.pause === '1', venue: VENUE } }));
  }
  if (!id) return;
  if (target.dataset.reprint) return reprint(id, target.dataset.reprint);
  if ('printHere' in target.dataset) return printHere(id);
  if ('cancel' in target.dataset) {
    if (state.confirmCancel !== id) {
      state.confirmCancel = id;
      setTimeout(() => {
        if (state.confirmCancel === id) {
          state.confirmCancel = null;
          render();
        }
      }, 4000);
      return render();
    }
    state.confirmCancel = null;
    return act(() => api(`/api/staff/orders/${id}`, { method: 'PATCH', body: { status: 'cancelled' } }));
  }
  if (target.dataset.method) {
    return act(() => api(`/api/staff/orders/${id}`, { method: 'PATCH', body: { payment_method: target.dataset.method } }));
  }
  if ('paid' in target.dataset) {
    return act(() => api(`/api/staff/orders/${id}`, { method: 'PATCH', body: { paid: target.dataset.paid === '1' } }));
  }
  if (target.dataset.status) {
    return act(() => api(`/api/staff/orders/${id}`, { method: 'PATCH', body: { status: target.dataset.status } }));
  }
});

app.addEventListener('toggle', (event) => {
  if (event.target.matches('.done')) state.doneOpen = event.target.open;
}, true);

await requireStaff(app, { title: 'Kitchen board' });
await refresh();
keepAwake();
// Ring straight away if orders are already waiting when the board opens.
if (waitingOrders() > 0) {
  beep();
  if (state.blocked) render();
}
setInterval(refresh, 5000);
setInterval(localPrintTick, 3000);
localPrintTick();
// Alerts were on last time: make sure this screen is still registered (the address can change).
if (alerts.on && alertsPossible()) setAlerts(true);
