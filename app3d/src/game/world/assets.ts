/**
 * world/assets.ts — единая точка создания GPU-ресурсов (геометрии и материалы), D1'/R-3D-5.
 *
 * ЗАПРЕЩЕНО создавать `new THREE.*Geometry` / `new THREE.*Material` вне этого файла:
 * кэш гарантирует, что повторный запрос не аллоцирует, а disposeAll() выгружает всё
 * при рестарте сессии — иначе после 5–10 рестартов вкладка умирает от утечки GPU.
 *
 * Ключи — строки-семейства ("deck", "parapet", ...). Вариации — через instanceColor
 * у InstancedMesh или через cloneMaterial() у конкретного вью, а не через новые ключи.
 */

import * as THREE from "three";
import { mergeGeometries } from "three/addons/utils/BufferGeometryUtils.js";
import {
  AMBIENT_CONFIG,
  BOAT_CONFIG,
  CAT_CONFIG,
  DECAL_CONFIG,
  ENEMY_CONFIG,
  MARKER_CONFIG,
  MATERIAL_CONFIG,
  PALETTE,
  PLANT_CONFIG,
  PROJECTILE_CONFIG,
  SOUTH_WALL_CONFIG,
  STEAM_CONFIG,
  TEXTURE_CONFIG,
  TOWER_CONFIG,
  TV_CONFIG,
  WATER_CONFIG,
  WIRE_CONFIG,
} from "../config";
// PNG-ассеты — через vite ?url: dev отдаёт из корня проекта, build эмитит в dist/assets.
import deckConcreteUrl from "../../../assets/textures/deck-concrete.png?url";
import wallRustUrl from "../../../assets/textures/wall-rust.png?url";
import walkwayWoodUrl from "../../../assets/textures/walkway-wood.png?url";
import signRobotUrl from "../../../assets/signs/sign-robot-front.png?url";
import signRamenUrl from "../../../assets/signs/sign-ramen-front.png?url";
import signCatUrl from "../../../assets/signs/sign-cat-front.png?url";

type GeoFactory = () => THREE.BufferGeometry;
type MatFactory = () => THREE.Material;
type TexFactory = () => THREE.Texture;

const geoCache = new Map<string, THREE.BufferGeometry>();
const matCache = new Map<string, THREE.Material>();
const texCache = new Map<string, THREE.Texture>();

/** Реестр фабрик геометрий: ключ → ленивое создание. */
const GEO: Record<string, GeoFactory> = {
  /** Единичный бокс 1×1×1 — масштабируется матрицами инстансов под любые короба города. */
  box: () => new THREE.BoxGeometry(1, 1, 1),
  /** Вода канала и ховер-клетка: плоскость 1×1, повёрнута в XZ; масштаб — у меша. */
  plane: () => {
    const g = new THREE.PlaneGeometry(1, 1);
    g.rotateX(-Math.PI / 2);
    return g;
  },
  /** Вертикальная плоскость 1×1 (смотрит в +z): окна фасадов, лицевые панели. */
  wallPlane: () => new THREE.PlaneGeometry(1, 1),
  /**
   * Единичный цилиндр r=1, h=1 вдоль Y (8 сегментов — экономия, арт §4.7).
   * Масштаб инстанса: (радиус, длина, радиус); повороты — кватернионом инстанса.
   */
  cyl: () => new THREE.CylinderGeometry(1, 1, 1, 8),
  /**
   * Единичный конус r=1, h=1 (7 граней — экономия): листья кашпо, зонты грибов,
   * тарелки антенн (Л4). Масштаб инстанса: (радиус, высота, радиус).
   */
  cone: () => new THREE.ConeGeometry(1, 1, 7),
  /** Единичная сфера r=1 (6×4 сегмента): лампочки гирлянд Л4 — на r 0.03 грани не видны. */
  bulb: () => new THREE.SphereGeometry(1, 6, 4),
  /** Восьмиугольный контур маркера площадки (решение владельца после спеки А3:
   *  шестиугольник → восьмиугольник), плоский в XZ. */
  padRing: () => {
    const g = new THREE.RingGeometry(MARKER_CONFIG.RING_INNER, MARKER_CONFIG.RING_OUTER, 8);
    g.rotateX(-Math.PI / 2);
    return g;
  },
  /** Восьмиугольная заливка маркера площадки (сегменты согласованы с контуром), плоская в XZ. */
  padFill: () => {
    const g = new THREE.CircleGeometry(MARKER_CONFIG.FILL_RADIUS, 8);
    g.rotateX(-Math.PI / 2);
    return g;
  },
  /**
   * Обод-кольцо башни (И2, арт §5.1): торус радиуса RING с трубкой RING.tube,
   * горизонтально на корпусе.
   */
  towerRing: () => {
    const g = new THREE.TorusGeometry(
      TOWER_CONFIG.VIEW.RING.radius,
      TOWER_CONFIG.VIEW.RING.tube,
      8,
      24,
    );
    g.rotateX(Math.PI / 2); // торус по умолчанию в XY — кладём горизонтально
    return g;
  },
  /** Линза башни (И2): единичная сфера — радиус задаёт масштаб инстанса. */
  lens: () => new THREE.SphereGeometry(1, 12, 8),
  /** Снаряд «мазок» (И2, арт §5.3): капсюль осью вдоль Y, ориентирует инстанс. */
  capsule: () =>
    new THREE.CapsuleGeometry(
      PROJECTILE_CONFIG.VIEW.radius,
      PROJECTILE_CONFIG.VIEW.length,
      4,
      8,
    ),
  /** Кольцо дальности башни (И2, арт §6): тонкое кольцо r≈1 в XZ, масштаб — радиус дальности. */
  rangeRing: () => {
    const g = new THREE.RingGeometry(0.97, 1.0, 64);
    g.rotateX(-Math.PI / 2);
    return g;
  },
  /** Лодка (А3 §4.5): слитые корпус+будка (дерево) — расстановка world.ts. */
  boat: () => makeBoatGeometry(),
  /** Рыжий кот (А3 §4.6): слитая геометрия с вершинными цветами — 1 меш. */
  cat: () => makeCatGeometry(),
};

