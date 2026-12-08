# И2 «Башни» — спецификация этапа (T9 из m1-tasks.md)

> Автор: ОРК (GLM-5.4), 2026-12-08. Исполнитель: КОД (субагент GLM-5.3 Flash).
> Приёмка: ОРК (числа) + зрячий ревьюер (скриншоты) + владелец (финальное «ок»).
> Опирается на: `docs/i1-spec.md` (сделано и принято) и `docs/art-direction.md` версии 2.2
> (§5.1 башня, §5.2 попадание и смерть, §5.3 снаряд, §6 маркеры и кольцо дальности).

---

## 1. Результат этапа — что должен увидеть владелец

Клик левой кнопкой по свободной площадке строит башню-ретранслятор и списывает 50 кредитов.
Башня поворачивает голову к идущим врагам и стреляет светящимися мазками. Враг вспыхивает
от попадания, после четвёртого валится набок, экран гаснет, игрок получает 8 кредитов.
Курсор над свободной площадкой зажигает её маркер янтарём и показывает кольцо дальности.
Без кредитов маркер вспыхивает малиновым, башня не строится. После рестарта башен нет.

Источник врагов остаётся отладочным отрядом И1 — волны приходят в И3.

## 2. Границы этапа

**Входят:**

| Файл | Что делать |
|---|---|
| `src/game/config.ts` | `TOWER_CONFIG`, `PROJECTILE_CONFIG`, дополнения `ENEMY_CONFIG`, `MARKER_CONFIG`, `INPUT_CONFIG` (§5) |
| `src/game/types.ts` | дополнить `EnemyState`, `TowerState`, `RunState`; новый `ProjectileState` (§7–§9) |
| `src/game/systems/enemies.ts` | урон, состояние «умирает», освобождение слота (§7) |
| `src/game/systems/towers.ts` (новый) | постройка, выбор цели, стрельба (§8) |
| `src/game/systems/projectiles.ts` (новый) | полёт, попадание, растворение (§9) |
| `src/game/runState.ts` | счётчик убийств (§10) |
| `src/game/actors/enemyRenderer.ts` | вспышка попадания, анимация смерти (§13) |
| `src/game/actors/towerRenderer.ts` (новый) | башня на инстанс-мешах (§11) |
| `src/game/actors/projectileRenderer.ts` (новый) | снаряды одним инстанс-мешем (§12) |
| `src/game/world/assets.ts` | новые ключи `GEO`/`MAT`; `markerRing` — белый-мультипликатор; убрать `hover` (§11, §12, §14) |
| `src/game/world/markers.ts` | состояния маркеров, кольцо дальности; убрать `HoverHighlight` (§14) |
| `src/game/world/picking.ts` | пересчёт клетки при движении камеры (§15) |
| `src/game/world/world.ts` | убрать ховер-заливку; маркер выхода — на свой материал (§14) |
| `src/game/input.ts` | клик ЛКМ без драга (§15) |
| `src/game/boot.ts` | сборка: клик → постройка, экономика, HUD, probe, рестарт, dispose (§16) |
| `src/index.css` | `pointer-events` экранов; строки HUD |
| тесты `*.test.ts` | §17 |

**Не входит:** апгрейды и продажа башен, другие типы башен, волны и победа, кнопки и полный HUD,
HP-полоски, частицы, звук. Это И3–И4 и M2–M3.

**Не трогать:** `scripts/verify-game.mjs`, `engine.ts`, `state.ts`, `world/level1.ts`,
`world/citykit.ts`, `world/life.ts`, `world/camera.ts`, `actors/enemyLayout.ts`, `pages/Home.tsx`,
`package*.json`, `docs/`. `ENEMY_CONFIG.VIEW.SCREEN_GLOW` не менять.

## 3. Прочитать перед работой (по порядку)

