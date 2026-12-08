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
  ENEMY_CONFIG,
  MARKER_CONFIG,
  MATERIAL_CONFIG,
  PALETTE,
  PLANT_CONFIG,
  PROJECTILE_CONFIG,
  STEAM_CONFIG,
  TEXTURE_CONFIG,
  TOWER_CONFIG,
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
  /** Шестиугольный контур маркера площадки, плоский в XZ (арт §6). */
  padRing: () => {
    const g = new THREE.RingGeometry(MARKER_CONFIG.RING_INNER, MARKER_CONFIG.RING_OUTER, 6);
    g.rotateX(-Math.PI / 2);
    return g;
  },
  /** Полупрозрачная заливка маркера площадки, плоская в XZ (арт §6). */
  padFill: () => {
    const g = new THREE.CircleGeometry(MARKER_CONFIG.FILL_RADIUS, 6);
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
