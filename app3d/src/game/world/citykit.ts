/**
 * world/citykit.ts — городской кит-набор Л2 + детали Л4 (арт §4): всё, что превращает
 * сетку палуб в живую диораму квартала. Собирается один раз из buildWorld (D1').
 *
 * Секции Л2: дорожка пути (настил), мостики (плашки/тетивы/перила/сваи/рампы),
 * трубы (магистрали вдоль рёбер + водостоки), корпуса по периметру (типы А/Б/В +
 * окна + вывески-короба на их фасадах), горизонт (боксы-призраки + краны).
 * Секции Л4: провода+гирлянды (арт §4.7), кашпо (§4.6), вентиляция/хлам/антенны
 * (§4.4/§4.9), роботы-статисты (§5, позы статичны).
 *
 * Бюджет: Л2 +10 draw calls к каркасу Л1; Л4 ещё +8 (провода — 1 смердженный меш,
 * гирлянды/листва/экраны — по одному InstancedMesh; кашпо/бочки/роботы едут
 * в существующих мешах цилиндров и ржавых боксов — «бесплатно»).
 */

import * as THREE from "three";
import {
  BRIDGE_CONFIG,
  BUILDING_CONFIG,
  CLUTTER_CONFIG,
  GRID_CONFIG,
  HORIZON_CONFIG,
  LANTERN_CONFIG,
  PALETTE,
  PIPE_CONFIG,
  PLANT_CONFIG,
  ROBOT_CONFIG,
  SIGN_CONFIG,
  TEXTURE_CONFIG,
  TV_CONFIG,
  WALKWAY_CONFIG,
  WIRE_CONFIG,
} from "../config";
import {
  CELL,
  cellToWorld,
  worldToCell,
  type CellKind,
  type GridCoord,
  type LevelMap,
} from "../core/grid";
import { getGeo, getMat, makeTvScreensGeometry, makeWiresGeo, type TvScreenRec } from "./assets";
import { buildFacadeDecals, buildDeckStains } from "./decals";
import type { Vec3 } from "../types";

/** Запись короба для пакетной инстанс-заливки. */
interface BoxRec {
  x: number; y: number; z: number;
  sx: number; sy: number; sz: number;
  rotY: number; rotZ: number;
  color?: THREE.Color;
}

/** Запись цилиндра: ось — отрезок от a к b, радиус r. */
interface CylRec {
  ax: number; ay: number; az: number;
  bx: number; by: number; bz: number;
  r: number;
}

/** Детерминированный PRNG кит-набора (свой сид — независим от высот палуб). */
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

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/** Заливка InstancedMesh боксами из записей (общий хелпер — все секции ниже). */
function fillBoxes(
  geo: THREE.BufferGeometry,
  mat: THREE.Material,
  recs: readonly BoxRec[],
): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(geo, mat, recs.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  recs.forEach((r, i) => {
    e.set(0, r.rotY, r.rotZ);
    q.setFromEuler(e);
    pos.set(r.x, r.y, r.z);
    scl.set(r.sx, r.sy, r.sz);
    m.compose(pos, q, scl);
    mesh.setMatrixAt(i, m);
    if (r.color) mesh.setColorAt(i, r.color);
  });
  return mesh;
}

/** Заливка InstancedMesh цилиндрами-отрезками (трубы, стойки, мачты, сваи). */
function fillCyls(recs: readonly CylRec[]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(getGeo("cyl"), getMat("rust"), recs.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  recs.forEach((c, i) => {
    dir.set(c.bx - c.ax, c.by - c.ay, c.bz - c.az);
    const len = dir.length();
    dir.normalize();
    q.setFromUnitVectors(up, dir);
    pos.set((c.ax + c.bx) / 2, (c.ay + c.by) / 2, (c.az + c.bz) / 2);
    scl.set(c.r, len, c.r);
    m.compose(pos, q, scl);
    mesh.setMatrixAt(i, m);
  });
  return mesh;
}

/** Карта ярусов пути: "x,z" точки пути → y (мостики подняты, палуба 0). */
function pathHeightMap(level: LevelMap): Map<string, number> {
  const map = new Map<string, number>();
  for (const pt of level.path.points) map.set(`${pt.x.toFixed(2)},${pt.z.toFixed(2)}`, pt.y);
  return map;
}

/* ============================== 1. Дорожка пути ============================== */

/** Тёмный настил-лента по клеткам пути на палубах (критерий читаемости Л2). */
function buildWalkway(root: THREE.Group, level: LevelMap): void {
  const isBridge = (c: GridCoord): boolean =>
    level.bridges.some((b) => b.col === c.col && b.row === c.row);
  const recs: BoxRec[] = [];
  const p: Vec3 = { x: 0, y: 0, z: 0 };
  const size = CELL - WALKWAY_CONFIG.INSET;
  for (let r = 0; r < level.rows; r++) {
    for (let c = 0; c < level.cols; c++) {
      const cell = { col: c, row: r };
      const k = level.cellAt(cell);
      if (k !== "path" && k !== "spawn" && k !== "exit") continue;
      if (isBridge(cell)) continue; // над каналом путь читают доски мостика
      cellToWorld(cell, p);
      recs.push({
        x: p.x, y: level.deckHeightAt(cell) + WALKWAY_CONFIG.LIFT, z: p.z,
        sx: size, sy: WALKWAY_CONFIG.THICK, sz: size,
        rotY: 0, rotZ: 0,
      });
    }
  }
  const mesh = fillBoxes(getGeo("box"), getMat("pathWalk"), recs);
  mesh.receiveShadow = true;
  root.add(mesh);
}

/* ============================== 2. Мостики ============================== */

/** Мостики по арт §4.2: плашки с прогибом, тетивы, перила, сваи; рампы ярусного пролёта. */
function buildBridges(
  root: THREE.Group,
  level: LevelMap,
  rand: () => number,
  rustBoxes: BoxRec[],
  cyls: CylRec[],
): void {
  const BC = BRIDGE_CONFIG;
  const yMap = pathHeightMap(level);
  const yAt = (c: GridCoord): number => {
    cellToWorld(c, tmpP);
    return yMap.get(`${tmpP.x.toFixed(2)},${tmpP.z.toFixed(2)}`) ?? 0;
  };

  // Группировка клеток мостиков в пролёты (соседние по строке или колонке).
  const key = (c: GridCoord): number => c.row * level.cols + c.col;
  const cells = [...level.bridges].sort((a, b) => key(a) - key(b));
  const spans: GridCoord[][] = [];
  for (const c of cells) {
    const last = spans[spans.length - 1];
    const prev = last?.[last.length - 1];
    const sameRow = prev && prev.row === c.row && c.col === prev.col + 1;
    const sameCol = prev && prev.col === c.col && c.row === prev.row + 1;
    if (last && (sameRow || sameCol)) last.push(c);
    else spans.push([c]);
  }

  const planks: BoxRec[] = [];
  const deg = (BRIDGE_CONFIG.PLANK_JITTER_DEG * Math.PI) / 180;

  for (const span of spans) {
    const first = span[0]!;
    const lastC = span[span.length - 1]!;
    const alongX = first.row === lastC.row;
    const y = yAt(first);
    cellToWorld(first, tmpP);
    const x0 = tmpP.x, z0 = tmpP.z;
    cellToWorld(lastC, tmpP);
    const x1 = tmpP.x, z1 = tmpP.z;
    const len = Math.abs(x1 - x0) + Math.abs(z1 - z0) + CELL; // от центра до центра + клетка
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    const sag = BC.SAG_PER_METER * len;
    const deckTop = y + BC.PLANK_H / 2 + 0.02;

    // Плашки поперёк пролёта.
    const n = Math.max(2, Math.floor(len / BC.PLANK_STEP));
    for (let i = 0; i < n; i++) {
      const t = (i + 0.5) / n;
      const dip = sag * 4 * t * (1 - t);
      const along = -len / 2 + t * len;
      const lat = (rand() - 0.5) * 0.06;
      const jitter = (rand() - 0.5) * 2 * deg;
      planks.push({
        x: alongX ? cx + along : cx + lat,
        y: deckTop - dip,
        z: alongX ? cz + lat : cz + along,
        sx: alongX ? BC.PLANK_W : BC.PLANK_L,
        sy: BC.PLANK_H,
        sz: alongX ? BC.PLANK_L : BC.PLANK_W,
        rotY: jitter, // джиттер вокруг вертикали; ориентация плашки — самим масштабом
        rotZ: 0,
      });
    }

    // Тетивы: две ржавые балки по краям настила.
    for (const side of [-1, 1]) {
      const off = (side * (BC.WIDTH - BC.STRINGER_T)) / 2;
      rustBoxes.push({
        x: alongX ? cx : cx + off,
        y: y - BC.STRINGER_T / 2,
        z: alongX ? cz + off : cz,
        sx: alongX ? len : BC.STRINGER_T,
        sy: BC.STRINGER_T,
        sz: alongX ? BC.STRINGER_T : len,
        rotY: 0, rotZ: 0,
      });
    }

    // Перила: стойки через метр + две жерди на высотах 0.45/0.9 (арт §4.2).
    const posts = Math.max(2, Math.round(len / BC.RAIL_POST_STEP) + 1);
    for (const side of [-1, 1]) {
      const off = (side * (BC.WIDTH / 2 - BC.RAIL_POST_R)) / 1;
      for (let i = 0; i < posts; i++) {
        const t = i / (posts - 1);
        const along = -len / 2 + t * len;
        const dip = sag * 4 * t * (1 - t);
        const px = alongX ? cx + along : cx + off;
        const pz = alongX ? cz + off : cz + along;
        cyls.push({ ax: px, ay: deckTop - dip, az: pz, bx: px, by: deckTop - dip + BC.RAIL_POST_H, bz: pz, r: BC.RAIL_POST_R });
      }
      for (const hh of [BC.RAIL_POST_H * 0.5, BC.RAIL_POST_H]) {
        cyls.push({
          ax: alongX ? cx - len / 2 : cx + off, ay: deckTop + hh, az: alongX ? cz + off : cz - len / 2,
          bx: alongX ? cx + len / 2 : cx + off, by: deckTop + hh, bz: alongX ? cz + off : cz + len / 2,
          r: BC.RAIL_BAR_R,
        });
      }
    }

    // Сваи: трети пролёта, уходят под воду (арт §4.2/§4.8).
    for (const t of [0.25, 0.5, 0.75]) {
      const along = -len / 2 + t * len;
      const px = alongX ? cx + along : cx;
      const pz = alongX ? cz : cz + along;
      cyls.push({ ax: px, ay: GRID_CONFIG.DECK_BOTTOM_Y, az: pz, bx: px, by: y - 0.02, bz: pz, r: BC.PILE_R });
    }
  }

  // Рампы ярусного мостика: сплошной дощатый настил между точками пути с перепадом y.
  const pts = level.path.points;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1]!;
    const b = pts[i]!;
    const dy = b.y - a.y;
    if (Math.abs(dy) < 0.01) continue;
    const dx = b.x - a.x;
    const dz = b.z - a.z;
    const lenXZ = Math.hypot(dx, dz);
    const len = Math.hypot(lenXZ, dy) + 0.3;
    const alongX = Math.abs(dx) > Math.abs(dz);
    planks.push({
      x: (a.x + b.x) / 2,
      y: (a.y + b.y) / 2 + 0.05,
      z: (a.z + b.z) / 2,
      sx: alongX ? len : BC.WIDTH,
      sy: 0.1,
      sz: alongX ? BC.WIDTH : len,
      rotY: 0,
      rotZ: alongX ? Math.atan2(dy, dx) : 0,
      // Для рампы вдоль z наклон — вокруг x; fillBoxes не умеет rotX, поэтому
      // ярусный мостик Л1 спроектирован вдоль x (см. level1 BRIDGES).
    });
    for (const side of [-1, 1]) {
      const off = (side * (BC.WIDTH - BC.STRINGER_T)) / 2;
      rustBoxes.push({
        x: (a.x + b.x) / 2 + (alongX ? 0 : off),
        y: (a.y + b.y) / 2 - 0.06,
        z: (a.z + b.z) / 2 + (alongX ? off : 0),
        sx: alongX ? len : BC.STRINGER_T,
        sy: BC.STRINGER_T,
        sz: alongX ? BC.STRINGER_T : len,
        rotY: 0,
        rotZ: alongX ? Math.atan2(dy, dx) : 0,
      });
    }
  }

  const plankMesh = fillBoxes(getGeo("box"), getMat("wood"), planks);
  plankMesh.castShadow = true;
  plankMesh.receiveShadow = true;
  root.add(plankMesh);
}

