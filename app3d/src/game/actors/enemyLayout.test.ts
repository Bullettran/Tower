/**
 * enemyLayout.test.ts — регрессия раскладки экрана-лица (приёмка И1, правка ОРК).
 *
 * Голова наклонена вниз на HEAD.tiltDeg; экран обязан наклоняться вместе с ней и
 * лежать НА лицевой грани. Старая раскладка (вертикальный экран на z = d/2 + off)
 * оставляла верхнюю часть экрана внутри бокса — на ней этот тест падает.
 * Чистые вычисления без THREE — тест идёт под node.
 */

import { describe, expect, it } from "vitest";
import { ENEMY_CONFIG } from "../config";
import { headTiltRad, screenPlacement } from "./enemyLayout";

/** Поворот вектора вокруг оси X (локальная копия — без THREE в тестах). */
function rotX(x: number, y: number, z: number, a: number): [number, number, number] {
  const c = Math.cos(a);
  const s = Math.sin(a);
  return [x, y * c - z * s, y * s + z * c];
}

describe("enemyLayout — экран-лицо на морде головы (И1)", () => {
  it("все четыре угла экрана не позади лицевой грани и в её пределах", () => {
    const V = ENEMY_CONFIG.VIEW;
    const tilt = headTiltRad();
    const p = screenPlacement();

    // Система, прикреплённая к голове: её поворот компенсирует наклон головы,
    // в ней бокс головы выровнен по осям, лицевая грань — плоскость z = d/2.
    const [cx, cy, cz] = rotX(p.x, p.y, p.z, -tilt);
    const rxLocal = p.rx - tilt; // поворот экрана в системе головы

    // Четыре угла плоскости экрана (в её собственной системе) → система головы.
    const corners: Array<[number, number]> = [
      [-V.SCREEN.w / 2, -V.SCREEN.h / 2],
      [V.SCREEN.w / 2, -V.SCREEN.h / 2],
      [-V.SCREEN.w / 2, V.SCREEN.h / 2],
      [V.SCREEN.w / 2, V.SCREEN.h / 2],
    ];
    for (const [sx, sy] of corners) {
      const [ex, ey, ez] = rotX(sx, sy, 0, rxLocal);
      const x = cx + ex;
      const y = cy + ey;
      const z = cz + ez;
      // Не позади лицевой грани (z — вперёд) и в пределах грани по x/y.
      expect(z).toBeGreaterThanOrEqual(V.HEAD.d / 2 - 1e-6);
      expect(Math.abs(x)).toBeLessThanOrEqual(V.HEAD.w / 2);
      expect(Math.abs(y)).toBeLessThanOrEqual(V.HEAD.h / 2);
    }
  });

  it("экран наклоняется вместе с головой, а не стоит вертикально", () => {
    const p = screenPlacement();
    expect(p.rx).toBeCloseTo(headTiltRad(), 12);
  });
});
