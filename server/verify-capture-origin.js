import { numOf } from './numwords.js';

// An aside inside a subject is not a clause boundary. Keep the aiming
// phrase intact so its square cannot be read as a second location.
export function captureAsides(phrase) {
  return phrase.replace(/,\s*(?:for example|for instance|as you can see)\s*,/gi, '')
    .replace(/,\s*(aiming at [a-h][1-8])\s*,/gi, ' $1');
}

// Keep locative modifiers inside the source phrase. Stop at its preposition
// so an intervening capture verb cannot turn the target into an origin.
export const locationModifiers = /(?: (?:still|now|already|just|right|over|[a-z]+ly))*/.source;
// Keep the entire complement, including references we cannot resolve.
// The same grammar applies to a source on a piece or after a capture.
export const unresolved = Symbol('unresolved capture reference');
export const location = /(?:the )?(?:(?:square )?[a-h][1-8](?: square)?|[a-h][- ]file|file [a-h]|rank (?:[1-8]|one|two|three|four|five|six|seven|eight)|(?:[a-z0-9]+[- ]){0,2}(?:square|file|rank)|there)\b/.source;
export const sourcePrep = /(?:at|on|from)/.source;
export function origin(description) {
  if (!description) return undefined;
  const name = description.replace(/^the /, '');
  const square = /^(?:square )?([a-h][1-8])(?: square)?$/.exec(name);
  if (square) return square[1];
  if (/^[a-h][- ]file$/.test(name)) return name[0];
  if (/^file [a-h]$/.test(name)) return name.at(-1);
  if (!/^(?:rank [a-z1-8]+|[a-z0-9]+[- ]rank)$/.test(name)) return unresolved;
  const rank = numOf(name.replace(/^rank |[- ]rank$/g, ''));
  return rank >= 1 && rank <= 8 ? String(rank) : unresolved;
}

// "The g-file rook on g3" describes one source. Intersect the
// constraints before looking for a move or passing the subject on.
export function combineOrigins(a, b) {
  if (a === unresolved || b === unresolved) return unresolved;
  if (!a || !b || a === b) return a || b;
  if (a.includes(b)) return a;
  if (b.includes(a)) return b;
  if (/^[a-h]$/.test(a) && /^[1-8]$/.test(b)) return a + b;
  if (/^[1-8]$/.test(a) && /^[a-h]$/.test(b)) return b + a;
  return unresolved;
}

// A file or rank constrains the same move as the named capturer and pawn.
export function matchesOrigin(square, from) {
  return !from || square.includes(from);
}