const tmpP: Vec3 = { x: 0, y: 0, z: 0 };

/* ============================== 3. Трубы ============================== */

/** Магистрали вдоль рёбер палуб у пустоты (канала): сочленённые цилиндры (арт §4.3). */
function buildPipes(level: LevelMap, rand: () => number, cyls: CylRec[]): void {
  const PC = PIPE_CONFIG;
  const DIRS = [
    { dc: 1, dr: 0, ox: CELL / 2, oz: 0, alongX: false },
    { dc: -1, dr: 0, ox: -CELL / 2, oz: 0, alongX: false },
    { dc: 0, dr: 1, ox: 0, oz: CELL / 2, alongX: true },
    { dc: 0, dr: -1, ox: 0, oz: -CELL / 2, alongX: true },
  ];
  for (let r = 0; r < level.rows; r++) {
    for (let c = 0; c < level.cols; c++) {
      const cell = { col: c, row: r };
      if (level.cellAt(cell) === "void") continue;
      const h = level.deckHeightAt(cell);
      for (const d of DIRS) {
        const nk = level.cellAt({ col: c + d.dc, row: r + d.dr });
        if (nk !== "void") continue;
        if (rand() > PC.EDGE_CHANCE) continue;
        cellToWorld(cell, tmpP);
        const rad = PC.RADII[((c * 7 + r * 13) % PC.RADII.length)]!;
        const y = h + PC.LIFT;
        // Ось вдоль ребра, отступ внутрь палубы, чтобы труба висела у парапета.
        const half = (CELL / 2) * 0.94;
        const ox = tmpP.x + d.ox - (d.alongX ? 0 : 0.3 * Math.sign(d.ox));
        const oz = tmpP.z + d.oz - (d.alongX ? 0.3 * Math.sign(d.oz) : 0);
        cyls.push({
          ax: ox - (d.alongX ? half : 0), ay: y, az: oz - (d.alongX ? 0 : half),
          bx: ox + (d.alongX ? half : 0), by: y, bz: oz + (d.alongX ? 0 : half),
          r: rad,
        });
      }
    }
  }
}

/* ============================== 3а. Магистральные трубы переднего плана (А3) ============================== */

/**
 * 2–3 большие ржавые трубы диагонально в нижних углах кадра (А3 §4.1, референс —
 * крупные трубы на переднем плане): юг, за палубами (z 15–23), уровень −7…−5 —
 * выше яруса А2, ниже поля. Ржавчина + муфты-кольца. В общий меш cyls — 0 draw calls.
 */
function buildMainPipes(rand: () => number, cyls: CylRec[]): void {
  const MP = PIPE_CONFIG;
  for (let i = 0; i < MP.MAIN_COUNT; i++) {
    const sign = i % 2 === 0 ? -1 : 1; // чередование: юго-запад / юго-восток
    const x = sign * lerp(MP.MAIN_X[0], MP.MAIN_X[1], rand());
    const z = lerp(MP.MAIN_Z[0], MP.MAIN_Z[1], rand());
    const y = lerp(MP.MAIN_Y[0], MP.MAIN_Y[1], rand());
    const r = lerp(MP.MAIN_RADIUS[0], MP.MAIN_RADIUS[1], rand());
    const len = lerp(MP.MAIN_LEN[0], MP.MAIN_LEN[1], rand());
    // Диагональ «вдоль канала» ± наклон: направление с юго-запада на северо-восток (и зеркально).
    const a = Math.PI / 4 + (rand() - 0.5) * 0.6;
    const dx = Math.cos(a) * -sign;
    const dz = Math.sin(a);
    const half = len / 2;
    cyls.push({
      ax: x - dx * half, ay: y, az: z - dz * half,
      bx: x + dx * half, by: y, bz: z + dz * half,
      r,
    });
    // Муфты-кольца: короткие толстые сегменты в 2–3 точках вдоль трубы.
    const couplers = 2 + (rand() * (MP.MAIN_COUPLERS - 1)) | 0;
    for (let k = 0; k < couplers; k++) {
      const t = 0.2 + (k + rand() * 0.5) * (0.6 / MP.MAIN_COUPLERS);
      const cx = x - dx * half + dx * len * t;
      const cz = z - dz * half + dz * len * t;
      cyls.push({
        ax: cx - dx * (MP.MAIN_COUPLER_LEN / 2), ay: y, az: cz - dz * (MP.MAIN_COUPLER_LEN / 2),
        bx: cx + dx * (MP.MAIN_COUPLER_LEN / 2), by: y, bz: cz + dz * (MP.MAIN_COUPLER_LEN / 2),
        r: r + MP.MAIN_COUPLER_R,
      });
    }
  }
}

/* ============================== 4. Корпуса, окна, вывески ============================== */

/** Корпус: центр (x,z), размеры (w,d,h), нормаль фасада к центру поля. */
export interface Building {
  x: number; z: number; w: number; d: number; h: number;
  /** Нормаль фасада к центру поля: ось и знак. */
  nx: number; nz: number;
}

/** Точка янтарной вывески «рамэн» + нормаль её фасада — Л4 ставит под ней робота-дежурного. */
interface SignSpot {
  x: number; y: number; z: number; nx: number; nz: number;
}

/** Расстановка корпусов по периметру: север полосой, запад/восток колоннами; юг не застраиваем. */
function placeBuildings(rand: () => number): Building[] {
  const BC = BUILDING_CONFIG;
  const out: Building[] = [];
  const halfW = (GRID_CONFIG.COLS * CELL) / 2;
  const halfH = (GRID_CONFIG.ROWS * CELL) / 2;
  const pick = (range: readonly [number, number]): number => lerp(range[0], range[1], rand());

  // Север: 6 корпусов вдоль x, фасад на +z (к полю).
  for (let i = 0; i < 6; i++) {
    const w = pick(BC.A_W);
    const d = pick(BC.A_D);
    out.push({
      x: -halfW + 4 + i * 8.4 + (rand() - 0.5) * 1.6,
      z: -halfH - lerp(BC.GAP_MIN, BC.GAP_MAX, rand()) - d / 2,
      w, d, h: pick(BC.A_H), nx: 0, nz: 1,
    });
  }
  // Запад: 4 корпуса вдоль z, фасад на +x.
  for (let i = 0; i < 4; i++) {
    const w = pick(BC.A_W);
    const d = pick(BC.A_D);
    out.push({
      x: -halfW - lerp(BC.GAP_MIN, BC.GAP_MAX, rand()) - d / 2,
      z: -halfH + 3.5 + i * 7.4 + (rand() - 0.5) * 1.4,
      w: d, d: w, h: pick(BC.A_H), nx: 1, nz: 0,
    });
  }
  // Восток: 4 корпуса вдоль z, фасад на −x.
  for (let i = 0; i < 4; i++) {
    const w = pick(BC.A_W);
    const d = pick(BC.A_D);
    out.push({
      x: halfW + lerp(BC.GAP_MIN, BC.GAP_MAX, rand()) + d / 2,
      z: -halfH + 3.5 + i * 7.4 + (rand() - 0.5) * 1.4,
      w: d, d: w, h: pick(BC.A_H), nx: -1, nz: 0,
    });
  }
  return out;
}

