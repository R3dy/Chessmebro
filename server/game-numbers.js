// Game numbers as the player sees them: their own games in this browser (or on this server), counted in the order
// they were played. A record that carries `num` (the browser numbers its games, and keeps the number when older games
// are compacted, dropped or not sent) keeps it; a record without one (saved before numbering) gets the next number
// after the games before it. Only games with at least one move of the player's count; an empty game takes no number.
// Arbiter (8586496): numbering by position in the request made the player's first game "game 97" once 100 games
// were sent from a longer history.
const played = (g) => (g?.humanMoves?.length || 0) > 0;

// A number two games carry (#68: an imported record kept its own `num: 2` next to game 2) stays with the one played
// first; the other gets the next free number, like a game without one.
export function gameNumbers(games) {
  const nums = new Map();
  const used = new Set();
  let top = 0;
  const sorted = [...games].sort((a, b) => String(a.createdAt).localeCompare(String(b.createdAt)));
  for (const g of sorted) {
    if (Number.isInteger(g.num) && g.num > 0 && !used.has(g.num)) { nums.set(g.id, g.num); used.add(g.num); if (played(g)) top = Math.max(top, g.num); continue; }
    if (played(g)) { do ++top; while (used.has(top)); nums.set(g.id, top); used.add(top); }
  }
  return nums;
}
// The number the next game gets.
export const nextGameNumber = (games) => 1 + Math.max(0, ...[...gameNumbers(games.filter(played)).values()]);