/** Реестр фабрик материалов. Все параметры — из MATERIAL_CONFIG (арт §3.1). */
const MAT: Record<string, MatFactory> = {
  /**
   * Палубы крыш — бетонная текстура (Л3). color — приглушающий мультипликатор
   * (TEXTURE_CONFIG.ALBEDO_TONE), instanceColor несёт только лёгкую тоновую вариацию
   * (урок Л1: полный цвет и там, и там перемножается в чёрное).
   * Тайлинг — «бесплатный»: инстанс-боксы имеют UV 0–1 на грань, плита 2 м = 1 текстура.
   */
  deck: () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE),
      map: getTex("deckConcrete"),
      metalness: MATERIAL_CONFIG.ROOF.metalness,
      roughness: MATERIAL_CONFIG.ROOF.roughness,
    }),
  /** Ржавый металл — парапеты, трубы, рамы вывесок (Л3: текстура ржавчины). */
  rust: () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE),
      map: getTex("wallRust"),
      metalness: MATERIAL_CONFIG.RUST.metalness,
      roughness: MATERIAL_CONFIG.RUST.roughness,
    }),
  /** Мокрое дерево — доски мостиков (Л3: текстура досок). */
  wood: () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE),
      map: getTex("walkwayWood"),
      metalness: MATERIAL_CONFIG.WOOD.metalness,
      roughness: MATERIAL_CONFIG.WOOD.roughness,
    }),
  /**
   * Вода канала (арт §4.8): тёмная глубина + emissiveMap «рябь+отражения».
   * emissive — БЕЛЫЙ-мультипликатор: цвета полос уже в текстуре (см. «deck» выше,
   * то же правило против двойного перемножения). Скролл offset — Л5.
   */
  water: () =>
    new THREE.MeshStandardMaterial({
      color: PALETTE.water,
      metalness: MATERIAL_CONFIG.WATER.metalness,
      roughness: MATERIAL_CONFIG.WATER.roughness,
      emissive: 0xffffff,
      emissiveMap: getTex("waterRipple"),
      emissiveIntensity: MATERIAL_CONFIG.WATER.emissiveIntensity,
    }),
  /**
   * Стены корпусов (арт §4.1): текстура ржавчины + приглушающий color; тоновая вариация
   * «по корпусам» — лёгким instanceColor около белого (урок Л1 — не перемножать полный цвет).
   */
  bldgWall: () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE),
      map: getTex("wallRust"),
      metalness: MATERIAL_CONFIG.WALL.metalness,
      roughness: MATERIAL_CONFIG.WALL.roughness,
    }),
  /** Фасад «кирпич» (А1 §6): канва-кладка, белый-мультипликатор, те же PBR, что у bldgWall. */
  facadeBrick: () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE),
      map: getTex("facadeBrick"),
      metalness: MATERIAL_CONFIG.WALL.metalness,
      roughness: MATERIAL_CONFIG.WALL.roughness,
    }),
  /** Фасад «гофра» (А1 §6): канва-гофрированный ржавый лист, белый-мультипликатор. */
  facadeCorrugated: () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE, TEXTURE_CONFIG.ALBEDO_TONE),
      map: getTex("facadeCorrugated"),
      metalness: MATERIAL_CONFIG.WALL.metalness,
      roughness: MATERIAL_CONFIG.WALL.roughness,
    }),
  /**
   * Полотно южного фасада «заброшенный город» (А2.1 §4.2): уникальная канва
   * southFacade, белый-мультипликатор ×1.1 (стена ближе к камере — чуть ярче
   * дальних фасадов), те же metalness/roughness, что у фасадов.
   */
  southFacade: () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(
        TEXTURE_CONFIG.ALBEDO_TONE * 1.25,
        TEXTURE_CONFIG.ALBEDO_TONE * 1.25,
        TEXTURE_CONFIG.ALBEDO_TONE * 1.25,
      ),
      map: getTex("southFacade"),
      metalness: MATERIAL_CONFIG.WALL.metalness,
      roughness: MATERIAL_CONFIG.WALL.roughness,
    }),
  /**
   * Полоса «нижний этаж» (А2.1 §4.3): тёмная канва под основным полотном —
   * ×0.85 ALBEDO_TONE: ниже — темнее (перспектива «улица внизу»).
   */
  southFacadeTier: () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(
        TEXTURE_CONFIG.ALBEDO_TONE * 0.85,
        TEXTURE_CONFIG.ALBEDO_TONE * 0.85,
        TEXTURE_CONFIG.ALBEDO_TONE * 0.85,
      ),
      map: getTex("southFacadeTier"),
      metalness: MATERIAL_CONFIG.WALL.metalness,
      roughness: MATERIAL_CONFIG.WALL.roughness,
    }),
  /**
   * Окна корпусов: unlit (исключение — «окна светятся сами», арт §4.1).
   * Белый-мультипликатор: янтарь/темнота окна — через instanceColor.
   */
  window: () => new THREE.MeshBasicMaterial({ color: 0xffffff }),
  /**
   * Настил пути врагов (Л3: текстура досок). Множитель выше общего ALBEDO_TONE:
   * тёплая лента обязана читаться за 0.2 с (критерий), тёмная текстура дерева
   * при 0.72 тонула на фоне бетона (скриншоты Л3).
   */
  pathWalk: () =>
    new THREE.MeshStandardMaterial({
      color: new THREE.Color(
        TEXTURE_CONFIG.ALBEDO_TONE * 1.15,
        TEXTURE_CONFIG.ALBEDO_TONE * 1.05,
        TEXTURE_CONFIG.ALBEDO_TONE * 0.95,
      ),
      map: getTex("walkwayWood"),
      metalness: 0.0,
      roughness: MATERIAL_CONFIG.WOOD.roughness,
    }),
  /** Силуэты дальнего города: темнее поля, уходят в туман. */
  backdrop: () =>
    new THREE.MeshStandardMaterial({
      color: PALETTE.abyss,
      metalness: 0.0,
      roughness: 0.95,
    }),
  /**
   * Панель вывески, янтарь «рамэн» (Л3): утверждённый фронтальный PNG как map + emissiveMap
   * (арт §4.5). emissive белый-мультипликатор: цвета глифов уже в текстуре (урок Л1).
   * UV бокса-панели подготовлены в Л2 — фронтальная грань получает текстуру без правок.
   */
  signAmber: () =>
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: getTex("signRamen"),
      metalness: 0.0,
      roughness: 0.4,
      emissive: 0xffffff,
      emissiveMap: getTex("signRamen"),
      emissiveIntensity: MATERIAL_CONFIG.SIGN_EMISSIVE,
    }),
  /** Панель вывески, циан «робот» (см. signAmber). */
  signCyan: () =>
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: getTex("signRobot"),
      metalness: 0.0,
      roughness: 0.4,
      emissive: 0xffffff,
      emissiveMap: getTex("signRobot"),
      emissiveIntensity: MATERIAL_CONFIG.SIGN_EMISSIVE,
    }),
  /** Панель вывески, малина «кот» — одна, у входа врагов (см. signAmber). */
  signMagenta: () =>
    new THREE.MeshStandardMaterial({
      color: 0xffffff,
      map: getTex("signCat"),
      metalness: 0.0,
      roughness: 0.4,
      emissive: 0xffffff,
      emissiveMap: getTex("signCat"),
      emissiveIntensity: MATERIAL_CONFIG.SIGN_EMISSIVE,
    }),
  /**
   * Контур маркера площадки: unlit (исключение из §3.1, арт §6).
   * Пульс и ВСЕ состояния (И2: свободна/ховер/занята/отказ) — через instanceColor,
   * поэтому материал белый-мультипликатор (урок Л1: цвет в одном месте, не двоить).
   */
  markerRing: () =>
    new THREE.MeshBasicMaterial({
      color: 0xffffff,
      transparent: true,
      depthWrite: false, // маркер «висит» над кровлей, не залипает (арт §6)
    }),
  /**
   * Маркер выхода (И2): был на markerRing — тот стал белым-мультипликатором, а выход
   * обязан остаться циановым без инстансов. Копия прежнего цианового материала.
   */
  exitMarker: () =>
    new THREE.MeshBasicMaterial({
      color: PALETTE.neonCyan,
      transparent: true,
      depthWrite: false,
    }),
  /** Заливка маркера площадки: та же циан, постоянная низкая opacity. */
  markerFill: () =>
    new THREE.MeshBasicMaterial({
      color: PALETTE.neonCyan,
      transparent: true,
      opacity: MARKER_CONFIG.FILL_OPACITY,
      depthWrite: false,
    }),
  /** Кольцо дальности башни (И2, арт §6): циановый контур, полупрозрачный, без depth-залипания. */
  rangeRing: () =>
    new THREE.MeshBasicMaterial({
      color: PALETTE.neonCyan,
      transparent: true,
      opacity: MARKER_CONFIG.RANGE_RING_OPACITY,
      depthWrite: false,
    }),
  /** Маркер спавна: малина — отсюда приходят враги (фракционный цвет). */
  spawnMarker: () =>
    new THREE.MeshBasicMaterial({
      color: PALETTE.neonMagenta,
      transparent: true,
      opacity: 0.85,
      depthWrite: false,
    }),
  /**
   * Корпус врага (И1, арт §5.2): тёмная жесть #2A2E33, металлическая — «ржавый робот»
   * читается силуэтом на фоне настила. Цвет инстанса — белый (урок Л1).
   */
  enemyBody: () =>
    new THREE.MeshStandardMaterial({
      color: PALETTE.roof,
      metalness: 0.6,
      roughness: 0.5,
    }),
  /**
   * Экран-лицо врага (И1, арт §5.2): unlit — светится сам (исключение из §3.1, как окна).
   * Малина и «помехи» уже в канва-текстуре enemyFace; instanceColor несёт яркость
   * (SCREEN_GLOW > 1), материал остаётся белым-мультипликатором.
   */
  enemyScreen: () => new THREE.MeshBasicMaterial({ color: 0xffffff, map: getTex("enemyFace") }),
  /** Наконечник антенны врага (И1): unlit, цвет целиком даёт instanceColor (малина × TIP_GLOW). */
  enemyGlow: () => new THREE.MeshBasicMaterial({ color: 0xffffff }),
  /**
   * Шар тёплого фонарика (А1 §5): unlit, цвет целиком в instanceColor —
   * янтарь × LANTERN_CONFIG.glow; «фонарик» без источника света (D9).
   */
  lanternGlow: () => new THREE.MeshBasicMaterial({ color: 0xffffff }),
  /**
   * «Живые» огни окон южного полотна (А2.1 §4.2): unlit, instanceColor —
   * янтарь × GLOW_TINT. Квады встают в ячейки канвы (southWindowCellCenter).
   */
  southWindowGlow: () => new THREE.MeshBasicMaterial({ color: 0xffffff }),
  /**
   * Экран ЭЛТ-телевизора (А3 §4.2): unlit, цвет — вершинные цвета слитой
   * геометрии makeTvScreensGeometry (проба А3e: instanceColor на InstancedMesh
   * в этой сборке не применился — экраны рендерились цветом материала).
   */
  tvScreen: () => new THREE.MeshBasicMaterial({ color: 0xffffff, vertexColors: true }),
  /** Кот (А3 §4.6): Standard с вершинными цветами слитой геометрии makeCatGeometry. */
  catFur: () =>
    new THREE.MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.9,
      metalness: 0.0,
    }),
  /**
   * Корпус/будка лодки (А3 §4.5): РЖАВОЕ дерево rust (тёмное wood тонул в тени
   * южного свеса и на тёмной воде; рыжий читается силуэтом на изумрудной воде).
   */
  boatWood: () =>
    new THREE.MeshStandardMaterial({
      color: 0xff5500,
      emissive: 0xff5500,
      emissiveIntensity: 2,
      roughness: 0.55,
      metalness: 0.05,
    }),
  /**
   * Декали (А2 §4.4–4.5): transparent-квады на 0.02 м от поверхности, depthWrite off.
   * Ржавчина/мох/плющ/пятна поля — Standard (принимают свет), трафарет кошки —
   * Basic (неоновый трафарет, цвет через instanceColor). Тексты в канвах запрещены.
   */
  decalRust: () =>
    new THREE.MeshStandardMaterial({
      map: getTex("decalRust"),
      transparent: true,
      depthWrite: false,
      roughness: 0.9,
      metalness: 0.1,
    }),
  decalMoss: () =>
    new THREE.MeshStandardMaterial({
      map: getTex("decalMoss"),
      transparent: true,
      depthWrite: false,
      roughness: 0.95,
      metalness: 0.0,
    }),
  decalCat: () =>
    new THREE.MeshBasicMaterial({
      map: getTex("decalCat"),
      transparent: true,
      depthWrite: false,
    }),
  decalIvy: () =>
    new THREE.MeshStandardMaterial({
      map: getTex("decalIvy"),
      transparent: true,
      depthWrite: false,
      roughness: 0.9,
      metalness: 0.0,
    }),
  decalDeck: () =>
    new THREE.MeshStandardMaterial({
      map: getTex("decalDeck"),
      transparent: true,
      opacity: 0.25, // верх спеки А2 §4.5: пятна читаются, маршрут не спорит
      depthWrite: false,
      roughness: 1.0,
      metalness: 0.0,
    }),
  /**
   * Контактная тень врага (И1, арт §5.2): тёмное пятно под ногами — статичная теневая
   * карта движущихся не рисует. depthWrite off: пятно не спорит с настилом за depth.
   */
  enemyShadow: () =>
    new THREE.MeshBasicMaterial({
      color: PALETTE.abyss,
      transparent: true,
      opacity: ENEMY_CONFIG.VIEW.SHADOW.opacity,
      depthWrite: false,
    }),
  /**
   * Сталь башни (И2, арт §5.1): тёмная жесть — основание, мачта, усы.
   * Цвет инстанса — белый (урок Л1).
   */
  towerSteel: () =>
    new THREE.MeshStandardMaterial({
      color: PALETTE.roof,
      metalness: 0.7,
      roughness: 0.4,
    }),
  /**
   * Неоновые части башни (И2, арт §5.1): линза и обод. Цвет целиком в instanceColor
   * (циан × яркость покоя / вспышки выстрела) — материал белый-мультипликатор.
   */
  towerGlow: () => new THREE.MeshBasicMaterial({ color: 0xffffff }),
  /**
   * Снаряд «мазок довода» (И2, арт §5.3): unlit-ядро #FFF3D6, additive — мазок
   * светится сам, глубину не пишет (не спорит с неоном на пересечениях).
   */
  projectile: () =>
    new THREE.MeshBasicMaterial({
      color: PALETTE.neonCore,
      transparent: true,
      blending: THREE.AdditiveBlending,
      depthWrite: false,
    }),
  /** Провода Л4 (арт §4.7): почти чёрные, матовые — силуэт на фоне неба/фасадов. */
  wire: () =>
    new THREE.MeshStandardMaterial({
      color: PALETTE.abyss,
      metalness: 0.2,
      roughness: 0.9,
    }),
  /**
   * Лампочки гирлянд Л4 (арт §4.7): только emissive-янтарь, света НЕ излучают
   * (бюджет источников D9). Тело тёмное, чтобы днём-ночью читалась «лампа».
   */
  bulb: () =>
    new THREE.MeshStandardMaterial({
      color: PALETTE.abyss,
      emissive: PALETTE.neonAmber,
      emissiveIntensity: WIRE_CONFIG.BULB_EMISSIVE,
      roughness: 0.4,
    }),
  /** Листва кашпо Л4 (арт §4.6): тёмная приглушённая зелень, без блеска (roughness 0.9). */
  leaf: () =>
    new THREE.MeshStandardMaterial({
      color: PLANT_CONFIG.LEAF_COLOR,
      metalness: 0.0,
      roughness: 0.9,
    }),
  /** Венткороба Л4 (арт §4.4): кровельная жесть, metalness 0.4. */
  ventMetal: () =>
    new THREE.MeshStandardMaterial({
      color: PALETTE.roof,
      metalness: 0.4,
      roughness: 0.55,
    }),
  /** Тёмный металл мелочи Л4: вентиляторы, мачты антенн (арт §4.4 — #0B0E12). */
  darkMetal: () =>
    new THREE.MeshStandardMaterial({
      color: PALETTE.abyss,
      metalness: 0.5,
      roughness: 0.5,
    }),
  /**
   * Пар Л5 (STEAM_CONFIG): Points на ShaderMaterial, GPU-петля — позиция/альфа/размер
   * частицы вычисляются из uTime и атрибутов, в update/render CPU не трогает буферы
   * (ноль аллокаций). Soft-альфа (NormalBlending), depthWrite off: клубы не режут
   * друг друга. Туман сцены на пар не действует — эмиттеры в ближнем поле, там мглы нет.
   */
  steam: () => {
    const SC = STEAM_CONFIG;
    return new THREE.ShaderMaterial({
      uniforms: {
        uTime: { value: 0 },
        uLife: { value: new THREE.Vector2(SC.LIFE[0], SC.LIFE[1]) },
        uRise: { value: SC.RISE },
        uSway: { value: SC.SWAY },
        uSize: { value: SC.SIZE },
        uGrow: { value: SC.GROW },
        uAlpha: { value: SC.ALPHA },
        uFade: { value: new THREE.Vector2(SC.FADE_IN, SC.FADE_OUT) },
        uPixelScale: { value: 1 }, // выставляется из world.setRenderHeight (высота буфера / 2tg(fov/2))
        uColor: { value: new THREE.Color(SC.COLOR) },
        uMap: { value: getTex("steamPuff") },
      },
      vertexShader: STEAM_VERT,
      fragmentShader: STEAM_FRAG,
      transparent: true,
      depthWrite: false,
    });
  },
};

