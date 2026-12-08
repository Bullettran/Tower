/**
 * systems/enemies.ts — пул врагов и движение по пути (T8, И1).
 *
 * Чистый TS без THREE и DOM (D7): позиция — метры вдоль пути (D2), мировые
 * координаты пишет samplePath в плоские поля состояния. Пул из
 * ENEMY_CONFIG.POOL_SIZE слотов создан один раз: спавн занимает свободный слот,
 * утечка/рестарт освобождают — ноль аллокаций в update/spawn (D1').
 * Время — только аргумент dt. Обмен — через шину (enemy_spawned / enemy_leaked).
 */

import { ENEMY_CONFIG } from "../config";
import type { EventBus } from "../core/events";
import type { LevelMap } from "../core/grid";
import { samplePath, type PathSample } from "../core/path";
import type { EnemyState } from "../types";

/** Параметры одного типа врага (как в ENEMY_CONFIG.TYPES; ключ — строка kind из очереди спавна). */
interface EnemyTypeDef {
  hp: number;
  speed: number;
  reward: number;
  leakDamage: number;
}

/** Логический API пула: список состояний живёт всегда (слоты), рендер читает напрямую. */
export interface EnemySystem {
  /** Все слоты пула (в т.ч. мёртвые): индекс = id врага = индекс инстанса рендера. */
  readonly list: readonly EnemyState[];
  /** Занять свободный слот и поставить врага на старт пути; -1 если пул исчерпан. */
  spawn(kind: string): number;
  /** Продвинуть живых на dt: движение по пути, доворот курса, утечка; умирающих — к освобождению. */
  update(dt: number): void;
  /** Нанести урон врагу (снаряды — И2); смерть — один раз эмитит enemy_killed. */
  damage(id: number, amount: number): void;
  /** Число живых и не умирающих врагов — без аллокаций (HUD/probe, цели башен). */
  aliveCount(): number;
  /** Освободить все слоты (рестарт забега). */
  reset(): void;
}

const TWO_PI = Math.PI * 2;

