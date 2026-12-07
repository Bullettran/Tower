/**
 * core/grid.ts — сетка уровня и маппинг клетка ↔ мир (D3).
 *
 * 1 клетка = 2 м; карта 24×14 → мир 48×28 м, центр в (0,0,0).
 * Клетка (col=0,row=0) — дальний левый угол с игровой камеры (минимальные x и z).
 *
 * Ось z направлена «к камере»: row 0 — дальний край (z=-13), row 13 — ближний (z=+13).
 */

import type { Vec3 } from "../types";
import { GRID_CONFIG } from "../config";
import type { Path } from "./path";

/** Размер клетки в метрах. Зафиксирован арт-дирекшном; меняется только вместе с ним. */
export const CELL = GRID_CONFIG.CELL;

export interface GridCoord {
  col: number;
  row: number;
}

export type CellKind = "void" | "deck" | "path" | "pad" | "spawn" | "exit";

export interface LevelMap {
  readonly cols: number;
  readonly rows: number;
  /** Клетки row-major: index = row * cols + col. */
  readonly cells: readonly CellKind[];
  /** Ярусный путь в мировых координатах (мостики поднимаются по y). Площадки — всегда на палубе. */
  readonly path: Path;
  /** Площадки под башни (12–16 по ТЗ уровня). */
  readonly pads: readonly GridCoord[];
  /** Высота палубы по клеткам (row-major); у пути/площадок — всегда 0 (D3). */
  readonly heights: readonly number[];
  /** Клетки-мостики над пустотой (под ними нет палубы — доски/балки). */
  readonly bridges: readonly GridCoord[];
  /** "void" за границей карты — мир за пределами не существует. */
  cellAt(c: GridCoord): CellKind;
  /** Высота палубы в клетке; 0 для клеток пути/площадок и за границей. */
  deckHeightAt(c: GridCoord): number;
}

/**
 * Центр клетки в мировых координатах на уровне палубы y=0.
 * Высоту конкретной палубы добавляйте отдельно через LevelMap.deckHeightAt —
 * маппинг x/z намеренно не зависит от высот, чтобы picking был однозначным (D4').
 */
export function cellToWorld(c: GridCoord, out: Vec3): Vec3 {
  out.x = (c.col + 0.5) * CELL - (GRID_CONFIG.COLS * CELL) / 2;
  out.y = 0;
  out.z = (c.row + 0.5) * CELL - (GRID_CONFIG.ROWS * CELL) / 2;
  return out;
}

/**
 * Клетка по мировым координатам (x, z); null вне поля.
 * Инверсия cellToWorld по x/z: worldToCell ∘ cellToWorld = id.
 */
export function worldToCell(x: number, z: number): GridCoord | null {
  const col = Math.floor((x + (GRID_CONFIG.COLS * CELL) / 2) / CELL);
  const row = Math.floor((z + (GRID_CONFIG.ROWS * CELL) / 2) / CELL);
  if (col < 0 || col >= GRID_CONFIG.COLS || row < 0 || row >= GRID_CONFIG.ROWS) return null;
  return { col, row };
}

/** Индекс клетки в row-major массивах LevelMap. За границей — -1. */
export function cellIndex(c: GridCoord, cols: number, rows: number): number {
  if (c.col < 0 || c.col >= cols || c.row < 0 || c.row >= rows) return -1;
  return c.row * cols + c.col;
}

/** Создать реализацию LevelMap из разобранных данных (используется загрузчиками уровней). */
export function makeLevelMap(data: {
  cols: number;
  rows: number;
  cells: readonly CellKind[];
  path: Path;
  pads: readonly GridCoord[];
  heights: readonly number[];
  bridges: readonly GridCoord[];
}): LevelMap {
  return {
    cols: data.cols,
    rows: data.rows,
    cells: data.cells,
    path: data.path,
    pads: data.pads,
    heights: data.heights,
    bridges: data.bridges,
    cellAt(c) {
      const i = cellIndex(c, data.cols, data.rows);
      return i < 0 ? "void" : data.cells[i]!;
    },
    deckHeightAt(c) {
      const i = cellIndex(c, data.cols, data.rows);
      return i < 0 ? 0 : data.heights[i]!;
    },
  };
}