/**
 * Шейдер пара (Л5): петля жизни частицы — t = fract(uTime/life + phase);
 * подъём с лёгким боковым покачиванием, размер растёт (рассеивание), альфа —
 * smoothstep на входе/выходе («мягкое растворение», задание Л5).
 */
const STEAM_VERT = /* glsl */ `
attribute float aPhase;
attribute float aSeed;
uniform float uTime;
uniform vec2 uLife;
uniform float uRise;
uniform float uSway;
uniform float uSize;
uniform float uGrow;
uniform float uPixelScale;
uniform float uAlpha;
uniform vec2 uFade;
varying float vAlpha;
void main() {
  float life = mix(uLife.x, uLife.y, fract(aSeed * 7.13));
  float t = fract(uTime / life + aPhase);
  vec3 p = position;
  p.y += uRise * (0.8 + 0.4 * fract(aSeed * 3.71)) * t * life;
  float swayPh = uTime * 1.7 + aSeed * 6.2831;
  p.x += sin(swayPh) * uSway * t;
  p.z += cos(swayPh * 0.83) * uSway * t;
  vAlpha = uAlpha * smoothstep(0.0, uFade.x, t) * (1.0 - smoothstep(1.0 - uFade.y, 1.0, t));
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  gl_PointSize = uSize * mix(1.0, uGrow, t) * uPixelScale / max(0.1, -mv.z);
  gl_Position = projectionMatrix * mv;
}
`;

