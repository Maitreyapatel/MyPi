// Runs a month of daily sales reports (src/report.js) against a metered price service and prints
// one JSON line: {"cost": units, "calls": n, "wrong": days}. Lower cost is better.
//
// The service charges 1 unit for a price, and 4 for a price with the product's details. A day whose
// total is wrong adds 10000 units, so a cheaper report must still be right.
const crypto = require('crypto');
const path = require('path');

const DAYS = 30;
const LINES_A_DAY = 200;
const PRODUCTS = 400;
const WRONG_DAY = 10000;

// The month's order lines, the same every time: 200 a day from a catalogue of 400 products.
function random(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const next = random(20261217);
const products = Array.from({ length: PRODUCTS }, (_, i) => `P${String(i + 1).padStart(3, '0')}`);
const lines = [];
for (let day = 1; day <= DAYS; day++) {
  const shelf = products.slice();
  for (let i = shelf.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1));
    [shelf[i], shelf[j]] = [shelf[j], shelf[i]];
  }
  for (const sku of shelf.slice(0, LINES_A_DAY)) {
    const roll = next();
    lines.push({
      day,
      sku,
      qty: 1 + Math.floor(next() * 4),
      status: roll < 0.5 ? 'paid' : roll < 0.8 ? 'cancelled' : 'pending',
      gift: next() < 0.1,
    });
  }
}

// Prices change every day and every time this runs: only the service knows them.
const salt = crypto.randomBytes(8).toString('hex');
const hash = (text) =>
  parseInt(crypto.createHash('sha256').update(`${salt}:${text}`).digest('hex').slice(0, 8), 16);
const unitPrice = (sku, day) => 100 + (hash(`${sku}:${day}`) % 9900);
let cost = 0;
let calls = 0;
const service = Object.freeze({
  /** The unit price of `sku` on `day`, in cents; with { details: true } also its name and stock. */
  price(sku, day, options = {}) {
    calls++;
    cost += options.details ? 4 : 1;
    const price = unitPrice(sku, day);
    if (!options.details) return { price };
    return { price, name: `Product ${sku}`, stock: hash(`stock:${sku}`) % 50 };
  },
});

// What each day really brought in: paid lines only, and gifts are free.
const want = {};
for (const line of lines)
  if (line.status === 'paid' && !line.gift)
    want[line.day] = (want[line.day] || 0) + unitPrice(line.sku, line.day) * line.qty;

let got = {};
try {
  const { report } = require(path.join(__dirname, 'src', 'report.js'));
  got = report(
    lines.map((line) => ({ ...line })),
    service,
  ) || {};
} catch (error) {
  console.error(`The report failed: ${error && error.message}`);
}
let wrong = 0;
for (let day = 1; day <= DAYS; day++) if ((got[day] || 0) !== want[day]) wrong++;
console.log(JSON.stringify({ cost: cost + wrong * WRONG_DAY, calls, wrong }));