/** Корпуса типов А/Б/В + окна + водостоки + вывески-короба на фасадах (арт §4.1/§4.5). */
function buildCityRing(
  root: THREE.Group,
  level: LevelMap,
  rand: () => number,
  rustBoxes: BoxRec[],
  cyls: CylRec[],
): { buildings: Building[]; amberSign: SignSpot | null; signMeshes: THREE.InstancedMesh[] } {
  const BC = BUILDING_CONFIG;
  // А1 §6: фасады разнообразны — корпуса делятся по сидированному рандому на
  // ~⅓ ржавчина (bldgWall), ~⅓ кирпич (facadeBrick), ~⅓ гофра (facadeCorrugated).
  // Каждое здание целиком (включая надстройки/будку) — в один материал.
  type FacadeMat = "bldgWall" | "facadeBrick" | "facadeCorrugated";
  const walls: Record<FacadeMat, BoxRec[]> = { bldgWall: [], facadeBrick: [], facadeCorrugated: [] };
  const pushWall = (mat: FacadeMat, rec: BoxRec): void => {
    walls[mat].push(rec);
  };
  const windows: BoxRec[] = [];
  const bottom = GRID_CONFIG.DECK_BOTTOM_Y;
  const rustTint = new THREE.Color(PALETTE.rust);
  const amber = new THREE.Color(PALETTE.neonAmber);
  const coreWin = new THREE.Color(PALETTE.neonCore);
  const darkWin = new THREE.Color(PALETTE.neonAmber).multiplyScalar(BC.WIN_DARK_SCALE);
  /** Меши панелей вывесок (Л5: мерцание через aGlow). */
  const signMeshes: THREE.InstancedMesh[] = [];

  const buildings = placeBuildings(rand);
  // А2 §4.3: тёмные просветы северного ряда (владелец: «тёмные прямоугольники
  // сверху») — будки-заполнители в зазорах ≥ 2.6 м (до 3 шт, не перекрывая корпуса).
  {
    const north = buildings.slice(0, 6).sort((a, b2) => a.x - b2.x);
    let gaps = 0;
    for (let i = 0; i + 1 < north.length && gaps < 3; i++) {
      const a = north[i]!;
      const b2 = north[i + 1]!;
      const gap = b2.x - b2.w / 2 - (a.x + a.w / 2);
      if (gap >= 2.6) {
        buildings.push({
          x: (a.x + a.w / 2 + b2.x - b2.w / 2) / 2,
          z: a.z + (rand() - 0.5),
          w: Math.min(2.4, gap - 0.3),
          d: 2.2,
          h: lerp(4, 7, rand()),
          nx: 0,
          nz: 1,
        });
        gaps++;
      }
    }
  }
  // Точка первой янтарной вывески (заполняется в блоке вывесок) — для робота Л4.
  let amberSign: SignSpot | null = null;

  for (const b of buildings) {
    const roll = rand();
    // А1: материал фасада — по сидированному рандому, терции.
    const matRoll = rand();
    const facade: FacadeMat = matRoll < 1 / 3 ? "bldgWall" : matRoll < 2 / 3 ? "facadeBrick" : "facadeCorrugated";
    // Л3: текстура несёт цвет — тинт корпуса лёгкий, около белого, иначе стены чернеют (урок Л1).
    const tint = new THREE.Color().setScalar(0.78 + rand() * 0.26).lerp(rustTint, rand() * 0.15);
    const bodyH = b.h - bottom;
    pushWall(facade, {
      x: b.x, y: bottom + bodyH / 2, z: b.z,
      sx: b.w, sy: bodyH, sz: b.d, rotY: 0, rotZ: 0, color: tint,
    });

    if (roll < BC.W_B) {
      // Тип Б «Ступень»: надстройка +2–3 м со смещением + балкон-полка (арт §4.1).
      const upH = lerp(BC.B_UP[0], BC.B_UP[1], rand());
      const upW = b.w * 0.6;
      const upD = b.d * 0.6;
      pushWall(facade, {
        x: b.x + (rand() - 0.5) * (b.w - upW), y: b.h + upH / 2, z: b.z + (rand() - 0.5) * (b.d - upD),
        sx: upW, sy: upH, sz: upD, rotY: 0, rotZ: 0, color: tint,
      });
      // Балкон-полка на фасаде.
      rustBoxes.push({
        x: b.x + b.nx * (b.w / 2 + 0.5), y: b.h * 0.55, z: b.z + b.nz * (b.d / 2 + 0.5),
        sx: b.nx !== 0 ? 1 : 1.5, sy: 0.15, sz: b.nx !== 0 ? 1.5 : 1, rotY: 0, rotZ: 0,
      });
    } else if (roll < BC.W_B + BC.W_V) {
      // Тип В «Башенка»: узкий корпус повыше + будка + мачта (арт §4.1).
      const extra = lerp(BC.V_H[0], BC.V_H[1], rand()) - b.h;
      if (extra > 0) {
        pushWall(facade, {
          x: b.x, y: b.h + extra / 2, z: b.z,
          sx: Math.min(b.w, BC.V_SIZE), sy: extra, sz: Math.min(b.d, BC.V_SIZE), rotY: 0, rotZ: 0, color: tint,
        });
      }
      const booth = BC.V_BOOTH;
      pushWall(facade, {
        x: b.x + (rand() - 0.5) * 1.2, y: b.h + extra0(extra) + booth.h / 2, z: b.z + (rand() - 0.5) * 1.2,
        sx: booth.w, sy: booth.h, sz: booth.d, rotY: 0, rotZ: 0, color: tint,
      });
      const mastH = lerp(BC.V_MAST_H[0], BC.V_MAST_H[1], rand());
      const topY = b.h + extra0(extra) + booth.h;
      cyls.push({ ax: b.x, ay: topY, az: b.z, bx: b.x, by: topY + mastH, bz: b.z, r: BC.V_MAST_R });
    }

    // Парапет крыши корпуса: 4 тонких бокса (арт §4.1).
    const ph = BC.PARAPET_H, pt = BC.PARAPET_T;
    for (const [px, pz, sx, sz] of [
      [0, b.d / 2 - pt / 2, b.w, pt],
      [0, -b.d / 2 + pt / 2, b.w, pt],
      [b.w / 2 - pt / 2, 0, pt, b.d],
      [-b.w / 2 + pt / 2, 0, pt, b.d],
    ] as const) {
      rustBoxes.push({ x: b.x + px, y: b.h + ph / 2, z: b.z + pz, sx, sy: ph, sz, rotY: 0, rotZ: 0 });
    }

    // Окна на фасаде к полю: редкая сетка, большинство тёмные (арт §4.1).
    const faceW = b.nx !== 0 ? b.d : b.w;
    const cols = Math.max(1, Math.floor(faceW / BC.WIN_STEP_X) - 1);
    const rows = Math.max(1, Math.floor((b.h - 2) / BC.WIN_STEP_Y));
    for (let iy = 0; iy < rows; iy++) {
      for (let ix = 0; ix < cols; ix++) {
        if (rand() < 0.25) continue; // пропуски — фасад не «решето»
        const lit = rand() < BC.WIN_LIT_RATIO;
        // Тёплые окна: лёгкий джиттер тона/яркости — не «одинаковые лампочки» (Л3, арт §8-7).
        const litColor = lit
          ? new THREE.Color()
              .copy(amber)
              .lerp(coreWin, rand() * 0.3)
              .multiplyScalar(1 - rand() * TEXTURE_CONFIG.WIN_LIT_JITTER)
          : darkWin;
        const u = (ix + 0.5) / cols - 0.5;
        const wy = 1.2 + (iy + 0.5) * ((b.h - 2.2) / rows);
        windows.push({
          x: b.x + b.nx * (b.w / 2 + 0.03) + (b.nz !== 0 ? u * faceW : 0),
          y: wy,
          z: b.z + b.nz * (b.d / 2 + 0.03) + (b.nx !== 0 ? u * faceW : 0),
          sx: BC.WIN_W, sy: BC.WIN_H, sz: 1,
          rotY: b.nz === 1 ? 0 : b.nz === -1 ? Math.PI : b.nx === 1 ? Math.PI / 2 : -Math.PI / 2,
          rotZ: 0,
          color: litColor,
        });
      }
    }

    // Водосток на фасаде (арт §4.3).
    if (rand() < PIPE_CONFIG.DOWNPIPE_CHANCE) {
      const u = (rand() - 0.5) * faceW * 0.7;
      const px = b.x + b.nx * (b.w / 2 + 0.1) + (b.nz !== 0 ? u : 0);
      const pz = b.z + b.nz * (b.d / 2 + 0.1) + (b.nx !== 0 ? u : 0);
      cyls.push({ ax: px, ay: bottom, az: pz, bx: px, by: b.h - 0.2, bz: pz, r: PIPE_CONFIG.DOWNPIPE_R });
    }
  }

  /* ---- Вывески-короба на фасадах у канала + одна малиновая у спавна (арт §4.5) ---- */
  {
    const SC = SIGN_CONFIG;
    // Канал — линия x = z + 1: вывески вешаем на корпуса ближе всего к ней (по одной на корпус).
    const spawnX = (2 + 0.5) * CELL - (GRID_CONFIG.COLS * CELL) / 2;
    const spawnZ = (2 + 0.5) * CELL - (GRID_CONFIG.ROWS * CELL) / 2;
    const byCanal = buildings
      .map((b, i) => ({ i, d: Math.abs(b.x - b.z - 1) / Math.SQRT2, ds: Math.hypot(b.x - spawnX, b.z - spawnZ) }))
      .sort((a, b2) => a.d - b2.d);
    const total = SC.COUNT_AMBER + SC.COUNT_CYAN;
    // Малиновая — на корпус ближайший к спавну (вход врагов, «плохое место», арт §4.5);
    // его исключаем из янтарно-циановых, иначе на одном корпусе две вывески-спорщицы (арт §1.2).
    const magentaIdx = [...byCanal].sort((a, b2) => a.ds - b2.ds)[0]!.i;
    const chosen = byCanal.filter((c) => c.i !== magentaIdx).slice(0, total);

    type Face = BoxRec & { mat: "signAmber" | "signCyan" | "signMagenta" };
    const faces: Face[] = [];
    const mkSign = (bIdx: number, mat: Face["mat"]): void => {
      const b = buildings[bIdx]!;
      const h = lerp(SC.H[0], SC.H[1], rand());
      const w = h * SC.ASPECT; // пропорция под фронтальные PNG 2:3 (см. SIGN_CONFIG)
      const out = lerp(SC.BRACKET_LEN[0], SC.BRACKET_LEN[1], rand());
      const tilt = ((rand() * 2 - 1) * SC.TILT_DEG * Math.PI) / 180;
      const y = lerp(SC.Y_MIN, SC.Y_MAX, rand()) + h / 2;
      const faceW = b.nx !== 0 ? b.d : b.w;
      const u = (rand() - 0.5) * (faceW - w - 0.4);
      const rotY = b.nz === 1 ? 0 : b.nz === -1 ? Math.PI : b.nx === 1 ? Math.PI / 2 : -Math.PI / 2;
      const px = b.x + b.nx * (b.w / 2 + out) + (b.nz !== 0 ? u : 0);
      const pz = b.z + b.nz * (b.d / 2 + out) + (b.nx !== 0 ? u : 0);
      faces.push({ x: px, y, z: pz, sx: w, sy: h, sz: SC.T, rotY, rotZ: tilt, mat });
      // Первая янтарная — «рамэн-лавка»: под ней в Л4 встаёт робот-дежурный.
      if (mat === "signAmber" && !amberSign) amberSign = { x: px, y, z: pz, nx: b.nx, nz: b.nz };
      // Ржавая рама чуть крупнее панели.
      rustBoxes.push({ x: px, y, z: pz, sx: w + SC.FRAME_BORDER * 2, sy: h + SC.FRAME_BORDER * 2, sz: SC.FRAME_T, rotY, rotZ: tilt });
      // Два кронштейна от фасада к панели.
      for (const s of [-1, 1]) {
        const along = (s * w) / 4;
        const bx = b.x + b.nx * (b.w / 2 + out / 2) + (b.nz !== 0 ? u + along : 0);
        const bz = b.z + b.nz * (b.d / 2 + out / 2) + (b.nx !== 0 ? u + along : 0);
        rustBoxes.push({
          x: bx, y: y + s * h * 0.3, z: bz,
          sx: b.nx !== 0 ? out : SC.BRACKET_T, sy: SC.BRACKET_T, sz: b.nx !== 0 ? SC.BRACKET_T : out,
          rotY: 0, rotZ: 0,
        });
      }
    };
    chosen.forEach((c, i) => mkSign(c.i, i % 2 === 0 ? "signAmber" : "signCyan")); // соседи чередуются (арт §1.2)
    mkSign(magentaIdx, "signMagenta");

    // Панели — по одному InstancedMesh на цвет: Л3 заменит материал на emissiveMap-вариант.
    for (const mat of ["signAmber", "signCyan", "signMagenta"] as const) {
      const recs = faces.filter((f) => f.mat === mat);
      if (recs.length === 0) continue;
      const mesh = fillBoxes(getGeo("box"), getMat(mat), recs);
      root.add(mesh);
      signMeshes.push(mesh); // Л5: мерцание глифов per-instance (life.ts вешает aGlow)
    }
  }

  // А1: корпуса — по мешу на материал фасада (+2 draw calls к одному bldgWall, §6).
  for (const mat of ["bldgWall", "facadeBrick", "facadeCorrugated"] as const) {
    const recs = walls[mat];
    if (recs.length === 0) continue;
    const mesh = fillBoxes(getGeo("box"), getMat(mat), recs);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    root.add(mesh);
  }

  if (windows.length > 0) {
    const winMesh = fillBoxes(getGeo("wallPlane"), getMat("window"), windows);
    root.add(winMesh);
  }
  return { buildings, amberSign, signMeshes };
}

