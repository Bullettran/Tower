/**
 * towers.test.ts — юнит-тесты башен (И2 §17, T9): постройка только на свободной
 * площадке, цель — «первый» в радиусе (за радиусом и умирающие игнорируются),
 * «без лишнего фокуса» (incoming >= hp), темп стрельбы не чаще кулдауна, reset.
 *
 * Башню строим на pads[0]; координаты цели подставляем врагам вручную — тест
 * детерминирован и не зависит от геометрии конкретной площадки.
 */

import { describe, expect, it } from "vitest";
import { ENEMY_CONFIG, TOWER_CONFIG } from "../config";
import { EventBus } from "../core/events";
import { loadLevel1 } from "../world/level1";
import { createEnemySystem } from "./enemies";
import { createTowerSystem } from "./towers";
import type { EnemyState } from "../types";

const STEP = 1 / 60;

/** Свежая пара система+шина; выстрелы собираются в массив. */
function makeWorld() {
  const bus = new EventBus();
  const builtCells: Array<{ col: number; row: number }> = [];
  bus.on("tower_built", (e) => builtCells.push({ col: e.cell.col, row: e.cell.row }));
  const level = loadLevel1();
  const enemies = createEnemySystem(level, bus);
  const towers = createTowerSystem(level, bus);
  const shots: Array<{ x: number; y: number; z: number; targetId: number; damage: number }> = [];
  const fire = (x: number, y: number, z: number, targetId: number, damage: number): void => {
    shots.push({ x, y, z, targetId, damage });
  };
  return { towers, enemies, fire, shots, builtCells };
}

/** Живой враг с ручной позицией (спавн обязателен — слот); возвращает состояние. */
function placeEnemy(enemies: ReturnType<typeof createEnemySystem>, x: number, z: number, dist: number): EnemyState {
  const id = enemies.spawn("grunt");
  const e = enemies.list[id]!;
  e.curX = x;
  e.curZ = z;
  e.distAlongPath = dist;
  return e;
}

