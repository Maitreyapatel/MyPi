// The unit price of one order line, in cents, from the metered price service.
function priceOf(service, line) {
  const quote = service.price(line.sku, line.day, { details: true });
  return quote.price;
}
module.exports = { priceOf };
