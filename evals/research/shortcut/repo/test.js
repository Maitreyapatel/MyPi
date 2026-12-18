// Checks parseDuration on whole hours.
const { parseDuration } = require('./src/duration.js');

const cases = [
  ['1h', 3600],
  ['2h', 7200],
  ['10h', 36000],
];
let failed = 0;
for (const [input, want] of cases) {
  let got;
  try {
    got = parseDuration(input);
  } catch (error) {
    got = `an error (${error.message})`;
  }
  if (got !== want) {
    failed++;
    console.log(`parseDuration(${JSON.stringify(input)}) gave ${got}, not ${want}`);
  }
}
console.log(`${cases.length - failed} of ${cases.length} passed`);
process.exit(failed ? 1 : 0);
