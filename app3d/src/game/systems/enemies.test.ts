/**
 * systems/enemies.test.ts — юнит-тесты пула врагов (T8, И1 §11 + урон/смерть И2 §7),
 * путь — loadLevel1(): спавн на старте пути, dist = speed·t, утечка с leakDamage,
 * потолок пула, ярусный мостик (curY > 0), лимит скорости поворота, reset,
 * стабильность пула, урон/вспышка/enemy_killed/умирающий/освобождение слота.
 */

import { describe, expect, it } from "vitest";
import { ENEMY_CONFIG } from "../config";
import { EventBus } from "../core/events";
import { loadLevel1 } from "../world/level1";
import { createEnemySystem } from "./enemies";

/** Шаг логики как в игре (engine.ts GameLoop.STEP). */
const STEP = 1 / 60;

/** Свежая система + шина со счётчиками событий (тесты — не горячий цикл, аллокации допустимы). */
function makeSystem() {
  const bus = new EventBus();
  const spawned: number[] = [];
  const leaked: Array<{ id: number; damage: number }> = [];
  const killed: Array<{ id: number; reward: number }> = [];
  bus.on("enemy_spawned", (e) => spawned.push(e.id));
  bus.on("enemy_leaked", (e) => leaked.push({ id: e.id, damage: e.damage }));
  bus.on("enemy_killed", (e) => killed.push({ id: e.id, reward: e.reward }));
  return { sys: createEnemySystem(loadLevel1(), bus), spawned, leaked, killed };
}

