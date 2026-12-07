# M1 — Вертикальный срез под Three.js: декомпозиция

> Источники: `PLAN.md`, шаблон `app3d/` (boot/engine/state/input/storage/config/types, Home.tsx, verify-game.mjs). Решения D2–D6 и риски из Phaser-плана перенесены оркестратором; оригинал той декомпозиции — `app-phaser-m0/docs/m1-tasks.md` (архив, не используется).

---

## 0. Что даёт шаблон (не трогаем, строим поверх)

| Шаблонный модуль | Что даёт | Как используем в M1 |
|---|---|---|
| `engine.ts` — `GameLoop` | Fixed timestep 60 Гц, `MAX_FRAME=0.25` против спирали смерти, `render(alpha)` с интерполяцией | Вся логика в `update(1/60)`, весь рендер в `render(alpha)`. **Логика не читает позиции Mesh, Mesh не читает `performance.now()`.** |
| `state.ts` — `GameStateMachine` | `title → playing ⇄ paused → gameover → playing/title`, незаконные переходы бросают | TD-цикл кладём на неё 1:1. «Строительство/волна» — **под-состояние** внутри `playing` (см. D7), не новые состояния машины. |
| `input.ts` — `Input` | WASD-конвенции, `consumeAction(code)`, pointer buttons, тач, `dispose()` без утечек | Space = старт (verify!), Esc = пауза. Правый драг мыши уже даёт `yawDelta/pitchDelta` — используем для pan камеры (не для yaw, см. D5'). |
| `boot.ts` | Контракт `startGame/stopGame`, `preserveDrawingBuffer: true`, `__GAME_READY__`, `__gameProbe`, полный dispose | **Переписываем, но контракт сохраняем буквально** — иначе падает verify-game.mjs. |
| `storage.ts` | localStorage с тихим фолбэком | Рекорд волн (только это в M1). |
| `config.ts` | INPUT_CONFIG, QUALITY с авто-деградацией | Расширяем секциями TD: сетка, экономика, башни, враги, волны, свет. |
| `types.ts` | `Vec3`, `Pool<T extends Poolable>` | Пул из шаблона — основа пулов врагов/снарядов/эффектов. Расширяем `Poolable` до view-aware версии (см. D8). |

**Замечание оркестратору:** в `package.json` висит `phaser@3.90` и `lucide-react` — из пивота. Вынести в задачу чистки (T15), иначе тащим мусор в бандл.

---

## 1. Архитектурные решения

### D1' — Рендер-ядро 3D (заменяет D1 «Phaser + изометрия»)

**Один `WebGLRenderer`, одна сцена, три корня сцены:**

```
scene
├── worldRoot   (static)   — город, крыши, мостики, канал, сетка-призрак
├── actorRoot   (dynamic)  — враги, башни, снаряды, эффекты попаданий
└── lightRig    (fixed)    — ambient + directional (тени) + ≤6 PointLight
```

- `worldRoot` собирается один раз на входе в `playing` и **никогда не мутирует** в бою (кроме подсветки клеток — отдельный слой, см. D4'). Повторяющаяся геометрия города (парапеты, вентиляции, антенны, окна-неон) — `InstancedMesh` по семействам, не merge вручную: `InstancedMesh` даёт 1 draw call на семейство и не требует `BufferGeometryUtils`.
- `actorRoot` — все динамические сущности. Каждая сущность = один `THREE.Object3D`-корень из пула, у которого система меняет только `position/rotation/visible`. Дочерние меши (тело, голова, дуло) создаются **один раз при конструировании** из общих кэшированных геометрий/материалов.
- Кэш ресурсов: `world/assets.ts` — `getGeo(key)`, `getMat(key)` с Map-реестрами. **Запрещено** создавать `new THREE.*Geometry/Material` вне `assets.ts` — это единственная точка контроля GPU-аллокаций и dispose (критично для рестарта, R-3D-5).

### D2 — Путь: waypoints (перенос без изменений)

Путь — массив точек в **мировых координатах** с накопленной длиной. Враг хранит `distAlongPath: number`, а не индекс клетки — движение гладкое, клеточность пути видна только в редакторе карты.

```ts
// core/path.ts
export interface PathPoint { x: number; y: number; z: number }
export interface Path {
  readonly points: readonly PathPoint[];
  readonly cumulative: readonly number[]; // cumulative[i] = длина от старта до points[i]
  readonly totalLength: number;
}
/** Возвращает позицию на пути; пишет в out (ноль аллокаций). */
export function samplePath(path: Path, dist: number, out: { x: number; y: number; z: number; heading: number }): void;
```

`heading` (угол касательной в плоскости XZ) — для поворота робота по ходу движения. Поворот — через `Math.atan2`, лерп угла с ограничением скорости поворота из конфига.

### D3 — Сетка и маппинг на 3D-мир (новое, заменяет «тайлмап Phaser»)

**1 клетка = 2 м. Карта 24×14 клеток → мир 48×28 м, центр в (0,0,0).** Высоты: палуба крыши `y=0`, путь может иметь ярусы (мостики на `y=+3`), но **площадки под башни всегда на палубе** — иначе ломается picking и размещение.

```ts
// core/grid.ts
export const CELL = 2 as const; // метров
export interface GridCoord { col: number; row: number }
export function cellToWorld(c: GridCoord, out: Vec3): Vec3;   // центр клетки на палубе
export function worldToCell(x: number, z: number): GridCoord | null; // null вне поля

export type CellKind = "void" | "deck" | "path" | "pad" | "spawn" | "exit";
export interface LevelMap {
  readonly cols: number; readonly rows: number;
  readonly cells: readonly CellKind[]; // row-major, [row * cols + col]
  /** Ярус пути по точкам (для мостиков). Площадки — всегда y=0. */
  readonly path: Path;
  readonly pads: readonly GridCoord[]; // 12–16 площадок
  cellAt(c: GridCoord): CellKind; // "void" за границей
}
```

Карта M1 — **декларативный ASCII/строковый литерал в `world/level1.ts`** (`.`=void, `#`=deck, `~`=path, `P`=pad, `S`=spawn, `E`=exit + явный массив waypoints для ярусов). Парсится в `LevelMap` при загрузке уровня; валидация (путь непрерывен от S к E, площадок 12–16, площадки не на пути) — `assert`-функцией при загрузке, падаем громко в dev.

### D4' — Picking клеток мышью (заменяет «клик по изометрическому тайлу»)

**Не raycast по мешам города.** Raycast на одну невидимую `PlaneGeometry` палубы (`y=0`), точка пересечения → `worldToCell`. Дёшево (1 raycast на кадр pointermove, не на рендер-кадр), не зависит от плотности геометрии города и невозможно «промахнуться сквозь декор».

```ts
// world/picking.ts
export class GridPicker {
  constructor(camera: THREE.Camera, dom: HTMLElement);
  /** Raycast на плоскость палубы. Возвращает клетку под курсором или null. Пишет в переиспользуемый out. */
  pick(clientX: number, clientY: number, out: GridCoord): GridCoord | null;
  dispose(): void;
}
```

Подсветка: один `Mesh` (плоскость 2×2 м с emissive-материалом, `transparent`) — **hover-курсор клетки**, переставляется на `cellToWorld(pick)`. Отдельный `InstancedMesh` подсветки всех свободных площадок (включается, когда игрок выбрал башню к постройке). Цвета состояний (свободна/занята/запрещена) — через `instanceColor`, не через смену материала.

Клик по площадке → событие на шине. Конфликт с pan камеры: pan — только зажатая ПКМ/средняя кнопка с порогом драга > 5 px; клик — ЛКМ без драга. Это решает и «съедание» клика перетаскиванием.

### D5' — Камера (заменяет «фикс изометрия»)

Фиксированная перспектива: `pitch ≈ −50°` (смотрим вниз), `yaw` фиксирован, расстояние от цели ~28 м, `fov = 45`. Pan — смещение точки прицеливания по XZ (правый драг мыши от шаблонного `Input` + края экрана опционально — нет, **края экрана режем**: мешают HUD), zoom — колесо, дистанция 18–40 м, `zoom` меняет и `pitch` в коридоре −45…−55° (ближе = площе, читается сетка). Клампы границ карты.

```ts
// world/camera.ts
export class TDCamera {
  readonly camera: THREE.PerspectiveCamera;
  constructor(aspect: number);
  pan(dx: number, dz: number): void;   // уже в мировых единицах, с учётом zoom
  zoomBy(steps: number): void;          // колесо: ±1
  update(dt: number): void;             // сглаживание (lerp к целевой дистанции/точке)
  resize(aspect: number): void;
}
```

Pan-ввод: шаблонный `mousemove` даёт дельту при `e.buttons > 0` — отфильтровываем в `TDCamera`-адаптере только ПКМ (`buttons & 2`) и подавляем контекстное меню (`contextmenu` preventDefault на канвасе).

### D6 — Event bus, состояние, конфиги, пулы (перенос без изменений)

Шина, типизированная событиями из `types.ts`:

```ts
// core/events.ts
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
  | { t: "game_won" } | { t: "game_lost" };
export class EventBus {
  on<K extends GameEvent["t"]>(t: K, fn: (e: Extract<GameEvent, { t: K }>) => void): () => void;
  emit(e: GameEvent): void;
  clear(): void; // на рестарт
}
```

Системы не импортируют друг друга (правило из PLAN §6.2). UI подписывается на шину, а не поллит состояние. **Весь баланс в `config.ts`:** стоимость башни, урон, кд, дальность, HP/скорость врага, состав 3 волн, награды, жизни — у каждого числа комментарий «почему».

### D7 — Логика/рендер-разделение и под-состояния (уточнение под fixed timestep)

Логическое состояние полностью детерминировано в `update(1/60)` и живёт в плоских типах, **без ссылок на THREE**:

```ts
// game/types.ts (дополнение к шаблону)
export interface EnemyState {
  id: number; alive: boolean;
  hp: number; maxHp: number;
  distAlongPath: number;     // метры от спавна — единственная «позиция» логики
  speed: number; slowUntil: number;
  prevX: number; prevZ: number;  // позиция на прошлом шаге — для интерполяции
  curX: number; curZ: number;    // позиция на текущем шаге
}
export interface TowerState {
  id: number; alive: boolean; cell: GridCoord;
  cooldown: number;            // секунд до следующего выстрела
  targetId: number | -1;
}
export interface RunState {
  phase: "build" | "wave";     // под-состояние внутри GameState "playing"
  wave: number; credits: number; lives: number;
  spawnQueue: readonly SpawnEntry[]; spawnTimer: number;
}
```

Интерполяция: логика пишет `prev*`/`cur*` на каждом шаге; `render(alpha)` выставляет `mesh.position` по лерпу. Башни статичны — интерполировать нечего, кроме поворота дула к цели (поворот чисто визуальный, в render). Снаряды — логические (`distTravelled`), тоже интерполируются.

**Почему `prev/cur`, а не «рендер читает логическую позицию»:** при fixed timestep 60 Гц и мониторе 60 Гц разницы почти нет, но на 120/144 Гц без интерполяции движение дрожит. Дёшево, закладываем сразу.

### D8 — Акторы: параметрические модели (заменяет «спрайты»)

```ts
// actors/enemyView.ts
export interface ActorView {
  readonly root: THREE.Object3D;
  setPosition(x: number, y: number, z: number): void;
  setHeading(rad: number): void;
  setVisible(v: boolean): void;
  /** Вспышка получения урона: emissive pulse, время от lastTime рендера, без таймеров/аллокаций. */
  flash(): void;
}
export function createEnemyView(): ActorView;   // собирает из кэшированных примитивов
```

Правила для Кодера:

1. Все геометрии и материалы — **только через `world/assets.ts`** (разделяемые между экземплярами). Исключение: материал с индивидуальным emissive-пульсом врага — клонируется **один раз при создании вью**, дальше мутируется `emissiveIntensity`.
2. Робот M1: корпус `BoxGeometry`, голова `BoxGeometry` меньше с emissive-«глазом», 2 ноги-цилиндра, суммарно ≤5 мешей на вью. «Анимация» шага — синусный покачивание ног по `distAlongPath` в render (без состояния, без твинов).
3. Башня M1: основание-цилиндр + поворотная башенка с дулом. Дуло крутится к цели в render.
4. Снаряд: один `InstancedMesh` на все снаряды (светящаяся сфера/капсула), матрицы обновляются в render из логических снарядов. Это сразу закрывает draw call бюджет по снарядам.
5. Эффекты попаданий/смерти в M1 — **не частицы**, а масштабно-прозрачный «pop» (scale вниз + fade) на вью врага + короткая вспышка. Частицы — M3. Это нулевой риск по аллокациям и свету.

### D9 — Свет, туман, неон (бюджет)

| Источник | Кол-во | Тени |
|---|---|---|
| `AmbientLight` (холодный, сине-серый) | 1 | — |
| `DirectionalLight` («луна», лавандовый) | 1 | да, одна shadow-камера 2048², статичная (`autoUpdate=false`, обновление раз на смену уровня) |
| `PointLight` неоновые акценты (канал, 2–3 вывески) | ≤4 | нет |
| **Итого** | **≤6** | 1 теневой источник |

Неон — `MeshStandardMaterial` с `emissive` + `emissiveIntensity`, плюс `scene.fog = new THREE.Fog(0x0b0e12, 30, 90)` для глубины (заодно прячет край карты). Без `UnrealBloomPass` в M1 (postprocessing — риск производительности и ещё один рендер-пасс; bloom — M3 кандидат). `renderer.toneMapping = ACESFilmicToneMapping` — чтобы emissive не выгорал.

### D10 — UI поверх WebGL: DOM overlay (заменяет «Phaser UI»)

Весь HUD — **HTML в `#ui-overlay` из шаблонного Home.tsx** (pointer-events: none на контейнере, auto на кнопках). Кириллица бесплатна, верстаем Flexbox, никакого текста в Three.js (TextGeometry/текстуры канваса — лишний GPU-риск и морока с переносами русских строк). UI-слой — тонкий модуль `ui/hud.ts`: подписан на EventBus, мутирует DOM напрямую (без React-стейта в горячем пути — React только монтирует оболочку; обновление текста раз в событие, не каждый кадр).

```ts
// ui/hud.ts
export class Hud {
  constructor(root: HTMLElement, bus: EventBus, cmds: UiCommands);
  showTitle(): void; showPlaying(): void; showGameOver(win: boolean): void; showPause(): void;
  dispose(): void;
}
export interface UiCommands {
  startGame(): void; buildTowerAtSelected(): void; selectTowerToBuild(): void;
  nextWave(): void; restart(): void; resume(): void;
}
```

Кнопка «Следующая волна» в фазе `build`, панель: кредиты / жизни / волна N из 3 / кнопка башни с ценой. Всё на русском.

---

## 2. Задачи M1

Объёмы в условных единицах: S ≈ полдня, M ≈ день, L ≈ 2 дня (для Кодера).

| # | Задача | Зависимости | Файлы | Критерий приёмки | Объём |
|---|---|---|---|---|---|
| T1 | Ядро данных: типы TD, event bus, сетка/путь | — | `game/types.ts` (доп.), `core/events.ts`, `core/grid.ts`, `core/path.ts` | `tsc --noEmit` зелёный; юнит-смоук (vitest): `worldToCell∘cellToWorld = id`, `samplePath` монотонен, конец пути = `totalLength` | M |
| T2 | Карта уровня 1: декларативный лейаут + валидация | T1 | `world/level1.ts` | 24×14, путь-змейка ≥3 поворота с одним ярусом (мостик), 12–16 площадок, валидатор падает на порожней карте и проходит на level1 | S |
| T3 | Ресурсный кэш + dispose-реестр | — | `world/assets.ts` | Все geo/mat создаются через реестр; `disposeAll()` выгружает всё; повторный `getGeo` не аллоцирует | S |
| T4 | Мир: город из примитивов, InstancedMesh-декор, свет/туман по D9 | T2, T3 | `world/city.ts`, `world/scene.ts` | Сцена рендерит карту по референсу-духу (крыши/парапеты/канал-неон/мостик); `renderer.info.render.calls ≤ 25` на пустой карте; туман скрывает край | L |
| T5 | Камера TDCamera: pan ПКМ, zoom колесом, клампы | — | `world/camera.ts` | Карта полностью в кадре при старте; pan/zoom плавные, не выводят за пределы; ЛКМ не двигает камеру | M |
| T6 | Picking + подсветка клеток | T2, T5 | `world/picking.ts`, `world/highlight.ts` | Ховер подсвечивает клетку; в режиме постройки светятся все свободные площадки; клик после драга ПКМ не засчитывается; pick за пределами — null | M |
| T7 | Состояние забега + экономика + state machine | T1 | `game/runState.ts`, `game/config.ts` (секции TD) | Покупка башни списывает кредиты, отказ при нехватке; `lives=0` → `game_lost`; переходы машины состояний законны (Space: title→playing — контракт verify!) | M |
| T8 | Враги: пул, движение по пути, HP, утечка | T1, T2 | `systems/enemies.ts`, `actors/enemyView.ts` | 10 врагов проходят путь без аллокаций (проверка: `performance.memory` не растёт после прогрева в Chrome), интерполяция на 144 Гц без дрожания, утечка снимает жизнь и эмитит событие | L |
| T9 | Башня: размещение, поиск цели, стрельба, снаряды InstancedMesh | T7, T8 | `systems/towers.ts`, `actors/towerView.ts`, `actors/projectiles.ts` | Башня ставится только на свободную площадку, бьёт первого в радиусе, снаряды долетают и наносят урон; kill → награда; все снаряды — 1 draw call | L |
| T10 | Волны: спавнер, 3 волны, победа | T8, T9 | `systems/waves.ts`, `game/config.ts` (волны) | Волна стартует по кнопке, спавн с интервалом из конфига; после 3-й зачищенной волны — `game_won`; состав волн растёт по HP/количеству | M |
| T11 | HUD на русском (DOM overlay) + титул/пауза/gameover | T7, T10 | `ui/hud.ts`, `pages/Home.tsx` (разметка), стили | Титул «Space — начать», HUD: кредиты/жизни/волна/кнопки, экраны победы и поражения с рестартом; кириллица без tofu; DOM не дёргается каждый кадр (только по событиям) | M |
| T12 | Сборка boot: оркестрация сессии, рестарт, полный dispose | T3–T11 | `game/boot.ts` (переписать) | Рестарт из gameover: GC-чисто — `renderer.info.memory.geometries/textures` возвращаются к стартовым после 2 рестартов; `__GAME_READY__` и `__gameProbe` на месте | L |
| T13 | Адаптация verify-game.mjs под TD | T12 | `scripts/verify-game.mjs`, `game/boot.ts` (probe) | Скрипт зелёный: title-скриншот нечёрный, Space стартует, `__gameProbe` возвращает координаты камеры-цели (W/S pan вверх/вниз = dz с нужным знаком — обновить assertions под pan), пауза по Esc, ноль console-ошибок | M |
| T14 | Перформанс-проход: бюджет 150 сущностей | T8–T10 | `game/config.ts` (QUALITY), точечно | Стресс-режим (debug-флаг `?stress=1`: спавн 150 врагов): 60 fps на целевой машине, ≤100 draw calls, ноль аллокаций в update (замер через `renderer.info` + Performance API, отчёт в docs) | M |
| T15 | Чистка шаблона + финальный прогон | все | `package.json`, `docs/m1-tasks.md` (этот файл), `CREDITS.md` | Удалён `phaser` (и `lucide-react`, если не используется HUD-ом); `npm run build` и `npm run verify` зелёные; `verification-shots/` удалён из поставки; полный цикл руками: титул → 3 волны → победа и поражение → рестарт ×3 | S |

**Критический путь:** T1 → T2 → T7 → T8 → T9 → T10 → T12 → T13 → T15. Это и есть минимальная цепочка «играбельно end-to-end».

**Параллелится (разные файловые домены):**
- T4 (world/city) ∥ T7+T8 (логика) — после T2; город чисто визуальный, логике нужны только `LevelMap`.
- T5, T6 ∥ T8/T9.
- T11 (ui/) ∥ T10, стыковка через `UiCommands`/`EventBus` — контракт фиксируется в T1.
- T3 — разблокирует T4 и вью-акторов; сделать в первый день, дёшево.

**Рекомендуемый порядок волн работ:** волна А: T1, T3 → волна Б: T2, T4, T5 → волна В: T6, T7, T8 → волна Г: T9, T10, T11 → волна Д: T12, T13 → волна Е: T14, T15.

---

## 3. Риски M1 под 3D

Сохраняемые из Phaser-плана (по описанию): R2–R8 (баланс волн, скоуп-крип, регрессии state machine и пр.) — нумерацию сверить с оригиналом, если найдётся. Ниже — **новые 3D-риски**, продолжаю нумерацию.

| # | Риск | Вероятность / удар | Снятие |
|---|---|---|---|
| R-3D-1 | **Draw calls города.** Город из сотен примитивов = сотни draw calls, бюджет 100 сгорит на пустой карте. | Высокая / высокий | Жёсткое правило: повторы — только `InstancedMesh` (парапеты, окна, вентиляции); уникальные крыши — ≤10 боксов каждая. Приёмка T4: ≤25 calls на пустой карте, бюджет на игру ≤100 с запасом ×2. Метрика в CI-прогоне — `renderer.info` через probe. |
| R-3D-2 | **Свет и тени.** Каждый PointLight с тенями — 6 рендер-пассов; SwiftShader в verify ляжет, слабые GPU просядут. | Средняя / высокий | D9: тени только у 1 directional, `autoUpdate=false`; неон — emissive, не свет. Лимит 6 источников проверяется ассертом при сборке сцены. Bloom запрещён в M1. |
| R-3D-3 | **Picking сквозь декор.** Raycast по мешам города ловит антенну вместо клетки; просадка при плотной сцене. | Средняя / средний | D4': raycast только на одну невидимую плоскость палубы, O(1). Клик/драг разрулены порогом 5 px и кнопками (ЛКМ — выбор, ПКМ — pan). |
| R-3D-4 | **Дрейф dt / двойная скорость.** Смешение `dt` апдейта и `performance.now()` в рендере; движение по пути в «пикселях на кадр». | Средняя / высокий | Единый закон: логика читает только аргумент `dt=1/60`, позиции в метрах и секундах; рендер — только лерп `prev→cur` по `alpha`. Запрет прямых `Date.now()/performance.now()` в `systems/` и `actors/` (линт-ревью, T14 — смоук на 144 Гц). |
| R-3D-5 | **Утечка GPU при рестарте.** Недиспоузнутые геометрии/материалы/рендерер → после 5–10 рестартов вкладка умирает. StrictMode двойной монт усугубляет. | Высокая / высокий | Все ресурсы через `assets.ts` с `disposeAll()`; `stopGame()` в новом boot вызывает dispose сессии до конца (шаблонный образец — эталон). Приёмка T12: `renderer.info.memory` не растёт после 2 рестартов. Пулы не растут выше конфиг-потолка (exhausted → `null`, как в шаблоне). |
| R-3D-6 | **Кириллица в UI.** Текст в Three.js (текстуры/TextGeometry) — tofu, кернинг, переносы, GPU-память. | Средняя (если полезть в 3D-текст) / средний | D10: весь текст — DOM overlay. В WebGL-тексте запрещено вообще, включая «красивые» 3D-таблички на титуле — M1 обходится HTML. |
| R-3D-7 | **Headless-verify и WebGL.** SwiftShader медленный; тесты на таймингах флакают. | Средняя / средний | verify-game.mjs уже умеет `preserveDrawingBuffer` и `__GAME_READY__` — контракт сохраняем, тайминги в тестах только через ожидание флага, не через слипы (кроме шаблонных). Direction-assertions переписываем под pan камеры (T13), а не выкидываем. |
| R-3D-8 | **Просадка на 150 сущностях** из-за per-instance обновления матриц / смены материалов. | Средняя / средний | Снаряды и эффекты — InstancedMesh с буферами, обновляемыми целиком (`instanceMatrix.needsUpdate` раз в кадр, не на элемент); `frustumCulled=false` у instanced-пулов (иначе исчезают). Ноль аллокаций: враги/снаряды/вью — пулы из шаблонного `Pool`, потолки в конфиге. Стресс-режим T14 — обязательная приёмка. |
| R-3D-9 | **React в горячем пути.** HUD на React-стейте с частыми апдейтами → ререндеры каждый кадр. | Средняя / низкий | React монтирует оболочку один раз; HUD мутирует DOM по событиям шины (D10). Канвас и оверлей — шаблонные, без изменений иерархии. |

---

## 4. Если горит: порядок резки

Режем строго сверху вниз, каждый срез оставляет игру играбельной:

1. **Ярусы пути / мостик** — путь становится плоским (`y=0` везде), мостик остаётся декором. Экономит T2/T8/T4, ничего не ломает.
2. **Pan камеры** — остаётся только zoom к центру карты (или фикс-кадр целиком). T5 схлопывается до S, T13 упрощается.
3. **Декор города** — город = палуба + парапет + канал-неон + туман. InstancedMesh-декор (вентиляции, антенны) выкидываем; draw calls перестают быть риском вообще.
4. **Стресс-прогон T14 до smoke** — замеряем только draw calls и аллокации на 3 волнах, без 150-врагового сценария (риск R-3D-8 остаётся открытым, фиксируем в docs как известный).
5. **Вспышки/«pop»-эффекты** — смерть врага = мгновенное исчезновение. Уродливо, но честно.
6. **Плавный поворот робота по heading** — мгновенный поворот на waypoints.

**Не резать никогда:**

- Полный цикл титул → 3 волны → победа/поражение → рестарт (это определение M1).
- Экономика (кредиты за убийства, стоимость башни, жизни) — без неё это не TD.
- Башня реально стреляет и убивает (не чит-килл по таймеру).
- Контракты шаблона: `__GAME_READY__`, `__gameProbe`, Space-старт, зелёный `verify-game.mjs`, `tsc --noEmit`.
- Полный dispose при рестарте (R-3D-5) — игра, умирающая после третьего рестарта, не является вертикальным срезом.
- Ноль аллокаций в `update` — это архитектурный инвариант, а не полировка.
- Весь текст на русском.

---

**Замечания оркестратору (не для Кодера):** (1) `app-phaser-m0/` в рабочей папке не найден — старую декомпозицию восстановить не смог, D2–D6 перенесены по твоему пересказу; (2) `phaser` всё ещё в зависимостях `app3d/package.json` — вынесено в T15; (3) T13 требует решения, что считать «направлением» в direction-assertions (предлагаю: W/S pan камеры вдоль оси взгляда) — зафиксировано в задаче, но финальное слово за тобой.