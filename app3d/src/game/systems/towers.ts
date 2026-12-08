/**
 * systems/towers.ts — башни: постройка, выбор цели, стрельба (И2, T9, арт §5.1).
 *
 * Чистый TS без THREE/DOM: позиции — мировые метры центра площадки, курс головы —
 * рад в плоскости XZ. Слотов TOWER_CONFIG.MAX (число площадок): build переиспользует
 * свободный, ноль аллокаций в update. Цель — «первый» в радиусе (наибольший
 * distAlongPath); враг с incoming >= hp не берётся — «без лишнего фокуса» (§8).
 * Системы не импортируют друг друга: выстрел — через колбэк fire от boot.
 */

import { TOWER_CONFIG } from "../config";
import type { EventBus } from "../core/events";
import { cellToWorld, type GridCoord, type LevelMap } from "../core/grid";
import type { EnemyState, TowerState, Vec3 } from "../types";

/** Логический API башен: слоты; индекс = id = индекс инстанса рендера. */
export interface TowerSystem {
  readonly list: readonly TowerState[];
  /** Индекс площадки в level.pads или -1, если клетка не площадка. */
  padIndexAt(cell: GridCoord): number;
  /** Площадка существует и на ней нет башни. */
  isPadFree(cell: GridCoord): boolean;
  /** Построить башню на площадке; id или -1 (не площадка / занята / нет слота). */
  build(cell: GridCoord): number;
  /** Выбор цели, доворот головы, выстрел через колбэк fire (оркестратор — boot). */
  update(
    dt: number,
    enemies: readonly EnemyState[],
    fire: (x: number, y: number, z: number, targetId: number, damage: number) => void,
  ): void;
  /** Число построенных башен — без аллокаций (HUD/probe). */
  count(): number;
  /** Снести всё (рестарт забега); площадки снова свободны. */
  reset(): void;
}

const TWO_PI = Math.PI * 2;

/** Создать систему башен уровня. Вызывается один раз на сессию. */
export function createTowerSystem(level: LevelMap, bus: EventBus): TowerSystem {
  const type = TOWER_CONFIG.TYPES.relay; // единственный тип M1
  const pads = level.pads;

  // Слоты созданы один раз на сессию (D1').
  const list: TowerState[] = new Array(TOWER_CONFIG.MAX);
  for (let i = 0; i < list.length; i++) {
    list[i] = {
      id: i,
      alive: false,
      cell: { col: 0, row: 0 },
      kind: "",
      padIndex: -1,
      x: 0,
      z: 0,
      prevYaw: Math.PI / 2,
      yaw: Math.PI / 2, // начальный курс — на юг, к камере (§8)
      sinceShot: 0,
      cooldown: 0,
      targetId: -1,
    };
  }

  // Площадка → слот башни (или -1): занятость O(1), длины как level.pads.
  const padTower = new Int32Array(pads.length).fill(-1);
  let built = 0;

  // out-параметр cellToWorld: один на систему, в build не аллоцируется.
  const out: Vec3 = { x: 0, y: 0, z: 0 };

  return {
    list,

    padIndexAt(cell) {
      for (let i = 0; i < pads.length; i++) {
        const p = pads[i]!;
        if (p.col === cell.col && p.row === cell.row) return i;
      }
      return -1;
    },

    isPadFree(cell) {
      const idx = this.padIndexAt(cell);
      return idx >= 0 && padTower[idx] === -1;
    },

    build(cell) {
      const idx = this.padIndexAt(cell);
      if (idx < 0) return -1; // не площадка
      if (padTower[idx] !== -1) return -1; // занята
      let slot = -1;
      for (let i = 0; i < list.length; i++) {
        if (!list[i]!.alive) {
          slot = i;
          break;
        }
      }
      if (slot < 0) return -1; // нет слота (недостижимо: MAX = число площадок)
      const t = list[slot]!;
      t.alive = true;
      t.kind = "relay"; // единственный тип M1 — ключ TOWER_CONFIG.TYPES
      t.cell.col = cell.col;
      t.cell.row = cell.row;
      t.padIndex = idx;
      cellToWorld(cell, out);
      t.x = out.x;
      t.z = out.z;
      t.prevYaw = Math.PI / 2;
      t.yaw = Math.PI / 2; // к камере: строится «лицом» к игроку
      t.sinceShot = 0;
      t.cooldown = 0; // стреляет, как только появится цель (§8)
      t.targetId = -1;
      padTower[idx] = slot;
      built++;
      bus.emit({ t: "tower_built", cell: { col: cell.col, row: cell.row } });
      return slot;
    },

    update(dt, enemies, fire) {
      const maxTurn = TOWER_CONFIG.TURN_RATE * dt;
      for (let i = 0; i < list.length; i++) {
        const t = list[i]!;
        if (!t.alive) continue;
        if (t.cooldown > 0) t.cooldown = t.cooldown > dt ? t.cooldown - dt : 0;

        // Цель — «первый»: живой, не умирающий, в радиусе, с наибольшим distAlongPath;
        // «без лишнего фокуса»: incoming >= hp — урон уже летит, не добиваем (§8).
        let target: EnemyState | null = null;
        for (let j = 0; j < enemies.length; j++) {
          const e = enemies[j]!;
          if (!e.alive || e.dying) continue;
          if (e.incoming >= e.hp) continue;
          const dx = e.curX - t.x;
          const dz = e.curZ - t.z;
          if (dx * dx + dz * dz > type.range * type.range) continue;
          if (target === null || e.distAlongPath > target.distAlongPath) target = e;
        }
        t.targetId = target ? target.id : -1;

        if (target !== null) {
          // Доворот головы к текущей позиции цели — по кратчайшей дуге, не быстрее TURN_RATE.
          t.prevYaw = t.yaw;
          const want = Math.atan2(target.curZ - t.z, target.curX - t.x);
          let diff = want - t.yaw;
          diff = ((diff + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
          if (diff > maxTurn) diff = maxTurn;
          else if (diff < -maxTurn) diff = -maxTurn;
          t.yaw += diff;

          if (t.cooldown <= 0) {
            // Выстрел: точка вылета — линза на верхушке мачты (LENS.y), урон типа.
            fire(t.x, TOWER_CONFIG.VIEW.LENS.y, t.z, target.id, type.damage);
            t.cooldown = type.cooldown;
            t.sinceShot = 0;
          } else {
            t.sinceShot += dt;
          }
        } else {
          t.sinceShot += dt; // цели нет — анимация стрельбы затухает
        }
      }
    },

    count() {
      return built;
    },

    reset() {
      for (let i = 0; i < list.length; i++) list[i]!.alive = false;
      padTower.fill(-1);
      built = 0;
    },
  };
}
