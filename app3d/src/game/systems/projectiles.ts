/**
 * systems/projectiles.ts — снаряды «мазок довода»: полёт, попадание, растворение
 * (И2, T9, арт §5.3).
 *
 * Чистый TS без THREE/DOM. Пул из PROJECTILE_CONFIG.POOL_SIZE слотов создан один раз;
 * fire переиспользует свободный слот, update двигает по текущей точке прицеливания
 * цели (curX, curY + HIT_Y, curZ) — «мазок догоняет робота». Цель умерла или умирает —
 * снаряд растворяется без урона. Скорость — projectileSpeed типа башни из конфига
 * (стрельбу задаёт башня; конфиг — общий слой, системы друг друга не импортируют).
 */

import { ENEMY_CONFIG, PROJECTILE_CONFIG, TOWER_CONFIG } from "../config";
import type { EnemyState, ProjectileState } from "../types";

/** Логический API снарядов: слоты; индекс = id = индекс инстанса рендера. */
export interface ProjectileSystem {
  readonly list: readonly ProjectileState[];
  /** Выпустить снаряд из точки (x,y,z) в цель; id или -1 (пул исчерпан). */
  fire(x: number, y: number, z: number, targetId: number, damage: number): number;
  /** Полёт: движение, попадание → onHit(targetId, damage), растворение без цели. */
  update(
    dt: number,
    enemies: readonly EnemyState[],
    onHit: (targetId: number, damage: number) => void,
  ): void;
  /** Число снарядов в полёте — без аллокаций (probe). */
  count(): number;
  /** Освободить все слоты (рестарт забега). */
  reset(): void;
}

/** Создать систему снарядов. Вызывается один раз на сессию. */
export function createProjectileSystem(): ProjectileSystem {
  const speed = TOWER_CONFIG.TYPES.relay.projectileSpeed;
  const hitRadius = PROJECTILE_CONFIG.HIT_RADIUS;
  const hitY = ENEMY_CONFIG.VIEW.HIT_Y; // точка прицеливания по высоте — центр корпуса врага

  // Слоты созданы один раз на сессию (D1').
  const list: ProjectileState[] = new Array(PROJECTILE_CONFIG.POOL_SIZE);
  for (let i = 0; i < list.length; i++) {
    list[i] = {
      id: i,
      alive: false,
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      curX: 0,
      curY: 0,
      curZ: 0,
      dirX: 0,
      dirY: 1,
      dirZ: 0,
      targetId: -1,
      damage: 0,
    };
  }

  let flying = 0;

  return {
    list,

    fire(x, y, z, targetId, damage) {
      let slot = -1;
      for (let i = 0; i < list.length; i++) {
        if (!list[i]!.alive) {
          slot = i;
          break;
        }
      }
      if (slot < 0) return -1; // пул исчерпан: выстрел пропадает, а не аллоцирует (D1')
      const p = list[slot]!;
      p.alive = true;
      p.prevX = x;
      p.prevY = y;
      p.prevZ = z;
      p.curX = x;
      p.curY = y;
      p.curZ = z;
      // Направление выставит первый update: один кадр снаряд рисуется в точке вылета
      // с осью по умолчанию (вверх) — вертикальный капсюль у дула на игровом зуме не виден.
      p.dirX = 0;
      p.dirY = 1;
      p.dirZ = 0;
      p.targetId = targetId;
      p.damage = damage;
      flying++;
      return slot;
    },

    update(dt, enemies, onHit) {
      const step = speed * dt;
      for (let i = 0; i < list.length; i++) {
        const p = list[i]!;
        if (!p.alive) continue;
        // Поза прошлого шага — для интерполяции рендера (prev → cur по alpha).
        p.prevX = p.curX;
        p.prevY = p.curY;
        p.prevZ = p.curZ;

        const target = enemies[p.targetId];
        // Цель умерла или умирает в полёте: раствориться без урона (И2, §9).
        if (!target || !target.alive || target.dying) {
          p.alive = false;
          flying--;
          continue;
        }
        // Текущая точка прицеливания: центр корпуса цели (HIT_Y) — мазок догоняет робота.
        const ax = target.curX;
        const ay = target.curY + hitY;
        const az = target.curZ;
        const dx = ax - p.curX;
        const dy = ay - p.curY;
        const dz = az - p.curZ;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        // Попадание: дошёл до радиуса цели этим шагом (в т.ч. создан в точке цели —
        // dist ~0: попадание сразу, без деления на ноль).
        if (dist <= step + hitRadius) {
          p.alive = false;
          flying--;
          p.curX = ax;
          p.curY = ay;
          p.curZ = az;
          onHit(p.targetId, p.damage);
          continue;
        }
        // Полёт: единичное направление + шаг.
        const inv = 1 / dist;
        p.dirX = dx * inv;
        p.dirY = dy * inv;
        p.dirZ = dz * inv;
        p.curX += p.dirX * step;
        p.curY += p.dirY * step;
        p.curZ += p.dirZ * step;
      }
    },

    count() {
      return flying;
    },

    reset() {
      for (let i = 0; i < list.length; i++) list[i]!.alive = false;
      flying = 0;
    },
  };
}