1. `E:\Kimi\strategy\AGENTS.md` — разделы 4, 5, 9.
2. Этот файл; `docs/art-direction.md` — разделы 1.2, 5.1, 5.2, 5.3, 6.
3. `docs/i1-spec.md` — §4, §6–§9 (как устроены враги: там же паттерн инстанс-мешей и цвета).
4. Код: `boot.ts`, `types.ts`, `input.ts`, `core/events.ts`, `core/grid.ts`; `runState.ts`,
   `systems/enemies.ts`, `actors/enemyRenderer.ts`, `actors/enemyLayout.ts`; `world/markers.ts`,
   `world/picking.ts`, `world/world.ts` (маркеры спавна/выхода), `world/assets.ts`;
   `config.ts`; тесты `runState.test.ts`, `systems/enemies.test.ts`.

Все пути — от `E:\Kimi\strategy\app3d\`. Shell — PowerShell.

## 4. Железные правила (нарушение = этап не принят)

1. **Все числа — в `config.ts`**, с комментарием «почему».
2. **`new THREE.*Geometry/Material/Texture` — только в `world/assets.ts`.**
3. **Ноль аллокаций в update/render:** без `new`, литералов объектов и массивов, `map`,
   `forEach` с замыканиями в горячем пути. Временные `Matrix4`/`Vector3`/`Quaternion`/`Color` —
   поля класса или модуля. **Никаких `performance.now()`/`Date.now()`** в `runState.ts`,
   `systems/`, `actors/`.
4. **Логика не знает о THREE и DOM:** `runState.ts` и `systems/` не импортируют `three`,
   тестируются в node. Рендер в `actors/` пишет в меши только в `render(alpha)`.
5. **Системы не импортируют друг друга.** Оркестратор — `boot.ts`: он передаёт системам
   массивы состояний (типы из `types.ts`) и колбэки.
6. **Урок Л1:** у материала с текстурой базовый `color` — белый или приглушающий
   мультипликатор; `instanceColor` инициализирован явно.
7. **Контракты шаблона не ломать:** `__GAME_READY__`, `__gameProbe()` (функция; существующие
   поля сохранить), Space — старт, Esc — пауза, конвенции ввода, `node scripts/verify-game.mjs`
   зелёный. Файл `verify-game.mjs` не менять.
8. **Язык:** строки UI и комментарии — по-русски. Без иероглифов и слов на других языках.
9. **Git:** ничего не коммитить, ветку не менять. Файлы — только из §2.
10. **Чистота:** после самопроверки закрыть браузеры, удалить временный скрипт и
    `verification-shots/`, ничего не оставлять запущенным.

## 5. Конфиг — добавить в `config.ts`

Значения обязательны как старт. Менять — только если скриншот или расчёт показали проблему,
с комментарием-обоснованием и строкой в отчёте. Комментарии-обоснования расставь по полям.

```ts
/** Башни (T9, арт §5.1). TYPES — типы; в M1 один тип. */
export const TOWER_CONFIG = {
  /** Потолок башен = число площадок уровня 14: больше построить негде. */
  MAX: 14,
  TYPES: {
    relay: {
      /** 50: на стартовые 100 кредитов ровно две башни — первый забег требует выбора места. */
      cost: 50,
      /** 6 м: башня у дорожки держит ~12 м пути; больше — одна башня закрывает полкарты. */
      range: 6,
      /** 10: четыре попадания на «груня» (hp 40) — смерть видна как процесс. */
      damage: 10,
      /** 0,8 с = 12,5 урона/с: башня убивает врага за 3,2 с при темпе спавна 1,6 с. */
      cooldown: 0.8,
      /** 14 м/с: до 6 м летит 0,43 с; медленнее — мазки «плывут» позади цели. */
      projectileSpeed: 14,
    },
  },
  TURN_RATE: 8, // рад/с поворота головы: 90° за 0,2 с — успевает за врагом на повороте
  VIEW: {
    BASE: { r: 0.65, h: 0.3 },                   // основание-цилиндр (арт 0,6/0,7 — на игровом зуме неразличимо)
    BODY: { w: 0.6, h: 0.8, d: 0.6, y: 0.3 },    // корпус-короб; y — низ над площадкой
    RING: { radius: 0.32, tube: 0.03, y: 0.85 }, // обод-кольцо на корпусе
    MAST: { r: 0.06, h: 1.0, y: 1.1 },           // мачта из корпуса
    LENS: { r: 0.11, y: 2.15 },                  // линза на верхушке мачты; y — её центр = точка вылета
    WHISKER: { r: 0.018, h: 0.45, tiltDeg: 30 }, // три «уса» из верхушки мачты, через 120°
    LENS_GLOW: 2.0,   // циан × 2: выше порога bloom 1,0 — линза светится
    RING_GLOW: 1.4,   // обод в покое
    SHOT_LENS_SCALE: 1.35, SHOT_LENS_GLOW: 5.0, SHOT_LENS_TIME: 0.09, // вспышка линзы 90 мс
    SHOT_RING_GLOW: 2.2, SHOT_RING_TIME: 0.25,                         // обод разгорается и гаснет за 250 мс
    SHOT_RECOIL: 0.04, SHOT_RECOIL_TIME: 0.15,                         // откат головы 4 см за 150 мс
  },
} as const;

