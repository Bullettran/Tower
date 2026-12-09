/**
 * world/world.ts — сборка мира уровня 1: каркас Л1 + городской кит-набор Л2.
 *
 * Собирает один раз при входе в playing и не мутирует в бою (D1'):
 *   worldRoot — палубы крыш (InstancedMesh, ступени высот ±1.5 м), парапеты,
 *               канал с водой-рябью, кит-набор Л2 (мостики, трубы, корпуса,
 *               вывески, горизонт — citykit.ts), маркеры площадок, ховер;
 *   lightRig  — hemisphere + ambient + directional с единственной статичной тенью + ≤3 point (D9).
 *
 * Бюджет Л2: ≤45 draw calls на пустой карте; неон — emissive, не свет (арт §3.2).
 */

import * as THREE from "three";
import { GRID_CONFIG, BOAT_CONFIG, CAT_CONFIG, LIGHT_CONFIG, PALETTE, SOUTH_WALL_CONFIG, WATER_CONFIG } from "../config";
import { CELL, cellToWorld, type LevelMap } from "../core/grid";
import { getGeo, getMat, southWindowCellCenter } from "./assets";
import { buildCityKit } from "./citykit";
import { SceneLife } from "./life";
import { PadMarkers } from "./markers";
import type { Vec3 } from "../types";

export interface World {
  /** Корень статичного мира (D1'). */
  readonly worldRoot: THREE.Group;
  readonly markers: PadMarkers;
  /** Логика мира (пульс маркеров, жизнь сцены Л5 копят время). Только из update(1/60). */
  update(dt: number): void;
  /** Применить визуальные состояния. Только из render(alpha). */
  applyVisuals(): void;
  /** Высота буфера рендера (px) — масштаб спрайтов пара Л5. Из boot и onResize. */
  setRenderHeight(heightPx: number): void;
  dispose(): void;
}

