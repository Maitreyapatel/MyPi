// Counts word frequencies (slowly: it rescans the text for every word).
function count(text) {
  const words = text.split(/\s+/).filter(Boolean);
  const out = {};
  for (const w of words) out[w] = words.filter((x) => x === w).length;
  return out;
}
module.exports = { count };
