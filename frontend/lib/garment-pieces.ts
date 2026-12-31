const WORD_COUNT: Record<string, number> = {
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
};

const PIECE_IN_NAME = /\b(\d+|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez)\s+(piezas?|prendas?)\b/;

/** Piezas que nombra el artículo. Si el nombre no lo dice, cuenta 1. */
export function piecesInName(name: string): number {
  const key = name.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
  const match = key.match(PIECE_IN_NAME);
  if (!match) return 1;
  const raw = match[1];
  const n = /^\d+$/.test(raw) ? Number(raw) : WORD_COUNT[raw];
  return n >= 2 && n <= 20 ? n : 1;
}

export function linePieces(line: { name: string; qty: number; pieces?: number }): number {
  const each = line.pieces != null && line.pieces >= 1 ? line.pieces : piecesInName(line.name);
  return line.qty * Math.max(1, each);
}

export function orderPieces(lines: { name: string; qty: number; pieces?: number }[]): number {
  const counted = lines.reduce((n, line) => n + linePieces(line), 0);
  const rows = lines.filter((line) => line.qty > 0).length;
  return Math.max(counted, rows);
}