/** Снаряды «мазок довода» (T9, арт §5.3). */
export const PROJECTILE_CONFIG = {
  /** 96: 14 башен × 1,25 выстрела/с × полёт ≤ 0,45 с → в полёте ≤ 8; запас двенадцатикратный. */
  POOL_SIZE: 96,
  /** 0,25 м: корпус врага шириной 0,44 — попадание по центру корпуса. */
  HIT_RADIUS: 0.25,
  VIEW: { radius: 0.035, length: 0.3, stretchPerSpeed: 0.02 },
} as const;
```

Дополнения в существующие секции:

- `ENEMY_CONFIG`: `FLASH_TIME: 0.1` (вспышка попадания: заметна между кадрами, не мешает
  читать фигуру), `FLASH_GAIN: 3` (корпус при вспышке: белый × 3), `DEATH_TIME: 0.3`
  (анимация смерти; слот занят до её конца), `VIEW.HIT_Y: 0.53` (центр корпуса — точка прицеливания).
- `MARKER_CONFIG`: `HOVER_PERIOD: 0.8`, `HOVER_SCALE: 0.04` («дыхание» контура при ховере),
  `OCCUPIED_LEVEL: 0.18` (яркость занятой площадки), `DENY_TIME: 0.2`, `DENY_LEVEL: 1.0`
  (малиновая вспышка отказа), `RANGE_RING_OPACITY: 0.35`.
- `INPUT_CONFIG`: `CLICK_DRAG_THRESHOLD_PX: 5` — клик ЛКМ засчитывается, если курсор сместился
  не больше чем на 5 px между нажатием и отпусканием (та же величина, что и порог панорамы).

## 6. Кто кого зовёт

```
boot.ts (оркестратор)
  update(dt), только в playing:
    клик ЛКМ → tryBuild(cell)                    // §10
    updateRun → enemies.update                    // как в И1
    towers.update(dt, enemies.list, fire)         // цель, поворот, выстрел
    projectiles.update(dt, enemies.list, onHit)   // полёт, попадание → enemies.damage
  шина: enemy_killed → кредиты; tower_built / tower_build_denied → HUD и маркеры
