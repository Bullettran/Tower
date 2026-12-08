/**
 * runState.ts — состояние забега (T7, И1): жизни, кредиты, очередь спавна, поражение.
 *
 * Чистый TS без THREE и DOM (D7): тестируется в vitest под node. Время — только
 * аргумент dt (никаких performance.now()/Date.now()). Обмен с системами — через
 * шину событий (PLAN §6.2): runState сам ничего не спавнит, а зовёт колбэк.
 */

import { DEBUG_SQUAD, ECONOMY_CONFIG } from "./config";
import type { EventBus } from "./core/events";
import type { RunState } from "./types";

/** Создать состояние забега: стартовые жизни/кредиты из конфига, фаза build («тихо до волны»). */
export function createRunState(): RunState {
  return {
    phase: "build",
    wave: 0,
    credits: ECONOMY_CONFIG.START_CREDITS,
    lives: ECONOMY_CONFIG.START_LIVES,
    defeated: false,
    leaked: 0,
    time: 0,
    spawnQueue: [],
    spawnCursor: 0,
    repause: 0,
    kills: 0,
  };
}

/**
 * Наполнить очередь отладочным отрядом (до волн И3): COUNT врагов «груж» с шагом INTERVAL.
 * Времена записей — абсолютные секунды забега (от «сейчас»): на свежем забеге это ровно
 * FIRST_DELAY + i × INTERVAL, при повторе отряда отсчёт идёт от текущего run.time, иначе
 * все записи с прошедшим `at` заспавнились бы разом. В И3 сменится стартером волн.
 * kind — единственный тип M1, ключ ENEMY_CONFIG.TYPES.
 */
export function startDebugSquad(run: RunState): void {
  run.spawnQueue.length = 0;
  for (let i = 0; i < DEBUG_SQUAD.COUNT; i++) {
    run.spawnQueue.push({
      at: run.time + DEBUG_SQUAD.FIRST_DELAY + i * DEBUG_SQUAD.INTERVAL,
      kind: "grunt",
    });
  }
  run.spawnCursor = 0;
  run.repause = 0;
  run.phase = "wave";
}

/**
 * Продвинуть забег на dt: копит время, спавнит записи с наступившим `at` через колбэк
 * (логика не знает о пуле врагов — инверсия зависимости, D6). Когда очередь исчерпана —
 * выдерживает DEBUG_SQUAD.PAUSE и наполняет отряд заново: цикл идёт до поражения.
 */
export function updateRun(run: RunState, dt: number, onSpawn: (kind: string) => void): void {
  run.time += dt;
  while (run.spawnCursor < run.spawnQueue.length) {
    const entry = run.spawnQueue[run.spawnCursor]!;
    if (entry.at > run.time) break;
    onSpawn(entry.kind);
    run.spawnCursor++;
  }
  if (run.spawnCursor >= run.spawnQueue.length) {
    if (run.repause > 0) {
      run.repause -= dt;
      if (run.repause <= 0) startDebugSquad(run);
    } else {
      run.repause = DEBUG_SQUAD.PAUSE; // очередь только что кончилась — начинаем отсчёт паузы
    }
  }
}

/**
 * Утечка: снять жизни (не ниже нуля), эмитить lives_changed. При нуле — defeated = true
 * и game_lost РОВНО ОДИН РАЗ: повторные утечки после поражения молчат, экран уже показан.
 */
export function loseLife(run: RunState, damage: number, bus: EventBus): void {
  if (run.defeated) return;
  run.lives = Math.max(0, run.lives - damage);
  bus.emit({ t: "lives_changed", value: run.lives });
  if (run.lives <= 0) {
    run.defeated = true;
    bus.emit({ t: "game_lost" });
  }
}

/** Начислить кредиты (награды за килл — И2) + событие для HUD. */
export function addCredits(run: RunState, amount: number, bus: EventBus): void {
  run.credits += amount;
  bus.emit({ t: "credits_changed", value: run.credits });
}

/**
 * Списать кредиты (цена постройки — И2). При нехватке — false и состояние не тронуто:
 * отказ покупки не мутирует забег и не мигает числом в HUD.
 */
export function spendCredits(run: RunState, cost: number, bus: EventBus): boolean {
  if (run.credits < cost) return false;
  run.credits -= cost;
  bus.emit({ t: "credits_changed", value: run.credits });
  return true;
}

/** Сброс к стартовым значениям (рестарт забега); очередь отряда наполняет startDebugSquad. */
export function resetRun(run: RunState): void {
  run.phase = "build";
  run.wave = 0;
  run.credits = ECONOMY_CONFIG.START_CREDITS;
  run.lives = ECONOMY_CONFIG.START_LIVES;
  run.defeated = false;
  run.leaked = 0;
  run.time = 0;
  run.spawnQueue.length = 0;
  run.spawnCursor = 0;
  run.repause = 0;
  run.kills = 0;
}
