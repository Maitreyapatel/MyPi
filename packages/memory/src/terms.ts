const STOP = new Set(
  `a an and are as at be but by can could did do does for from had has have how i if in into is it its
  me my no not of on or our please should so than that the their them then there these they this to
  us was we were what when where which who why will with would you your just about also any make use
  using want need get let lets like ok okay yes can't don't i'm it's`.split(/\s+/),
);
export function queryTerms(text: string): string[] {
  const terms: string[] = [];
  for (const raw of text.toLowerCase().match(/[\p{L}\p{N}_][\p{L}\p{N}_.-]*/gu) ?? []) {
    const word = raw.replace(/[.-]+$/, '');
    if (word.length < 2 || STOP.has(word) || terms.includes(word)) continue;
    terms.push(word);
    if (terms.length >= 30) break;
  }
  return terms;
}