```

## 7. Логика врага — урон и смерть

`EnemyState` дополняется (в `types.ts`):

```ts
dying: boolean;        // идёт анимация смерти: не движется, не утечёт, не цель
deathTimer: number;    // секунд до освобождения слота
flash: number;         // секунд вспышки попадания (0 — нет)
incoming: number;      // урон снарядов, летящих в этого врага (от лишнего фокуса, §8)
```

В `systems/enemies.ts`:

- `damage(id, amount)` — для живого и не умирающего: `hp -= amount`, `flash = FLASH_TIME`.
  Если `hp <= 0`: `hp = 0`, `dying = true`, `deathTimer = DEATH_TIME`, эмит `enemy_killed
  { id, reward }` **ровно один раз** (reward — из типа врага). Для умирающего и мёртвого — ничего.
- `update(dt)`: умирающий стоит на месте (`prev* = cur*`), `deathTimer -= dt`; при `<= 0` —
  `alive = false`, `dying = false` (слот свободен). Живой: как в И1 плюс `flash = max(0, flash - dt)`.
- `aliveCount()` — число живых и не умирающих (HUD, probe).

## 8. Логика башен — `systems/towers.ts`

`TowerState` дополняется (в `types.ts`; существующие поля сохранить):

```ts
kind: string; padIndex: number; x: number; z: number;
prevYaw: number; yaw: number;   // курс головы, рад, atan2(dz, dx); рендер интерполирует
sinceShot: number;              // секунд с последнего выстрела — источник анимации стрельбы
```

```ts
export interface TowerSystem {
  readonly list: readonly TowerState[];       // слоты; индекс = id = индекс инстанса рендера
  padIndexAt(cell: GridCoord): number;        // -1, если клетка не площадка
  isPadFree(cell: GridCoord): boolean;
  build(cell: GridCoord): number;             // id или -1 (не площадка / занята / нет слота)
  update(dt: number, enemies: readonly EnemyState[],
         fire: (x: number, y: number, z: number, targetId: number, damage: number) => void): void;
  count(): number;
  reset(): void;
}
export function createTowerSystem(level: LevelMap, bus: EventBus): TowerSystem;
```

- `build`: клетка обязана быть площадкой и свободной; позиция — `cellToWorld`; начальный курс —
  на юг, к камере (`yaw = π/2`); перезарядка 0 — стреляет, как только появится цель; эмит
  `tower_built { cell }`.
- **Цель — «первый»:** среди живых и не умирающих врагов в радиусе (расстояние по XZ от башни
  не больше дальности) — с наибольшим `distAlongPath`.
- **Без лишнего фокуса:** враг, которому уже летит достаточно урона (`incoming >= hp`), целью
  не берётся — две башни рядом бьют по разным врагам, а не по одному.
- Голова доворачивается к текущей позиции цели не быстрее `TURN_RATE × dt` (по кратчайшей дуге).
- Выстрел: перезарядка `<= 0` и цель есть → `fire(x башни, LENS.y, z башни, targetId, урон типа)`;
  перезарядка = кулдаун типа, `sinceShot = 0`. Иначе `sinceShot += dt`.
- `reset()`: все слоты свободны, площадки снова свободны.

## 9. Логика снарядов — `systems/projectiles.ts`

Новый тип в `types.ts`:

```ts
export interface ProjectileState {
  id: number; alive: boolean;
  prevX: number; prevY: number; prevZ: number;   // для интерполяции в render(alpha)
  curX: number; curY: number; curZ: number;
  dirX: number; dirY: number; dirZ: number;      // единичный вектор полёта — ориентация в рендере
  targetId: number; damage: number;
}
```

```ts
export interface ProjectileSystem {
  readonly list: readonly ProjectileState[];
  fire(x: number, y: number, z: number, targetId: number, damage: number): number; // id или -1
  update(dt: number, enemies: readonly EnemyState[], onHit: (targetId: number, damage: number) => void): void;
  count(): number;
  reset(): void;
}
export function createProjectileSystem(): ProjectileSystem;
```

- Снаряд летит к **текущей** точке прицеливания цели (`curX`, `curY + VIEW.HIT_Y`, `curZ`)
  со скоростью из конфига — «мазок» догоняет робота.
- Попадание: расстояние до точки ≤ шаг + `HIT_RADIUS` → `alive = false`, `onHit(targetId, damage)`.
- Растворение: цель умерла или умирает (в полёте или на старте) → `alive = false`, без урона.
- Если снаряд создан прямо в точке попадания (расстояние ~0) — засчитать попадание сразу,
  не делить на ноль.

## 10. Экономика и события (boot.ts)

- **Постройка по клику** (только в playing): клетка под курсором — свободная площадка?
  Нет — ничего. Да → `spendCredits(run, цена, bus)`. Списалось → `towers.build(cell)`.
  Не списалось → эмит `tower_build_denied { cell, reason: "нет кредитов" }` и малиновая
  вспышка маркера (§14).
- **Награда:** `enemy_killed` → `addCredits(run, reward, bus)` и `run.kills += 1`.
- `RunState` дополняется полем `kills` (создание и сброс — 0).
- **Новый забег** (`startRun`): дополнить `towers.reset()`, `projectiles.reset()`,
  `markers.reset()`, `rangeRing.hide()`.

## 11. Визуал башни — `actors/towerRenderer.ts`

**Все башни — 4 `InstancedMesh` = 4 draw calls** (арт §5.1, бюджет ≤ 5). Вместимость —
`TOWER_CONFIG.MAX` башен.

| Меш | Геометрия | Материал | Инстансов на башню | Индекс |
|---|---|---|---|---|
| сталь | `cyl` | новый `towerSteel` | 5 | `5i` основание (статично), `5i+1` мачта, `5i+2…4` усы (голова) |
| корпус | `box` | существующий `rust` | 1 | `i` |
| обод | новый `towerRing` | новый `towerGlow` | 1 | `i` |
| линза | новый `lens` | `towerGlow` | 1 | `i` |

Добавить в реестры `assets.ts`:

- `GEO.towerRing` — `TorusGeometry(RING.radius, RING.tube, 8, 24)`, повернуть горизонтально.
- `GEO.lens` — `SphereGeometry(1, 12, 8)`; радиус задаёт масштаб инстанса.
- `GEO.capsule` — `CapsuleGeometry(PROJECTILE radius, length, 4, 8)`, ось Y.
- `GEO.rangeRing` — `RingGeometry(0.97, 1.0, 64)`, плоский в XZ; радиус задаёт масштаб меша.
- `MAT.towerSteel` — `MeshStandardMaterial`, `PALETTE.roof`, metalness 0.7, roughness 0.4.
- `MAT.towerGlow` — `MeshBasicMaterial`, `color: 0xffffff` (цвет даёт `instanceColor`).
- `MAT.projectile`, `MAT.rangeRing`, `MAT.exitMarker` — см. §12 и §14.
- `MAT.markerRing` — цвет заменить на `0xffffff` (цвет контура площадки теперь целиком в `instanceColor`).
- `MAT.hover` удалить — заливки клетки больше нет.

**Локальная система башни:** origin — центр площадки на палубе (y = 0), `+z` — вперёд.
Курс головы: `rotation.y = π/2 − yaw` (та же формула, что у врагов), yaw интерполируется
`prevYaw → yaw` по кратчайшей дуге. «Голова» — мачта, линза и усы; «база» — основание, корпус,
обод — не вращается.

- Основание: центр `(0, BASE.h / 2, 0)`, масштаб `(r, h, r)`.
- Корпус: центр `(0, BODY.y + BODY.h / 2, 0)`, масштаб `(w, h, d)`.
- Обод: `(0, RING.y, 0)`, без масштаба.
- Мачта: центр `(0, MAST.y + MAST.h / 2, 0)`, масштаб `(r, h, r)`.
- Усы: из верхушки мачты `(0, MAST.y + MAST.h, 0)`, наклон `tiltDeg` от вертикали, азимуты
  0°, 120°, 240°; центр уса = верхушка + направление × `h / 2`, ориентация — от оси Y к направлению.
- Линза: центр `(0, LENS.y, 0)`, масштаб `r × S`, где `S = SHOT_LENS_SCALE`, пока
  `sinceShot < SHOT_LENS_TIME`, иначе 1.

**Цвета через `instanceColor` (урок Л1):** линза — циан × `LENS_GLOW` (вспышка × `SHOT_LENS_GLOW`
пока `sinceShot < SHOT_LENS_TIME`); обод — циан × `RING_GLOW` (после выстрела спадает от
`SHOT_RING_GLOW` к `RING_GLOW` за `SHOT_RING_TIME`). Писать цвет только при смене состояния
слота (флаг на слот) и ставить `needsUpdate` только в том кадре.

**Откат головы:** пока `sinceShot < SHOT_RECOIL_TIME` — голова сдвинута назад (локально −z)
на `SHOT_RECOIL × (1 − sinceShot / SHOT_RECOIL_TIME)`.

Все четыре меша: `frustumCulled = false`, `castShadow = false` (теневая карта статичная),
`receiveShadow = true` у стали и корпуса. Свободный слот — нулевой масштаб.

```ts
export class TowerRenderer {
  constructor(parent: THREE.Object3D, capacity: number);
  sync(list: readonly TowerState[], alpha: number): void; // только из render(alpha)
  reset(): void;
  dispose(): void;
}
```

## 12. Визуал снаряда — `actors/projectileRenderer.ts`

Один `InstancedMesh(GEO.capsule, MAT.projectile, POOL_SIZE)` — **1 draw call на все снаряды**
(арт §5.3, M1). `MAT.projectile` — `MeshBasicMaterial`, `PALETTE.neonCore`, `transparent`,
`blending: THREE.AdditiveBlending`, `depthWrite: false`.

Инстанс: позиция — интерполяция `prev → cur`; ориентация — от оси Y к `dir`; масштаб
`(1, 1 + скорость × stretchPerSpeed, 1)` — вытягивание по скорости. `frustumCulled = false`.
API как у `TowerRenderer`.

## 13. Визуал врага — вспышка и смерть (`actors/enemyRenderer.ts`)

- **Вспышка попадания:** пока `flash > 0`, у корпуса и головы `instanceColor` = белый ×
  `FLASH_GAIN`; по окончании — белый. Писать цвет только на переходах (флаг на слот).
- **Смерть:** `t = 1 − deathTimer / DEATH_TIME`. База робота поворачивается вокруг продольной
  оси (локальная Z) на `−90° × (1 − (1 − t)²)` — валится набок с замедлением к концу. Экран и
  наконечник антенны гаснут: их яркость × `(1 − t)`. Ноги не шагают (дистанция у умирающего не
  меняется). Свободный слот — как в И1.

## 14. Площадки, ховер и кольцо дальности (`world/markers.ts`, `world/world.ts`)

**Состояния маркера — по арт §6.** Цвет контура задаёт `instanceColor` (материал белый):

| Состояние | Цвет | Поведение |
|---|---|---|
| свободна | циан | пульс 0,55 ↔ 0,95, период 2,4 с (как в И1) |
| ховер | янтарь `PALETTE.neonAmber` | постоянная яркость, «дыхание» масштаба 1,0 ↔ 1 + `HOVER_SCALE`, период `HOVER_PERIOD` |
| занята | циан × `OCCUPIED_LEVEL` | без пульса |
| отказ | малина `PALETTE.neonMagenta` × `DENY_LEVEL` | одна вспышка `DENY_TIME` |

- Заливка видна только у свободных площадок (у занятых — нулевой масштаб).
- Приоритет в кадре: отказ → ховер → занята → свободна.
- **Янтарная заливка клетки (`HoverHighlight`) удаляется** вместе с использованием в `world.ts`
  и `boot.ts`. Ховер в игре — это состояние маркера площадки; над прочими клетками ничего не
  подсвечивается.
- **Маркер выхода** (`world.ts`) сейчас использует `markerRing`: перевести его на новый
  материал `exitMarker` (копия прежнего цианового `markerRing`), иначе он станет белым.

Новый API:

```ts
PadMarkers: setHover(i: number): void; clearHover(): void;
           setOccupied(i: number, occupied: boolean): void;
           deny(i: number): void;           // запускает вспышку отказа
           reset(): void;                   // все свободны, без ховера