/** Детерминированный PRNG для визуальной вариативности (оттенки плит, силуэты города). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Собрать мир уровня в сцену. Вызывается один раз на сессию (рестарт = новая сессия). */
export function buildWorld(scene: THREE.Scene, level: LevelMap): World {
  scene.background = new THREE.Color(PALETTE.night);
  scene.fog = new THREE.FogExp2(PALETTE.night, LIGHT_CONFIG.FOG_DENSITY);

  const worldRoot = new THREE.Group();
  worldRoot.name = "worldRoot";
  const lightRig = new THREE.Group();
  lightRig.name = "lightRig";
  scene.add(worldRoot, lightRig);

  const rand = mulberry32(GRID_CONFIG.HEIGHT_SEED ^ 0x9e3779b9);
  const p: Vec3 = { x: 0, y: 0, z: 0 };
  const isBridge = (col: number, row: number): boolean =>
    level.bridges.some((b) => b.col === col && b.row === row);

  /* ---------------- Палубы крыш: один InstancedMesh ---------------- */
  {
    // Подсчёт: все клетки кроме пустоты и мостиков (под мостиком палубы нет).
    let count = 0;
    for (let r = 0; r < level.rows; r++)
      for (let c = 0; c < level.cols; c++)
        if (level.cellAt({ col: c, row: r }) !== "void" && !isBridge(c, r)) count++;

    const decks = new THREE.InstancedMesh(getGeo("box"), getMat("deck"), count);
    const m = new THREE.Matrix4();
    const tint = new THREE.Color();
    const rust = new THREE.Color(PALETTE.rust);
    let i = 0;
    for (let r = 0; r < level.rows; r++) {
      for (let c = 0; c < level.cols; c++) {
        const cell = { col: c, row: r };
        if (level.cellAt(cell) === "void" || isBridge(c, r)) continue;
        const h = level.deckHeightAt(cell);
        cellToWorld(cell, p);
        // Короб от DECK_BOTTOM_Y до высоты палубы: низ ныряет под воду канала, щелей нет.
        const height = h - GRID_CONFIG.DECK_BOTTOM_Y;
        m.makeScale(CELL - 0.06, height, CELL - 0.06); // зазор 6 см — плиты читаются поштучно
        m.setPosition(p.x, GRID_CONFIG.DECK_BOTTOM_Y + height / 2, p.z);
        decks.setMatrixAt(i, m);
        // Лёгкая тоновая вариация вокруг белого (Л3: текстура несёт цвет, тинт не должен
        // её гасить — урок Л1 про перемножение); тёплые вкрапления — «не все одинаковые» (арт §4.1).
        tint.setScalar(0.82 + rand() * 0.24).lerp(rust, rand() * 0.12);
        decks.setColorAt(i, tint);
        i++;
      }
    }
    decks.castShadow = true;
    decks.receiveShadow = true;
    worldRoot.add(decks);
  }

  /* ---------------- Парапеты по краям палуб: один InstancedMesh ---------------- */
  {
    // Ребро клетки получает парапет, если сосед — пустота/вне карты (но не мостик:
    // у входа на мостик парапет визуально перекрывает путь) или палуба заметно ниже.
    interface Rail {
      x: number;
      y: number;
      z: number;
      rotY: number;
    }
    const rails: Rail[] = [];
    const DIRS = [
      { dc: 1, dr: 0, rotY: Math.PI / 2, ox: CELL / 2, oz: 0 },
      { dc: -1, dr: 0, rotY: Math.PI / 2, ox: -CELL / 2, oz: 0 },
      { dc: 0, dr: 1, rotY: 0, ox: 0, oz: CELL / 2 },
      { dc: 0, dr: -1, rotY: 0, ox: 0, oz: -CELL / 2 },
    ];
    for (let r = 0; r < level.rows; r++) {
      for (let c = 0; c < level.cols; c++) {
        const cell = { col: c, row: r };
        if (level.cellAt(cell) === "void" || isBridge(c, r)) continue;
        const h = level.deckHeightAt(cell);
        for (const d of DIRS) {
          const n = { col: c + d.dc, row: r + d.dr };
          const nk = level.cellAt(n);
          const need =
            nk === "void"
              ? !isBridge(n.col, n.row)
              : h - level.deckHeightAt(n) > 0.5; // перила на обрыве к соседней крыше
          if (!need) continue;
          cellToWorld(cell, p);
          rails.push({ x: p.x + d.ox, y: h + 0.15, z: p.z + d.oz, rotY: d.rotY });
        }
      }
    }
    const parapets = new THREE.InstancedMesh(getGeo("box"), getMat("rust"), rails.length);
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion();
    const axisY = new THREE.Vector3(0, 1, 0);
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    rails.forEach((rail, i) => {
      q.setFromAxisAngle(axisY, rail.rotY);
      pos.set(rail.x, rail.y, rail.z);
      scl.set(CELL, 0.3, 0.12); // высота 0.3, толщина 0.12 — коридор арт §4.1
      m.compose(pos, q, scl);
      parapets.setMatrixAt(i, m);
    });
    parapets.castShadow = true;
    worldRoot.add(parapets);
  }

  /* ---------------- Канал: тёмная вода со слабой бирюзой (арт §4.8) ---------------- */
  {
    // Канал — диагональ под 45°: линия центра x = z + 1 (см. LAYOUT в level1.ts).
    const water = new THREE.Mesh(getGeo("plane"), getMat("water"));
    water.scale.set(8, 1, 44); // 8 м = канал 4 м + заход под набережные; 44 м — по длине диагонали, без выглядывания за ближний угол (дефект Л2)
    // Уровень из конфига: поднят в Л3, иначе вода из игровой камеры видна лишь щелями.
    water.position.set(1, WATER_CONFIG.LEVEL_Y, 0);
    water.rotation.y = Math.PI / 4;
    worldRoot.add(water);
  }

  /* ---------------- Кит-набор Л2: дорожка, мостики, трубы, корпуса, вывески, горизонт ---------------- */
  // Л5: возвращает хендлы «живых» узлов (мерцание, пар, дыхание) — передаём в SceneLife.
  const cityHandles = buildCityKit(worldRoot, level);

  /* ---------------- А3: лодка с фонарём в канале + рыжий кот у дорожки ---------------- */
  {
    const BC = BOAT_CONFIG;
    // Корпус+будка: слитая геометрия (дерево), ось X вдоль канала, полв корпуса в воде.
    const boat = new THREE.Mesh(getGeo("boat"), getMat("boatWood"));
    boat.scale.setScalar(1); // размеры — в геометрии из BOAT_CONFIG
    boat.position.set(BC.X, BC.HULL_Y, BC.Z);
    boat.rotation.y = BC.ROT_Y;
    worldRoot.add(boat);
    // Фонарь: мачта (тёмный металл) + шар (гирляндный материал, янтарь × 1.4).
    const mast = new THREE.Mesh(getGeo("cyl"), getMat("darkMetal"));
    mast.scale.set(0.02, BC.MAST_H, 0.02);
    mast.position.set(BC.X - 0.5 * Math.cos(BC.ROT_Y), BC.HULL_Y + BC.HULL_H + BC.MAST_H / 2, BC.Z + 0.5 * Math.sin(BC.ROT_Y));
    worldRoot.add(mast);
    const ball = new THREE.Mesh(getGeo("bulb"), getMat("bulb"));
    ball.scale.setScalar(BC.BALL_R);
    ball.position.set(
      BC.X - 0.5 * Math.cos(BC.ROT_Y),
      BC.HULL_Y + BC.HULL_H + BC.MAST_H + BC.BALL_R,
      BC.Z + 0.5 * Math.sin(BC.ROT_Y),
    );
    worldRoot.add(ball);

    // Кот: клетка из CAT_CONFIG, смещение к дорожке, y по палубе клетки.
    const CC = CAT_CONFIG;
    cellToWorld(CC.CELL, p);
    const catY = level.deckHeightAt(CC.CELL);
    const cat = new THREE.Mesh(getGeo("cat"), getMat("catFur"));
    cat.scale.setScalar(1);
    cat.position.set(p.x + CC.TOWARD_PATH, catY, p.z + CC.TOWARD_PATH_Z);
    cat.rotation.y = CC.ROT_Y;
    worldRoot.add(cat);
  }


  /* ---------------- Маркеры спавна/выхода ---------------- */
  {
    // Спавн — малиновый контур, выход — циановый: концы пути читаются до старта волны.
    // Позиции — из концов пути (LevelMap сознательно не хранит spawn/exit отдельно).
    const start = level.path.points[0]!;
    const spawnRing = new THREE.Mesh(getGeo("padRing"), getMat("spawnMarker"));
    spawnRing.scale.setScalar(1.2);
    spawnRing.position.set(start.x, 0.03, start.z);
    worldRoot.add(spawnRing);
    const end = level.path.points[level.path.points.length - 1]!;
    const exitRing = new THREE.Mesh(getGeo("padRing"), getMat("exitMarker"));
    exitRing.scale.setScalar(1.2);
    exitRing.position.set(end.x, 0.03, end.z);
    worldRoot.add(exitRing);
  }

  /* ---------------- А2.1: южный фасад — полотно «заброшенный город» + живые огни ---------------- */
  {
    const SW = SOUTH_WALL_CONFIG;

    // Полотно «фасад заброшенного города» (декоративный квад поверх deck-короба —
    // геймплейные плиты не меняются, меняется ВИД ближней стены; А2.1 §4.2).
    const wall = new THREE.Mesh(getGeo("wallPlane"), getMat("southFacade"));
    wall.scale.set(SW.WALL_W, SW.WALL_H, 1);
    wall.position.set(0, SW.WALL_Y_CENTER, SW.WALL_Z);
    worldRoot.add(wall);

    // «Живые» огни: 9 светящихся окон-квадов ровно в ячейках канвы (GLOW_CELLS),
    // позиции — из southWindowCellCenter (та же сетка, что у генератора полотна).
    // Unlit + instanceColor янтарь × 1.2: bloom-глубина, которой у запечённой канвы нет.
    const glowWins = new THREE.InstancedMesh(
      getGeo("wallPlane"),
      getMat("southWindowGlow"),
      SW.GLOW_CELLS.length,
    );
    glowWins.frustumCulled = false; // у ближнего края карты — bounds не считаем
    const m2 = new THREE.Matrix4();
    const q2 = new THREE.Quaternion(); // identity: wallPlane уже смотрит в +z
    const pos2 = new THREE.Vector3();
    const scl2 = new THREE.Vector3();
    const cell = { x: 0, y: 0 };
    const tint2 = new THREE.Color(PALETTE.neonAmber).multiplyScalar(SW.GLOW_TINT);
    SW.GLOW_CELLS.forEach(([col, row], i) => {
      southWindowCellCenter(col, row, cell);
      pos2.set(cell.x, cell.y, SW.WALL_Z + 0.015);
      scl2.set(SW.GLOW_QUAD_W, SW.GLOW_QUAD_H, 1);
      m2.compose(pos2, q2, scl2);
      glowWins.setMatrixAt(i, m2);
      glowWins.setColorAt(i, tint2);
    });
    worldRoot.add(glowWins);

    // Полоса «нижний этаж»: тёмная канва под полотном — город продолжается вниз,
    // вместо глухой тьмы под стеной (А2.1 §4.3, решение по кадрам: короба невидимы).
    const tierStrip = new THREE.Mesh(getGeo("wallPlane"), getMat("southFacadeTier"));
    tierStrip.scale.set(SW.WALL_W, SW.TIER_STRIP_H, 1);
    tierStrip.position.set(0, SW.TIER_STRIP_Y_CENTER, SW.TIER_STRIP_Z);
    worldRoot.add(tierStrip);

    // Нижний ярус «улица внизу»: тёмные короба южнее поля (ниже DECK_BOTTOM_Y).
    // Материал — тёмный кирпич (А2: backdrop читался чёрной дырой, кирпич ловит
    // тёплый point и даёт фактуру на крупном плане).
    const randSouth = mulberry32(GRID_CONFIG.HEIGHT_SEED ^ 0xa217); // сид яруса: независимо от полотна
    const m = new THREE.Matrix4();
    const q = new THREE.Quaternion(); // identity: wallPlane уже смотрит в +z
    const pos = new THREE.Vector3();
    const scl = new THREE.Vector3();
    const tierYTop = SW.TIER_Y_TOP;
    const tierH = SW.TIER_Y_TOP - SW.TIER_Y_BOTTOM;
    const tiers = new THREE.InstancedMesh(getGeo("box"), getMat("facadeBrick"), SW.TIER_COUNT);
    for (let i = 0; i < SW.TIER_COUNT; i++) {
      const t = (i + 0.5) / SW.TIER_COUNT;
      const x = SW.TIER_X[0] + t * (SW.TIER_X[1] - SW.TIER_X[0]) + (randSouth() - 0.5) * 2.5;
      const z = SW.TIER_Z[0] + randSouth() * (SW.TIER_Z[1] - SW.TIER_Z[0]);
      const w = SW.TIER_W[0] + randSouth() * (SW.TIER_W[1] - SW.TIER_W[0]);
      const d = SW.TIER_D[0] + randSouth() * (SW.TIER_D[1] - SW.TIER_D[0]);
      pos.set(x, tierYTop - tierH / 2, z);
      scl.set(w, tierH, d);
      m.compose(pos, q, scl);
      tiers.setMatrixAt(i, m);
    }
    worldRoot.add(tiers);

    // Окна яруса: тёплые на южных гранях коробов — «обжитая улица внизу».
    const tierWins = new THREE.InstancedMesh(
      getGeo("wallPlane"),
      getMat("window"),
      SW.TIER_WINDOW_COUNT,
    );
    tierWins.frustumCulled = false;
    const amber = new THREE.Color(PALETTE.neonAmber);
    const core = new THREE.Color(PALETTE.neonCore);
    const tint = new THREE.Color();
    for (let i = 0; i < SW.TIER_WINDOW_COUNT; i++) {
      const tier = i % SW.TIER_COUNT;
      const tt = (i + 0.5) / SW.TIER_WINDOW_COUNT;
      const tx = SW.TIER_X[0] + ((tier + 0.5) / SW.TIER_COUNT) * (SW.TIER_X[1] - SW.TIER_X[0]);
      const tz = SW.TIER_Z[0] + ((tier * 7 + 3) % 5) / 5 * (SW.TIER_Z[1] - SW.TIER_Z[0]);
      pos.set(tx + (randSouth() - 0.5) * 3, tierYTop - 1.2 - (tt - 0.5) * 2.5, tz + 2.6 + SW.WINDOW_OFF);
      scl.set(SW.TIER_WINDOW_W, SW.TIER_WINDOW_H, 1);
      m.compose(pos, q, scl);
      tierWins.setMatrixAt(i, m);
      tint.copy(amber).lerp(core, randSouth() * 0.25);
      tierWins.setColorAt(i, tint);
    }
    worldRoot.add(tierWins);
  }

  /* ---------------- Маркеры площадок (И2: состояния + кольцо дальности в boot) ---------------- */
  const markers = new PadMarkers(worldRoot, level);

  /* ---------------- Л5 «Жизнь сцены»: мерцание, пар, вода, туман, качка, дыхание ---------------- */
  const life = new SceneLife(scene, cityHandles);

  /* ---------------- Свет по D9: hemisphere + 1 directional (тень) + ≤3 point ---------------- */
  {
    const hemi = new THREE.HemisphereLight(PALETTE.hemiSky, LIGHT_CONFIG.HEMI_GROUND_COLOR, LIGHT_CONFIG.HEMI_INTENSITY);
    lightRig.add(hemi);

    // Равномерная заливка: без неё тёмные albedo палитры уходят в чёрный (см. комментарий в config).
    const ambient = new THREE.AmbientLight(LIGHT_CONFIG.AMBIENT_COLOR, LIGHT_CONFIG.AMBIENT_INTENSITY);
    lightRig.add(ambient);

    const moon = new THREE.DirectionalLight(PALETTE.moonlight, LIGHT_CONFIG.MOON_INTENSITY);
    moon.position.set(LIGHT_CONFIG.MOON_POS.x, LIGHT_CONFIG.MOON_POS.y, LIGHT_CONFIG.MOON_POS.z);
    moon.castShadow = true;
    moon.shadow.mapSize.set(LIGHT_CONFIG.SHADOW_MAP_SIZE, LIGHT_CONFIG.SHADOW_MAP_SIZE);
    const ext = LIGHT_CONFIG.SHADOW_EXTENT;
    moon.shadow.camera.left = -ext;
    moon.shadow.camera.right = ext;
    moon.shadow.camera.top = ext;
    moon.shadow.camera.bottom = -ext;
    moon.shadow.camera.near = 1;
    moon.shadow.camera.far = 90;
    // Обязательно: bounds меняются после конструктора — без этого вызова проекция
    // остаётся дефолтной ±5 м и вся карта за её пределами уходит в чёрное (дефект Л1).
    moon.shadow.camera.updateProjectionMatrix();
    moon.shadow.bias = LIGHT_CONFIG.SHADOW_BIAS;
    // «Полупрозрачная» тень: силуэт есть, затенённые палубы не уходят в ноль (см. config).
    moon.shadow.intensity = LIGHT_CONFIG.SHADOW_INTENSITY;
    lightRig.add(moon, moon.target);

    // Точечные неоновые акценты: «неон не светит дальше 2–3 м» (арт §3.2).
    // А2: mkPoint принимает distance — у южной стены точка-акцент с широким радиусом.
    const mkPoint = (
      color: number,
      intensity: number,
      x: number,
      y: number,
      z: number,
      distance: number = LIGHT_CONFIG.POINT_DISTANCE,
    ) => {
      const pl = new THREE.PointLight(color, intensity, distance, LIGHT_CONFIG.POINT_DECAY);
      pl.position.set(x, y, z);
      lightRig.add(pl);
    };
    // Над водой канала: +1.8 м от зеркала — светит на стены слота, но не уходит под воду.
    mkPoint(PALETTE.waterGlow, LIGHT_CONFIG.CANAL_LIGHT_INTENSITY, 1, WATER_CONFIG.LEVEL_Y + 1.8, 0);
    // А2 §4.1 (вариант «б»): янтарная точка перенесена с северной вывески к южной
    // стене поля — акцент в центре неосвещённого фасада (тёплое мытьё + groundColor);
    // y = −3: светит и на стену, и на верх нижнего яруса «улица внизу».
    mkPoint(PALETTE.neonAmber, LIGHT_CONFIG.SOUTH_LAMP_INTENSITY, 0, -4.5, 15.5, LIGHT_CONFIG.SOUTH_LAMP_DISTANCE);
    cellToWorld({ col: 2, row: 2 }, p);
    mkPoint(PALETTE.neonMagenta, LIGHT_CONFIG.SPAWN_LIGHT_INTENSITY, p.x, 1.4, p.z); // вход врагов

    // R-3D-2: бюджет ≤6 источников проверяется ассертом при сборке сцены.
    const lightCount = lightRig.children.filter((o) => (o as THREE.Light).isLight).length;
    if (lightCount > 6) throw new Error(`[world] источников света ${lightCount} > 6 (D9)`);
  }

  return {
    worldRoot,
    markers,
    update(dt) {
      markers.update(dt);
      life.update(dt);
    },
    applyVisuals() {
      markers.apply();
      life.apply();
    },
    /** Высота буфера рендера для gl_PointSize пара (Л5). Вызывается из boot/resize. */
    setRenderHeight(heightPx: number) {
      life.setRenderHeight(heightPx);
    },
    dispose() {
      markers.dispose();
      life.dispose();
      // Меши используют общие geo/mat из assets.ts — их выгружает disposeAll() сессии,
      // здесь только снимаем с графа и освобождаем instanced-буферы.
      worldRoot.traverse((o) => {
        if (o instanceof THREE.InstancedMesh) o.dispose();
      });
      scene.remove(worldRoot, lightRig);
    },
  };
}
