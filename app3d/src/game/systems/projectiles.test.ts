/**
 * projectiles.test.ts — юнит-тесты снарядов (И2 §17, T9): полёт до неподвижной цели
 * и один onHit с её уроном, растворение при умершей/умирающей цели (на старте и в
 * полёте), исчерпание пула без исключения, попадание при создании в точке цели.
 *
 * Цель — ручной EnemyState: снарядной логике нужны только alive/dying/cur* поля.
 */

import { describe, expect, it } from "vitest";
import { ENEMY_CONFIG, PROJECTILE_CONFIG, TOWER_CONFIG } from "../config";
import { createProjectileSystem } from "./projectiles";
import type { EnemyState } from "../types";

const STEP = 1 / 60;
const SPEED = TOWER_CONFIG.TYPES.relay.projectileSpeed;

/** Ручная «цель» для снарядной логики: минимальный EnemyState. */
function target(x: number, y: number, z: number): EnemyState {
  return {
    id: 0,
    alive: true,
    kind: "grunt",
    hp: ENEMY_CONFIG.TYPES.grunt.hp,
    maxHp: ENEMY_CONFIG.TYPES.grunt.hp,
    distAlongPath: 0,
    prevDist: 0,
    speed: 0,
    slowUntil: 0,
    prevX: x,
    prevY: y,
    prevZ: z,
    curX: x,
    curY: y,
    curZ: z,
    prevHeading: 0,
    curHeading: 0,
    dying: false,
    deathTimer: 0,
    flash: 0,
    incoming: 0,
  };
}

/** Точка прицеливания цели (как в projectiles.update: curY + HIT_Y). */
const aimY = (t: EnemyState): number => t.curY + ENEMY_CONFIG.VIEW.HIT_Y;

describe("projectiles (И2 T9)", () => {
  it("снаряд долетает до неподвижной цели и зовёт onHit один раз с её уроном", () => {
    const sys = createProjectileSystem();
    const t = target(0, 0, 5); // цель в 5 м
    const hits: Array<{ targetId: number; damage: number }> = [];
    const onHit = (targetId: number, damage: number): void => {
      hits.push({ targetId, damage });
    };
    const id = sys.fire(0, 0, 0, t.id, 10);
    expect(id).toBe(0);
    expect(sys.count()).toBe(1);

    // Летит до попадания: 5 м / (14/60 ≈ 0.233 м за шаг) ≈ 22 шага.
    let steps = 0;
    while (sys.count() > 0 && steps < 100) {
      sys.update(STEP, [t], onHit);
      steps++;
    }
    expect(sys.count()).toBe(0);
    expect(hits).toEqual([{ targetId: 0, damage: 10 }]);
    expect(steps).toBeLessThan(40); // долетел за разумное число шагов
    // Попавший снаряд у цели, а не где-то по пути.
    const p = sys.list[0]!;
    expect(p.curX).toBeCloseTo(t.curX, 3);
    expect(p.curZ).toBeCloseTo(t.curZ, 3);
  });

  it("растворяется без урона, если цель умерла на старте", () => {
    const sys = createProjectileSystem();
    const t = target(0, 0, 3);
    t.alive = false;
    const hits: number[] = [];
    sys.fire(0, 0, 0, t.id, 10);
    sys.update(STEP, [t], (targetId) => hits.push(targetId));
    expect(sys.count()).toBe(0);
    expect(hits).toHaveLength(0);
  });

  it("растворяется без урона, если цель умерла в полёте", () => {
    const sys = createProjectileSystem();
    const t = target(0, 0, 5);
    const hits: number[] = [];
    sys.fire(0, 0, 0, t.id, 10);
    sys.update(STEP, [t], (targetId) => hits.push(targetId)); // в полёте
    expect(sys.count()).toBe(1);
    t.alive = false; // умер(ла) по пути
    sys.update(STEP, [t], (targetId) => hits.push(targetId));
    expect(sys.count()).toBe(0);
    expect(hits).toHaveLength(0);
  });

  it("растворяется без урона, если цель умирает (dying)", () => {
    const sys = createProjectileSystem();
    const t = target(0, 0, 3);
    t.dying = true;
    t.deathTimer = ENEMY_CONFIG.DEATH_TIME;
    const hits: number[] = [];
    sys.fire(0, 0, 0, t.id, 10);
    sys.update(STEP, [t], (targetId) => hits.push(targetId));
    expect(sys.count()).toBe(0);
    expect(hits).toHaveLength(0);
  });

  it("исчерпание пула → -1 и без исключения", () => {
    const sys = createProjectileSystem();
    const t = target(100, 0, 100); // далеко: не попадёт за время теста
    for (let i = 0; i < PROJECTILE_CONFIG.POOL_SIZE; i++) {
      expect(sys.fire(0, 0, 0, t.id, 1)).toBe(i);
    }
    expect(sys.fire(0, 0, 0, t.id, 1)).toBe(-1);
    expect(sys.fire(0, 0, 0, t.id, 1)).toBe(-1);
    expect(sys.count()).toBe(PROJECTILE_CONFIG.POOL_SIZE);
  });

  it("создание в точке цели — попадание сразу, без деления на ноль", () => {
    const sys = createProjectileSystem();
    const t = target(1, 0, 1);
    const hits: Array<{ targetId: number; damage: number }> = [];
    const id = sys.fire(t.curX, aimY(t), t.curZ, t.id, 7);
    expect(id).toBe(0);
    sys.update(STEP, [t], (targetId, damage) => hits.push({ targetId, damage }));
    expect(sys.count()).toBe(0);
    expect(hits).toEqual([{ targetId: 0, damage: 7 }]);
  });
});
