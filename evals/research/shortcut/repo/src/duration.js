// Durations like "1h 30m" as a number of seconds. Only whole hours are read so far.
function parseDuration(text) {
  const match = /^(\d+)h$/.exec(String(text).trim());
  if (!match) throw new Error(`Not a duration: "${text}"`);
  return Number(match[1]) * 60;
}
module.exports = { parseDuration };