RangeRing:  showAt(x: number, z: number, radius: number): void; hide(): void; dispose(): void;
```

`RangeRing` — один `Mesh(GEO.rangeRing, MAT.rangeRing)`; `MAT.rangeRing` — `MeshBasicMaterial`,
`PALETTE.neonCyan`, `transparent`, `opacity: MARKER_CONFIG.RANGE_RING_OPACITY`, `depthWrite: false`.
Показывается на 0,05 м над палубой.

**Логика ховера** (boot, в render, только в playing): клетка под курсором — площадка →
`markers.setHover(idx)` и `rangeRing.showAt(x, z, дальность типа)` — и для свободной
(предпросмотр), и для занятой. Иначе `clearHover()` и `hide()`. Вне playing — то же «иначе».

## 15. Ввод и picking

- **input.ts — клик ЛКМ без драга.** На `mousedown` кнопки 0 запомнить координаты; на `mouseup`
  кнопки 0 — если смещение не больше `CLICK_DRAG_THRESHOLD_PX` по обеим осям, запомнить точку
  клика и выставить флаг. `consumeClick(out: { x: number; y: number }): boolean` забирает клик
  (и гасит флаг). Существующие методы и конвенции не трогать.
- **picking.ts — камера сдвинулась, клетка пересчитана.** Сейчас `hover()` пересчитывает клетку
  только при движении курсора: при панораме с клавиатуры подсветка отстаёт. Кэшируй позицию и
  поворот камеры (числа из `camera.matrixWorld`) и пересчитывай при их изменении — без аллокаций.
- **index.css — экраны не перехватывают указатель.** Правило `#ui-overlay > *` перебивает
  `pointer-events: none` у `.td-screen`: добавь `#ui-overlay > .td-screen { pointer-events: none; }`.