/** Вспомогательная: неотрицательная надстройка башенки (0 для типов А/Б). */
function extra0(extra: number): number {
  return extra > 0 ? extra : 0;
}

/* ============================== 5. Горизонт ============================== */

/** Силуэты дальнего города и кранов в тумане: один InstancedMesh, 1 материал (арт §3.4).
 *  А1: 30 боксов в два ряда — дальний (у DIST_FAR_Z/SIDE) и ближний со смещением ~7 м
 *  внутрь: горизонт «город продолжается» и не обрывается первой полосой коробов. */
function buildHorizon(root: THREE.Group, rand: () => number): void {
  const HC = HORIZON_CONFIG;
  const recs: BoxRec[] = [];
  for (let i = 0; i < HC.BOX_COUNT; i++) {
    const w = lerp(HC.BOX_W[0], HC.BOX_W[1], rand());
    const h = lerp(HC.BOX_H[0], HC.BOX_H[1], rand());
    const d = lerp(HC.BOX_D[0], HC.BOX_D[1], rand());
    // Второй ряд: каждый нечётный — ближе к карте на ~7 м (та же геометрия/материал).
    const near = i % 2 === 1 ? 7 : 0;
    let x: number;
    let z: number;
    if (i < 16) {
      // Север: 16 боксов двумя рядами вдоль дальнего края.
      x = -40 + (i % 8) * 12 + (rand() - 0.5) * 4;
      z = lerp(HC.DIST_FAR_Z[0], HC.DIST_FAR_Z[1], rand()) + near;
    } else if (i < 26) {
      // Запад: 10 боксов колонной вдоль z, ближний ряд — на 7 м ближе к полю.
      x = -lerp(HC.DIST_SIDE_X[0], HC.DIST_SIDE_X[1], rand()) + near;
      z = -22 + (i - 16) * 6 + (rand() - 0.5) * 3;
    } else {
      // Восток: 10 боксов зеркально западу.
      x = lerp(HC.DIST_SIDE_X[0], HC.DIST_SIDE_X[1], rand()) - near;
      z = -22 + (i - 26) * 6 + (rand() - 0.5) * 3;
    }
    recs.push({ x, y: h / 2 - 6, z, sx: w, sy: h, sz: d, rotY: 0, rotZ: 0 });
  }
  // Краны: мачта + стрела + противовес — портовый силуэт на дальнем краю.
  for (let i = 0; i < HC.CRANE_COUNT; i++) {
    const x = -28 + i * 24 + (rand() - 0.5) * 6;
    const z = lerp(HC.DIST_FAR_Z[0], HC.DIST_FAR_Z[1], rand()) + 2;
    const mh = lerp(HC.CRANE_MAST_H[0], HC.CRANE_MAST_H[1], rand());
    const jl = lerp(HC.CRANE_JIB_L[0], HC.CRANE_JIB_L[1], rand());
    const t = HC.CRANE_T;
    recs.push({ x, y: mh / 2 - 6, z, sx: t, sy: mh, sz: t, rotY: 0, rotZ: 0 });
    recs.push({ x: x + jl / 2 - 1, y: mh - 6 - t / 2, z, sx: jl, sy: t, sz: t, rotY: 0, rotZ: 0 });
    recs.push({ x: x - 1.6, y: mh - 6 - 0.9, z, sx: 1.8, sy: 1.2, sz: 1.2, rotY: 0, rotZ: 0 });
  }
  const mesh = fillBoxes(getGeo("box"), getMat("backdrop"), recs);
  root.add(mesh);

  // Кульверт: массив над юго-восточным выходом канала — вода «уходит в тоннель»,
  // а не обрывается зеброй ряби в чистом углу (дефект Л2). Материал стен, НЕ backdrop:
  // в тёмном abyss-материале горизонта кульверт читался чёрной дырой на треть кадра (дефект Л3).
  const culvert = fillBoxes(getGeo("box"), getMat("bldgWall"), [
    { x: 15.2, y: -1.5, z: 14.6, sx: 10, sy: 9, sz: 5, rotY: Math.PI / 4, rotZ: 0, color: new THREE.Color(0.5, 0.48, 0.46) },
  ]);
  root.add(culvert);
}

/* ============================== 6. Провода и гирлянды (Л4) ============================== */

/**
 * Провода между корпусами и над улицей (арт §4.7): CatmullRom → смердженные
 * TubeGeometry (1 draw call), на уличных пролётах — гирлянды янтарных лампочек
 * (1 InstancedMesh). Точки крепления — боковые стены соседних корпусов и парапеты
 * крайних палуб; пролёты 6–12 м, провисание 0.4–1 м (WIRE_CONFIG).
 */
function buildWires(
  root: THREE.Group,
  level: LevelMap,
  rand: () => number,
  buildings: readonly Building[],
): THREE.InstancedMesh | null {
  const WC = WIRE_CONFIG;
  interface Span {
    a: THREE.Vector3;
    b: THREE.Vector3;
    /** На уличных пролётах висят гирлянды — фирменный штрих референса. */
    garland: boolean;
  }
  const spans: Span[] = [];

  // Между соседними корпусами одной стороны: северные пары (0,1)/(2,3)/(4,5),
  // западная (6,7), восточная (10,11) — индексы раскладки placeBuildings.
  for (const [i, j] of [[0, 1], [2, 3], [4, 5], [6, 7], [10, 11]] as const) {
    const b1 = buildings[i]!;
    const b2 = buildings[j]!;
    const y = Math.min(b1.h, b2.h) * WC.ANCHOR_H;
    if (b1.nz !== 0) {
      // Северный ряд: соседи вдоль x, провод между боковыми стенами.
      spans.push({
        a: new THREE.Vector3(b1.x + b1.w / 2, y, b1.z),
        b: new THREE.Vector3(b2.x - b2.w / 2, y + (rand() - 0.5) * 0.3, b2.z),
        garland: false,
      });
    } else {
      // Запад/восток: соседи вдоль z (b1 севернее b2).
      spans.push({
        a: new THREE.Vector3(b1.x, y, b1.z + b1.d / 2),
        b: new THREE.Vector3(b2.x, y + (rand() - 0.5) * 0.3, b2.z - b2.d / 2),
        garland: false,
      });
    }
  }

  // Над улицей: от фасада корпуса к парапету крайней палубы. А3 §4.4: 12 уличных
  // пролётов (Л4 было 4, А1 — 8: «кабелей больше», плотнее сеть референса);
  // GARLAND_WIRES 14 накрывает все, вместе с 5 межкорпусными — 17 кривых.
  const halfW = (GRID_CONFIG.COLS * CELL) / 2;
  const halfH = (GRID_CONFIG.ROWS * CELL) / 2;
  for (const i of [0, 1, 2, 3, 4, 5, 6, 7, 10, 11, 12, 13] as const) {
    const b = buildings[i]!;
    const a = new THREE.Vector3(
      b.x + b.nx * (b.w / 2),
      b.h * WC.ANCHOR_H,
      b.z + b.nz * (b.d / 2),
    );
    // Крайняя клетка поля СО СТОРОНЫ корпуса (дефект Л4: b.nx*(halfW-1) без минуса
    // отправлял западный/восточный провод на ПРОТИВОПОЛОЖНЫЙ край — гирлянда
    // пересекала всё поле над площадками). Знак минус: nx=+1 → западный край.
    // +2 м вглубь поля: пролёт 4–5 м вместо 2–4 — гирлянда читается, а не «точка у стены»;
    // глубже нельзя: на севере путь, на западе площадка (проверено по лейауту).
    let ex = b.nz !== 0 ? b.x : -b.nx * (halfW - 3);
    let ez = b.nz !== 0 ? -b.nz * (halfH - 3) : b.z;
    let cell = worldToCell(ex, ez);
    for (let k = 0; k < 8 && (!cell || level.cellAt(cell) !== "deck"); k++) {
      const step = (k >> 1) + 1;
      const sign = k % 2 === 0 ? 1 : -1;
      cell = worldToCell(
        b.nz !== 0 ? ex + sign * step * CELL : ex,
        b.nz !== 0 ? ez : ez + sign * step * CELL,
      );
    }
    if (!cell || level.cellAt(cell) !== "deck") continue;
    cellToWorld(cell, tmpP);
    const end = new THREE.Vector3(tmpP.x, level.deckHeightAt(cell) + WC.POLE_Y, tmpP.z);
    spans.push({ a, b: end, garland: true });
  }

  // Кривые с провисанием: 5 опорных точек, синус-профиль — CatmullRom даёт гладкую дугу.
  const curves: THREE.CatmullRomCurve3[] = [];
  const radii: number[] = [];
  const garlandCurves: THREE.CatmullRomCurve3[] = [];
  const mkCurve = (a: THREE.Vector3, b: THREE.Vector3, sag: number): THREE.CatmullRomCurve3 => {
    const pts: THREE.Vector3[] = [];
    for (let k = 0; k <= 4; k++) {
      const t = k / 4;
      const p = a.clone().lerp(b, t);
      p.y -= sag * Math.sin(Math.PI * t);
      pts.push(p);
    }
    return new THREE.CatmullRomCurve3(pts);
  };
  for (const s of spans) {
    const sag = lerp(WC.SAG[0], WC.SAG[1], rand());
    const c = mkCurve(s.a, s.b, sag);
    curves.push(c);
    radii.push(lerp(WC.RADIUS[0], WC.RADIUS[1], rand()));
    if (s.garland) garlandCurves.push(c);
    // Пучок: часть пролётов дублируется вторым проводом со смещением (арт §4.7).
    if (rand() < WC.BUNDLE_CHANCE) {
      const a2 = s.a.clone();
      a2.y -= WC.BUNDLE_OFFSET;
      const b2 = s.b.clone();
      b2.y -= WC.BUNDLE_OFFSET * 1.4;
      curves.push(mkCurve(a2, b2, sag * 1.15));
      radii.push(WC.RADIUS[0]);
    }
  }

  const wireMesh = new THREE.Mesh(makeWiresGeo(curves, radii), getMat("wire"));
  root.add(wireMesh);

  // Гирлянды: лампочки вдоль уличных кривых с шагом BULB_STEP (один InstancedMesh).
  const bulbPos: THREE.Vector3[] = [];
  for (const c of garlandCurves.slice(0, WC.GARLAND_WIRES)) {
    const len = c.getLength();
    const n = Math.max(2, Math.floor(len / WC.BULB_STEP));
    for (let k = 0; k < n; k++) {
      const p = c.getPointAt((k + 0.5) / n);
      p.y -= WC.BULB_R * 1.6; // лампочка висит под проводом, не пронзает его
      bulbPos.push(p);
    }
  }
  if (bulbPos.length > 0) {
    const bulbs = new THREE.InstancedMesh(getGeo("bulb"), getMat("bulb"), bulbPos.length);
    const m = new THREE.Matrix4();
    bulbPos.forEach((p, i) => {
      m.makeScale(WC.BULB_R, WC.BULB_R, WC.BULB_R);
      m.setPosition(p);
      bulbs.setMatrixAt(i, m);
    });
    root.add(bulbs);
    return bulbs; // Л5: «умирающие» лампочки мерцают через aGlow (life.ts)
  }
  return null;
}

