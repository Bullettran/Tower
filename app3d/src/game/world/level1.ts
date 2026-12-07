/**
 * world/level1.ts — карта уровня 1: декларативный строковый лейаут 24×14 (D3).
 *
 * Легенда: `.` = пустота (канал/пролом), `#` = палуба крыши, `~` = путь врагов,
 * `P` = площадка под башню, `S` = спавн, `E` = выход («сердце района»).
 *
 * Канал — диагональная полоса пустоты (под 45° в мире); путь — змейка с 4 поворотами,
 * трижды пересекает канал по мостикам; средний мостик — ярус на y=+3 (BRIDGES ниже).
 * Клетки мостиков в лейауте помечены `~`, но палубы под ними нет — это задаёт BRIDGES.
 *
 * Валидатор падает громко при загрузке: битая карта — ошибка программиста, не игрока.
 */

import { GRID_CONFIG } from "../config";
import {
  CELL,
  cellIndex,
  makeLevelMap,
  type CellKind,
  type GridCoord,
  type LevelMap,
} from "../core/grid";
import { buildPath, type PathPoint } from "../core/path";

const COLS = GRID_CONFIG.COLS;
const ROWS = GRID_CONFIG.ROWS;

/**
 * Лейаут 24×14. Строка 0 — дальний край от камеры (z минимальный), col 0 — левый край.
 * Диагональ канала: на строке r пустота в колонках 5+r и 6+r (под 45° в мире).
 */
const LAYOUT: readonly string[] = [
  /* 0*/ "#####..###############..",
  /* 1*/ "###P#P..##############..",
  /* 2*/ "##S~~~~~~~~~~~~~~#######",
  /* 3*/ "###P#P##..#P#P##~P######",
  /* 4*/ "#########..#####~#P#####",
  /* 5*/ "####P#P###..#P##~P######",
  /* 6*/ "####~~~~~~~~~~~~~#######",
  /* 7*/ "####~#P#P###..##########",
  /* 8*/ "####~########..#########",
  /* 9*/ "####~#########..########",
  /*10*/ "####~##########..#######",
  /*11*/ "####~~~~~~~~~~~~~~~~~E##",
  /*12*/ "...##############..#####",
  /*13*/ "...###############..####",
];

/**
 * Мостики над каналом: клетки пути без палубы под ними. `y` — ярус доски мостика.
 * Средний (строка 6) — на y=+3: рампы вверх/вниз получаются автоматически,
 * т.к. samplePath линейно интерполирует y между соседними точками пути.
 */
const BRIDGES: ReadonlyArray<{ col: number; row: number; y: number }> = [
  { col: 7, row: 2, y: 0 },
  { col: 8, row: 2, y: 0 },
  { col: 12, row: 6, y: 3 },
  { col: 11, row: 6, y: 3 },
  { col: 16, row: 11, y: 0 },
  { col: 17, row: 11, y: 0 },
];

/** Минимальное/максимальное число площадок — из PLAN.md (must-ship: 12–16). */
const PADS_MIN = 12;
const PADS_MAX = 16;
/** Путь обязан иметь ≥3 поворотов (змейка) — требование ТЗ уровня. */
const MIN_TURNS = 3;

const CHAR_TO_KIND: Record<string, CellKind> = {
  ".": "void",
  "#": "deck",
  "~": "path",
  P: "pad",
  S: "spawn",
  E: "exit",
};

function fail(msg: string): never {
  throw new Error(`[level1] невалидная карта: ${msg}`);
}

/** Детерминированный PRNG (mulberry32): высоты палуб воспроизводимы между запусками. */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** BFS от S к E по клеткам пути (4-связность). Возвращает маршрут как список клеток. */
function findPathCells(cells: readonly CellKind[], spawn: GridCoord, exit: GridCoord): GridCoord[] {
  const start = cellIndex(spawn, COLS, ROWS);
  const goal = cellIndex(exit, COLS, ROWS);
  const walkable = (i: number): boolean => {
    const k = cells[i];
    return k === "path" || k === "spawn" || k === "exit";
  };
  const prev = new Int32Array(COLS * ROWS).fill(-1);
  const queue: number[] = [start];
  prev[start] = start;
  // Порядок соседей фиксирован — маршрут детерминирован.
  const DIRS: ReadonlyArray<readonly [number, number]> = [
    [1, 0],
    [0, 1],
    [-1, 0],
    [0, -1],
  ];
  for (let head = 0; head < queue.length; head++) {
    const cur = queue[head]!;
    if (cur === goal) break;
    const cc = cur % COLS;
    const cr = (cur / COLS) | 0;
    for (const [dc, dr] of DIRS) {
      const nc = cc + dc;
      const nr = cr + dr;
      const ni = cellIndex({ col: nc, row: nr }, COLS, ROWS);
      if (ni < 0 || prev[ni] !== -1 || !walkable(ni)) continue;
      prev[ni] = cur;
      queue.push(ni);
    }
  }
  if (prev[goal] === -1) fail("путь от S к E разорван");
  const route: GridCoord[] = [];
  for (let cur = goal; cur !== start; cur = prev[cur]!) {
    route.push({ col: cur % COLS, row: (cur / COLS) | 0 });
  }
  route.push({ col: spawn.col, row: spawn.row });
  route.reverse();
  return route;
}