/** Создать систему врагов уровня. Вызывается один раз на сессию (рестарт = новая сессия). */
export function createEnemySystem(level: LevelMap, bus: EventBus): EnemySystem {
  const path = level.path;
  // Словарь по строке kind: `as const`-конфиг не индексируется строкой напрямую.
  const typeDefs = ENEMY_CONFIG.TYPES as Record<string, EnemyTypeDef>;
  const turnRate = ENEMY_CONFIG.TURN_RATE;

  // Слоты созданы один раз на сессию: спавн переиспользует, а не аллоцирует (D1').
  const list: EnemyState[] = new Array(ENEMY_CONFIG.POOL_SIZE);
  for (let i = 0; i < list.length; i++) {
    list[i] = {
      id: i,
      alive: false,
      kind: "",
      hp: 0,
      maxHp: 0,
      distAlongPath: 0,
      prevDist: 0,
      speed: 0,
      slowUntil: 0,
      prevX: 0,
      prevY: 0,
      prevZ: 0,
      curX: 0,
      curY: 0,
      curZ: 0,
      prevHeading: 0,
      curHeading: 0,
      dying: false,
      deathTimer: 0,
      flash: 0,
      incoming: 0,
    };
  }

  let alive = 0;
  // out-параметр samplePath: один на систему, в update не аллоцируется (D2).
  const sample: PathSample = { x: 0, y: 0, z: 0, heading: 0 };

  return {
    list,

    spawn(kind) {
      const def = typeDefs[kind];
      if (!def) throw new Error(`[enemies] неизвестный тип врага "${kind}"`);
      let slot = -1;
      for (let i = 0; i < list.length; i++) {
        if (!list[i]!.alive) {
          slot = i;
          break;
        }
      }
      // Пул исчерпан (-1): СЛОТ не выдан, а запись очереди при этом теряется —
      // updateRun двигает курсор, не глядя на результат. При POOL_SIZE 160 недостижимо,
      // ветка — страховка пула на будущие этапы.
      if (slot < 0) return -1;
      const e = list[slot]!;
      e.alive = true;
      e.kind = kind;
      e.hp = def.hp;
      e.maxHp = def.hp;
      e.distAlongPath = 0;
      e.prevDist = 0;
      e.speed = def.speed;
      e.slowUntil = 0; // замедление — И2+, пока всегда 0
      e.dying = false;
      e.deathTimer = 0;
      e.flash = 0;
      e.incoming = 0; // слот переиспользуется: хвост урона прошлой жизни не тянется
      // Старт: позиция и курс первой точки пути, prev* = cur* (первый кадр без рывка).
      samplePath(path, 0, sample);
      e.curX = sample.x;
      e.curY = sample.y;
      e.curZ = sample.z;
      e.prevX = sample.x;
      e.prevY = sample.y;
      e.prevZ = sample.z;
      e.curHeading = sample.heading;
      e.prevHeading = sample.heading;
      alive++;
      bus.emit({ t: "enemy_spawned", id: e.id });
      return e.id;
    },

    update(dt) {
      const maxTurn = turnRate * dt;
      for (let i = 0; i < list.length; i++) {
        const e = list[i]!;
        if (!e.alive) continue;
        // Поза прошлого шага — для интерполяции рендера (prev → cur по alpha).
        e.prevX = e.curX;
        e.prevY = e.curY;
        e.prevZ = e.curZ;
        e.prevHeading = e.curHeading;
        e.prevDist = e.distAlongPath;
        if (e.dying) {
          // Умирающий стоит на месте и не утечёт: слот освобождается после анимации (И2, §7).
          e.deathTimer -= dt;
          if (e.deathTimer <= 0) {
            e.alive = false;
            e.dying = false;
          }
          continue;
        }
        // Вспышка попадания гаснет со временем (у умирающего — не тикает, см. §7).
        e.flash = e.flash > dt ? e.flash - dt : 0;
        e.distAlongPath += e.speed * dt;
        if (e.distAlongPath >= path.totalLength) {
          // Утечка: враг дошёл до выхода; слот освобождается, урон уходит в шину.
          e.alive = false;
          alive--;
          bus.emit({ t: "enemy_leaked", id: e.id, damage: typeDefs[e.kind]!.leakDamage });
          continue;
        }
        samplePath(path, e.distAlongPath, sample);
        e.curX = sample.x;
        e.curY = sample.y;
        e.curZ = sample.z;
        // Доворот к касательной пути не быстрее TURN_RATE: на углах робот плавно
        // поворачивает, а не щёлкает. Разница — по кратчайшей дуге (±π не раскручивает).
        let diff = sample.heading - e.curHeading;
        diff = ((diff + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
        if (diff > maxTurn) diff = maxTurn;
        else if (diff < -maxTurn) diff = -maxTurn;
        e.curHeading += diff;
      }
    },

    damage(id, amount) {
      const e = list[id];
      if (!e || !e.alive || e.dying) return; // мёртвому и умирающему урон не достаётся
      e.hp -= amount;
      e.flash = ENEMY_CONFIG.FLASH_TIME;
      // Снаряд доставлен — он больше не «летит в этого врага»: иначе хвост урона
      // навсегда блокирует цель для башен (§8 «без лишнего фокуса»).
      e.incoming = e.incoming > amount ? e.incoming - amount : 0;
      if (e.hp <= 0) {
        e.hp = 0;
        e.dying = true;
        e.deathTimer = ENEMY_CONFIG.DEATH_TIME;
        alive--; // умирающие не входят в aliveCount (цели/HUD)
        bus.emit({ t: "enemy_killed", id: e.id, reward: typeDefs[e.kind]!.reward });
      }
    },

    aliveCount() {
      return alive;
    },

    reset() {
      for (let i = 0; i < list.length; i++) {
        const e = list[i]!;
        e.alive = false;
        e.dying = false;
        e.deathTimer = 0;
        e.flash = 0;
        e.incoming = 0;
      }
      alive = 0;
    },
  };
}
