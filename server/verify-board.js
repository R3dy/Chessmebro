// Small board helpers shared by the verifiers: squares to pieces, and whether a piece attacks a square.

export function boardOf(fen) {
  const board = {};
  const rows = String(fen).split(' ')[0].split('/');
  rows.forEach((row, i) => {
    let f = 0;
    for (const ch of row) {
      if (/\d/.test(ch)) { f += Number(ch); continue; }
      board['abcdefgh'[f] + (8 - i)] = { type: ch.toLowerCase(), color: ch === ch.toLowerCase() ? 'b' : 'w' };
      f++;
    }
  });
  return board;
}

// Does a piece of `type` and `color` standing on `from` attack `to` (other pieces block as on the board)?
export function attacksSquare(board, { type, color, sq: from }, to) {
  if (from === to) return false;
  const fx = from.charCodeAt(0) - 97, fy = Number(from[1]) - 1, tx = to.charCodeAt(0) - 97, ty = Number(to[1]) - 1;
  const dx = tx - fx, dy = ty - fy, ax = Math.abs(dx), ay = Math.abs(dy);
  if (type === 'p') return ax === 1 && dy === (color === 'w' ? 1 : -1);
  if (type === 'n') return (ax === 1 && ay === 2) || (ax === 2 && ay === 1);
  if (type === 'k') return Math.max(ax, ay) === 1;
  const straight = dx === 0 || dy === 0, diag = ax === ay;
  if (!((type === 'r' && straight) || (type === 'b' && diag) || (type === 'q' && (straight || diag)))) return false;
  const sx = Math.sign(dx), sy = Math.sign(dy);
  for (let x = fx + sx, y = fy + sy; x !== tx || y !== ty; x += sx, y += sy) {
    if (board[String.fromCharCode(97 + x) + (y + 1)]) return false;
  }
  return true;
}