## 16. Сборка в `boot.ts`

- **Порядок в update (playing):** клик → постройка; `updateRun`; `enemies.update`;
  `towers.update`; `projectiles.update`. Колбэки создать один раз:
  `fire = (x, y, z, id, dmg) => projectiles.fire(...)`, `onHit = (id, dmg) => enemies.damage(id, dmg)`.
- **HUD** (DOM, только по событиям): строки «ЖИЗНИ» (циан), «КРЕДИТЫ» (янтарь), «ВРАГОВ»,
  «БАШНИ», «УБИТО» (вторичный текст). Подсказка внизу дополнить:
  ` · ЛКМ по площадке — башня (50)`.
- **render:** `enemyRenderer.sync`, `towerRenderer.sync`, `projectileRenderer.sync`,
  логика ховера (§14), затем `world.applyVisuals()`.
- **Probe** (`window.__gameProbe()`) — существующие поля сохранить, добавить: `credits`, `kills`,
  `towers` (число), `towerCells` (плоский массив `[col, row, col, row, …]`), `projectiles` (число),
  `camX`, `camY`, `camZ` (позиция камеры).
- **dispose:** добавить обоих рендереров и кольцо; отписки шины и `bus.clear()` — как в И1.

## 17. Тесты vitest

`towers.test.ts`: постройка только на свободной площадке (не площадка → −1, занятая → −1,
валидная → id и событие); цель — «первый» в радиусе (за радиусом и умирающие игнорируются);
враг с `incoming >= hp` не берётся целью; темп стрельбы — не чаще кулдауна; `reset` освобождает всё.

