/**
 * core/events.ts — типизированная шина событий (D6).
 *
 * Системы не импортируют друг друга (PLAN §6.2): обмен — только через эту шину.
 * UI подписывается на события, а не поллит состояние (D10).
 *
 * События создаются в точках эмиссии литералами — частота событий (киллы, волны)
 * несоизмеримо ниже кадровой, аллокация объекта события допустима; запрет аллокаций
 * касается горячего цикла update/render, а не редких игровых событий.
 */

import type { GridCoord } from "./grid";

/** Все события игры. Добавление нового события = добавление варианта в union. */
export type GameEvent =
  | { t: "wave_started"; wave: number }
  | { t: "wave_cleared"; wave: number }
  | { t: "enemy_spawned"; id: number }
  | { t: "enemy_killed"; id: number; reward: number }
  | { t: "enemy_leaked"; id: number; damage: number }
  | { t: "tower_built"; cell: GridCoord }
  | { t: "tower_build_denied"; cell: GridCoord; reason: string }
  | { t: "credits_changed"; value: number }
  | { t: "lives_changed"; value: number }
  | { t: "game_won" }
  | { t: "game_lost" };

type Handler<K extends GameEvent["t"]> = (e: Extract<GameEvent, { t: K }>) => void;
/** Внутреннее хранилище — нетипизированные обработчики; типобезопасность даёт фасад on/emit. */
type AnyHandler = (e: never) => void;

export class EventBus {
  private handlers = new Map<GameEvent["t"], Set<AnyHandler>>();

  /**
   * Подписаться на событие типа `t`.
   * @returns функция отписки — вызывать при dispose подписчика, иначе утечка.
   */
  on<K extends GameEvent["t"]>(t: K, fn: Handler<K>): () => void {
    let set = this.handlers.get(t);
    if (!set) {
      set = new Set();
      this.handlers.set(t, set);
    }
    const h = fn as AnyHandler;
    set.add(h);
    return () => {
      set.delete(h);
    };
  }

  /** Эмитить событие всем подписчикам. Подписчик, бросивший исключение, не роняет остальных. */
  emit(e: GameEvent): void {
    const set = this.handlers.get(e.t);
    if (!set) return;
    for (const fn of set) {
      try {
        (fn as (ev: GameEvent) => void)(e);
      } catch (err) {
        // Ошибка в одном подписчике не должна ломать кадр и остальных слушателей.
        console.error(`[EventBus] обработчик "${e.t}" упал:`, err);
      }
    }
  }

  /** Снять всех подписчиков — на рестарт сессии (R-3D-5). */
  clear(): void {
    this.handlers.clear();
  }
}