/** Число поворотов маршрута (смена направления по осям). */
function countTurns(route: readonly GridCoord[]): number {
  let turns = 0;
  for (let i = 2; i < route.length; i++) {
    const dx1 = Math.sign(route[i - 1]!.col - route[i - 2]!.col);
    const dy1 = Math.sign(route[i - 1]!.row - route[i - 2]!.row);
    const dx2 = Math.sign(route[i]!.col - route[i - 1]!.col);
    const dy2 = Math.sign(route[i]!.row - route[i - 1]!.row);
    if (dx1 !== dx2 || dy1 !== dy2) turns++;
  }
  return turns;
}

/**
 * Загрузить и провалидировать уровень 1.
 * @returns неизменяемая LevelMap; путь — в мировых координатах с ярусами мостиков.
 * @throws при любом нарушении инвариантов карты (громкое падение — это dev-инструмент).
 */
export function loadLevel1(): LevelMap {
  if (LAYOUT.length !== ROWS) fail(`строк ${LAYOUT.length}, ожидалось ${ROWS}`);

  const cells: CellKind[] = new Array<CellKind>(COLS * ROWS);
  const pads: GridCoord[] = [];
  let spawn: GridCoord | null = null;
  let exit: GridCoord | null = null;

  for (let r = 0; r < ROWS; r++) {
    const line = LAYOUT[r]!;
    if (line.length !== COLS) fail(`строка ${r}: длина ${line.length}, ожидалось ${COLS}`);
    for (let c = 0; c < COLS; c++) {
      const ch = line[c]!;
      const kind = CHAR_TO_KIND[ch];
      if (!kind) fail(`строка ${r}, колонка ${c}: неизвестный символ "${ch}"`);
      cells[r * COLS + c] = kind;
      if (kind === "pad") pads.push({ col: c, row: r });
      else if (kind === "spawn") {
        if (spawn) fail("спавнов больше одного");
        spawn = { col: c, row: r };
      } else if (kind === "exit") {
        if (exit) fail("выходов больше одного");
        exit = { col: c, row: r };
      }
    }
  }

  if (!spawn) fail("нет спавна S");
  if (!exit) fail("нет выхода E");
  if (pads.length < PADS_MIN || pads.length > PADS_MAX) {
    fail(`площадок ${pads.length}, нужно ${PADS_MIN}–${PADS_MAX}`);
  }

  // Мостики: клетка обязана быть путём в лейауте; ярусная таблица — источник высоты доски.
  const bridgeY = new Map<number, number>();
  const bridges: GridCoord[] = [];
  let hasElevated = false;
  for (const b of BRIDGES) {
    const i = cellIndex(b, COLS, ROWS);
    if (i < 0) fail(`мостик за границей карты: (${b.col},${b.row})`);
    if (cells[i] !== "path") fail(`мостик (${b.col},${b.row}) не на клетке пути`);
    bridgeY.set(i, b.y);
    bridges.push({ col: b.col, row: b.row });
    if (b.y > 0) hasElevated = true;
  }
  if (!hasElevated) fail("нет ни одного ярусного мостика (y>0) — требуется минимум один");

  // Маршрут и его ярусы: высота клетки мостика подменяет y=0 палубы.
  const route = findPathCells(cells, spawn, exit);
  const turns = countTurns(route);
  if (turns < MIN_TURNS) fail(`поворотов пути ${turns}, нужно ≥${MIN_TURNS}`);

  const points: PathPoint[] = route.map((c) => {
    const i = cellIndex(c, COLS, ROWS);
    return {
      x: (c.col + 0.5) * CELL - (COLS * CELL) / 2,
      y: bridgeY.get(i) ?? 0,
      z: (c.row + 0.5) * CELL - (ROWS * CELL) / 2,
    };
  });
  const path = buildPath(points);

  // Высоты палуб грубыми блоками (антитеза «идеальной сетке», арт §8-7):
  // блок с любой геймплейной клеткой (путь/площадка/спавн/выход) принудительно на y=0 —
  // иначе ломается picking и размещение башен (D3); свободные блоки получают ступень ±1.5 м.
  const heights: number[] = new Array<number>(COLS * ROWS).fill(0);
  const bc = GRID_CONFIG.HEIGHT_BLOCK_COLS;
  const br = GRID_CONFIG.HEIGHT_BLOCK_ROWS;
  const blocksX = Math.ceil(COLS / bc);
  const blocksY = Math.ceil(ROWS / br);
  const gameplayBlock = new Array<boolean>(blocksX * blocksY).fill(false);
  for (let i = 0; i < cells.length; i++) {
    const k = cells[i]!;
    if (k === "void" || k === "deck") continue;
    const c = i % COLS;
    const r = (i / COLS) | 0;
    gameplayBlock[((r / br) | 0) * blocksX + ((c / bc) | 0)] = true;
  }
  const rand = mulberry32(GRID_CONFIG.HEIGHT_SEED);
  const steps = GRID_CONFIG.DECK_HEIGHT_STEPS;
  const blockH: number[] = new Array<number>(blocksX * blocksY);
  for (let b = 0; b < blockH.length; b++) {
    blockH[b] = gameplayBlock[b] ? 0 : steps[(rand() * steps.length) | 0]!;
  }
  for (let i = 0; i < cells.length; i++) {
    if (cells[i] === "void") continue;
    const c = i % COLS;
    const r = (i / COLS) | 0;
    heights[i] = blockH[((r / br) | 0) * blocksX + ((c / bc) | 0)]!;
  }

  return makeLevelMap({ cols: COLS, rows: ROWS, cells, path, pads, heights, bridges });
}
