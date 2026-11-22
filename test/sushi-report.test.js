import { test } from 'node:test';
import assert from 'node:assert/strict';
import { monthRange, shiftMonth, sushiCatalogue, sushiCsvRows, sushiMonth } from '../public/sushi-report.js';

const menu = [
  { venue: 'street', name: 'Burgers', slug: 'burgers', items: [{ id: 1, name: 'Double Stacker' }] },
  { venue: 'rooftop', name: 'Famous Rolls', slug: 'rooftop-famous-rolls', items: [{ id: 10017, name: 'California Roll' }, { id: 10018, name: 'Kaiyo Roll' }] },
  { venue: 'rooftop', name: 'Appetizer', slug: 'rooftop-appetizer', items: [{ id: 10005, name: 'Gyoza beef (cooked)' }] },
  { venue: 'rooftop', name: 'Cocktails', slug: 'rooftop-cocktails', items: [{ id: 20001, name: 'Lychee Martini', alcohol: true }] },
  { venue: 'rooftop', name: 'Soft drinks', slug: 'rooftop-drinks', items: [{ id: 20002, name: 'Cola' }] },
];

const order = (id, status, items, extra = {}) => ({ id, number: id.length, status, service_day: '2026-12-05', created_at: 1, customer_name: 'Ana', payment_method: 'cash', payment_status: 'paid', items, ...extra });

test('only rooftop sushi counts: no drinks, no street food, no cancelled orders', () => {
  const cat = sushiCatalogue(menu);
  const r = sushiMonth(
    [
      order('a', 'done', [
        { item_id: 10017, name: 'California Roll', options: ['Shrimp tempura mix'], quantity: 2, unit_price_cents: 3000 },
        { item_id: 20001, name: 'Lychee Martini', options: [], quantity: 1, unit_price_cents: 1500 },
        { item_id: 20002, name: 'Cola', options: [], quantity: 1, unit_price_cents: 400 },
      ]),
      order('bb', 'cancelled', [{ item_id: 10018, name: 'Kaiyo Roll', options: [], quantity: 5, unit_price_cents: 3200 }]),
      order('ccc', 'ready', [{ item_id: 10005, name: 'Gyoza beef (cooked)', options: [], quantity: 1, unit_price_cents: 1200 }]),
      order('dddd', 'done', [{ item_id: 1, name: 'Double Stacker', options: [], quantity: 1, unit_price_cents: 2500 }], { venue: 'street' }),
    ],
    cat
  );
  assert.equal(r.totals.dishes, 3);
  assert.equal(r.totals.sales_cents, 7200);
  assert.equal(r.totals.orders, 2);
  assert.deepEqual(r.dishes.map((d) => [d.name, d.quantity]), [['California Roll', 2], ['Gyoza beef (cooked)', 1]]);
  assert.deepEqual(r.extras, [{ name: 'Shrimp tempura mix', quantity: 2 }]);
  const rows = sushiCsvRows('2026-12', r);
  assert.ok(rows[0][0].startsWith('Jimmy report'));
  assert.ok(rows.some((row) => row[0] === 'Total' && row[2] === 3 && row[3] === '72.00'));
});

test('months', () => {
  assert.deepEqual(monthRange('2026-02'), { from: '2026-02-01', to: '2026-02-28' });
  assert.deepEqual(monthRange('2028-02'), { from: '2028-02-01', to: '2028-02-29' });
  assert.equal(shiftMonth('2026-01', -1), '2025-12');
  assert.equal(shiftMonth('2026-11', 1), '2026-12');
});