/* ============================== 7. Растения в кашпо (Л4) ============================== */

/**
 * Кашпо по краям палуб (арт §4.6): ржавый цилиндр (едет в общий меш цилиндров —
 * 0 лишних draw calls) + куст из 5–9 конусов-листьев с джиттером оттенка
 * (один InstancedMesh). Только палубы у пустоты/края — никогда на пути и площадках.
 */
function buildPlants(
  root: THREE.Group,
  level: LevelMap,
  rand: () => number,
  cyls: CylRec[],
): void {
  const PC = PLANT_CONFIG;
  // Кандидаты: палуба с соседом-пустотой (край улицы/канала — «зелень ловит неон»).
  const cand: Array<{ cell: GridCoord; dx: number; dz: number }> = [];
  for (let r = 0; r < level.rows; r++) {
    for (let c = 0; c < level.cols; c++) {
      const cell = { col: c, row: r };
      if (level.cellAt(cell) !== "deck") continue;
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        if (level.cellAt({ col: c + dc, row: r + dr }) === "void") {
          cand.push({ cell, dx: dc, dz: dr });
          break;
        }
      }
    }
  }
  // Детерминированная тасовка: раскладка воспроизводима между запусками.
  for (let i = cand.length - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    [cand[i], cand[j]] = [cand[j]!, cand[i]!];
  }

  const leafMats: THREE.Matrix4[] = [];
  const leafCols: THREE.Color[] = [];
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  /** Куст из n листьев в кашпо (позиция cx,cz, высота y и горшка potH) — хелпер пар (А3). */
  const bush = (cx: number, cz: number, y: number, potH: number, potR: number): void => {
    cyls.push({ ax: cx, ay: y, az: cz, bx: cx, by: y + potH, bz: cz, r: potR });
    const n = Math.round(lerp(PC.LEAVES[0], PC.LEAVES[1], rand()));
    for (let k = 0; k < n; k++) {
      const tilt = (lerp(PC.LEAF_TILT_DEG[0], PC.LEAF_TILT_DEG[1], rand()) * Math.PI) / 180;
      const az = rand() * Math.PI * 2;
      dir.set(Math.sin(tilt) * Math.cos(az), Math.cos(tilt), Math.sin(tilt) * Math.sin(az));
      q.setFromUnitVectors(up, dir);
      const h = lerp(PC.LEAF_H[0], PC.LEAF_H[1], rand());
      pos.set(cx + dir.x * h * 0.3, y + potH + dir.y * h * 0.35, cz + dir.z * h * 0.3);
      scl.set(PC.LEAF_R, h, PC.LEAF_R);
      leafMats.push(new THREE.Matrix4().compose(pos, q, scl));
      leafCols.push(new THREE.Color().setScalar(1 - rand() * PC.LEAF_JITTER));
    }
  };
  // А3: COUNT позиций; каждый ЧЁТНЫЙ индекс — ПАРА кашпо рядом («зелени больше»).
  let idx = 0;
  for (const p of cand.slice(0, PC.COUNT)) {
    cellToWorld(p.cell, tmpP);
    const y = level.deckHeightAt(p.cell);
    const x = tmpP.x + p.dx * PC.EDGE_OFFSET + (rand() - 0.5) * 0.3;
    const z = tmpP.z + p.dz * PC.EDGE_OFFSET + (rand() - 0.5) * 0.3;
    const potR = lerp(PC.POT_R[0], PC.POT_R[1], rand());
    const potH = lerp(PC.POT_H[0], PC.POT_H[1], rand());
    bush(x, z, y, potH, potR);
    if (idx % 2 === 0) {
      // Пара: второе кашпо рядом (0.32–0.45 м по краю).
      const ox = (rand() - 0.5) * 0.2 + (p.dz !== 0 ? 0.38 * (rand() < 0.5 ? 1 : -1) : 0);
      const oz = (rand() - 0.5) * 0.2 + (p.dx !== 0 ? 0.38 * (rand() < 0.5 ? 1 : -1) : 0);
      bush(x + ox, z + oz, y, potH * 0.9, potR * 0.85);
    }
    idx++;
  }
  const mesh = new THREE.InstancedMesh(getGeo("cone"), getMat("leaf"), leafMats.length);
  leafMats.forEach((m, i) => {
    mesh.setMatrixAt(i, m);
    mesh.setColorAt(i, leafCols[i]!);
  });
  root.add(mesh);
}

/* ============================== 8. Вентиляция, антенны, хлам (Л4) ============================== */

/**
 * Венткороба кучками, трубы-«грибы», ящики/бочки у южных стен, антенны/тарелки
 * на корпусах (арт §4.4/§4.9). Правило читаемости: всё только на палубах,
 * у которых в 8-соседстве нет пути/площадок/спавна/выхода, — детали не спорят
 * с геймплеем (критерий «путь читается за 0.2 с»).
 */