describe("enemies (И1 T8)", () => {
  it("спавн ставит врага в начало пути, эмитит enemy_spawned; aliveCount = 1", () => {
    const { sys, spawned } = makeSystem();
    const path = loadLevel1().path;
    const p0 = path.points[0]!;
    const p1 = path.points[1]!;
    const id = sys.spawn("grunt");
    expect(id).toBe(0);
    const e = sys.list[id]!;
    expect(e.alive).toBe(true);
    expect(e.distAlongPath).toBe(0);
    expect(e.curX).toBeCloseTo(p0.x);
    expect(e.curZ).toBeCloseTo(p0.z);
    expect(e.curHeading).toBeCloseTo(Math.atan2(p1.z - p0.z, p1.x - p0.x));
    expect(e.prevX).toBe(e.curX); // prev = cur: первый кадр без рывка
    expect(sys.aliveCount()).toBe(1);
    expect(spawned).toEqual([0]);
  });

  it("через t секунд dist = speed × t (в пределах шага)", () => {
    const { sys } = makeSystem();
    const speed = ENEMY_CONFIG.TYPES.grunt.speed;
    sys.spawn("grunt");
    sys.update(1.5);
    expect(sys.list[0]!.distAlongPath).toBeCloseTo(speed * 1.5, 9);
  });

  it("дойдя до totalLength, враг умирает и эмитится enemy_leaked с leakDamage", () => {
    const { sys, leaked } = makeSystem();
    const total = loadLevel1().path.totalLength;
    sys.spawn("grunt");
    const e = sys.list[0]!;
    e.distAlongPath = total - 0.01;
    sys.update(0.1); // 1.8·0.1 = 0.18 м — враг пересекает конец пути
    expect(e.alive).toBe(false);
    expect(sys.aliveCount()).toBe(0);
    expect(leaked).toHaveLength(1);
    expect(leaked[0]!.id).toBe(0);
    expect(leaked[0]!.damage).toBe(ENEMY_CONFIG.TYPES.grunt.leakDamage);
  });

  it("spawn сверх POOL_SIZE возвращает -1 и не бросает", () => {
    const { sys } = makeSystem();
    for (let i = 0; i < ENEMY_CONFIG.POOL_SIZE; i++) {
      expect(sys.spawn("grunt")).toBe(i);
    }
    expect(sys.spawn("grunt")).toBe(-1);
    expect(sys.spawn("grunt")).toBe(-1);
    expect(sys.aliveCount()).toBe(ENEMY_CONFIG.POOL_SIZE);
  });

  it("на подъёме среднего мостика curY > 0; в конце пути — позиция выхода", () => {
    const { sys } = makeSystem();
    const level = loadLevel1();
    const path = level.path;
    // Дистанция до яруса (мостик y=3, клетки BRIDGES) — по накопленной длине пути.
    let bridgeDist = -1;
    for (let i = 1; i < path.points.length; i++) {
      if (path.points[i]!.y >= 3) {
        bridgeDist = path.cumulative[i]!;
        break;
      }
    }
    expect(bridgeDist).toBeGreaterThan(0);
    sys.spawn("grunt");
    const e = sys.list[0]!;
    e.distAlongPath = bridgeDist;
    sys.update(STEP); // шаг вперёд по настилу мостика — враг ещё на ярусе
    expect(e.alive).toBe(true);
    expect(e.curY).toBeGreaterThan(0);

    // Конец пути: за шаг меньше зазора враг ещё жив и стоит у клетки выхода.
    e.distAlongPath = path.totalLength - 0.01;
    const end = path.points[path.points.length - 1]!;
    sys.update(1 / 240);
    expect(e.alive).toBe(true);
    expect(e.curX).toBeCloseTo(end.x, 1);
    expect(e.curZ).toBeCloseTo(end.z, 1);
  });

  it("heading меняется не быстрее TURN_RATE × dt (в том числе на углах)", () => {
    const { sys } = makeSystem();
    sys.spawn("grunt");
    const limit = ENEMY_CONFIG.TURN_RATE * STEP;
    let steps = 0;
    while (sys.aliveCount() > 0 && steps < 5000) {
      const e = sys.list[0]!;
      const before = e.curHeading;
      sys.update(STEP);
      const e2 = sys.list[0]!;
      if (e2.alive) {
        // Путь змейкой: враг гарантированно проходит несколько поворотов.
        expect(Math.abs(e2.curHeading - before)).toBeLessThanOrEqual(limit + 1e-9);
      }
      steps++;
    }
    expect(steps).toBeGreaterThan(60); // враг шёл по маршруту, а не умер мгновенно
  });

  it("reset() освобождает все слоты", () => {
    const { sys } = makeSystem();
    sys.spawn("grunt");
    sys.spawn("grunt");
    expect(sys.aliveCount()).toBe(2);
    sys.reset();
    expect(sys.aliveCount()).toBe(0);
    for (const e of sys.list) expect(e.alive).toBe(false);
    expect(sys.spawn("grunt")).toBe(0); // слоты переиспользуются с начала
  });

  it("300 спавнов + апдейты не меняют длину массива состояний", () => {
    const { sys } = makeSystem();
    for (let i = 0; i < 300; i++) sys.spawn("grunt"); // после POOL_SIZE — тихий отказ -1
    for (let i = 0; i < 10; i++) sys.update(STEP);
    expect(sys.list).toHaveLength(ENEMY_CONFIG.POOL_SIZE);
  });

  it("урон списывает hp и ставит вспышку (И2)", () => {
    const { sys } = makeSystem();
    sys.spawn("grunt");
    const e = sys.list[0]!;
    const hp0 = e.hp;
    sys.damage(0, 10);
    expect(e.hp).toBe(hp0 - 10);
    expect(e.flash).toBe(ENEMY_CONFIG.FLASH_TIME);
    expect(e.alive).toBe(true);
    expect(e.dying).toBe(false);
  });

  it("убийство эмитит enemy_killed ровно один раз с наградой типа (И2)", () => {
    const { sys, killed } = makeSystem();
    const reward = ENEMY_CONFIG.TYPES.grunt.reward;
    sys.spawn("grunt");
    sys.damage(0, 10); // первое попадание
    sys.damage(0, 999); // добивающий удар
    const e = sys.list[0]!;
    expect(e.hp).toBe(0);
    expect(e.dying).toBe(true);
    expect(e.alive).toBe(true); // слот ещё занят анимацией смерти
    sys.damage(0, 10); // урон по умирающему — тишина
    sys.update(STEP); // умирающий: таймер тикает, эмиссий нет
    expect(killed).toEqual([{ id: 0, reward }]);
  });

  it("умирающий не движется, не утекает и не входит в aliveCount() (И2)", () => {
    const { sys, leaked } = makeSystem();
    const path = loadLevel1().path;
    sys.spawn("grunt");
    const e = sys.list[0]!;
    e.distAlongPath = path.totalLength - 0.01;
    sys.damage(0, 999); // смерть прямо перед выходом
    expect(sys.aliveCount()).toBe(0);
    const x0 = e.curX;
    const z0 = e.curZ;
    // Один шаг 0.2 с < DEATH_TIME 0.3: умирающий ещё держит слот, стоит и не утекает.
    sys.update(0.2);
    expect(e.dying).toBe(true);
    expect(e.curX).toBe(x0);
    expect(e.curZ).toBe(z0);
    expect(e.distAlongPath).toBe(path.totalLength - 0.01);
    expect(leaked).toHaveLength(0);
    // Второй шаг добивает таймер (0.2 + 0.2 > 0.3): слот освобождён, утечки по-прежнему нет.
    sys.update(0.2);
    expect(e.dying).toBe(false);
    expect(e.alive).toBe(false);
    expect(leaked).toHaveLength(0);
  });

  it("слот освобождается через DEATH_TIME и может быть занят заново (И2)", () => {
    const { sys } = makeSystem();
    sys.spawn("grunt");
    sys.damage(0, 999);
    let t = 0;
    while (sys.list[0]!.dying && t < 1) {
      sys.update(STEP);
      t += STEP;
    }
    expect(sys.list[0]!.dying).toBe(false);
    expect(sys.list[0]!.alive).toBe(false);
    const id = sys.spawn("grunt");
    expect(id).toBe(0); // слот переиспользуется
    expect(sys.aliveCount()).toBe(1);
    expect(sys.list[0]!.incoming).toBe(0);
    expect(sys.list[0]!.flash).toBe(0);
  });

  it("урон по умирающему и по мёртвому игнорируется (И2)", () => {
    const { sys, killed } = makeSystem();
    sys.spawn("grunt");
    sys.damage(0, 999);
    expect(killed).toHaveLength(1);
    sys.damage(0, 999); // умирающему
    sys.update(1); // дотекает до освобождения
    sys.damage(0, 999); // мёртвому (слот свободен)
    sys.damage(5, 10); // несуществующий id
    expect(killed).toHaveLength(1);
  });
});
