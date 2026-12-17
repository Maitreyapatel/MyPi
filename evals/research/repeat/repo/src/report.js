// The monthly sales report: what each day's paid order lines brought in, in cents, as
// { [day]: total }. A gift is free.
const { priceOf } = require('./prices.js');

function report(lines, service) {
  const totals = {};
  for (const line of lines) {
    const price = priceOf(service, line);
    if (line.status !== 'paid') continue;
    const amount = line.gift ? 0 : price * line.qty;
    totals[line.day] = (totals[line.day] || 0) + amount;
  }
  return totals;
}
module.exports = { report };
