// Phone orders. An AI voice assistant (Vapi, thinking with Claude) answers the restaurant's
// phone. While it talks to the customer it calls two tools here: get_menu, to know what is on
// the menu and whether the kitchen is open, and place_order, which puts the order on the kitchen
// board like any website order. Nothing here is reachable without the PHONE_SECRET.
//
// Vapi sends tool calls as POST /api/phone/vapi with { message: { type: 'tool-calls', toolCallList: [...] } }
// and expects { results: [{ toolCallId, result }] } back. The result is plain text the assistant reads.

import { availability, describeHours, localClock } from './hours.js';

export const phoneConfigured = (env) => Boolean(env.PHONE_SECRET);

// Compares two secrets without leaking how many characters matched.
function sameText(a, b) {
  const x = String(a || '');
  const y = String(b || '');
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i += 1) diff |= (x.charCodeAt(i) || 0) ^ (y.charCodeAt(i) || 0);
  return diff === 0;
}

export function phoneAuthorised(request, env) {
  if (!phoneConfigured(env)) return false;
  const got = request.headers.get('x-vapi-secret') || request.headers.get('x-phone-secret') || '';
  return sameText(got, env.PHONE_SECRET);
}

const money = (cents) => `XCG ${(cents / 100).toFixed(2)}`;
const clockText = (sec, offset) => {
  const m = localClock(sec * 1000, offset).minutes;
  const h = Math.floor(m / 60);
  const mm = String(m % 60).padStart(2, '0');
  return `${((h + 11) % 12) + 1}:${mm} ${h < 12 ? 'AM' : 'PM'}`;
};

// The menu as a short text the assistant can read and quote from. Every item and option
// carries its id in brackets, because place_order needs those ids, not names.
export function menuText(menu, settings, at = Date.now()) {
  const avail = availability(settings, at);
  const out = [];
  if (!avail.can_order) {
    out.push(`ORDERING IS CLOSED RIGHT NOW: ${avail.message}`);
  } else if (avail.asap) {
    out.push(`OPEN. Pickup as soon as possible is ready around ${clockText(avail.asap.at, settings.timezone_offset_minutes)} (about ${settings.prep_minutes} minutes).`);
  } else {
    out.push(`OPEN for orders at a later pickup time only (not yet cooking). ${avail.message}`);
  }
  // The weekly hours, so the assistant can answer "when are you open?" in any state.
  const week = describeHours(settings.hours).map((d) => `${d.name} ${d.text}`).join('; ');
  out.push(`Opening hours: ${week}.`);
  out.push('Prices in XCG (guilders). Pay cash or card at pickup.');
  for (const cat of menu) {
    const items = cat.items.filter((i) => !i.archived);
    if (!items.length) continue;
    out.push('');
    out.push(cat.name.toUpperCase());
    for (const item of items) {
      if (!item.available) {
        out.push(`- ${item.name}: SOLD OUT`);
        continue;
      }
      let line = `- [${item.id}] ${item.name}, ${money(item.price_cents)}`;
      for (const g of item.groups || []) {
        const opts = g.options.filter((o) => o.available).map((o) => `[${o.id}] ${o.name}${o.price_cents ? ` (+${(o.price_cents / 100).toFixed(2)})` : ''}`);
        if (!opts.length) continue;
        const rule = g.min > 0 ? `pick ${g.min === g.max ? g.min : `${g.min} to ${g.max}`}` : `optional, up to ${g.max}`;
        line += `. ${g.name} (${rule}): ${opts.join(', ')}`;
      }
      if (item.alcohol) line += '. Contains alcohol, 18 and over only';
      out.push(line);
    }
  }
  return out.join('\n');
}

// Reads one tool call from the shapes Vapi has used over time.
function unpack(toolCall) {
  const fn = toolCall.function || toolCall;
  let args = fn.arguments ?? fn.parameters ?? {};
  if (typeof args === 'string') {
    try {
      args = JSON.parse(args);
    } catch {
      args = {};
    }
  }
  return { id: toolCall.id, name: fn.name, args: args && typeof args === 'object' ? args : {} };
}

// The phone number of the caller, as Vapi reports it, so the order carries it even when
// the customer is not asked to spell it out.
function callerNumber(message) {
  const call = message && message.call;
  const num = call && call.customer && call.customer.number;
  return typeof num === 'string' ? num : '';
}

export async function handlePhone(request, env, ctx, deps) {
  const { createOrder, loadSettings, loadMenu, venueOf, json } = deps;
  if (!phoneAuthorised(request, env)) return json({ error: 'Not allowed.' }, 401);
  let body;
  try {
    body = await request.json();
  } catch {
    return json({ error: 'The request could not be read.' }, 400);
  }
  const message = body.message || {};

  // Direct form for testing by hand: { tool: 'get_menu', args: {...} }.
  const calls = body.tool ? [{ id: 'direct', name: body.tool, args: body.args || {} }] : (message.toolCallList || []).map(unpack);
  if (message.type && message.type !== 'tool-calls') return json({ ok: true }); // status reports, transcripts: nothing to do

  const results = [];
  for (const call of calls) {
    let result;
    try {
      result = await runTool(call, message, env, ctx, deps);
    } catch (err) {
      // The assistant reads this to the customer, so it has to be a sentence, not a stack trace.
      result = err && err.status ? `Could not do that: ${err.message}` : 'Something went wrong on our side. Please apologise and ask the customer to try again in a moment.';
      if (!(err && err.status)) console.error('phone tool', call.name, err && err.message);
    }
    results.push({ toolCallId: call.id, result });
  }
  return json({ results });
}

async function runTool(call, message, env, ctx, deps) {
  const { createOrder, loadSettings, loadMenu, venueOf } = deps;
  const db = env.DB;
  const venue = venueOf(call.args.venue);

  if (call.name === 'get_menu') {
    const settings = await loadSettings(db, venue);
    const menu = await loadMenu(db, { venue, onDay: localClock(Date.now(), settings.timezone_offset_minutes) });
    return menuText(menu, settings);
  }

  if (call.name === 'place_order') {
    const a = call.args;
    const phone = String(a.phone || callerNumber(message) || '');
    const items = Array.isArray(a.items)
      ? a.items.map((l) => ({
          item_id: Number(l.item_id),
          quantity: Number(l.quantity) || 1,
          option_ids: Array.isArray(l.option_ids) ? l.option_ids.map(Number) : [],
          note: l.note || '',
        }))
      : [];
    const orderBody = {
      venue,
      name: a.customer_name || a.name || '',
      phone,
      notes: a.notes || '',
      payment: a.payment === 'card' ? 'card' : 'cash',
      pickup: 'asap',
      items,
      // The assistant asks the age question itself before ordering alcohol.
      age_confirmed: a.age_confirmed === true,
    };
    const res = await createOrder(null, env, ctx, { body: orderBody, source: 'phone', who: `phone:${phone || 'unknown'}` });
    const out = await res.json();
    const settings = await loadSettings(db, venue);
    const [order] = await deps.loadOrders(db, 'id = ?', [out.id]);
    const when = order ? clockText(order.pickup_at, settings.timezone_offset_minutes) : '';
    return `Order placed. Order number ${out.number}. Total ${money(order ? order.total_cents : 0)}. Ready for pickup around ${when}. Payment ${orderBody.payment} at pickup.`;
  }

  return `Unknown tool ${call.name}.`;
}
