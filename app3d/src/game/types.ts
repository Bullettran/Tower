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

/** Логическое состояние врага. «Позиция» — это метры от спавна вдоль пути. */
export interface EnemyState {
  id: number;
  alive: boolean;
  hp: number;
  maxHp: number;
  /** Метры от спавна вдоль пути — единственная «позиция» логики (D2). */
  distAlongPath: number;
  speed: number;
  /** Слом до момента времени (сек логики), 0 = не замедлен. */
  slowUntil: number;
  /** Позиции на прошлом/текущем шаге — для интерполяции в render(alpha) на 120/144 Гц. */
  prevX: number;
  prevZ: number;
  curX: number;
  curZ: number;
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
  wave: number;
  credits: number;
  lives: number;
  spawnQueue: readonly SpawnEntry[];
  spawnTimer: number;
}