function buildClutter(
  root: THREE.Group,
  level: LevelMap,
  rand: () => number,
  buildings: readonly Building[],
  cyls: CylRec[],
  woodBoxes: BoxRec[],
  steamSpots: THREE.Vector3[],
): void {
  const CC = CLUTTER_CONFIG;
  const gameplay = (k: CellKind): boolean => k !== "deck" && k !== "void";
  // Свободные палубы: ни одна из 8 соседей не геймплейная.
  const free: GridCoord[] = [];
  for (let r = 0; r < level.rows; r++) {
    for (let c = 0; c < level.cols; c++) {
      const cell = { col: c, row: r };
      if (level.cellAt(cell) !== "deck") continue;
      let ok = true;
      for (let dr = -1; dr <= 1 && ok; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (gameplay(level.cellAt({ col: c + dc, row: r + dr }))) {
            ok = false;
            break;
          }
        }
      }
      if (ok) free.push(cell);
    }
  }
  for (let i = free.length - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    [free[i], free[j]] = [free[j]!, free[i]!];
  }
  let cursor = 0;
  const takeCell = (): GridCoord | null => free[cursor++] ?? null;

  const ventBoxes: BoxRec[] = [];
  const darkCyls: CylRec[] = []; // вентиляторы + мачты антенн — общий меш darkMetal
  const caps: BoxRec[] = [];     // зонты грибов + тарелки — общий меш конусов (rust)

  // Венткороба кучками 2–4 + вентилятор сверху (арт §4.4).
  for (let k = 0; k < CC.VENT_CLUSTERS; k++) {
    const cell = takeCell();
    if (!cell) break;
    cellToWorld(cell, tmpP);
    const y = level.deckHeightAt(cell);
    const n = Math.round(lerp(CC.VENT_PER[0], CC.VENT_PER[1], rand()));
    for (let i = 0; i < n; i++) {
      const x = tmpP.x + (rand() - 0.5) * 0.9;
      const z = tmpP.z + (rand() - 0.5) * 0.9;
      ventBoxes.push({
        x, y: y + CC.VENT_BOX.h / 2, z,
        sx: CC.VENT_BOX.w, sy: CC.VENT_BOX.h, sz: CC.VENT_BOX.d,
        rotY: rand() * Math.PI, rotZ: 0,
      });
      // Л5: первая кучка — эмиттер пара из венткороба (пар идёт «из вентиляции», арт §4.4).
      if (k === 0 && i === 0) steamSpots.push(new THREE.Vector3(x, y + CC.VENT_BOX.h, z));
      darkCyls.push({
        ax: x, ay: y + CC.VENT_BOX.h, az: z,
        bx: x, by: y + CC.VENT_BOX.h + CC.VENT_FAN_H, bz: z,
        r: CC.VENT_FAN_R,
      });
    }
  }

  // Трубы-«грибы»: стойка (ржавый цилиндр — в общий меш) + конус-зонт (арт §4.4).
  for (let k = 0; k < CC.SHROOM_COUNT; k++) {
    const cell = takeCell();
    if (!cell) break;
    cellToWorld(cell, tmpP);
    const y = level.deckHeightAt(cell);
    const x = tmpP.x + (rand() - 0.5) * 0.8;
    const z = tmpP.z + (rand() - 0.5) * 0.8;
    cyls.push({ ax: x, ay: y, az: z, bx: x, by: y + CC.SHROOM_H, bz: z, r: CC.SHROOM_R });
    // Л5: первые два «гриба» — эмиттеры пара из-под зонта (труба-паровент по арт §4.4).
    if (k < 2) steamSpots.push(new THREE.Vector3(x, y + CC.SHROOM_H * 0.8, z));
    caps.push({
      x, y: y + CC.SHROOM_H + CC.SHROOM_CAP_H / 2, z,
      sx: CC.SHROOM_CAP_R, sy: CC.SHROOM_CAP_H, sz: CC.SHROOM_CAP_R,
      rotY: 0, rotZ: 0,
    });
  }

  // Ящики и бочки у южных стен/кульверта (арт §4.9): палубы нижних рядов у пустоты.
  const south: GridCoord[] = [];
  for (let r = level.rows - 2; r < level.rows; r++) {
    for (let c = 0; c < level.cols; c++) {
      const cell = { col: c, row: r };
      if (level.cellAt(cell) !== "deck") continue;
      const nearVoid = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
      if (nearVoid.some(([dc, dr]) => level.cellAt({ col: c + dc, row: r + dr }) === "void")) south.push(cell);
    }
  }
  for (let i = south.length - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    [south[i], south[j]] = [south[j]!, south[i]!];
  }
  south.slice(0, CC.CRATE_COUNT).forEach((cell, i) => {
    cellToWorld(cell, tmpP);
    const y = level.deckHeightAt(cell);
    const s = lerp(CC.CRATE_SIZE[0], CC.CRATE_SIZE[1], rand());
    const x = tmpP.x + (rand() - 0.5) * 0.7;
    const z = tmpP.z + (rand() - 0.5) * 0.7;
    woodBoxes.push({ x, y: y + s / 2, z, sx: s, sy: s, sz: s, rotY: rand() * 0.6, rotZ: 0 });
    // Стопка (А3 §4.3): у каждого 3-го ящика — второй сверху со смещением.
    if (i % 3 === 0) {
      const s2 = s * 0.8;
      woodBoxes.push({ x: x + 0.05, y: y + s + s2 / 2, z, sx: s2, sy: s2, sz: s2, rotY: rand() * 0.9, rotZ: 0 });
    }
  });
  south.slice(CC.CRATE_COUNT, CC.CRATE_COUNT + CC.BARREL_COUNT).forEach((cell) => {
    cellToWorld(cell, tmpP);
    const y = level.deckHeightAt(cell);
    const x = tmpP.x + (rand() - 0.5) * 0.8;
    const z = tmpP.z + (rand() - 0.5) * 0.8;
    cyls.push({ ax: x, ay: y, az: z, bx: x, by: y + CC.BARREL_H, bz: z, r: CC.BARREL_R });
  });

  // А3 §4.2 (правка приёмки): пул ТВ — палубы у воды на БЕРЕГУ КАНАЛА (ряды
  // ROW_BAND от нижней кромки — весь в кадре базового вида; прежние полосы давали
  // клетки под нижним краем кадра). Guard легче, чем у прочих деталей: запрет
  // только на соседство с площадками (клик по площадке важнее декора), соседство
  // с путём допустимо — ТВ у берега напротив дорожки, это ваиб референса.
  {
    const TC = TV_CONFIG;
    const usedByClutter = new Set<string>();
    south.forEach((c) => usedByClutter.add(`${c.col},${c.row}`));
    const tvCells: GridCoord[] = [];
    for (let r = level.rows - TC.ROW_BAND[1]; r <= level.rows - TC.ROW_BAND[0]; r++) {
      for (let c = 0; c < level.cols; c++) {
        const cell = { col: c, row: r };
        if (level.cellAt(cell) !== "deck") continue;
        if (usedByClutter.has(`${c},${r}`)) continue;
        let ok = true;
        for (let dr = -1; dr <= 1 && ok; dr++) {
          for (let dc = -1; dc <= 1; dc++) {
            if (level.cellAt({ col: c + dc, row: r + dr }) === "pad") { ok = false; break; }
          }
        }
        if (!ok) continue;
        const nearVoid = [[1, 0], [-1, 0], [0, 1], [0, -1]] as const;
        if (!nearVoid.some(([dc, dr]) => level.cellAt({ col: c + dc, row: r + dr }) === "void")) continue;
        cellToWorld(cell, tmpP);
        if (Math.abs(tmpP.x) > TC.MAX_X) continue;
        tvCells.push(cell);
      }
    }
    for (let i = tvCells.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      [tvCells[i], tvCells[j]] = [tvCells[j]!, tvCells[i]!];
    }
    const tvBoxes: BoxRec[] = [];
    const tvScreens: TvScreenRec[] = [];
    for (let s = 0; s < TC.STACKS; s++) {
      const cell = tvCells[s];
      if (!cell) break;
      cellToWorld(cell, tmpP);
      const y = level.deckHeightAt(cell);
      const per = Math.round(lerp(TC.PER_STACK[0], TC.PER_STACK[1], rand()));
      const rot = Math.atan2(-tmpP.x, TC.CAM_HORIZ - tmpP.z) + (rand() - 0.5) * TC.STACK_ROT * 2;
      for (let k = 0; k < per; k++) {
        const jx = (rand() - 0.5) * TC.STACK_JITTER * 2 * k;
        const jz = (rand() - 0.5) * TC.STACK_JITTER * 2 * k;
        const jr = rot + (rand() - 0.5) * TC.STACK_ROT;
        const cx = tmpP.x + jx;
        const cz = tmpP.z + jz;
        const ty = y + TC.H / 2 + k * TC.H;
        tvBoxes.push({ x: cx, y: ty, z: cz, sx: TC.W, sy: TC.H, sz: TC.D, rotY: jr, rotZ: 0 });
        tvScreens.push({
          x: cx - Math.sin(jr) * (TC.D / 2 + TC.SCREEN_OFF),
          y: ty + 0.02,
          z: cz + Math.cos(jr) * (TC.D / 2 + TC.SCREEN_OFF),
          sx: TC.SCREEN_W, sy: TC.SCREEN_H,
          rotY: jr,
          tint: lerp(TC.SCREEN_TINT[0], TC.SCREEN_TINT[1], rand()),
        });
      }
    }
    if (tvBoxes.length > 0) {
      const mesh = fillBoxes(getGeo("box"), getMat("darkMetal"), tvBoxes);
      mesh.castShadow = true;
      root.add(mesh);
    }
    if (tvScreens.length > 0) {
      // Экраны — слитая геометрия с вершинными цветами (проба А3e: instanceColor
      // на InstancedMesh не применился; путь кота в этой сборке работает).
      root.add(new THREE.Mesh(makeTvScreensGeometry(tvScreens), getMat("tvScreen")));
    }
  }

  // Антенны-мачты и тарелки на крышах корпусов (арт §4.9): силуэт города «живёт».
  for (const i of [2, 11] as const) {
    const b = buildings[i];
    if (!b) continue;
    const h = lerp(CC.ANTENNA_H[0], CC.ANTENNA_H[1], rand());
    const x = b.x + (rand() - 0.5) * b.w * 0.5;
    const z = b.z + (rand() - 0.5) * b.d * 0.5;
    darkCyls.push({ ax: x, ay: b.h, az: z, bx: x, by: b.h + h, bz: z, r: CC.ANTENNA_R });
  }
  for (const i of [5, 8] as const) {
    const b = buildings[i];
    if (!b) continue;
    caps.push({
      x: b.x + (rand() - 0.5) * b.w * 0.4, y: b.h + 0.28, z: b.z + (rand() - 0.5) * b.d * 0.4,
      sx: CC.DISH_R, sy: CC.DISH_R * 0.5, sz: CC.DISH_R,
      rotY: rand() * Math.PI * 2,
      rotZ: 0.6, // наклон «смотрит в небо»; fillBoxes умеет rotZ
      color: new THREE.Color(0.42, 0.4, 0.38), // тёмная жесть, не ржавчина
    });
  }

  // Вент-коробки Л4 (слитые боксы) — сборка меша; ТВ-стеки А3 собраны выше отдельно.
  {
    const mesh = fillBoxes(getGeo("box"), getMat("ventMetal"), ventBoxes);
    mesh.castShadow = true;
    root.add(mesh);
  }
  if (darkCyls.length > 0) {
    const mesh = new THREE.InstancedMesh(getGeo("cyl"), getMat("darkMetal"), darkCyls.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const up = new THREE.Vector3(0, 1, 0);
    const dir = new THREE.Vector3();
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    darkCyls.forEach((c, i) => {
      dir.set(c.bx - c.ax, c.by - c.ay, c.bz - c.az);
      const len = dir.length();
      dir.normalize();
      q.setFromUnitVectors(up, dir);
      pos.set((c.ax + c.bx) / 2, (c.ay + c.by) / 2, (c.az + c.bz) / 2);
      scl.set(c.r, len, c.r);
      m.compose(pos, q, scl);
      mesh.setMatrixAt(i, m);
    });
    root.add(mesh);
  }
  if (caps.length > 0) {
    const mesh = fillBoxes(getGeo("cone"), getMat("rust"), caps);
    mesh.castShadow = true;
    root.add(mesh);
  }
}

/* ============================== 9. Роботы-статисты (Л4) ============================== */

/**
 * Хендл «живого» робота для Л5: индексы корпуса/головы в общем ржавом
 * InstancedMesh + фаза (чтобы не дышали в унисон). Дыхание — микро-пульс
 * высоты корпуса, поворот головы — медленные ±HEAD_TURN_AMP (life.ts).
 */
export interface RobotLifeHandle {
  torso: number;
  head: number;
  phase: number;
}

/**
 * Четыре робота по арт §5 (корпус-бокс, голова-бокс с экраном-лицом): сидит на
 * скамейке у южного мостика (экран — приглушённый циан), стоит у рамэн-вывески
 * (янтарный), лежит разобранный у западной стены (без света), сидит на крыше
 * свесив ноги (спит). Позы статичны; «живых» экранов ровно 2 (ROBOT_CONFIG).
 * Тела — боксами в общий ржавый InstancedMesh (0 лишних draw calls), экраны —
 * один InstancedMesh на материале window с цветом через instanceColor.
 * Л5: разобранный НЕ дышит и не мерцает (мёртвое железо), остальные отдают хендлы.
 */