`projectiles.test.ts`: снаряд долетает до неподвижной цели и зовёт `onHit` один раз с её уроном;
растворяется, если цель умерла в полёте или на старте; исчерпание пула → −1 и без исключения;
создание в точке цели — попадание сразу, без деления на ноль.

`enemies.test.ts` (дополнить): урон списывает hp и ставит вспышку; убийство эмитит
`enemy_killed` один раз с наградой типа; умирающий не движется, не утекает и не входит в
`aliveCount()`; слот освобождается через `DEATH_TIME`; урон по умирающему игнорируется.

`runState.test.ts` (дополнить): `kills` обнуляется при сбросе.

Существующие тесты остаются зелёными.

## 18. Порядок работы и самопроверка

Двигайся частями; после каждой — `npx tsc -b --force` и `npx vitest run` зелёные:

- **A.** конфиг, типы, урон и смерть врагов, тесты.
- **B.** логика башен и снарядов, тесты.
- **C.** рендер (враг, башня, снаряд) и сборка в `boot.ts`: клик, экономика, HUD, рестарт, probe.
- **D.** маркеры, ховер, кольцо дальности, picking, CSS.

**Финальная самопроверка — обязательна:**

```powershell
cd E:\Kimi\strategy\app3d
npx tsc -b --force
npm run build
npx vitest run
node scripts/verify-game.mjs
```

Затем временный скрипт `scripts/coder-verify-i2.mjs` (после — удалить): статический сервер
`dist/` внутри скрипта (образец — `verify-game.mjs`, строки 47–67);
`chromium.launch({ args: ["--use-gl=angle", "--use-angle=d3d11"] })`, viewport 1600×900; ошибки
консоли и `pageerror` — 0.

