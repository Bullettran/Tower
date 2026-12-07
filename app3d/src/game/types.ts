/**
 * types.ts — shared types.
 */

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Camera pose (right-handed): yaw around the Y axis (turning right increases in the negative direction), pitch around the X axis (looking up is positive). */
export interface CameraRig {
  yaw: number;
  pitch: number;
  pos: Vec3;
}

/** Common interface for pooled objects: avoids allocation in the hot loop. */
export interface Poolable {
  alive: boolean;
  reset(): void;
}

/**
 * Пул переиспользуемых объектов: при исчерпании возвращает null, а не аллоцирует —
 * потолки задаются в config.ts, исчерпание видно в логике, а не в просадке GC.
 */
export class Pool<T extends Poolable> {
  private items: T[] = [];
  constructor(private factory: () => T, size: number) {
    for (let i = 0; i < size; i++) this.items.push(factory());
  }
  obtain(): T | null {
    for (const it of this.items) {
      if (!it.alive) {
        it.alive = true;
        it.reset();
        return it;
      }
    }
    return null; // pool exhausted: rather spawn nothing than allocate in the hot loop
  }
  each(fn: (it: T) => void): void {
    for (const it of this.items) if (it.alive) fn(it);
  }
}

/* ------------------------------------------------------------------ */
/* Типы TD (D7): логическое состояние — плоские типы без ссылок на THREE. */
/* ------------------------------------------------------------------ */

/**
 * Логическое состояние врага. «Позиция» — это метры от спавна вдоль пути.
 * Поля с префиксом prev хранят позу прошлого шага: рендер интерполирует
 * prev → cur по alpha (120/144 Гц без дрожания). heading — рад, atan2(dz, dx)
 * по касательной пути.
 */
export interface EnemyState {
  /** = индекс слота пула = индекс инстанса рендера (0..POOL_SIZE-1). */
  id: number;
  alive: boolean;
  /** Ключ ENEMY_CONFIG.TYPES («grunt» в M1). */
  kind: string;
  hp: number;
  maxHp: number;
  /** Метры от спавна вдоль пути — единственная «позиция» логики (D2). */
  distAlongPath: number;
  /** distAlongPath прошлого шага — для интерполяции пройденного пути в render(alpha). */
  prevDist: number;
  speed: number;
  /** Слом до момента времени (сек логики), 0 = не замедлен. Зарезервировано (И2+), сейчас всегда 0. */
  slowUntil: number;
  /** Позиции на прошлом/текущем шаге — для интерполяции в render(alpha) на 120/144 Гц. */
  prevX: number;
  prevY: number;
  prevZ: number;
  curX: number;
  curY: number;
  curZ: number;
  /** Курс на прошлом/текущем шаге (рад): рендер доворачивает по кратчайшей дуге. */
  prevHeading: number;
  curHeading: number;
}

/** Логическое состояние башни (статична; поворот дула — чисто визуальный, в render). */
export interface TowerState {
  id: number;
  alive: boolean;
  cell: { col: number; row: number };
  /** Секунд до следующего выстрела. */
  cooldown: number;
  /** id цели или -1. */
  targetId: number | -1;
}

/** Одна запись очереди спавна волны. */
export interface SpawnEntry {
  /** Задержка от старта волны, сек. */
  at: number;
  /** Ключ типа врага в конфиге волн. */
  kind: string;
}

/** Состояние забега: под-состояние build/wave живёт ВНУТРИ GameState "playing" (D7). */
export interface RunState {
  phase: "build" | "wave";
  /** 0 = отладочный отряд (до волн И3). */
  wave: number;
  credits: number;
  lives: number;
  /** game_lost эмитится ровно один раз — флаг гасит повторные эмиссии. */
  defeated: boolean;
  /** Сколько врагов дошло до выхода (для экрана поражения). */
  leaked: number;
  /** Секунды забега; копится только через dt (никаких performance.now()). */
  time: number;
  /** Очередь спавна текущего отряда/волны (изменяемая: refill перезаписывает). */
  spawnQueue: SpawnEntry[];
  /** Сколько записей очереди уже заспавнено. */
  spawnCursor: number;
  /** >0 — идёт пауза DEBUG_SQUAD.PAUSE до повтора отряда. */
  repause: number;
}
