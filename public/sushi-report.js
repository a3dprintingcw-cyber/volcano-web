// The Jimmy report: monthly sushi report for Volcano Experience (the rooftop).
// The sushi chef is paid on what was sold, so at the end of each month the owners download
// every rooftop sushi dish sold through the website. Drinks are left out, now and later:
// any rooftop section or dish that is a drink (or contains alcohol) is not sushi.
//
// Pure functions only, so the same code runs in the manager page and in the tests.

const DRINK_WORDS = /\b(drink|drinks|beverage|beverages|cocktail|cocktails|mocktail|beer|beers|wine|wines|soda|sodas|juice|water|sake bar|spirits|shots?)\b/i;

const COUNTED = new Set(['new', 'preparing', 'ready', 'done']);

// Which dishes count as sushi: every rooftop dish, except drinks.
// Dishes that were removed from the menu still count for the months they were sold in.
export function sushiCatalogue(menu) {
  const byId = new Map();
  for (const cat of menu || []) {
    if ((cat.venue || 'street') !== 'rooftop') continue;
    const drinkSection = DRINK_WORDS.test(`${cat.name} ${cat.slug || ''}`);
    for (const item of cat.items || []) {
      const drink = drinkSection || item.alcohol || DRINK_WORDS.test(item.name);
      byId.set(Number(item.id), { name: item.name, section: cat.name, sushi: !drink });
    }
  }
  return byId;
}

// Every day of a month as YYYY-MM-DD, and the month before or after.
export const monthRange = (month) => {
  const [y, m] = month.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return { from: `${month}-01`, to: `${month}-${String(last).padStart(2, '0')}` };
};
export const shiftMonth = (month, n) => {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
};
export const monthName = (month) => new Date(`${month}-15T12:00:00Z`).toLocaleDateString('en-US', { month: 'long', year: 'numeric', timeZone: 'UTC' });

// The figures for one month, from the rooftop orders of that month (as the orders list returns them).
export function sushiMonth(orders, catalogue) {
  const dishes = new Map();
  const extras = new Map();
  const lines = [];
  const orderIds = new Set();
  let pieces = 0;
  let cents = 0;
  for (const o of orders) {
    if (!COUNTED.has(o.status)) continue;
    if (o.venue && o.venue !== 'rooftop') continue;
    for (const l of o.items || []) {
      const known = catalogue.get(Number(l.item_id));
      // Lines saved before item ids were kept: fall back on the name.
      const sushi = known ? known.sushi : !DRINK_WORDS.test(l.name);
      if (!sushi) continue;
      const qty = Number(l.quantity) || 0;
      const lineCents = (Number(l.unit_price_cents) || 0) * qty;
      const name = known?.name || l.name;
      const d = dishes.get(name) || { name, section: known?.section || '', quantity: 0, sales_cents: 0 };
      d.quantity += qty;
      d.sales_cents += lineCents;
      dishes.set(name, d);
      for (const opt of l.options || []) {
        const e = extras.get(opt) || { name: opt, quantity: 0 };
        e.quantity += qty;
        extras.set(opt, e);
      }
      pieces += qty;
      cents += lineCents;
      orderIds.add(o.id);
      lines.push({
        day: o.service_day,
        created_at: o.created_at,
        number: o.number,
        customer: o.customer_name,
        dish: name,
        extras: (l.options || []).join(', '),
        quantity: qty,
        line_cents: lineCents,
        payment: o.payment_method,
        payment_status: o.payment_status,
      });
    }
  }
  lines.sort((a, b) => a.created_at - b.created_at);
  return {
    dishes: [...dishes.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name)),
    extras: [...extras.values()].sort((a, b) => b.quantity - a.quantity || a.name.localeCompare(b.name)),
    lines,
    totals: { dishes: pieces, sales_cents: cents, orders: orderIds.size },
  };
}

const xcg = (c) => (c / 100).toFixed(2);
const payText = (l) =>
  l.payment === 'sentoo' ? (l.payment_status === 'paid' ? 'Paid online' : 'Online, not paid') : l.payment === 'cash' ? 'Cash' : l.payment === 'card' ? 'Card' : 'Not recorded';

// The download: one sheet with the totals per dish, the extra toppings and every dish sold.
export function sushiCsvRows(month, report, { timeOf = (s) => String(s) } = {}) {
  const t = report.totals;
  return [
    ['Jimmy report: sushi sold through the website, Volcano Experience'],
    ['Month', monthName(month)],
    ['Sushi dishes sold', t.dishes],
    ['Sushi sales (XCG)', xcg(t.sales_cents)],
    ['Orders with sushi', t.orders],
    ['Not counted', 'Drinks, cancelled orders, online payments that never went through'],
    [],
    ['PER DISH'],
    ['Dish', 'Menu section', 'Sold', 'Sales (XCG)'],
    ...report.dishes.map((d) => [d.name, d.section, d.quantity, xcg(d.sales_cents)]),
    ['Total', '', t.dishes, xcg(t.sales_cents)],
    [],
    ['EXTRA TOPPINGS'],
    ['Topping', 'Times chosen'],
    ...(report.extras.length ? report.extras.map((e) => [e.name, e.quantity]) : [['None', 0]]),
    [],
    ['EVERY SUSHI DISH SOLD'],
    ['Day', 'Time', 'Order', 'Customer', 'Dish', 'Extras', 'Quantity', 'Amount (XCG)', 'Payment'],
    ...report.lines.map((l) => [l.day, timeOf(l.created_at), l.number, l.customer, l.dish, l.extras, l.quantity, xcg(l.line_cents), payText(l)]),
  ];
}