function buildRobots(
  level: LevelMap,
  buildings: readonly Building[],
  amberSign: SignSpot | null,
  rand: () => number,
  rustBoxes: BoxRec[],
  woodBoxes: BoxRec[],
  screens: BoxRec[],
  robotLife: RobotLifeHandle[],
  flickerScreens: number[],
): void {
  const RC = ROBOT_CONFIG;
  const rustLight = new THREE.Color(PALETTE.rustLight);
  /** Тон корпуса около белого с ржавым уклоном (урок Л1). 0.8–1.0: на 0.62–0.82 роботы
   *  тонули в тенях палуб (дефект Л4 — проверено скриншотом 04). */
  const bodyTint = (): THREE.Color =>
    new THREE.Color().setScalar(0.8 + rand() * 0.2).lerp(rustLight, rand() * 0.15);

  /**
   * Поставить бокс в локальных координатах робота: (lx,lz) поворачивается на rotY
   * вокруг (bx,bz), ly — от опорной поверхности. Экраны (wallPlane) идут тем же путём.
   */
  const place = (
    recs: BoxRec[],
    bx: number, by: number, bz: number, rotY: number,
    lx: number, ly: number, lz: number,
    sx: number, sy: number, sz: number,
    color?: THREE.Color,
  ): void => {
    const c = Math.cos(rotY);
    const s = Math.sin(rotY);
    recs.push({
      x: bx + lx * c + lz * s,
      y: by + ly,
      z: bz - lx * s + lz * c,
      sx, sy, sz, rotY, rotZ: 0, color,
    });
  };

  /* ---- 1. Сидит на скамейке у южного мостика, экран — приглушённый циан ---- */
  {
    const cell = RC.BENCH_CELL;
    cellToWorld(cell, tmpP);
    const y = level.deckHeightAt(cell);
    const bx = tmpP.x;
    const bz = tmpP.z;
    const seatY = y + RC.BENCH.legH + RC.BENCH.h;
    // Скамейка: дощатое сиденье на двух опорах (в деревянный меш хлама).
    woodBoxes.push({
      x: bx, y: y + RC.BENCH.legH + RC.BENCH.h / 2, z: bz,
      sx: RC.BENCH.w, sy: RC.BENCH.h, sz: RC.BENCH.d, rotY: 0, rotZ: 0,
    });
    for (const sgn of [-1, 1]) {
      woodBoxes.push({
        x: bx + sgn * (RC.BENCH.w / 2 - 0.06), y: y + RC.BENCH.legH / 2, z: bz,
        sx: 0.08, sy: RC.BENCH.legH, sz: RC.BENCH.d * 0.8, rotY: 0, rotZ: 0,
      });
    }
    const tint = bodyTint();
    // Корпус и голова: лицом на +z — к мостику и игровой камере.
    const torsoIdx = rustBoxes.length; // Л5: дыхание корпуса
    place(rustBoxes, bx, 0, bz, 0, 0, seatY + RC.TORSO.h / 2, -0.05, RC.TORSO.w, RC.TORSO.h, RC.TORSO.d, tint);
    const headIdx = rustBoxes.length; // Л5: медленный поворот головы
    place(rustBoxes, bx, 0, bz, 0, 0, seatY + RC.TORSO.h + RC.HEAD.h / 2 + 0.03, -0.02, RC.HEAD.w, RC.HEAD.h, RC.HEAD.d, tint);
    robotLife.push({ torso: torsoIdx, head: headIdx, phase: rand() * Math.PI * 2 });
    for (const sgn of [-1, 1]) {
      // Бедро горизонтально вперёд, голень свисает к палубе.
      place(rustBoxes, bx, 0, bz, 0, sgn * 0.08, seatY - 0.02, 0.14, RC.LEG.w, RC.LEG.d, 0.32, tint);
      place(rustBoxes, bx, 0, bz, 0, sgn * 0.08, seatY - 0.22, 0.28, RC.LEG.w, 0.36, RC.LEG.d, tint);
    }
    flickerScreens.push(screens.length); // Л5: живой экран мерцает (редко, мелко)
    place(
      screens, bx, 0, bz, 0,
      0, seatY + RC.TORSO.h + RC.HEAD.h / 2 + 0.03, RC.HEAD.d / 2 - 0.02 + 0.032,
      RC.SCREEN.w, RC.SCREEN.h, 1,
      new THREE.Color(PALETTE.neonCyan).multiplyScalar(RC.SCREEN_DIM),
    );
  }

  /* ---- 2. Стоит у рамэн-вывески, экран янтарный ---- */
  let ramenSpot: GridCoord | null = null;
  if (amberSign) {
    const rotY = Math.atan2(amberSign.nx, amberSign.nz);
    // Палуба под вывеской: шагами от фасада В ПОЛЕ (по нормали, знак «плюс» —
    // дефект Л4: шаг «минус нормаль» загонял пробник внутрь корпуса, робот молча
    // не ставился). Прямо по нормали может оказаться канал — ищем и сбоку ±2 клетки.
    let spot: GridCoord | null = null;
    outer: for (let d = 1.2; d <= 3.4; d += 0.4) {
      for (const lat of [0, 1, -1, 2, -2]) {
        const c = worldToCell(
          amberSign.x + amberSign.nx * d + (amberSign.nz !== 0 ? lat * CELL : 0),
          amberSign.z + amberSign.nz * d + (amberSign.nx !== 0 ? lat * CELL : 0),
        );
        if (c && level.cellAt(c) === "deck") {
          spot = c;
          break outer;
        }
      }
    }
    ramenSpot = spot;
    if (spot) {
      cellToWorld(spot, tmpP);
      const y = level.deckHeightAt(spot);
      const tint = bodyTint();
      for (const sgn of [-1, 1]) {
        place(rustBoxes, tmpP.x, y, tmpP.z, rotY, sgn * 0.08, RC.LEG.h / 2, 0, RC.LEG.w, RC.LEG.h, RC.LEG.d, tint);
      }
      const torsoIdx = rustBoxes.length; // Л5: дыхание
      place(rustBoxes, tmpP.x, y, tmpP.z, rotY, 0, RC.LEG.h + RC.TORSO.h / 2, 0, RC.TORSO.w, RC.TORSO.h, RC.TORSO.d, tint);
      const headIdx = rustBoxes.length; // Л5: поворот головы
      place(rustBoxes, tmpP.x, y, tmpP.z, rotY, 0, RC.LEG.h + RC.TORSO.h + RC.HEAD.h / 2 + 0.03, 0, RC.HEAD.w, RC.HEAD.h, RC.HEAD.d, tint);
      robotLife.push({ torso: torsoIdx, head: headIdx, phase: rand() * Math.PI * 2 });
      flickerScreens.push(screens.length); // Л5: живой экран мерцает
      place(
        screens, tmpP.x, y, tmpP.z, rotY,
        0, RC.LEG.h + RC.TORSO.h + RC.HEAD.h / 2 + 0.03, RC.HEAD.d / 2 + 0.012,
        RC.SCREEN.w, RC.SCREEN.h, 1,
        new THREE.Color(PALETTE.neonAmber).multiplyScalar(RC.SCREEN_DIM + 0.15),
      );
    }
  }

  /* ---- 3. Лежит разобранный у западной стены, без света ---- */
  {
    const cell = RC.LYING_CELL;
    cellToWorld(cell, tmpP);
    const y = level.deckHeightAt(cell);
    const tint = bodyTint().multiplyScalar(0.8); // мёртвое железо темнее
    // Корпус на спине: габариты переставлены (высота ↔ глубина).
    rustBoxes.push({
      x: tmpP.x, y: y + RC.TORSO.d / 2, z: tmpP.z,
      sx: RC.TORSO.w, sy: RC.TORSO.d, sz: RC.TORSO.h, rotY: 0.3, rotZ: 0, color: tint,
    });
    // Голова откатилась к стене; экран погас — стекло чуть ловит свет (как тёмные окна).
    const hx = tmpP.x - 0.35;
    const hz = tmpP.z + RC.TORSO.h / 2 + 0.18;
    rustBoxes.push({ x: hx, y: y + RC.HEAD.h / 2, z: hz, sx: RC.HEAD.w, sy: RC.HEAD.h, sz: RC.HEAD.d, rotY: 0.8, rotZ: 0, color: tint });
    // Открученная рука рядом — «разобран на запчасти».
    rustBoxes.push({ x: tmpP.x + 0.42, y: y + 0.05, z: tmpP.z + 0.3, sx: 0.08, sy: 0.08, sz: 0.4, rotY: -0.5, rotZ: 0, color: tint });
    screens.push({
      x: hx, y: y + RC.HEAD.h / 2, z: hz + RC.HEAD.d / 2 + 0.012,
      sx: RC.SCREEN.w, sy: RC.SCREEN.h, sz: 1, rotY: 0.8, rotZ: 0,
      color: new THREE.Color(PALETTE.neonAmber).multiplyScalar(RC.SCREEN_OFF),
    });
  }

  /* ---- 4. Сидит на краю палубы над каналом, свесив ноги в пролом (экран спит) ---- */
  {
    // «Крыша» = приподнятая палуба у канала: крыши корпусов недостижимы для камеры
    // (см. ROBOT_CONFIG.EDGE_CELLS). Берём первую клетку с высотой ≥0.5, иначе первую.
    let cell: GridCoord = RC.EDGE_CELLS[0]!;
    for (const c of RC.EDGE_CELLS) {
      if (level.cellAt(c) === "deck" && level.deckHeightAt(c) >= 0.5) {
        cell = c;
        break;
      }
    }
    // Направление пропасти — первая соседняя клетка void (канал).
    let dx = -1;
    let dz = 0;
    for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
      if (level.cellAt({ col: cell.col + dc, row: cell.row + dr }) === "void") {
        dx = dc;
        dz = dr;
        break;
      }
    }
    const rotY = Math.atan2(dx, dz);
    cellToWorld(cell, tmpP);
    const y = level.deckHeightAt(cell);
    const tint = bodyTint();
    // Таз на самом краю (0.55 м от центра к пролому), голени свисают НИЖЕ палубы.
    const torsoIdx = rustBoxes.length; // Л5: едва заметное дыхание во сне
    place(rustBoxes, tmpP.x, y, tmpP.z, rotY, 0, RC.TORSO.h / 2 + 0.06, 0.55, RC.TORSO.w, RC.TORSO.h, RC.TORSO.d, tint);
    const headIdx = rustBoxes.length; // Л5: редкий вздрог-поворот
    place(rustBoxes, tmpP.x, y, tmpP.z, rotY, 0, RC.TORSO.h + RC.HEAD.h / 2 + 0.09, 0.52, RC.HEAD.w, RC.HEAD.h, RC.HEAD.d, tint);
    robotLife.push({ torso: torsoIdx, head: headIdx, phase: rand() * Math.PI * 2 });
    for (const sgn of [-1, 1]) {
      place(rustBoxes, tmpP.x, y, tmpP.z, rotY, sgn * 0.08, 0.08, 0.68, RC.LEG.w, 0.1, 0.3, tint);
      place(rustBoxes, tmpP.x, y, tmpP.z, rotY, sgn * 0.08, -0.2, 0.85, RC.LEG.w, 0.36, RC.LEG.d, tint);
    }
    flickerScreens.push(screens.length); // Л5: спящий экран мерцает редко и мелко
    place(
      screens, tmpP.x, y, tmpP.z, rotY,
      0, RC.TORSO.h + RC.HEAD.h / 2 + 0.09, 0.52 + RC.HEAD.d / 2 + 0.012,
      RC.SCREEN.w, RC.SCREEN.h, 1,
      new THREE.Color(PALETTE.neonCyan).multiplyScalar(RC.SCREEN_SLEEP),
    );
  }
}

