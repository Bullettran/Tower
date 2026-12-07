/**
 * actors/enemyLayout.ts — чистая геометрия головы врага (И1) без THREE и DOM.
 *
 * Вынесено из enemyRenderer, чтобы регрессионный тест (enemyLayout.test.ts) шёл
 * под node: он проверяет, что экран-лицо лежит НА наклонённой лицевой грани головы,
 * а не утоплен в бокс (дефект приёмки И1: голова наклонена вниз на HEAD.tiltDeg,
 * и вертикальный экран оказывался частично внутри бокса — верхняя кромка лица
 * нависала над ним на sin(tilt)·d/2). Числа — только из конфига.
 */

import { ENEMY_CONFIG } from "../config";

const DEG = Math.PI / 180;

/** Раскладка части относительно центра головы, в системе робота (см. enemyRenderer). */
export interface HeadPartPlacement {
  /** Поворот части вокруг X (рад) в системе робота. */
  rx: number;
  /** Смещение центра части от центра головы (м), система робота. */
  x: number;
  y: number;
  z: number;
}

/** Наклон головы вперёд-вниз (рад) — общий для головы и её экрана. */
export function headTiltRad(): number {
  return ENEMY_CONFIG.VIEW.HEAD.tiltDeg * DEG;
}

// Кэш раскладки: рендер зовёт функцию каждый кадр на каждого врага — аллокация
// допустима только на первом вызове (D1'). Конфиг иммутабелен (as const), кэш не устаревает.
let screenCache: HeadPartPlacement | null = null;

/**
 * Экран-лицо на морде головы: центр лежит НА наклонённой лицевой грани, со щелью
 * SCREEN.off против z-fighting. Нормаль грани после наклона вниз на tilt —
 * (0, -sin(tilt), cos(tilt)), поэтому центр смещён от центра головы по нормали
 * на (HEAD.d/2 + SCREEN.off): по y — вниз, по z — вперёд. Экран наклоняется
 * вместе с головой (rx = наклон головы), иначе верхняя кромка лица уходит под бокс.
 */
export function screenPlacement(): HeadPartPlacement {
  if (!screenCache) {
    const V = ENEMY_CONFIG.VIEW;
    const tilt = headTiltRad();
    const dist = V.HEAD.d / 2 + V.SCREEN.off;
    screenCache = {
      rx: tilt,
      x: 0,
      y: -dist * Math.sin(tilt),
      z: dist * Math.cos(tilt),
    };
  }
  return screenCache;
}
