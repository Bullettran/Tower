/**
 * runState.test.ts — юнит-тесты забега (T7, И1 §11): стартовые значения,
 * расписание отладочного отряда, поражение ровно один раз, кредиты, сброс.
 */

import { describe, expect, it } from "vitest";
import { DEBUG_SQUAD, ECONOMY_CONFIG } from "./config";
import { EventBus } from "./core/events";
import {
  createRunState,
  loseLife,
  resetRun,
  spendCredits,
  startDebugSquad,
  updateRun,
} from "./runState";

describe("runState (И1 T7)", () => {
  it("createRunState даёт жизни/кредиты из конфига и фазу build", () => {
    const run = createRunState();
    expect(run.lives).toBe(ECONOMY_CONFIG.START_LIVES);
    expect(run.credits).toBe(ECONOMY_CONFIG.START_CREDITS);
    expect(run.phase).toBe("build");
    expect(run.defeated).toBe(false);
    expect(run.leaked).toBe(0);
    expect(run.time).toBe(0);
  });

  it("отряд спавнится по расписанию: до FIRST_DELAY — ни одного, после — один; повтор после PAUSE", () => {
    const run = createRunState();
    startDebugSquad(run);
    const kinds: string[] = [];
    updateRun(run, DEBUG_SQUAD.FIRST_DELAY - 0.1, (k) => kinds.push(k));
    expect(kinds).toHaveLength(0); // до FIRST_DELAY ни одного
    updateRun(run, 0.2, (k) => kinds.push(k));
    expect(kinds).toHaveLength(1); // через шаг после FIRST_DELAY — ровно один
    expect(kinds[0]).toBe("grunt");

    // Прокрутить до исчерпания очереди + пауза + повтор: спавн пошёл дальше COUNT.
    let guard = 0;
    while (kinds.length <= DEBUG_SQUAD.COUNT && guard < 10000) {
      updateRun(run, 0.25, (k) => kinds.push(k));
      guard++;
    }
    expect(kinds.length).toBeGreaterThan(DEBUG_SQUAD.COUNT);
    expect(guard).toBeLessThan(10000); // цикл завершился по повтору, а не по guard
  });

  it("loseLife: жизни не уходят ниже нуля; game_lost эмитится ровно один раз", () => {
    const run = createRunState();
    const bus = new EventBus();
    const lost: number[] = [];
    bus.on("game_lost", () => lost.push(1));
    loseLife(run, ECONOMY_CONFIG.START_LIVES + 5, bus); // урон больше жизней
    expect(run.lives).toBe(0);
    expect(run.defeated).toBe(true);
    loseLife(run, 1, bus); // утечка после поражения — тишина
    expect(run.lives).toBe(0);
    expect(lost).toHaveLength(1);
  });

  it("spendCredits: при нехватке false и кредиты на месте; при хватке — списание и событие", () => {
    const run = createRunState();
    const bus = new EventBus();
    const values: number[] = [];
    bus.on("credits_changed", (e) => values.push(e.value));
    expect(spendCredits(run, ECONOMY_CONFIG.START_CREDITS + 1, bus)).toBe(false);
    expect(run.credits).toBe(ECONOMY_CONFIG.START_CREDITS);
    expect(values).toHaveLength(0);
    expect(spendCredits(run, 30, bus)).toBe(true);
    expect(run.credits).toBe(ECONOMY_CONFIG.START_CREDITS - 30);
    expect(values).toEqual([ECONOMY_CONFIG.START_CREDITS - 30]);
  });

  it("resetRun возвращает стартовые значения", () => {
    const run = createRunState();
    const bus = new EventBus();
    startDebugSquad(run);
    loseLife(run, 3, bus);
    spendCredits(run, 10, bus);
    resetRun(run);
    expect(run.lives).toBe(ECONOMY_CONFIG.START_LIVES);
    expect(run.credits).toBe(ECONOMY_CONFIG.START_CREDITS);
    expect(run.phase).toBe("build");
    expect(run.defeated).toBe(false);
    expect(run.leaked).toBe(0);
    expect(run.time).toBe(0);
    expect(run.spawnQueue).toHaveLength(0);
    expect(run.spawnCursor).toBe(0);
    expect(run.repause).toBe(0);
  });

  it("kills копятся в забеге и обнуляются при сбросе (И2 §10)", () => {
    const run = createRunState();
    expect(run.kills).toBe(0);
    run.kills = 3;
    resetRun(run);
    expect(run.kills).toBe(0);
  });
});