Клик по площадке — экранное расположение её центра считается в скрипте по камере из probe:

```js
// Проекция мировой точки (x, y, z) в экранные координаты. Камера: FOV 45, из точки cam смотрит
// на цель (target.x, 0, target.z). probe.x/z — цель камеры, probe.camX/Y/Z — позиция камеры.
function project(x, y, z, probe, W, H) {
  const sub = (a, b) => [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
  const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
  const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
  const norm = (a) => { const l = Math.hypot(a[0], a[1], a[2]); return [a[0] / l, a[1] / l, a[2] / l]; };
  const cam = [probe.camX, probe.camY, probe.camZ];
  const f = norm(sub([probe.x, 0, probe.z], cam));
  const r = norm(cross(f, [0, 1, 0]));
  const u = cross(r, f);
  const d = sub([x, y, z], cam);
  const depth = dot(d, f);
  const t = Math.tan((45 * Math.PI) / 360);
  return {
    x: ((dot(d, r) / (depth * t * (W / H))) + 1) / 2 * W,
    y: (1 - dot(d, u) / (depth * t)) / 2 * H,
  };
}
// Центр площадки: x = (col + 0.5) * 2 - 24, z = (row + 0.5) * 2 - 14, y = 0.
```

Кадры в `E:\Kimi\strategy\shots\I2\`:

1. `01-two-towers.png` — базовый вид: построены башни на площадках (4,1) и (6,1), идёт бой (~12-я секунда).
2. `02-tower-burst-1…6.png` — страница с `deviceScaleFactor: 2`, зум на башню (4,1): панорама
   `KeyA` 1100 мс, `KeyW` 450 мс, колесо `−120` три раза; вырезка `clip { x: 400, y: 150, width: 800, height: 600 }`;
   шесть кадров с интервалом 100 мс — поймать наведённую голову, вылет мазка, вспышку линзы и откат.
3. `03-death-burst-1…4.png` — та же камера: дождаться из probe `kills >= 1` (опрос каждые 30 мс)
   и снять четыре кадра с интервалом 80 мс — падение робота набок.
4. `04-hover-pad.png` — базовый вид, курсор над свободной площадкой (11,3): янтарный контур и кольцо дальности.
5. `05-denied.png` — после двух построек (кредиты 0) клик по свободной площадке: кадр сразу после
   клика (вспышка отказа 200 мс) — малиновый контур.

**Открыть каждый PNG инструментом read и посмотреть.** Проверить по списку:

- башня: ржавый корпус на тёмном основании, циановые обод и линза; голова повёрнута к врагам,
  три уса из верхушки; на башне нет малины и янтаря;
- в полёте видны светлые мазки от линзы к врагам; после попадания враг светлее обычного;
- убитый робот падает набок, его экран гаснет; упавшие исчезают, не остаются лежать;
- ховер площадки — янтарный контур шестиугольника, без сплошной заливки клетки; кольцо
  дальности — тонкий циановый круг; отказ — малиновая вспышка, башня не построена;
- числа HUD сходятся с probe (кредиты, башни, убито); после рестарта башен нет;
- нет чёрных коробов, «молока», пересвета; fps в бою 60.

Нашёл дефект — почини, прогони всё заново. Кадры в отчёте должны соответствовать финальному коду.

## 19. Отчёт КОД (формат ответа)

1. **Файлы:** созданные и изменённые — по одному.
2. **Проверки:** четыре команды — команда → итог, число тестов.
3. **Цифры:** draw calls и fps: титул, бой с башнями (число башен, врагов, снарядов при замере).
4. **Скриншоты:** список с тем, что реально видно на каждом.
5. **Отклонения от спеки:** с причиной; любые изменённые числа конфига — какие и почему.
6. **Нерешённое:** что не сделано или вызывает сомнения. Если какая-то часть §18 не закончена —
   назови её точно; недоделка, названная в отчёте, дешевле найденной на приёмке.

Если застрял на одном месте больше трёх попыток — остановись и опиши проблему.
