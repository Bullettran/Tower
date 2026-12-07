/**
 * core.test.ts — смоук-тесты ядра TD (приёмка T1/T2 из docs/m1-tasks.md):
 *   worldToCell ∘ cellToWorld = id, samplePath монотонен и замыкается на totalLength,
 *   level1 валидна: 12–16 площадок, змейка ≥3 поворотов, есть ярусный мостик (y>0).
 */

import { describe, expect, it } from "vitest";
import { CELL, cellToWorld, worldToCell } from "./grid";
import { buildPath, samplePath, type PathSample } from "./path";
import { loadLevel1 } from "../world/level1";
import type { Vec3 } from "../types";

describe("grid", () => {
  it("worldToCell ∘ cellToWorld = id", () => {
    const v: Vec3 = { x: 0, y: 0, z: 0 };
    for (const [col, row] of [
      [0, 0],
      [23, 13],
      [11, 6],
      [5, 12],
    ] as const) {
      cellToWorld({ col, row }, v);
      const back = worldToCell(v.x, v.z);
      expect(back).toEqual({ col, row });
    }
  });

  it("worldToCell за границей — null", () => {
    expect(worldToCell(100, 0)).toBeNull();
    expect(worldToCell(0, -100)).toBeNull();
  });
});

describe("path", () => {
  const path = buildPath([
    { x: 0, y: 0, z: 0 },
    { x: 6, y: 0, z: 0 },
    { x: 6, y: 3, z: 4 },
  ]);

  it("cumulative монотонна, конец = totalLength", () => {
    for (let i = 1; i < path.cumulative.length; i++) {
      expect(path.cumulative[i]!).toBeGreaterThan(path.cumulative[i - 1]!);
    }
    expect(path.cumulative[path.cumulative.length - 1]).toBe(path.totalLength);
    expect(path.totalLength).toBeCloseTo(6 + Math.hypot(3, 4));
  });

  it("samplePath: середина и конец на своих местах, y яруса интерполируется", () => {
    const s: PathSample = { x: 0, y: 0, z: 0, heading: 0 };
    samplePath(path, 3, s);
    expect(s.x).toBeCloseTo(3);
    samplePath(path, path.totalLength, s);
    expect(s.x).toBeCloseTo(6);
    expect(s.y).toBeCloseTo(3);
    expect(s.z).toBeCloseTo(4);
    samplePath(path, 6 + 2.5, s); // середина подъёма
    expect(s.y).toBeCloseTo(1.5);
    samplePath(path, -10, s); // кламп до старта
    expect(s.x).toBeCloseTo(0);
  });

  it("вырожденный путь бросает", () => {
    expect(() => buildPath([{ x: 0, y: 0, z: 0 }])).toThrow();
  });
});

describe("level1", () => {
  const level = loadLevel1();

  it("площадок 12–16, путь змейкой с ≥3 поворотами и ярусом", () => {
    expect(level.pads.length).toBeGreaterThanOrEqual(12);
    expect(level.pads.length).toBeLessThanOrEqual(16);

    let turns = 0;
    let hasTier = false;
    const pts = level.path.points;
    let prevHx = 0;
    let prevHz = 0;
    for (let i = 1; i < pts.length; i++) {
      const hx = Math.sign(pts[i]!.x - pts[i - 1]!.x);
      const hz = Math.sign(pts[i]!.z - pts[i - 1]!.z);
      if (i > 1 && (hx !== prevHx || hz !== prevHz)) turns++;
      prevHx = hx;
      prevHz = hz;
      if (pts[i]!.y > 0) hasTier = true;
    }
    expect(turns).toBeGreaterThanOrEqual(3);
    expect(hasTier).toBe(true);
    expect(level.path.totalLength).toBeGreaterThan(0);
  });

  it("площадки не на пути и не над каналом", () => {
    for (const pad of level.pads) {
      expect(level.cellAt(pad)).toBe("pad");
    }
  });

  it("путь начинается на спавне и заканчивается на выходе", () => {
    const start = level.path.points[0]!;
    expect(level.cellAt(worldToCell(start.x, start.z)!)).toBe("spawn");
    const end = level.path.points[level.path.points.length - 1]!;
    expect(level.cellAt(worldToCell(end.x, end.z)!)).toBe("exit");
  });

  it("шаг пути по клеткам равен CELL (2 м) или ярусному перепаду", () => {
    const pts = level.path.points;
    for (let i = 1; i < pts.length; i++) {
      const dx = Math.abs(pts[i]!.x - pts[i - 1]!.x);
      const dz = Math.abs(pts[i]!.z - pts[i - 1]!.z);
      expect(Math.max(dx, dz)).toBeCloseTo(CELL);
    }
  });
});