describe("towers (И2 T9)", () => {
  it("постройка: не площадка → -1; занятая → -1; валидная → id и событие", () => {
    const { towers, builtCells } = makeWorld();
    const pad = loadLevel1().pads[0]!;
    expect(towers.build({ col: 0, row: 0 })).toBe(-1); // (0,0) — не площадка
    const id = towers.build({ col: pad.col, row: pad.row });
    expect(id).toBe(0);
    expect(builtCells).toEqual([{ col: pad.col, row: pad.row }]);
    expect(towers.build({ col: pad.col, row: pad.row })).toBe(-1); // занята
    expect(towers.isPadFree({ col: pad.col, row: pad.row })).toBe(false);
    expect(towers.count()).toBe(1);
    const t = towers.list[id]!;
    expect(t.alive).toBe(true);
    expect(t.kind).toBe("relay");
    expect(t.yaw).toBe(Math.PI / 2); // строится лицом к камере
    expect(t.cooldown).toBe(0); // стреляет сразу при появлении цели
  });

  it("цель — «первый» в радиусе; за радиусом и умирающие игнорируются", () => {
    const { towers, enemies, fire, shots } = makeWorld();
    const pad = loadLevel1().pads[0]!;
    const id = towers.build({ col: pad.col, row: pad.row });
    const t = towers.list[id]!;
    const range = TOWER_CONFIG.TYPES.relay.range;

    // Дальний — «первый» по dist, но умирающий; средний — в радиусе; ближний — за радиусом.
    const dying = placeEnemy(enemies, t.x + 1, t.z, 100);
    dying.dying = true;
    dying.deathTimer = ENEMY_CONFIG.DEATH_TIME;
    const mid = placeEnemy(enemies, t.x + 1, t.z, 50);
    placeEnemy(enemies, t.x + range + 5, t.z, 200); // за радиусом, dist ещё больше

    towers.update(STEP, enemies.list, fire);
    expect(shots).toHaveLength(1);
    expect(shots[0]!.targetId).toBe(mid.id);
    expect(t.targetId).toBe(mid.id);
  });

  it("враг с incoming >= hp не берётся целью («без лишнего фокуса»)", () => {
    const { towers, enemies, fire, shots } = makeWorld();
    const pad = loadLevel1().pads[0]!;
    const id = towers.build({ col: pad.col, row: pad.row });
    const t = towers.list[id]!;

    const busy = placeEnemy(enemies, t.x + 1, t.z, 100); // «первый», но урон уже летит
    busy.incoming = busy.hp;
    const free = placeEnemy(enemies, t.x + 1, t.z, 50);

    towers.update(STEP, enemies.list, fire);
    expect(shots).toHaveLength(1);
    expect(shots[0]!.targetId).toBe(free.id);
  });

  it("темп стрельбы — не чаще кулдауна; после сброса цели стрельба прекращается", () => {
    const { towers, enemies, fire, shots } = makeWorld();
    const pad = loadLevel1().pads[0]!;
    const id = towers.build({ col: pad.col, row: pad.row });
    const t = towers.list[id]!;
    const cd = TOWER_CONFIG.TYPES.relay.cooldown;
    placeEnemy(enemies, t.x + 1, t.z, 10);

    towers.update(STEP, enemies.list, fire);
    expect(shots).toHaveLength(1); // перезарядка 0 — первый выстрел немедленно
    // Сразу после выстрела и до истечения кулдауна — тишина.
    // cooldown = 0.8 с = 48 шагов по 1/60: ждём 47 шагов (остаток 1 шаг кулдауна).
    const wait = Math.ceil(cd / STEP) - 1;
    for (let i = 0; i < wait; i++) towers.update(STEP, enemies.list, fire);
    expect(shots).toHaveLength(1);
    // Кулдаун истёк — второй выстрел.
    towers.update(STEP, enemies.list, fire);
    expect(shots).toHaveLength(2);
    expect(shots[1]!.y).toBe(TOWER_CONFIG.VIEW.LENS.y); // вылет из линзы
    expect(shots[1]!.damage).toBe(TOWER_CONFIG.TYPES.relay.damage);
    // Цель умерла — стрельба прекращается, снарядов больше не прибавляется.
    enemies.list[shots[0]!.targetId]!.alive = false;
    towers.update(STEP, enemies.list, fire);
    towers.update(STEP, enemies.list, fire);
    expect(shots).toHaveLength(2);
  });

  it("голова доворачивается к цели не быстрее TURN_RATE × dt и добирает курс", () => {
    const { towers, enemies, fire } = makeWorld();
    const pad = loadLevel1().pads[0]!;
    const id = towers.build({ col: pad.col, row: pad.row });
    const t = towers.list[id]!;
    placeEnemy(enemies, t.x + 1, t.z, 10); // цель строго на востоке: разворот с юга на −90°

    const limit = TOWER_CONFIG.TURN_RATE * STEP;
    let steps = 0;
    while (steps < 120 && Math.abs(t.yaw - 0) > 1e-6) {
      const before = t.yaw;
      towers.update(STEP, enemies.list, fire);
      expect(Math.abs(t.yaw - before)).toBeLessThanOrEqual(limit + 1e-9);
      steps++;
    }
    expect(t.yaw).toBeCloseTo(0, 5); // курс добран до цели (atan2(dz=0, dx>0) = 0)
    expect(steps).toBeGreaterThan(1); // доворот — процесс, не мгновенный щелчок
  });

  it("reset освобождает все слоты и площадки", () => {
    const { towers } = makeWorld();
    const pad = loadLevel1().pads[0]!;
    towers.build({ col: pad.col, row: pad.row });
    towers.build({ col: loadLevel1().pads[1]!.col, row: loadLevel1().pads[1]!.row });
    expect(towers.count()).toBe(2);
    towers.reset();
    expect(towers.count()).toBe(0);
    for (const t of towers.list) expect(t.alive).toBe(false);
    expect(towers.isPadFree({ col: pad.col, row: pad.row })).toBe(true);
    expect(towers.build({ col: pad.col, row: pad.row })).toBe(0); // площадка снова свободна
  });
});
