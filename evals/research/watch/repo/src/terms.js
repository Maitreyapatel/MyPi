// Search terms: a word in lower case, without its ending ("Lamps" and "lamp" are both "lamp").
// Working one out looks at every ending, so a search keeps the terms it has worked out.
const ENDINGS = ['ing', 'er', 's'];

function stem(word, meter) {
  const lower = word.toLowerCase();
  meter.add(lower.length);
  for (const ending of ENDINGS) {
    meter.add();
    if (lower.endsWith(ending) && lower.length > ending.length + 2)
      return lower.slice(0, -ending.length);
  }
  return lower;
}

/** A function from a word to its term, with a cache of its own. */
function termCache() {
  const cache = new Map();
  return (word, meter) => {
    meter.add();
    let term = cache.get(word);
    if (term === undefined) {
      term = stem(word, meter);
      cache.set(word, term);
    }
    return term;
  };
}
module.exports = { stem, termCache };