/** Фрагмент пара: мягкий круг из uMap, отсечка почти-нулевой альфы (дешевле сортировки). */
const STEAM_FRAG = /* glsl */ `
uniform sampler2D uMap;
uniform vec3 uColor;
varying float vAlpha;
void main() {
  float a = texture2D(uMap, gl_PointCoord).a * vAlpha;
  if (a < 0.003) discard;
  gl_FragColor = vec4(uColor, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

/**
 * Получить разделяемую геометрию по ключу. Повторный вызов не аллоцирует.
 * Неизвестный ключ — громкое падение: опечатка в ключе иначе тихо плодит ресурсы.
 */
export function getGeo(key: keyof typeof GEO): THREE.BufferGeometry {
  let g = geoCache.get(key);
  if (!g) {
    const factory = GEO[key];
    if (!factory) throw new Error(`[assets] неизвестная геометрия "${String(key)}"`);
    g = factory();
    geoCache.set(key, g);
  }
  return g;
}

/** Получить разделяемый материал по ключу. Повторный вызов не аллоцирует. */
export function getMat(key: keyof typeof MAT): THREE.Material {
  let m = matCache.get(key);
  if (!m) {
    const factory = MAT[key];
    if (!factory) throw new Error(`[assets] неизвестный материал "${String(key)}"`);
    m = factory();
    matCache.set(key, m);
  }
  return m;
}

/**
 * Собрать смердженную геометрию всех проводов Л4 (один draw call на сцену, арт §4.7).
 * Осознанное исключение из ленивого реестра GEO: геометрия зависит от раскладки кривых
 * и создаётся явно, один раз при сборке мира. Результат кладётся в тот же кэш под
 * ключом "wireTubes", чтобы disposeAll() выгружал его вместе со всеми (R-3D-5);
 * промежуточные TubeGeometry dispose'ятся сразу после merge.
 */
export function makeWiresGeo(
  curves: readonly THREE.CatmullRomCurve3[],
  radii: readonly number[],
): THREE.BufferGeometry {
  const cached = geoCache.get("wireTubes");
  if (cached) return cached;
  const tubes = curves.map(
    (c, i) =>
      new THREE.TubeGeometry(
        c,
        WIRE_CONFIG.SEGMENTS,
        radii[i] ?? WIRE_CONFIG.RADIUS[0],
        WIRE_CONFIG.RADIAL,
        false,
      ),
  );
  const merged = mergeGeometries(tubes);
  for (const t of tubes) t.dispose();
  if (!merged) throw new Error("[assets] mergeGeometries проводов вернул null");
  // Л5: aPathU — доля пути вдоль пролёта (копия uv.x из TubeGeometry) под покачивание
  // в вершинном шейдере (makeSwayable). Отдельным атрибутом, а не uv: у wire-материала
  // нет карт → three не объявляет attribute uv, а своё имя не конфликтует ни с чем.
  const uv = merged.getAttribute("uv");
  const pathU = new Float32Array(uv.count);
  for (let i = 0; i < uv.count; i++) pathU[i] = (uv as THREE.BufferAttribute).getX(i);
  merged.setAttribute("aPathU", new THREE.BufferAttribute(pathU, 1));
  geoCache.set("wireTubes", merged);
  return merged;
}

/* ============================== Л5: мерцание, качка, пар ============================== */

/**
 * Общий юниформ времени покачивания проводов (Л5). Один объект на все патчи —
 * world/life инкрементирует .value, шейдер читает без перезаливки программы.
 */
export const swayTimeUniform = { value: 0 };

const swayedMats = new WeakSet<THREE.Material>();

/**
 * Сделать материал проводов «качающимся» (Л5): вершинный патч сдвигает середину
 * пролёта (вес sin(π·aPathU) — концы у анкеров неподвижны) на пару сантиметров
 * (AMBIENT_CONFIG.WIRE_SWAY_*). Числа инлайнятся из конфига при патче — в рантайме
 * юниформ только uSwayTime. Идемпотентно (WeakSet).
 */
export function makeSwayable(mat: THREE.Material): void {
  if (swayedMats.has(mat)) return;
  swayedMats.add(mat);
  const amp = AMBIENT_CONFIG.WIRE_SWAY_AMP;
  const speed = AMBIENT_CONFIG.WIRE_SWAY_SPEED;
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uSwayTime = swayTimeUniform;
    shader.vertexShader = shader.vertexShader
      .replace(
        "#include <common>",
        "#include <common>\nattribute float aPathU;\nuniform float uSwayTime;",
      )
      .replace(
        "#include <begin_vertex>",
        `#include <begin_vertex>
{
  float swayW = sin(3.14159 * aPathU);
  float swayPh = uSwayTime * ${speed} + position.x * 0.7 + position.z * 0.5;
  transformed.x += sin(swayPh) * ${amp} * swayW;
  transformed.z += cos(swayPh * 0.83) * ${amp * 0.6} * swayW;
}`,
      );
  };
}

const flickerMats = new WeakSet<THREE.Material>();

/**
 * Сделать материал мерцающим (Л5): instanced-атрибут aGlow умножает emissive каждого
 * инстанса (провалы яркости отдельных вывесок/лампочек — FLICKER_CONFIG). Патч один
 * на материал (WeakSet); атрибут вешается на геометрию через attachGlowAttr.
 * Для unlit-материалов (window/экраны) не нужен — там хватает instanceColor.
 */
export function makeFlickerable(mat: THREE.Material): void {
  if (flickerMats.has(mat)) return;
  flickerMats.add(mat);
  mat.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace("#include <common>", "#include <common>\nattribute float aGlow;\nvarying float vGlow;")
      .replace("#include <begin_vertex>", "#include <begin_vertex>\nvGlow = aGlow;");
    shader.fragmentShader = shader.fragmentShader
      .replace("#include <common>", "#include <common>\nvarying float vGlow;")
      .replace(
        "#include <emissivemap_fragment>",
        "#include <emissivemap_fragment>\ntotalEmissiveRadiance *= vGlow;",
      );
  };
}

let glowGeoCounter = 0;

/**
 * Подготовить InstancedMesh к мерцанию: клонирует геометрию (общие "box"/"bulb"
 * трогать нельзя — атрибут уехал бы в другие меши на той же геометрии), добавляет
 * aGlow=1 на инстанс и возвращает атрибут для записи из life.update. Клон ложится
 * в geoCache — disposeAll выгружает его вместе со всеми (R-3D-5).
 */
export function attachGlowAttr(mesh: THREE.InstancedMesh): THREE.InstancedBufferAttribute {
  const key = `glowGeo#${glowGeoCounter++}`;
  let geo = geoCache.get(key);
  if (!geo) {
    geo = mesh.geometry.clone();
    geoCache.set(key, geo);
  }
  const attr = new THREE.InstancedBufferAttribute(new Float32Array(mesh.count).fill(1), 1);
  geo.setAttribute("aGlow", attr);
  mesh.geometry = geo;
  return attr;
}

/**
 * Геометрия частиц пара (Л5): один Points на все эмиттеры (1 draw call).
 * position — база эмиттера с микроджиттером; aPhase — равномерный разнобой циклов
 * (клуб «тянется», не пульсирует всеми частицами разом); aSeed — вариации скорости.
 * Кэшируется как "steamPoints" — disposeAll покрывает (паттерн makeWiresGeo).
 */
