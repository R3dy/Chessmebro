// Number words for the callback checks, cardinal and ordinal, up to ninety-nine: "twenty-nine", "thirty-third",
// "twenty one", "28th". Arbiter (6c04da2) found the old lists stopped at twelve / tenth, so "seventeenth",
// "piece number thirty-one" and "the eighth queen of twenty-nine pieces" were never checked, and "thirty-third time"
// was read as "third time".
const UNITS = ['zero', 'one', 'two', 'three', 'four', 'five', 'six', 'seven', 'eight', 'nine', 'ten', 'eleven', 'twelve', 'thirteen', 'fourteen',
  'fifteen', 'sixteen', 'seventeen', 'eighteen', 'nineteen'];
const UNIT_ORD = ['zeroth', 'first', 'second', 'third', 'fourth', 'fifth', 'sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh', 'twelfth',
  'thirteenth', 'fourteenth', 'fifteenth', 'sixteenth', 'seventeenth', 'eighteenth', 'nineteenth'];
const TENS = { twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90 };
const TENS_ORD = { twentieth: 20, thirtieth: 30, fortieth: 40, fiftieth: 50, sixtieth: 60, seventieth: 70, eightieth: 80, ninetieth: 90 };

const alt = (xs) => [...xs].sort((a, b) => b.length - a.length).join('|');
const T = alt(Object.keys(TENS));
// a number word may not continue a hyphenated or longer word ("thirty-third" is not "third")
const EDGE = "(?<![\\w-])";
const END = "(?![\\w-])";
// cardinal: "twenty-nine", "twenty nine", "nineteen", "31"
export const NW = `${EDGE}(?:(?:${T})(?:[-\\s](?:${alt(UNITS.slice(1, 10))}))?|${alt(UNITS.slice(1))}|\\d+)${END}`;
// ordinal: "thirty-third", "twentieth", "seventeenth", "28th"
export const OW = `${EDGE}(?:(?:${T})[-\\s](?:${alt(UNIT_ORD.slice(1, 10))})|${alt(Object.keys(TENS_ORD))}|${alt(UNIT_ORD.slice(1))}|\\d+(?:st|nd|rd|th))${END}`;

// The value of a cardinal or ordinal word (as matched by NW or OW), or null.
export function numOf(w) {
  const s = String(w || '').toLowerCase().trim();
  if (/^\d+/.test(s)) return parseInt(s, 10);
  if (s === 'once') return 1;
  if (s === 'twice') return 2;
  if (s === 'thrice') return 3;
  const parts = s.split(/[-\s]+/);
  if (parts.length === 2 && parts[0] in TENS) {
    const u = UNITS.indexOf(parts[1]) >= 0 ? UNITS.indexOf(parts[1]) : UNIT_ORD.indexOf(parts[1]);
    return u > 0 && u < 10 ? TENS[parts[0]] + u : null;
  }
  if (s in TENS) return TENS[s];
  if (s in TENS_ORD) return TENS_ORD[s];
  const u = UNITS.indexOf(s);
  if (u >= 0) return u;
  const o = UNIT_ORD.indexOf(s);
  return o >= 0 ? o : null;
}

// Gambit's decision on #77: Voss gives an exact running count ("your fourth hung piece") only up to five, so one wrong
// tag cannot put a wrong number in many lines. Above it the prompts give no number (he flags the repeat in his own
// words, voice.js) and the count check (verify-callbacks.js) withholds any exact count above it.
export const COUNT_CAP = 5;
