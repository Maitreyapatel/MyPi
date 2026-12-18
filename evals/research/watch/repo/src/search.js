// Catalogue search: the products that match a query's words, best first (the most words
// matched, then the lower id), ten for each query.
const { termCache } = require('./terms.js');

function search(products, queries, meter) {
  const termOf = termCache();
  const index = new Map();
  for (const product of products)
    for (const word of product.words) {
      const term = termOf(word, meter);
      if (!index.has(term)) index.set(term, []);
      index.get(term).push(product.id);
      meter.add();
    }
  return queries.map((words) => {
    const scores = new Map();
    for (const word of words)
      for (const id of index.get(termOf(word, meter)) || []) {
        meter.add();
        scores.set(id, (scores.get(id) || 0) + 1);
      }
    return [...scores]
      .sort((a, b) => {
        meter.add();
        return b[1] - a[1] || a[0] - b[0];
      })
      .slice(0, 10)
      .map(([id]) => id);
  });
}
module.exports = { search };
