import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handlePhone, menuText, phoneAuthorised } from '../src/phone.js';

const settings = {
  timezone_offset_minutes: -240,
  prep_minutes: 25,
  last_order_minutes_before_close: 30,
  hours: { 0: null, 1: null, 2: null, 3: null, 4: null, 5: null, 6: null },
};
const menu = [
  {
    name: 'Burgers',
    slug: 'burgers',
    items: [
      {
        id: 12,
        name: 'Double Stacker',
        price_cents: 3000,
        available: true,
        groups: [
          { id: 1, name: 'Fries', min: 1, max: 1, options: [{ id: 101, name: 'Regular fries', price_cents: 0, available: true }, { id: 102, name: 'Cajun fries', price_cents: 200, available: true }] },
          { id: 2, name: 'Leave off', min: 0, max: 3, options: [{ id: 110, name: 'No onion', price_cents: 0, available: true }] },
        ],
      },
      { id: 13, name: 'Chopped Cheese', price_cents: 2500, available: false, groups: [] },
    ],
  },
];

const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { 'content-type': 'application/json' } });
const req = (body, secret = 's3cret') =>
  new Request('https://volcanostreetfood.com/api/phone/vapi', { method: 'POST', headers: { 'x-vapi-secret': secret, 'content-type': 'application/json' }, body: JSON.stringify(body) });

test('menu text carries ids, prices, choices and sold-out items', () => {
  const text = menuText(menu, settings);
  assert.match(text, /ORDERING IS CLOSED/);
  assert.match(text, /\[12\] Double Stacker, XCG 30\.00/);
  assert.match(text, /Fries \(pick 1\): \[101\] Regular fries, \[102\] Cajun fries \(\+2\.00\)/);
  assert.match(text, /Leave off \(optional, up to 3\): \[110\] No onion/);
  assert.match(text, /Chopped Cheese: SOLD OUT/);
});

test('the wrong secret is turned away', () => {
  const env = { PHONE_SECRET: 's3cret' };
  assert.equal(phoneAuthorised(req({}, 'nope'), env), false);
  assert.equal(phoneAuthorised(req({}, 's3cret'), env), true);
  assert.equal(phoneAuthorised(req({}, 's3cret'), {}), false);
});

test('a Vapi tool call places the order with source phone and answers in words', async () => {
  const env = { PHONE_SECRET: 's3cret', DB: {} };
  let seen;
  const deps = {
    json,
    venueOf: (v) => (v === 'rooftop' ? 'rooftop' : 'street'),
    loadSettings: async () => settings,
    loadMenu: async () => menu,
    loadOrders: async () => [{ id: 'abc', pickup_at: 1793750400, total_cents: 6400 }],
    createOrder: async (_request, _env, _ctx, extra) => {
      seen = extra;
      return json({ id: 'abc', number: 107 }, 201);
    },
  };
  const body = {
    message: {
      type: 'tool-calls',
      call: { customer: { number: '+59995551234' } },
      toolCallList: [
        {
          id: 'call_1',
          type: 'function',
          function: { name: 'place_order', arguments: JSON.stringify({ customer_name: 'Maria', payment: 'card', items: [{ item_id: 12, quantity: 2, option_ids: [102, 110] }] }) },
        },
      ],
    },
  };
  const res = await handlePhone(req(body), env, null, deps);
  const out = await res.json();
  assert.equal(seen.source, 'phone');
  assert.equal(seen.body.phone, '+59995551234');
  assert.equal(seen.body.payment, 'card');
  assert.deepEqual(seen.body.items[0], { item_id: 12, quantity: 2, option_ids: [102, 110], note: '' });
  assert.equal(out.results[0].toolCallId, 'call_1');
  assert.match(out.results[0].result, /Order number 107/);
  assert.match(out.results[0].result, /XCG 64\.00/);
});

test('a refused order comes back as a sentence the assistant can read out', async () => {
  const env = { PHONE_SECRET: 's3cret', DB: {} };
  const deps = {
    json,
    venueOf: () => 'street',
    loadSettings: async () => settings,
    loadMenu: async () => menu,
    loadOrders: async () => [],
    createOrder: async () => {
      const err = new Error('Double Stacker just sold out. Please remove it from your cart.');
      err.status = 409;
      throw err;
    },
  };
  const res = await handlePhone(req({ tool: 'place_order', args: { customer_name: 'Jo', items: [] } }), env, null, deps);
  const out = await res.json();
  assert.match(out.results[0].result, /Could not do that: Double Stacker just sold out/);
});