export function makeSteamGeo(
  spots: readonly { x: number; y: number; z: number }[],
  per: number,
  seed: number,
): THREE.BufferGeometry {
  const cached = geoCache.get("steamPoints");
  if (cached) return cached;
  const rand = texRand(seed);
  const count = spots.length * per;
  const pos = new Float32Array(count * 3);
  const phase = new Float32Array(count);
  const sd = new Float32Array(count);
  let k = 0;
  for (const s of spots) {
    for (let j = 0; j < per; j++) {
      pos[k * 3] = s.x + (rand() - 0.5) * 0.12;
      pos[k * 3 + 1] = s.y;
      pos[k * 3 + 2] = s.z + (rand() - 0.5) * 0.12;
      phase[k] = (j / per + rand() * 0.06) % 1;
      sd[k] = rand();
      k++;
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("aPhase", new THREE.BufferAttribute(phase, 1));
  geo.setAttribute("aSeed", new THREE.BufferAttribute(sd, 1));
  geoCache.set("steamPoints", geo);
  return geo;
}

/**
 * Выгрузить ВСЕ кэшированные ресурсы (рестарт сессии, R-3D-5).
 * После вызова кэш пуст: следующие get* создадут ресурсы заново.
 */
export function disposeAll(): void {
  for (const g of geoCache.values()) g.dispose();
  geoCache.clear();
  for (const m of matCache.values()) m.dispose();
  matCache.clear();
  for (const t of texCache.values()) t.dispose();
  texCache.clear();
}

/** Диагональ для отладки/пробы: сколько ресурсов сейчас в кэше. */
export function cacheStats(): { geometries: number; materials: number; textures: number } {
  return { geometries: geoCache.size, materials: matCache.size, textures: texCache.size };
}

/* ---------------- Канвас-текстуры (генерируются кодом, фототекстуры запрещены арт §3): рябь воды, спрайт пара, лицо врага (И1) ---------------- */

/** Детерминированный PRNG текстур: рябь/глифы воспроизводимы между запусками. */
function texRand(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hex = (c: number): string => `#${c.toString(16).padStart(6, "0")}`;

/** Один TextureLoader на все файловые текстуры (Л3): загрузка один раз при построении мира. */
const fileLoader = new THREE.TextureLoader();

/**
 * Файловая albedo-текстура: sRGB + анизотропия + повтор (тайлинг).
 * load() возвращает текстуру сразу, пиксели подгружаются асинхронно — меши не ждут.
 */
function fileTex(url: string): THREE.Texture {
  const t = fileLoader.load(url);
  t.colorSpace = THREE.SRGBColorSpace; // albedo — всегда sRGB (Л3, критерий приёмки)
  t.anisotropy = TEXTURE_CONFIG.ANISOTROPY;
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  return t;
}

/** Реестр фабрик текстур: ключ → ленивая генерация/загрузка. */
const TEX: Record<string, TexFactory> = {
  /** Палубы: утверждённый бетон (assets/textures/, Л3). */
  deckConcrete: () => fileTex(deckConcreteUrl),
  /** Стены/парапеты/трубы: утверждённая ржавчина. */
  wallRust: () => fileTex(wallRustUrl),
  /** Дорожка пути и доски мостиков: утверждённое дерево. */
  walkwayWood: () => fileTex(walkwayWoodUrl),
  /** Фронтальные вывески (арт §7, утверждены): робот-циан / рамэн-янтарь / кот-малина. */
  signRobot: () => fileTex(signRobotUrl),
  signRamen: () => fileTex(signRamenUrl),
  signCat: () => fileTex(signCatUrl),
  /**
   * Рябь воды канала (арт §4.8; А1 — «изумрудная и сплошь светящаяся»): сплошное
   * изумрудное полотно с МЯГКИМИ волнами оттенков и редкими блёстками-отражениями.
   * Тонкие контрастные нити Л2 уходили в мипмап-кляксы и bloom-зебру — замена на
   * плавные широкие волны, читаемые с любого зума. emissiveMap воды; скролл — Л5.
   */
  waterRipple: () => {
    const S = WATER_CONFIG.RIPPLE_SIZE;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для waterRipple");
    const rand = texRand(0x5eed ^ WATER_CONFIG.RIPPLE_STREAKS);
    // Сплошной изумруд (А1-приёмка: прошлый фон давал «мяту» — B-доминирование и
    // пересвет): насыщенный зелёный фон, B опущен; волны — мягкая модуляция той же
    // гаммы (светлее/темнее), без белого и без контрастных нитей.
    const g0 = ctx.createLinearGradient(0, 0, 0, S);
    g0.addColorStop(0, "#0d3f31");
    g0.addColorStop(0.5, "#144d3d");
    g0.addColorStop(1, "#0d3f31");
    ctx.fillStyle = g0;
    ctx.fillRect(0, 0, S, S);
    // Мягкие широкие волны (А1-приёмка): ТОЛЬКО светлящие добавки — тёмные волны
    // давали зебру «светлое/тёмное» на изумрудном фоне. Каждый слой — градиент
    // поперёк (прозрачный → цвет → прозрачный), плюс широкий слабый ореол:
    // полотно переливается без читаемых тёмных промежутков и жёстких краёв.
    const waves = WATER_CONFIG.RIPPLE_STREAKS;
    for (let i = 0; i < waves; i++) {
      const x = rand() * S;
      const w = 24 + rand() * 60;
      const bright = rand() < WATER_CONFIG.RIPPLE_BRIGHT_SHARE;
      const color = bright ? hex(PALETTE.waterGlow) : "#0a3028"; // мягкая модуляция: светлее/темнее базала, та же гамма
      const a = bright ? 0.10 + rand() * 0.14 : 0.05 + rand() * 0.09;
      // Дорисовка со сдвигом ±S — бесшовность тайла по вертикали для полос у краёв.
      for (const off of [-S, 0, S]) {
        const halo = ctx.createLinearGradient(x - w, 0, x + w, 0);
        halo.addColorStop(0, "rgba(0,0,0,0)");
        halo.addColorStop(0.5, color);
        halo.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = a * 0.5;
        ctx.fillStyle = halo;
        ctx.fillRect(x - w, off, w * 2, S);
        const g = ctx.createLinearGradient(x - w / 2, 0, x + w / 2, 0);
        g.addColorStop(0, "rgba(0,0,0,0)");
        g.addColorStop(0.5, color);
        g.addColorStop(1, "rgba(0,0,0,0)");
        ctx.globalAlpha = a;
        ctx.fillStyle = g;
        ctx.fillRect(x - w / 2, off, w, S);
      }
    }
    // Тёплые/цветные отражения (веса §1.2): узкие мягкие штрихи, редкие.
    const palette: Array<[string, number]> = [
      [hex(PALETTE.waterGlow), WATER_CONFIG.RIPPLE_W_TURQUOISE],
      [hex(PALETTE.neonAmber), WATER_CONFIG.RIPPLE_W_AMBER],
      [hex(PALETTE.neonCyan), WATER_CONFIG.RIPPLE_W_CYAN],
      [hex(PALETTE.neonMagenta), WATER_CONFIG.RIPPLE_W_MAGENTA],
    ];
    const pickColor = (): string => {
      let t = rand();
      for (const [c, w] of palette) {
        if ((t -= w) <= 0) return c;
      }
      return palette[0]![0];
    };
    for (let i = 0; i < WATER_CONFIG.RIPPLE_STREAKS / 2; i++) {
      const color = pickColor();
      const x = rand() * S;
      const w = 2 + rand() * 6;
      const h = 30 + rand() * 120;
      const a = 0.10 + rand() * 0.22;
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "rgba(255,255,255,0)");
      g.addColorStop(0.5, color);
      g.addColorStop(1, "rgba(255,255,255,0)");
      ctx.globalAlpha = a;
      ctx.save();
      ctx.translate(x, rand() * S);
      ctx.fillRect(0, -h / 2, w, h);
      // Бесшовность по вертикали: дорисовка со сдвигом ±S.
      ctx.translate(0, -S);
      ctx.fillRect(0, -h / 2, w, h);
      ctx.translate(0, S * 2);
      ctx.fillRect(0, -h / 2, w, h);
      ctx.restore();
    }
    // Блёстки: мелкие белёсые искры — отражения фонарей на воде (референс).
    for (let i = 0; i < 90; i++) {
      ctx.globalAlpha = 0.15 + rand() * 0.3;
      ctx.fillStyle = "#9fe8d8";
      const s = 1 + rand() * 2.5;
      ctx.fillRect(rand() * S, rand() * S, s, s);
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace; // цвета канвы заданы sRGB-hex палитры
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    tex.repeat.set(2, 8); // волны вытянуты вдоль канала; близкий к камере паттерн давал «зебру» (дефект Л2)
    return tex;
  },
  /**
   * Фасад «кирпичная кладка» (А1 §6): тёплые терракотово-коричневые кирпичи
   * (семейство rust/rustLight) с джиттером по кирпичу, тёмные швы (abyss),
   * редкие пятна ржавчины и мха прямоугольниками. 256², детерминированный
   * texRand, sRGB, тайлится бесшовно (ряды кратны высоте канвы).
   */
  facadeBrick: () => {
    const S = 256;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для facadeBrick");
    const rand = texRand(0xb21ca); // фиксированный сид: раскладка кирпичей воспроизводима
    const warm = [
      hex(PALETTE.rust), // терракотово-коричневый
      hex(PALETTE.rustLight), // светлая ржавчина
      "#6e4634", // кирпич потемнее (между rust и abyss, тёплый)
      "#7e5236",
    ];
    // Швы: тёмная подложка (abyss-семейство, не чистый чёрный).
    ctx.fillStyle = hex(PALETTE.abyss);
    ctx.fillRect(0, 0, S, S);
    // Кирпичи: ряды 32 px × полкирпича 32 px со сдвигом через ряд («перевязка»).
    const BW = 32;
    const BH = 32;
    for (let ry = 0; ry < S / BH; ry++) {
      const shift = ry % 2 === 0 ? 0 : BW / 2;
      for (let k = 0; k < S / BW + 2; k++) {
        const tone = warm[(rand() * warm.length) | 0];
        const j = 0.85 + rand() * 0.3; // джиттер яркости по кирпичу
        ctx.globalAlpha = Math.min(1, j);
        ctx.fillStyle = tone;
        // Зазор 3 px — шов. Сетка кирпичей модульная (шаг 32 с запасом по краям):
        // тайл замыкается бесшовно и по x, и по y.
        ctx.fillRect(k * BW + shift - BW + 1.5, ry * BH + 1.5, BW - 3, BH - 3);
      }
    }
    ctx.globalAlpha = 1;
    // Пятна: ржавчина (тёплые потёки) и мох (тёмно-зелёные), редкие прямоугольники.
    for (let i = 0; i < 14; i++) {
      const mossy = rand() < 0.4;
      ctx.globalAlpha = 0.1 + rand() * 0.16;
      ctx.fillStyle = mossy ? "#31402c" : hex(PALETTE.rustLight);
      const w = 12 + rand() * 42;
      const h = 10 + rand() * 40;
      ctx.fillRect(rand() * S, rand() * S, w, h);
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace; // цвета канвы заданы sRGB-hex палитры
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  },
  /**
   * Фасад «гофрированный ржавый лист» (А1 §6): вертикальные полосы чередующейся
   * яркости (тёмная/светлая грань гофра), потёки ржавчины сверху вниз, копоть.
   * 256², детерминированный, sRGB, тайлится бесшовно (период полос кратен S).
   */
  facadeCorrugated: () => {
    const S = 256;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для facadeCorrugated");
    const rand = texRand(0xc0ff4e); // фиксированный сид: полосы воспроизводимы
    // Базовый тёплый ржавый тон + вертикальный гофр: период 32 px = 16 светлых/тёмных граней.
    const base = hex(PALETTE.rust);
    const rib = 32;
    for (let x = 0; x < S; x += rib) {
      // Грань гофра: градиент тёмный→светлый→тёмный (объём волны).
      const g = ctx.createLinearGradient(x, 0, x + rib, 0);
      g.addColorStop(0, "#4a3428"); // тень борозды (тёплый тёмный)
      g.addColorStop(0.5, base);
      g.addColorStop(1, "#4a3428");
      ctx.fillStyle = g;
      ctx.fillRect(x, 0, rib, S);
    }
    // Потёки ржавчины сверху вниз: узкие вертикальные градиенты.
    for (let i = 0; i < 18; i++) {
      const x = rand() * S;
      const w = 3 + rand() * 8;
      const h = 60 + rand() * 160;
      const g = ctx.createLinearGradient(0, 0, 0, h);
      g.addColorStop(0, "rgba(255,140,80,0.34)");
      g.addColorStop(0.6, "rgba(255,120,70,0.14)");
      g.addColorStop(1, "rgba(255,120,70,0)");
      ctx.fillStyle = g;
      ctx.save();
      ctx.translate(x, (rand() * S * 0.3) | 0);
      ctx.fillRect(0, 0, w, h);
      // Обход бесшовности: тот же потёк дорисовывается со сдвигом ±S по вертикали.
      ctx.translate(0, -S);
      ctx.fillRect(0, 0, w, h);
      ctx.translate(0, S * 2);
      ctx.fillRect(0, 0, w, h);
      ctx.restore();
    }
    // Копоть: тёмные тёплые пятна (верх фасада, редкие).
    for (let i = 0; i < 10; i++) {
      ctx.globalAlpha = 0.08 + rand() * 0.14;
      ctx.fillStyle = "#241a14";
      ctx.fillRect(rand() * S, rand() * S * 0.5, 24 + rand() * 60, 20 + rand() * 50);
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.RepeatWrapping;
    return tex;
  },
  /**
   * Декаль «ржавые потёки» (А2 §4.4): прозрачный фон, вертикальные тёмно-ржавые
   * потёки с градиентом (насыщенно у верха → прозрачно вниз), редкие капли.
   * 256², детерминированный texRand, sRGB. Текстов нет (арт §7.5).
   */
  decalRust: () => {
    const S = 256;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для decalRust");
    const rand = texRand(0xd2ca1);
    for (let i = 0; i < 7; i++) {
      const x = 20 + rand() * (S - 40);
      const w = 6 + rand() * 14;
      const h = 90 + rand() * 150;
      const top = (rand() * 40) | 0;
      // А2-приёмка: ржаво-ОРАНЖЕВЫЕ (rustLight-семейство) — читаются на тёмных фасадах;
      // тёмные тона сливались с расшивкой.
      const g = ctx.createLinearGradient(0, top, 0, top + h);
      g.addColorStop(0, "rgba(176,106,64,0.72)"); // ржаво-оранжевый у источника
      g.addColorStop(0.5, "rgba(160,90,54,0.4)");
      g.addColorStop(1, "rgba(160,90,54,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x, top, w, h);
      // Капля на конце потёка.
      if (rand() < 0.5) {
        ctx.fillStyle = "rgba(176,106,64,0.45)";
        ctx.beginPath();
        ctx.arc(x + w / 2, top + h, 2.5 + rand() * 3, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  },
  /**
   * Декаль «мох/копоть» (А2 §4.4): мягкие тёмные зелёно-серые пятна (радиальные
   * градиенты), плотнее к низу канвы — у земли сырость. 256², texRand, sRGB.
   */
  decalMoss: () => {
    const S = 256;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для decalMoss");
    const rand = texRand(0xd2ca2);
    for (let i = 0; i < 11; i++) {
      const x = 20 + rand() * (S - 40);
      const y = S * 0.4 + rand() * S * 0.55; // ниже середины — сырость у земли
      const r = 16 + rand() * 40;
      // А2-приёмка: зеленее и СВЕТЛЕЕ — тёмный мох тонул в черноте фасада.
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, "rgba(84,110,66,0.55)");
      g.addColorStop(0.7, "rgba(94,110,80,0.28)");
      g.addColorStop(1, "rgba(94,110,80,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  },
  /**
   * Декаль «трафарет кошки» (А2 §4.4): белый КОНТУР сидящей кошки — цвет красит
   * instanceColor (малиновый/бирюзовый, арт §1.2). Силуэт из дуг и треугольных ушей,
   * БЕЗ текстов (арт §7.5). 256², контур lineWidth 7 + лёгкая заливка.
   */
  decalCat: () => {
    const S = 256;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для decalCat");
    ctx.strokeStyle = "rgba(255,255,255,0.92)";
    ctx.fillStyle = "rgba(255,255,255,0.14)";
    ctx.lineWidth = 7;
    ctx.lineJoin = "round";
    // Сидящая кошка: спина-дуга от головы вниз к основанию, грудь вертикально, хвост-крючок.
    ctx.beginPath();
    ctx.moveTo(96, 212); // основание слева
    ctx.lineTo(96, 120); // грудь вверх
    ctx.quadraticCurveTo(96, 76, 132, 72); // голова: лоб
    ctx.lineTo(120, 44); // левое ухо
    ctx.lineTo(142, 62); // между ушами
    ctx.lineTo(150, 40); // правое ухо
    ctx.lineTo(162, 74); // затылок
    ctx.quadraticCurveTo(196, 110, 190, 150); // спина-дуга вниз
    ctx.quadraticCurveTo(188, 196, 160, 212); // круп к основанию
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    // Хвост: изгиб от основания вправо-вверх.
    ctx.beginPath();
    ctx.moveTo(160, 212);
    ctx.quadraticCurveTo(210, 214, 212, 168);
    ctx.quadraticCurveTo(213, 146, 198, 138);
    ctx.stroke();
    // Усы: тонкие штрихи.
    ctx.lineWidth = 3;
    for (const dy of [-6, 0, 6]) {
      ctx.beginPath();
      ctx.moveTo(88, 118 + dy);
      ctx.lineTo(56, 112 + dy * 1.4);
      ctx.stroke();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  },
  /**
   * Декаль «плющ» (А2 §4.4): извилистая лоза с листьями-эллипсами зелёной
   * 0x3a5a40-семейства. 256², texRand, sRGB, прозрачный фон.
   */
  decalIvy: () => {
    const S = 256;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для decalIvy");
    const rand = texRand(0xd2ca4);
    const greens = ["#3a5a40", "#4a6a4c", "#2e4a34", "#456a3e"];
    // Стебель: извилистая вертикальная ломаная снизу вверх.
    const pts: Array<[number, number]> = [];
    let x = S * 0.5 + (rand() - 0.5) * 40;
    for (let y = S; y >= 10; y -= 26) {
      x += (rand() - 0.5) * 44;
      x = Math.max(30, Math.min(S - 30, x));
      pts.push([x, y]);
    }
    ctx.strokeStyle = "#2e4a34";
    ctx.lineWidth = 5;
    ctx.beginPath();
    pts.forEach(([px, py], i) => (i === 0 ? ctx.moveTo(px, py) : ctx.lineTo(px, py)));
    ctx.stroke();
    // Листья: эллипсы вдоль стебля, чередуя стороны.
    for (let i = 0; i < pts.length * 2; i++) {
      const [px, py] = pts[(i >> 1) % pts.length]!;
      const side = i % 2 === 0 ? -1 : 1;
      const lx = px + side * (12 + rand() * 14);
      const ly = py + 6 + rand() * 12;
      ctx.fillStyle = greens[(rand() * greens.length) | 0];
      ctx.globalAlpha = 0.75 + rand() * 0.25;
      ctx.beginPath();
      ctx.ellipse(lx, ly, 7 + rand() * 7, 4 + rand() * 4, side * 0.8, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  },
  /**
   * Полотно южного фасада «заброшенный город» (А2.1 §4.1): 2048×512, уникальное
   * НЕтайлящееся полотно на всю стену 48×6.5 м. Слои: кладка с перевязкой →
   * пилястры/этажи → сетка окон (тёмные/тёплые/яркие/холодные, GLOW_CELLS — ярче
   * всех: под них world.ts ставит светящиеся квады) → кондиционеры/трубы →
   * потёки/грязь → тусклые таблички-глифы (БЕЗ текстов, арт §7.5). Детерминированный
   * texRand, sRGB.
   */
  southFacade: () => {
    const S = 2048;
    const T = 512;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = T;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для southFacade");
    const rand = texRand(0xface05);
    const SWC = SOUTH_WALL_CONFIG;

    // 1. База — кладка: ряды 24 px, кирпичи 40–64 px, тёплые тёмные тона, швы abyss.
    ctx.fillStyle = hex(PALETTE.abyss);
    ctx.fillRect(0, 0, S, T);
    const rowH = 24;
    const brickTones = ["#4a352a", "#5e3a31", "#3a2c24", "#6e4634", hex(PALETTE.rustLight)];
    for (let ry = 0; ry < T / rowH; ry++) {
      const shift = ry % 2 === 0 ? 0 : 24;
      let bx = -shift;
      while (bx < S) {
        const bw = 40 + rand() * 24;
        const tone = brickTones[(rand() * brickTones.length) | 0];
        ctx.globalAlpha = 0.8 + rand() * 0.2;
        ctx.fillStyle = tone;
        ctx.fillRect(bx + 1.5, ry * rowH + 1.5, bw - 3, rowH - 3);
        bx += bw;
      }
    }
    ctx.globalAlpha = 1;

    // 2. Вертикальное членение: 5 пилястр (тёмные полосы) + линии этажей (4 ряда окон).
    for (let k = 1; k < 5; k++) {
      const x = (k * S) / 5 - 14;
      ctx.fillStyle = "rgba(20,14,10,0.5)";
      ctx.fillRect(x, 0, 28, T);
    }

    // 3. Окна: сетка SOUTH_WALL_CONFIG (COLS×ROWS), полоса окон y 40..440.
    const glow = new Set(SWC.GLOW_CELLS.map(([c, r]) => `${c},${r}`));
    const bandTop = 40;
    const bandH = 400;
    const cellW = S / SWC.FACADE_COLS;
    const cellH = bandH / SWC.FACADE_ROWS;
    for (let j = 0; j < SWC.FACADE_ROWS; j++) {
      // Линия этажа между рядами: тёмная полоса.
      ctx.fillStyle = "rgba(16,11,8,0.55)";
      ctx.fillRect(0, bandTop + (j + 1) * cellH - 4, S, 8);
      for (let i = 0; i < SWC.FACADE_COLS; i++) {
        const isGlow = glow.has(`${i},${j}`);
        const wx = (i + 0.5) * cellW;
        const wy = bandTop + (j + 0.5) * cellH;
        // Рамка тёмная + подоконник у части окон.
        ctx.fillStyle = "rgba(16,11,8,0.8)";
        ctx.fillRect(wx - 30, wy - 36, 60, 72);
        if (rand() < 0.5) {
          ctx.fillStyle = "rgba(120,90,66,0.5)"; // подоконник
          ctx.fillRect(wx - 34, wy + 34, 68, 7);
        }
        // Статус: glow → ярко-тёплый; иначе rand: 55% тёмные, 30% тёплые, 10% ярко-тёплые, 5% холодные.
        const rr = rand();
        if (isGlow) {
          ctx.fillStyle = "rgba(255,196,120,0.95)";
        } else if (rr < 0.55) {
          ctx.fillStyle = "rgba(11,14,18,0.95)";
          ctx.fillRect(wx - 26, wy - 32, 52, 64);
          ctx.fillStyle = "rgba(120,120,130,0.08)"; // слабый отблеск неба в верхней половине
          ctx.fillRect(wx - 26, wy - 32, 52, 26);
        } else if (rr < 0.85) {
          ctx.fillStyle = `rgba(255,158,61,${0.35 + rand() * 0.25})`;
        } else if (rr < 0.95) {
          ctx.fillStyle = `rgba(255,196,120,${0.6 + rand() * 0.2})`;
        } else {
          ctx.fillStyle = `rgba(43,232,216,${0.2 + rand() * 0.12})`;
        }
        if (isGlow || rr >= 0.55) ctx.fillRect(wx - 26, wy - 32, 52, 64);
      }
    }

    // 4. Оборудование: кондиционеры с решёткой у части окон; трубы с муфтами; проводка.
    for (let i = 0; i < 16; i++) {
      const col = (rand() * SWC.FACADE_COLS) | 0;
      const row = (rand() * SWC.FACADE_ROWS) | 0;
      const wx = (col + 0.5) * cellW + (rand() < 0.5 ? -46 : 46);
      const wy = bandTop + (row + 0.5) * cellH + 20;
      ctx.fillStyle = "rgba(70,64,58,0.85)"; // корпус кондиционера
      ctx.fillRect(wx - 16, wy - 12, 32, 24);
      ctx.strokeStyle = "rgba(20,14,10,0.6)";
      ctx.lineWidth = 2;
      for (let k = 0; k < 4; k++) {
        ctx.beginPath();
        ctx.moveTo(wx - 12, wy - 8 + k * 5);
        ctx.lineTo(wx + 12, wy - 8 + k * 5);
        ctx.stroke();
      }
    }
    for (const ty of [bandTop + bandH - 8, bandTop - 12]) {
      ctx.fillStyle = "rgba(58,44,36,0.8)"; // труба через весь фасад
      ctx.fillRect(0, ty, S, 10);
      for (let k = 0; k < 6; k++) {
        ctx.fillStyle = "rgba(90,70,56,0.7)"; // муфта
        ctx.fillRect((k + 0.3) * (S / 6), ty - 3, 14, 16);
      }
    }
    ctx.strokeStyle = "rgba(40,30,24,0.5)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.moveTo(S * 0.32, bandTop - 10);
    ctx.lineTo(S * 0.32 + 4, T - 40);
    ctx.stroke(); // капельная проводка

    // 5. Потёки от окон/труб вниз (градиент, тёмные) + кляксы + затемнение к низу.
    for (let i = 0; i < 22; i++) {
      const x = rand() * S;
      const y = bandTop + rand() * bandH;
      const w = 8 + rand() * 22;
      const h = 60 + rand() * 180;
      const g = ctx.createLinearGradient(0, y, 0, y + h);
      g.addColorStop(0, `rgba(16,11,8,${0.15 + rand() * 0.2})`);
      g.addColorStop(1, "rgba(16,11,8,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x, y, w, h);
    }
    for (let i = 0; i < 16; i++) {
      ctx.globalAlpha = 0.12 + rand() * 0.16;
      ctx.fillStyle = "#241a14";
      ctx.fillRect(rand() * S, rand() * T, 20 + rand() * 50, 16 + rand() * 40);
    }
    ctx.globalAlpha = 1;
    const gDark = ctx.createLinearGradient(0, T * 0.55, 0, T);
    gDark.addColorStop(0, "rgba(11,14,18,0)");
    gDark.addColorStop(1, "rgba(11,14,18,0.3)");
    ctx.fillStyle = gDark;
    ctx.fillRect(0, T * 0.55, S, T * 0.45);

    // 6. Тусклые таблички (2–3): янтарь/циан × 0.5–0.7 с глифами-штрихами (НЕ буквы).
    const signs: Array<{ x: number; y: number; c: string }> = [
      { x: S * 0.18, y: T * 0.24, c: "rgba(255,158,61,0.6)" },
      { x: S * 0.52, y: T * 0.2, c: "rgba(43,232,216,0.5)" },
      { x: S * 0.79, y: T * 0.3, c: "rgba(255,158,61,0.55)" },
    ];
    for (const s of signs) {
      ctx.fillStyle = "rgba(16,11,8,0.7)"; // тёмная плашка таблички
      ctx.fillRect(s.x, s.y, 96, 44);
      ctx.fillStyle = s.c;
      ctx.fillRect(s.x + 4, s.y + 4, 88, 36);
      ctx.fillStyle = "rgba(16,11,8,0.8)"; // «глифы»: штрихи разной длины
      for (let k = 0; k < 3; k++) {
        ctx.fillRect(s.x + 12, s.y + 10 + k * 10, 20 + ((k * 17) % 40), 4);
        ctx.fillRect(s.x + 60, s.y + 10 + k * 10, 10 + ((k * 13) % 20), 4);
      }
    }

    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace; // цвета канвы — sRGB-гекса палитры
    return tex;
  },

  /**
   * Декаль «пятно старости» на плитах (А2 §4.5): тёмные мягкие кляксы влаги
   * (буро-зелёные радиальные градиенты) + мелкие брызги. Цвет квада тонит
   * instanceColor. 256², texRand, sRGB, прозрачный фон.
   */
  decalDeck: () => {
    const S = 256;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для decalDeck");
    const rand = texRand(0xd2ca5);
    for (let i = 0; i < 5; i++) {
      const x = 40 + rand() * (S - 80);
      const y = 40 + rand() * (S - 80);
      const r = 34 + rand() * 58;
      const g = ctx.createRadialGradient(x, y, 0, x, y, r);
      g.addColorStop(0, "rgba(18,14,12,0.75)"); // ядро влаги — заметно темнее плиты
      g.addColorStop(0.65, "rgba(22,18,15,0.38)");
      g.addColorStop(1, "rgba(22,18,15,0)");
      ctx.fillStyle = g;
      ctx.fillRect(x - r, y - r, r * 2, r * 2);
    }
    // Брызги: мелкие капли вокруг.
    for (let i = 0; i < 26; i++) {
      ctx.globalAlpha = 0.12 + rand() * 0.2;
      ctx.fillStyle = "#241e18";
      const s = 1.5 + rand() * 3;
      ctx.fillRect(rand() * S, rand() * S, s, s);
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  },
  /**
   * Полоса «нижний этаж улицы внизу» (А2.1 §4.3): 2048×256 — тёмное продолжение
   * фасада ПОД основным полотном (−6.5..−10 м): глухая тёмная кладка, редкие тусклые
   * огни, трубы, мусор-тени. Без ярких окон — «ниже — темнее». texRand, sRGB.
   */
  southFacadeTier: () => {
    const S = 2048;
    const T = 256;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = T;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для southFacadeTier");
    const rand = texRand(0xfa2205);
    // Тёмная кладка: те же тона, что у южного фасада, затемнённые ×0.7.
    ctx.fillStyle = hex(PALETTE.abyss);
    ctx.fillRect(0, 0, S, T);
    const rowH = 26;
    const dark = ["#322418", "#3e2e22", "#2a1e16", "#4a352a"];
    for (let ry = 0; ry < T / rowH; ry++) {
      const shift = ry % 2 === 0 ? 0 : 22;
      let bx = -shift;
      while (bx < S) {
        const bw = 44 + rand() * 26;
        ctx.globalAlpha = 0.75 + rand() * 0.25;
        ctx.fillStyle = dark[(rand() * dark.length) | 0];
        ctx.fillRect(bx + 1.5, ry * rowH + 1.5, bw - 3, rowH - 3);
        bx += bw;
      }
    }
    ctx.globalAlpha = 1;
    // Тусклые огни: 5–6 приглушённых окон (янтарь/циан ×0.35) — «жизнь внизу».
    for (let i = 0; i < 6; i++) {
      const x = 60 + rand() * (S - 120);
      const y = 60 + rand() * (T - 120);
      ctx.fillStyle = rand() < 0.75 ? "rgba(255,158,61,0.35)" : "rgba(43,232,216,0.28)";
      ctx.fillRect(x, y, 22, 16);
    }
    // Труба вдоль полосы + затемнение к низу.
    ctx.fillStyle = "rgba(46,36,28,0.8)";
    ctx.fillRect(0, T - 46, S, 12);
    const g = ctx.createLinearGradient(0, 0, 0, T);
    g.addColorStop(0, "rgba(11,14,18,0.25)");
    g.addColorStop(1, "rgba(11,14,18,0.6)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, T);
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  },
  /**
   * Мягкий круг для спрайтов пара (Л5): радиальный градиент альфы 1→0 с мёртвой
   * серединой плато — клуб без жёсткого ядра. Читается только .a, colorSpace не важен.
   */
  steamPuff: () => {
    const S = 64; // спрайт ≤1 м на экране — 64px хватает, больше не даёт детали
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для steamPuff");
    const g = ctx.createRadialGradient(S / 2, S / 2, 0, S / 2, S / 2, S / 2);
    g.addColorStop(0, "rgba(255,255,255,0.85)");
    g.addColorStop(0.4, "rgba(255,255,255,0.5)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, S, S);
    return new THREE.CanvasTexture(canvas);
  },
  /**
   * Лицо врага (И1, арт §5.2): тёмный экран, два глаза-точки и рот-полоска малины
   * (#F03A8C), лёгкая рябь помех. 64² хватает: экран ≤0.2 м на экране игры.
   * Рандом детерминированный (паттерн waterRipple) — рябь воспроизводима между прогонами.
   */
  enemyFace: () => {
    const S = 64;
    const canvas = document.createElement("canvas");
    canvas.width = S;
    canvas.height = S;
    const ctx = canvas.getContext("2d");
    if (!ctx) throw new Error("[assets] нет 2d-контекста для enemyFace");
    const rand = texRand(0xfa3e); // фиксированный сид: важна воспроизводимость скриншотов
    // Фон — подложка экрана #0B0E12 (PALETTE.abyss; чистый чёрный запрещён арт §1.2).
    ctx.fillStyle = hex(PALETTE.abyss);
    ctx.fillRect(0, 0, S, S);
    // Глаза-точки чуть выше середины, симметрично; малина — фракционный цвет врага (§1.2).
    ctx.fillStyle = hex(PALETTE.neonMagenta);
    const eyeY = Math.round(S * 0.42);
    for (const ex of [Math.round(S * 0.33), Math.round(S * 0.67)]) {
      ctx.beginPath();
      ctx.arc(ex, eyeY, 5, 0, Math.PI * 2); // r 5 px при S=64: глаз читается с базового зума
      ctx.fill();
    }
    // Рот-полоска: узкий прямоугольник ниже глаз — «усталый», без эмоций (арт §8-5).
    const mouthW = Math.round(S * 0.44);
    ctx.fillRect(Math.round((S - mouthW) / 2), Math.round(S * 0.66), mouthW, 4);
    // Рябь помех: редкие тусклые штрихи — экран «шумит», как неисправная неоновая вывеска.
    for (let i = 0; i < 24; i++) {
      ctx.globalAlpha = 0.04 + rand() * 0.1;
      ctx.fillRect(rand() * S, rand() * S, 2 + rand() * 4, 1);
    }
    ctx.globalAlpha = 1;
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace; // цвета канвы заданы sRGB-hex палитры
    return tex;
  },
};

/** Получить разделяемую текстуру по ключу. Повторный вызов не аллоцирует. */
export function getTex(key: keyof typeof TEX): THREE.Texture {
  let t = texCache.get(key);
  if (!t) {
    const factory = TEX[key];
    if (!factory) throw new Error(`[assets] неизвестная текстура "${String(key)}"`);
    t = factory();
    texCache.set(key, t);
  }
  return t;
}

/**
 * Слитая геометрия лодки (А3 §4.5): корпус-бокс + будка-бокс в одном буфере
 * (дерево `wood`) — 1 draw call. Ось X — вдоль корпуса, центрирована в (0,0,0)
 * по x/z; высоты: корпус 0..HULL_H, будка на палубе корпуса. Расстановка — world.ts.
 */
export function makeBoatGeometry(): THREE.BufferGeometry {
  const hull = new THREE.BoxGeometry(BOAT_CONFIG.HULL_W, BOAT_CONFIG.HULL_H, BOAT_CONFIG.HULL_D);
  hull.translate(0, BOAT_CONFIG.HULL_H / 2, 0);
  const cabin = new THREE.BoxGeometry(BOAT_CONFIG.CABIN_W, BOAT_CONFIG.CABIN_H, BOAT_CONFIG.CABIN_D);
  cabin.translate(-0.2, BOAT_CONFIG.HULL_H + BOAT_CONFIG.CABIN_H / 2, 0);
  const merged = mergeGeometries([hull, cabin]);
  hull.dispose();
  cabin.dispose();
  if (!merged) throw new Error("[assets] mergeGeometries лодки вернул null");
  return merged;
}

/** Параметр одного экрана ТВ для makeTvScreensGeometry (А3 §4.2). */
export type TvScreenRec = {
  /** Центр квада, мировые координаты. */
  x: number;
  y: number;
  z: number;
  /** Размер квада (м) и разворот вокруг Y. */
  sx: number;
  sy: number;
  rotY: number;
  /** Яркость (множитель SCREEN_COLOR), линейное пространство. */
  tint: number;
};

/**
 * Слитая геометрия экранов ЭЛТ-телевизоров (А3 §4.2): вертикальные квады с
 * вершинными цветами SCREEN_COLOR × tint, разворот rotY (лицом на юг, +z).
 * Путь кота (вершинные цвета) — проверен игрой; instanceColor на InstancedMesh
 * в этой сборке не применился (проба А3e — экраны были цвета материала).
 * Материал tvScreen (vertexColors). Один меш = 1 draw call.
 */
export function makeTvScreensGeometry(recs: readonly TvScreenRec[]): THREE.BufferGeometry {
  const col = new THREE.Color(TV_CONFIG.SCREEN_COLOR);
  const parts: THREE.BufferGeometry[] = [];
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const one = new THREE.Vector3(1, 1, 1);
  for (const r of recs) {
    const g = new THREE.PlaneGeometry(r.sx, r.sy);
    e.set(0, r.rotY, 0);
    q.setFromEuler(e);
    pos.set(r.x, r.y, r.z);
    m4.compose(pos, q, one);
    g.applyMatrix4(m4);
    const n = g.getAttribute("position").count;
    const arr = new Float32Array(n * 3);
    const c = col.clone().multiplyScalar(r.tint);
    for (let i = 0; i < n; i++) {
      arr[i * 3] = c.r;
      arr[i * 3 + 1] = c.g;
      arr[i * 3 + 2] = c.b;
    }
    g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    parts.push(g);
  }
  const merged = mergeGeometries(parts);
  parts.forEach((g) => g.dispose());
  if (!merged) throw new Error("[assets] mergeGeometries экранов ТВ вернул null");
  return merged;
}

/**
 * Слитая геометрия рыжего кота (А3 §4.6, Stray-ваиб): тело, голова, 2 уха-конуса,
 * хвост дугой (2 сегмента), 4 лапы в позе шага. Вершинные цвета: рыжая шерсть
 * CAT_CONFIG.FUR_COLOR, тёмные лапы и кончик хвоста DARK_COLOR. 1 меш, 1 draw call.
 */
export function makeCatGeometry(): THREE.BufferGeometry {
  const C = CAT_CONFIG;
  const fur = new THREE.Color(C.FUR_COLOR);
  const dark = new THREE.Color(C.DARK_COLOR);
  const parts: THREE.BufferGeometry[] = [];
  /** Бокс/цилиндр/конус с вершинными цветами (uniform color на все вершины). */
  const colored = (g: THREE.BufferGeometry, color: THREE.Color): THREE.BufferGeometry => {
    const n = g.getAttribute("position").count;
    const arr = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) {
      arr[i * 3] = color.r;
      arr[i * 3 + 1] = color.g;
      arr[i * 3 + 2] = color.b;
    }
    g.setAttribute("color", new THREE.BufferAttribute(arr, 3));
    return g;
  };
  // Тело: бокс 0.3×0.16×0.14 (длина по X), центр на высоте лап ~0.12.
  const body = new THREE.BoxGeometry(C.SIZE, 0.16, 0.14);
  body.translate(0, 0.12, 0);
  parts.push(colored(body, fur));
  // Голова: бокс 0.13³ спереди сверху.
  const head = new THREE.BoxGeometry(0.13, 0.12, 0.12);
  head.translate(C.SIZE / 2 + 0.05, 0.26, 0);
  parts.push(colored(head, fur));
  // Уши: 2 конуса на голове.
  for (const ex of [-0.03, 0.03]) {
    const ear = new THREE.ConeGeometry(0.032, 0.07, 4);
    ear.translate(C.SIZE / 2 + 0.05 + ex, 0.36, 0);
    parts.push(colored(ear, fur));
  }
  // Хвост: 2 цилиндра дугой назад-вверх, кончик тёмный.
  const tail1 = new THREE.CylinderGeometry(0.024, 0.028, 0.16, 6);
  tail1.rotateZ(Math.PI / 2.6);
  tail1.translate(-C.SIZE / 2 - 0.05, 0.14, 0);
  parts.push(colored(tail1, fur));
  const tail2 = new THREE.CylinderGeometry(0.02, 0.024, 0.12, 6);
  tail2.rotateZ(Math.PI / 1.9);
  tail2.translate(-C.SIZE / 2 - 0.13, 0.26, 0);
  parts.push(colored(tail2, dark));
  // 4 лапы в позе шага: передние в противофазе с задними.
  const legOff: Array<[number, number, number]> = [
    [C.SIZE / 2 - 0.06, 0.05, -0.05], // передняя левая — вперёд
    [C.SIZE / 2 - 0.06, 0.05, 0.05], // передняя правая — назад (сдвиг x)
    [-C.SIZE / 2 + 0.06, 0.05, -0.05],
    [-C.SIZE / 2 + 0.06, 0.05, 0.05],
  ];
  legOff.forEach(([lx, ly, lz], li) => {
    const leg = new THREE.CylinderGeometry(0.022, 0.026, 0.12, 5);
    leg.translate(lx + (li < 2 ? 0.03 : -0.03), ly + 0.06, lz);
    parts.push(colored(leg, dark));
  });
  const merged = mergeGeometries(parts);
  for (const p of parts) p.dispose();
  if (!merged) throw new Error("[assets] mergeGeometries кота вернул null");
  return merged;
}

/**
 * Центр ячейки окна канвы southFacade в мировых координатах южной стены (А2.1 §4.2).
 * Формула синхронна генератору канвы (та же сетка FACADE_COLS/ROWS и полоса окон):
 * светящиеся квады (world.ts) встают ровно «в окна» полотна. Пишет в out, без аллокаций.
 */
export function southWindowCellCenter(
  col: number,
  row: number,
  out: { x: number; y: number },
): void {
  const SWC = SOUTH_WALL_CONFIG;
  out.x = -SWC.WALL_W / 2 + ((col + 0.5) / SWC.FACADE_COLS) * SWC.WALL_W;
  // Полоса окон канвы: y_px 40..440 (высота 400) на полотне 512 px = WALL_H 6.5 м;
  // верх полотна (y_px 0) = верх стены y 0, низ (512) = y −6.5.
  const yPx = 40 + ((row + 0.5) * 400) / SWC.FACADE_ROWS;
  out.y = -(yPx / 512) * SWC.WALL_H;
}
