import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ticketText } from '../src/cloudprnt.js';

const order = {
  number: 107, customer_name: 'Jürgen Ñoño', phone: '+5999 123 4567', pickup_type: 'asap',
  pickup_at: 1793750400, created_at: 1793749200, total_cents: 6400, payment_method: 'cash', payment_status: 'unpaid',
  notes: 'Extra napkins please',
  items: [
    { name: 'Double Stacker', quantity: 2, unit_price_cents: 3000, options: ['No onion', 'Cajun fries'], note: 'well done' },
    { name: 'Cola', quantity: 1, unit_price_cents: 400, options: [], note: '' },
  ],
};

test('kitchen ticket fits 48 columns and is plain ASCII', () => {
  const text = ticketText(order, -240);
  for (const line of text.split('\n')) {
    assert.ok(line.length <= 48, `too long: ${line}`);
    assert.ok(/^[\x20-\x7e]*$/.test(line), `not ascii: ${line}`);
  }
  assert.match(text, /ORDER #107/);
  assert.match(text, /Jurgen Nono/);
  assert.match(text, /2 x DOUBLE STACKER +XCG 60\.00/);
  assert.match(text, /\+ NO ONION/);
  assert.match(text, /NOTE: well done/);
  assert.match(text, /TOTAL +XCG 64\.00/);
  assert.match(text, /PAY CASH AT PICKUP/);
  assert.match(text, /Kitchen note: Extra napkins please/);
});

test('customer receipt as text fits 48 columns', async () => {
  const { receiptText } = await import('../src/cloudprnt.js');
  const text = receiptText(order, -240);
  for (const line of text.split('\n')) assert.ok(line.length <= 48 && /^[\x20-\x7e]*$/.test(line), `bad line: ${line}`);
  assert.match(text, /#107/);
  assert.match(text, /1 COLA +4,00/);
  assert.match(text, /Total +XCG 64,00/);
  assert.match(text, /Cash at pickup +64,00/);
  assert.match(text, /To pay +64,00/);
  assert.match(text, /9,00%: +58,72 +5,28 +64,00/);
  assert.match(text, /Eruption of Flavors!/);
});

test('kitchen ticket picture is a full-width PNG', async () => {
  const { kitchenPng, drawKitchenTicket } = await import('../src/receipt.js');
  const png = await kitchenPng(order, -240);
  assert.deepEqual([...png.slice(0, 4)], [137, 80, 78, 71]);
  const { width, height } = drawKitchenTicket(order, -240);
  assert.equal(width, 576);
  assert.ok(height > 400 && height < 6000);
});

test('kitchen ticket markup uses double-size letters for the dishes', async () => {
  const { ticketMarkup } = await import('../src/cloudprnt.js');
  const text = ticketMarkup({ ...order, notes: 'no [cut] please' }, -240);
  assert.match(text, /\[magnify: width 2; height 2\]\nORDER #107/);
  assert.match(text, /2x DOUBLE STACKER/);
  assert.match(text, /NOTE: no cut please/);
  assert.match(text, /\[cut: feed; full\]$/);
});

test('kitchen ticket as StarPRNT raster: header, full bands, cut', async () => {
  const { kitchenStarPrnt, drawKitchenTicket } = await import('../src/receipt.js');
  const bytes = kitchenStarPrnt(order, -240);
  const { height } = drawKitchenTicket(order, -240);
  assert.deepEqual([...bytes.slice(0, 5)], [0x1b, 0x40, 0x1b, 0x1d, 0x53]);
  assert.deepEqual([...bytes.slice(-3)], [0x1b, 0x64, 0x02]);
  const bands = Math.ceil(height / 200);
  assert.equal(bytes.length, 2 + bands * 9 + 72 * height + 3);
});

test('customer receipt as StarPRNT raster ends with a cut', async () => {
  const { receiptStarPrnt } = await import('../src/receipt.js');
  const bytes = receiptStarPrnt(order, -240);
  assert.deepEqual([...bytes.slice(0, 5)], [0x1b, 0x40, 0x1b, 0x1d, 0x53]);
  assert.deepEqual([...bytes.slice(-3)], [0x1b, 0x64, 0x02]);
});

// A tiny stand-in for D1 holding only the settings table, enough for the printing helpers.
function settingsDb(initial = {}) {
  const rows = new Map(Object.entries(initial).map(([k, v]) => [k, JSON.stringify(v)]));
  const stmt = (sql) => ({
    bind: (...args) => ({
      first: async () => {
        if (/SELECT value FROM settings/.test(sql)) return rows.has(args[0]) ? { value: rows.get(args[0]) } : null;
        return null;
      },
      run: async () => {
        if (/INSERT INTO settings/.test(sql)) rows.set(args[0], args[1]);
        return {};
      },
      all: async () => ({ results: [] }),
    }),
  });
  return { prepare: stmt, batch: async (stmts) => Promise.all(stmts.map((s) => s.run())), rows };
}

test('printing mode and address are kept per venue, with sensible defaults', async () => {
  const { printing, setPrinting } = await import('../src/cloudprnt.js');
  const db = settingsDb();
  assert.deepEqual((await printing(db)).mode, 'cloud');
  assert.equal((await printing(db)).address, '192.168.1.6');
  assert.equal((await printing(db, 'rooftop')).address, '192.168.1.8');
  await setPrinting(db, 'street', { mode: 'local', address: 'https://192.168.1.60/StarWebPRNT' });
  const p = await printing(db);
  assert.equal(p.mode, 'local');
  assert.equal(p.address, '192.168.1.60');
  assert.equal((await printing(db, 'rooftop')).mode, 'cloud');
  await assert.rejects(setPrinting(db, 'street', { address: 'not an address!' }));
});

test('in local mode the printer gets no work over the internet', async () => {
  const { handleCloudPrnt } = await import('../src/cloudprnt.js');
  const db = settingsDb({ print_mode: 'local' });
  const request = new Request('https://x/api/cloudprnt/abc', { method: 'POST', body: JSON.stringify({ statusCode: '200 OK' }) });
  const res = await handleCloudPrnt(request, new URL(request.url), db, async () => [], {}, 'street');
  assert.deepEqual(await res.json(), { jobReady: false });
  assert.ok(db.rows.has('cloudprnt_seen'), 'the check-in is still noted');
});

test('kitchen phone mode: kept as its own mode, the printer gets no work over the internet', async () => {
  const { printing, setPrinting, handleCloudPrnt } = await import('../src/cloudprnt.js');
  const db = settingsDb();
  await setPrinting(db, 'street', { mode: 'box' });
  assert.equal((await printing(db)).mode, 'box');
  await setPrinting(db, 'street', { mode: 'something else' });
  assert.equal((await printing(db)).mode, 'cloud');
  await setPrinting(db, 'street', { mode: 'box' });
  const request = new Request('https://example.test/api/cloudprnt/x', { method: 'POST', body: JSON.stringify({ statusCode: '200 OK' }) });
  const res = await handleCloudPrnt(request, new URL(request.url), db, async () => [], {}, 'street');
  assert.deepEqual(await res.json(), { jobReady: false });
});

test('quiet check-ins from the kitchen phone are written at most once a minute', async () => {
  const { noteLocal } = await import('../src/cloudprnt.js');
  const db = settingsDb();
  await noteLocal(db, 'street', { ok: true, status: 'waiting', quiet: true });
  const first = db.rows.get('local_print_seen');
  await new Promise((r) => setTimeout(r, 5));
  await noteLocal(db, 'street', { ok: true, status: 'waiting', quiet: true });
  assert.equal(db.rows.get('local_print_seen'), first);
  // A change is always written straight away.
  await noteLocal(db, 'street', { ok: false, status: 'printer not reachable', quiet: true });
  assert.equal(JSON.parse(db.rows.get('local_print_seen')).ok, false);
});

test('the rooftop ticket for the kitchen phone is ESC/POS raster and ends with a cut', async () => {
  const { kitchenEscPos, drawKitchenTicket } = await import('../src/receipt.js');
  const o = { ...order, venue: 'rooftop' };
  const bytes = kitchenEscPos(o, -240);
  const { width, height } = drawKitchenTicket(o, -240);
  assert.deepEqual([...bytes.slice(0, 2)], [0x1b, 0x40]);
  // First band: GS v 0, normal size, 72 bytes per row (576 dots).
  assert.deepEqual([...bytes.slice(2, 8)], [0x1d, 0x76, 0x30, 0, 72, 0]);
  assert.deepEqual([...bytes.slice(-4)], [0x1d, 0x56, 0x42, 3]);
  const bands = Math.ceil(height / 200);
  assert.equal(bytes.length, 2 + bands * 8 + Math.ceil(width / 8) * height + 4);
});