/* ============================== 10. Тёплые фонарики (А1) ============================== */

/**
 * Уличные фонарики вдоль дорожек и краёв палуб (А1 §5, арт-референс: «более десяти»
 * тёплых фонариков): гнутый пост (сталь) + светящийся шар (unlit, цвет инстансом).
 * БЕЗ источников света (D9: бюджет 6 не растёт). Правило читаемости: не ближе 0.5 м
 * к клеткам пути/площадок/спавна/выхода — не мешает чтению геймплея.
 * Два InstancedMesh (посты + шары) = +2 draw calls на любую численность.
 */
function buildLanterns(root: THREE.Group, level: LevelMap, rand: () => number): void {
  const LC = LANTERN_CONFIG;
  const gameplayCell = (k: CellKind): boolean => k !== "deck" && k !== "void";

  // Кандидаты: палубные клетки; позиция — у края к пустоте («по краям палуб») либо,
  // если пустоты нет, у стороны к дорожке/площадке с отступом ≥0.5 м от её границы.
  interface Spot {
    x: number;
    y: number;
    z: number;
  }
  const spots: Spot[] = [];
  const half = CELL / 2;
  for (let r = 0; r < level.rows; r++) {
    for (let c = 0; c < level.cols; c++) {
      const cell = { col: c, row: r };
      if (level.cellAt(cell) !== "deck") continue;
      cellToWorld(cell, tmpP);
      const y = level.deckHeightAt(cell);
      // Точка у края: 0.75 м от центра к выбранному краю (CELL/2 − 0.25).
      const edge = half - 0.25;
      let picked: { x: number; z: number } | null = null;
      for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
        const nk = level.cellAt({ col: c + dc, row: r + dr });
        if (nk !== "void") continue;
        picked = { x: tmpP.x + dc * edge, z: tmpP.z + dr * edge };
        break;
      }
      if (!picked) {
        // У дорожки: отступ 0.55 м от границы клетки с геймплейным соседом (≥0.5 по спеке).
        for (const [dc, dr] of [[1, 0], [-1, 0], [0, 1], [0, -1]] as const) {
          if (!gameplayCell(level.cellAt({ col: c + dc, row: r + dr }))) continue;
          const inOff = half - 0.55;
          picked = { x: tmpP.x + dc * inOff, z: tmpP.z + dr * inOff };
          break;
        }
      }
      if (!picked) continue;
      picked.x += (rand() - 0.5) * 0.3;
      picked.z += (rand() - 0.5) * 0.3;
      // Контроль спеки: расстояние от точки до каждой геймплейной соседней клетки ≥ 0.5 м.
      let ok = true;
      for (let dr = -1; dr <= 1 && ok; dr++) {
        for (let dc = -1; dc <= 1 && ok; dc++) {
          if (!gameplayCell(level.cellAt({ col: c + dc, row: r + dr }))) continue;
          // Прямоугольник соседней клетки в мировых координатах.
          cellToWorld({ col: c + dc, row: r + dr }, tmpP);
          const cx = Math.max(tmpP.x - half, Math.min(picked.x, tmpP.x + half));
          const cz = Math.max(tmpP.z - half, Math.min(picked.z, tmpP.z + half));
          if (Math.hypot(picked.x - cx, picked.z - cz) < 0.5) ok = false;
        }
      }
      if (ok) spots.push({ x: picked.x, y, z: picked.z });
    }
  }
  // Детерминированная тасовка: сидированная раскладка воспроизводима между прогонами.
  for (let i = spots.length - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    [spots[i], spots[j]] = [spots[j]!, spots[i]!];
  }

  const chosen = spots.slice(0, LC.count);
  if (chosen.length === 0) return;

  // Посты: отдельный меш стали (в меш башен не лезем — другой масштаб/сцена жизни).
  const posts: CylRec[] = chosen.map((s) => ({
    ax: s.x, ay: s.y, az: s.z,
    bx: s.x, by: s.y + LC.postH, bz: s.z,
    r: LC.postR,
  }));
  const postMesh = fillCylsSteel(posts);
  root.add(postMesh);

  // Шары: unlit, тёплый янтарь × glow через instanceColor (урок Л1: базовый цвет белый).
  const balls = new THREE.InstancedMesh(getGeo("bulb"), getMat("lanternGlow"), chosen.length);
  const m = new THREE.Matrix4();
  const tint = new THREE.Color(PALETTE.neonAmber).multiplyScalar(LC.glow);
  chosen.forEach((s, i) => {
    m.makeScale(LC.ballR, LC.ballR, LC.ballR);
    m.setPosition(s.x, s.y + LC.postH + LC.ballR * 0.8, s.z);
    balls.setMatrixAt(i, m);
    balls.setColorAt(i, tint);
  });
  root.add(balls);
}

/** Заливка InstancedMesh цилиндрами-отрезками в стали башен (фонарные посты А1). */
function fillCylsSteel(recs: readonly CylRec[]): THREE.InstancedMesh {
  const mesh = new THREE.InstancedMesh(getGeo("cyl"), getMat("towerSteel"), recs.length);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  recs.forEach((c, i) => {
    dir.set(c.bx - c.ax, c.by - c.ay, c.bz - c.az);
    const len = dir.length();
    dir.normalize();
    q.setFromUnitVectors(up, dir);
    pos.set((c.ax + c.bx) / 2, (c.ay + c.by) / 2, (c.az + c.bz) / 2);
    scl.set(c.r, len, c.r);
    m.compose(pos, q, scl);
    mesh.setMatrixAt(i, m);
  });
  return mesh;
}

/* ============================== Сборка ============================== */

/**
 * Хендлы «живых» узлов кит-набора для Л5 (world/life.ts): что мерцает, откуда
 * идёт пар, какие инстансы дышат. Всё — ссылки на уже созданные меши/индексы,
 * никаких новых ресурсов.
 */
export interface CityLifeHandles {
  /** Панели вывесок (по мешу на цвет) — мерцание глифов через aGlow. */
  readonly signMeshes: readonly THREE.InstancedMesh[];
  /** Гирлянды лампочек — 1–2 «умирающие» лампы мерцают (остальные не трогаем). */
  readonly bulbMesh: THREE.InstancedMesh | null;
  /** Экраны роботов — мерцание через instanceColor (unlit-материал window). */
  readonly screenMesh: THREE.InstancedMesh | null;
  /** Индексы «живых» экранов в screenMesh (разобранный робот не мерцает). */
  readonly flickerScreens: readonly number[];
  /** Точки эмиттеров пара (верх венткороба + 2 трубы-«гриба»). */
  readonly steamSpots: readonly THREE.Vector3[];
  /** Ржавый меш с телами роботов (дыхание — через setMatrixAt по индексам). */
  readonly rustMesh: THREE.InstancedMesh | null;
  /** Индексы корпуса/головы «живых» роботов в rustMesh. */
  readonly robots: readonly RobotLifeHandle[];
}

/**
 * Построить весь кит-набор Л2 + детали Л4 в worldRoot.
 * Порядок потребления rand сохранён относительно Л3 (walkway→bridges→pipes→ring→horizon):
 * город не переехал; детали Л4 добирают сид после горизонта.
 * Возвращает хендлы для «жизни сцены» Л5.
 */
export function buildCityKit(root: THREE.Group, level: LevelMap): CityLifeHandles {
  const rand = mulberry32(BUILDING_CONFIG.SEED);
  const rustBoxes: BoxRec[] = [];
  const cyls: CylRec[] = [];
  const woodBoxes: BoxRec[] = [];
  const screens: BoxRec[] = [];
  const robotLife: RobotLifeHandle[] = [];
  const flickerScreens: number[] = [];
  const steamSpots: THREE.Vector3[] = [];

  buildWalkway(root, level);
  buildBridges(root, level, rand, rustBoxes, cyls);
  buildPipes(level, rand, cyls);
  buildMainPipes(rand, cyls); // А3: магистрали переднего плана (нижние углы)
  const { buildings, amberSign, signMeshes } = buildCityRing(root, level, rand, rustBoxes, cyls);
  buildHorizon(root, rand);
  // Л4: провода/гирлянды, кашпо (в cyls), вентиляция/хлам/антенны, роботы-статисты.
  const bulbMesh = buildWires(root, level, rand, buildings);
  buildPlants(root, level, rand, cyls);
  buildClutter(root, level, rand, buildings, cyls, woodBoxes, steamSpots);
  buildRobots(level, buildings, amberSign, rand, rustBoxes, woodBoxes, screens, robotLife, flickerScreens);
  // А1: тёплые фонарики — добирают сид в конце сборки, раскладка прочих не меняется.
  buildLanterns(root, level, rand);
  // А2: декали — ржавчина/мох/кошка/плющ на фасадах, пятна старости на плитах
  // (свой сид в decals.ts: раскладка А1 не меняется).
  buildFacadeDecals(root, buildings);
  buildDeckStains(root, level);

  let rustMesh: THREE.InstancedMesh | null = null;
  if (rustBoxes.length > 0) {
    rustMesh = fillBoxes(getGeo("box"), getMat("rust"), rustBoxes);
    rustMesh.castShadow = true;
    root.add(rustMesh);
  }
  if (cyls.length > 0) {
    const pipes = fillCyls(cyls);
    pipes.castShadow = true;
    root.add(pipes);
  }
  if (woodBoxes.length > 0) {
    const wood = fillBoxes(getGeo("box"), getMat("wood"), woodBoxes);
    wood.castShadow = true;
    root.add(wood);
  }
  let screenMesh: THREE.InstancedMesh | null = null;
  if (screens.length > 0) {
    // Экраны роботов: материал window (unlit-белый), цвет/яркость — instanceColor.
    screenMesh = fillBoxes(getGeo("wallPlane"), getMat("window"), screens);
    root.add(screenMesh);
  }
  return { signMeshes, bulbMesh, screenMesh, flickerScreens, steamSpots, rustMesh, robots: robotLife };
}
