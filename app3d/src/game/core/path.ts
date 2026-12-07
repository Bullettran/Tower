/**
 * core/path.ts — путь врагов как полилиния с накопленной длиной (D2).
 *
 * Враг хранит `distAlongPath` (метры от спавна), а не индекс клетки —
 * движение гладкое, клеточность видна только в редакторе карты.
 * `samplePath` пишет в out-параметр: ноль аллокаций в горячем цикле.
 */

import type { Vec3 } from "../types";

export interface PathPoint {
  x: number;
  y: number;
  z: number;
}

export interface Path {
  readonly points: readonly PathPoint[];
  /** cumulative[i] = длина от старта до points[i]; cumulative[0] = 0. */
  readonly cumulative: readonly number[];
  readonly totalLength: number;
}

/** Результат выборки точки пути: позиция + угол касательной в плоскости XZ. */
export interface PathSample {
  x: number;
  y: number;
  z: number;
  /** Угол касательной (Math.atan2(dz, dx)) — для поворота робота по ходу движения. */
  heading: number;
}

/**
 * Построить путь из точек. Вызывается при загрузке уровня (не в цикле).
 * @throws если точек меньше двух или путь вырожденный (нулевая длина).
 */
export function buildPath(points: readonly PathPoint[]): Path {
  if (points.length < 2) {
    throw new Error(`[path] путь должен содержать ≥2 точек, получено ${points.length}`);
  }
  const cumulative: number[] = new Array<number>(points.length);
  cumulative[0] = 0;
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1]!;
    const b = points[i]!;
    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const dz = b.z - a.z;
    cumulative[i] = cumulative[i - 1]! + Math.hypot(dx, dy, dz);
  }
  const totalLength = cumulative[points.length - 1]!;
  if (totalLength <= 0) {
    throw new Error("[path] вырожденный путь: нулевая длина");
  }
  return { points, cumulative, totalLength };
}

/**
 * Позиция на пути на расстоянии `dist` от старта; пишет в `out` (ноль аллокаций).
 * dist клампится в [0, totalLength]: до старта и после финиша враг стоит на крайней точке.
 */
export function samplePath(path: Path, dist: number, out: PathSample): void {
  const d = dist < 0 ? 0 : dist > path.totalLength ? path.totalLength : dist;
  const { points, cumulative } = path;

  // Линейный поиск сегмента. Сегментов ≤ 60 (клетки пути), горячий цикл — враг × кадр:
  // O(60) на врага приемлемо; бинпоиск — преждевременная оптимизация с риском ошибок.
  let i = 1;
  while (i < cumulative.length - 1 && cumulative[i]! < d) i++;

  const a = points[i - 1]!;
  const b = points[i]!;
  const segStart = cumulative[i - 1]!;
  const segLen = cumulative[i]! - segStart;
  const t = segLen > 0 ? (d - segStart) / segLen : 0;

  out.x = a.x + (b.x - a.x) * t;
  out.y = a.y + (b.y - a.y) * t;
  out.z = a.z + (b.z - a.z) * t;
  out.heading = Math.atan2(b.z - a.z, b.x - a.x);
}

/** Утилита для отладки/тестов: длина пути как Vec3-точек (не используется в цикле). */
export function pathEnd(path: Path, out: Vec3): Vec3 {
  const p = path.points[path.points.length - 1]!;
  out.x = p.x;
  out.y = p.y;
  out.z = p.z;
  return out;
}
