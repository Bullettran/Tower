/**
 * boot.ts — оркестрация сессии TD (И1 «Ходоки»: runState + пул врагов + рендер).
 *
 * Контракт с React-оболочкой (src/pages/Home.tsx) и scripts/verify-game.mjs — НЕИЗМЕНЕН:
 *   startGame(canvas)  монтирует renderer + цикл на существующий <canvas>
 *   stopGame()         полный teardown (цикл, renderer, слушатели, GPU-ресурсы, probe)
 *   __GAME_READY__     true после первого отрендеренного кадра
 *   __gameProbe()      позиция цели камеры {x,y,z} (+ drawCalls/fps + И1: lives/enemies/
 *                      state/lead) — verify-game.mjs делает direction-assertions по ней:
 *                      W = вперёд (z убывает), D = вправо (x растёт) — pan камеры следует этому.
 * Повторный startGame безопасен: предыдущая сессия останавливается (StrictMode double mount).
 *
 * Цикл И1: title (Space = старт забега) → playing (забег тикает) ⇄ paused (Esc, враги
 * заморожены) → gameover (жизни кончились) → Space = новый забег с полным сбросом.
 */

import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { GameLoop } from "./engine";
import { GameStateMachine, type GameState } from "./state";
import { Input } from "./input";
import {
  CAMERA_CONFIG,
  ENEMY_CONFIG,
  LIGHT_CONFIG,
  PALETTE,
  PROJECTILE_CONFIG,
  QUALITY,
  TOWER_CONFIG,
} from "./config";
import { cellToWorld } from "./core/grid";
import { EventBus } from "./core/events";
import { addCredits, createRunState, loseLife, resetRun, spendCredits, startDebugSquad, updateRun } from "./runState";
import { createEnemySystem } from "./systems/enemies";
import { createTowerSystem } from "./systems/towers";
import { createProjectileSystem } from "./systems/projectiles";
import { EnemyRenderer } from "./actors/enemyRenderer";
import { TowerRenderer } from "./actors/towerRenderer";
import { ProjectileRenderer } from "./actors/projectileRenderer";
import { loadLevel1 } from "./world/level1";
import { buildWorld } from "./world/world";
import { RangeRing } from "./world/markers";
import { TDCamera } from "./world/camera";
import { GridPicker } from "./world/picking";
import { disposeAll } from "./world/assets";
import type { EnemyState, Vec3 } from "./types";

declare global {
  interface Window {
    /** Probe цели камеры + диагностика — scripts/verify-game.mjs asserts direction mapping through it. */
    __gameProbe?: () => {
      x: number;
      y: number;
      z: number;
      drawCalls: number;
      fps: number;
      /** И1: жизни забега. */
      lives: number;
      /** И1: живые враги (шт). */
      enemies: number;
      /** И1: строка FSM (title/playing/paused/gameover). */
      state: GameState;
      /** И1: ведущий враг {x,y,z,dist} или null, если врагов нет. */
      lead: { x: number; y: number; z: number; dist: number } | null;
      /** И2: кредиты забега. */
      credits: number;
      /** И2: убито врагов. */
      kills: number;
      /** И2: построено башен. */
      towers: number;
      /** И2: клетки построенных башен, плоский список [col, row, col, row, …]. */
      towerCells: number[];
      /** И2: снарядов в полёте. */
      projectiles: number;
      /** И2: позиция камеры (для проекции мировых точек в скриптах приёмки). */
      camX: number;
      camY: number;
      camZ: number;
    };
    /** Readiness signal — the self-check waits for it before screenshotting/asserting. */
    __GAME_READY__?: boolean;
  }
}

let session: { dispose: () => void } | null = null;

/** DOM-оверлей цикла title/pause/gameover + HUD забега (D10: весь текст — DOM, не WebGL). */
function createOverlay(root: HTMLElement): {
  setState(s: GameState): void;
  /** Записать все числа HUD (старт забега). */
  hud(lives: number, credits: number, enemies: number, towers: number, kills: number): void;
  /** Точечные апдейты — только по событиям шины, не каждый кадр (§10 спеки И1). */
  hudLives(v: number): void;
  hudCredits(v: number): void;
  hudEnemies(n: number): void;
  hudTowers(n: number): void;
  hudKills(n: number): void;
  /** Заполнить строку утечек на экране поражения. */
  showGameOver(leaked: number): void;
  dispose(): void;
} {
  const title = document.createElement("div");
  title.className = "td-screen td-title";
  title.innerHTML =
    `<div class="td-panel">` +
    `<h1>DISCO TOWER</h1>` +
    `<p class="td-sub">Диспетчер, район на линии. Крыши держатся на ржавчине и неоне.</p>` +
    `<p class="td-key">Нажми Space</p>` +
    `</div>`;

  const pause = document.createElement("div");
  pause.className = "td-screen td-pause";
  pause.innerHTML =
    `<div class="td-panel">` +
    `<h1>ПАУЗА</h1>` +
    `<p class="td-key">Esc — продолжить</p>` +
    `</div>`;

  const gameover = document.createElement("div");
  gameover.className = "td-screen td-gameover";
  gameover.innerHTML =
    `<div class="td-panel">` +
    `<h1>ПОРАЖЕНИЕ</h1>` +
    `<p class="td-sub td-gameover-leak">До выхода добрались: 0</p>` +
    `<p class="td-key">Space — заново</p>` +
    `</div>`;
  const leakLine = gameover.querySelector(".td-gameover-leak")!;

  // HUD И1+И2 (арт §7): панель слева сверху. Числа в разметке — заглушки: до Space панель
  // скрыта, а startRun() перезаписывает их значениями конфига до показа. Обновление —
  // только по событиям шины (не каждый кадр).
  const hud = document.createElement("div");
  hud.className = "td-hud";
  hud.innerHTML =
    `<div class="td-hud-row"><span class="td-hud-label">ЖИЗНИ</span><span class="td-hud-value td-hud-lives">0</span></div>` +
    `<div class="td-hud-row"><span class="td-hud-label">КРЕДИТЫ</span><span class="td-hud-value td-hud-credits">0</span></div>` +
    `<div class="td-hud-row"><span class="td-hud-label">ВРАГОВ</span><span class="td-hud-value td-hud-enemies">0</span></div>` +
    `<div class="td-hud-row"><span class="td-hud-label">БАШНИ</span><span class="td-hud-value td-hud-towers">0</span></div>` +
    `<div class="td-hud-row"><span class="td-hud-label">УБИТО</span><span class="td-hud-value td-hud-kills">0</span></div>`;
  const livesEl = hud.querySelector(".td-hud-lives")!;
  const creditsEl = hud.querySelector(".td-hud-credits")!;
  const enemiesEl = hud.querySelector(".td-hud-enemies")!;
  const towersEl = hud.querySelector(".td-hud-towers")!;
  const killsEl = hud.querySelector(".td-hud-kills")!;

  const hint = document.createElement("div");
  hint.className = "td-hintbar";
  hint.textContent =
    "ПКМ — обзор · WASD — сдвиг камеры · колесо — зум · Esc — пауза · ЛКМ по площадке — башня (50)";

  root.append(title, pause, gameover, hud, hint);

  return {
    setState(s) {
      title.style.display = s === "title" ? "flex" : "none";
      pause.style.display = s === "paused" ? "flex" : "none";
      gameover.style.display = s === "gameover" ? "flex" : "none";
      hint.style.display = s === "playing" ? "block" : "none";
      // HUD виден только в бою и на паузе (§10 спеки И1).
      hud.style.display = s === "playing" || s === "paused" ? "block" : "none";
    },
    hud(lives, credits, enemies, towers, kills) {
      livesEl.textContent = String(lives);
      creditsEl.textContent = String(credits);
      enemiesEl.textContent = String(enemies);
      towersEl.textContent = String(towers);
      killsEl.textContent = String(kills);
    },
    hudLives(v) {
      livesEl.textContent = String(v);
    },
    hudCredits(v) {
      creditsEl.textContent = String(v);
    },
    hudEnemies(n) {
      enemiesEl.textContent = String(n);
    },
    hudTowers(n) {
      towersEl.textContent = String(n);
    },
    hudKills(n) {
      killsEl.textContent = String(n);
    },
    showGameOver(leaked) {
      leakLine.textContent = `До выхода добрались: ${leaked}`;
    },
    dispose() {
      title.remove();
      pause.remove();
      gameover.remove();
      hud.remove();
      hint.remove();
    },
  };
}

export function startGame(canvas: HTMLCanvasElement): void {
  stopGame();

  const renderer = new THREE.WebGLRenderer({
    canvas,
    antialias: true,
    preserveDrawingBuffer: true, // нужен verify-game.mjs для чтения буфера (шаблонный контракт)
  });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
  renderer.setSize(window.innerWidth, window.innerHeight, false);
  // sRGB на выходе — явно (в r180 это и так дефолт, но критерий Л3 требует фиксации;
  // albedo-текстуры помечены SRGBColorSpace в assets.ts — цепочка цвета замкнута).
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  // ACES — чтобы emissive-неон не выгорал в белое (D9, арт §3.2).
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = LIGHT_CONFIG.EXPOSURE;
  // Тени: один directional, карта статична — рендерится один раз на сцену (R-3D-2).
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.shadowMap.autoUpdate = false;

  const scene = new THREE.Scene();
  scene.background = new THREE.Color(PALETTE.night);

  const level = loadLevel1();
  const world = buildWorld(scene, level);
  renderer.shadowMap.needsUpdate = true; // единственный прогон теневой карты на сессию

  const cameraRig = new TDCamera(window.innerWidth / window.innerHeight);
  cameraRig.attach(canvas);
  cameraRig.update(0); // начальная поза — до первого кадра, чтобы титул не мигал пустотой

  /**
   * Л5: bloom как отключаемая опция качества (QUALITY.BLOOM). Слабые значения:
   * threshold по HDR-яркости — светится только неон, не вся сцена. OutputPass
   * замыкает цепочку цвета (ACES + sRGB — те же настройки renderer'а, тон-маппинг
   * в render-target не применяется). Без bloom рендер идёт напрямую, как раньше.
   * info.autoReset=false: composer зовёт renderer.render по проходам — иначе probe
   * drawCalls показывал бы только последний проход (пару fullscreen-квадов).
   */
  let composer: EffectComposer | null = null;
  if (QUALITY.BLOOM.ENABLED) {
    composer = new EffectComposer(renderer);
    composer.addPass(new RenderPass(scene, cameraRig.camera));
    const bloom = new UnrealBloomPass(
      new THREE.Vector2(window.innerWidth, window.innerHeight),
      QUALITY.BLOOM.STRENGTH,
      QUALITY.BLOOM.RADIUS,
      QUALITY.BLOOM.THRESHOLD,
    );
    composer.addPass(bloom);
    composer.addPass(new OutputPass());
    renderer.info.autoReset = false;
  }

  const input = new Input(canvas);
  const picker = new GridPicker(cameraRig.camera, canvas);

  const overlayRoot = document.getElementById("ui-overlay") ?? document.body;
  const overlay = createOverlay(overlayRoot);

  const fsm = new GameStateMachine();
  const offState = fsm.onChange((s) => overlay.setState(s));
  overlay.setState(fsm.state);

  /**
   * И1: логика забега и пул врагов. Врагов нет на титуле: система создаётся с сессией,
   * первый спавн — только после Space (startRun). Рендер — отдельная группа actorRoot
   * рядом с worldRoot (корни мира и акторов не перемешаны).
   */
  const bus = new EventBus();
  const run = createRunState();
  const enemies = createEnemySystem(level, bus);
  const towers = createTowerSystem(level, bus);
  const projectiles = createProjectileSystem();
  const actorRoot = new THREE.Group();
  actorRoot.name = "actorRoot";
  scene.add(actorRoot);
  const enemyRenderer = new EnemyRenderer(actorRoot, ENEMY_CONFIG.POOL_SIZE);
  const towerRenderer = new TowerRenderer(actorRoot, TOWER_CONFIG.MAX);
  const projectileRenderer = new ProjectileRenderer(actorRoot, PROJECTILE_CONFIG.POOL_SIZE);
  const rangeRing = new RangeRing(actorRoot);

  /** Колбэк спавна для updateRun: создан один раз, в update не аллоцируется (D1'). */
  const spawnOne = (kind: string): void => {
    enemies.spawn(kind);
  };

  /**
   * Выстрел башни (И2, §16): boot — оркестратор, системы друг друга не знают.
   * Снаряд в пул; урон в полёте помечается цели (incoming) — «без лишнего фокуса» §8.
   * Если пул отказал (-1), incoming не пишется: урон, которого не летит, не помечают.
   */
  const fire = (x: number, y: number, z: number, targetId: number, damage: number): void => {
    const p = projectiles.fire(x, y, z, targetId, damage);
    if (p >= 0) {
      const e = enemies.list[targetId];
      if (e) e.incoming += damage;
    }
  };
  /** Попадание снаряда → урон врагу (событие enemy_killed — уже в enemies.damage). */
  const onHit = (targetId: number, damage: number): void => {
    enemies.damage(targetId, damage);
  };

  /** Переиспользуемая точка клика для input.consumeClick — без аллокаций (D1'). */
  const clickPos = { x: 0, y: 0 };

  /** Новый забег: полный сброс состояния, поля, врагов, башен, снарядов, маркеров. */
  const startRun = (): void => {
    resetRun(run);
    startDebugSquad(run);
    enemies.reset();
    towers.reset();
    projectiles.reset();
    enemyRenderer.reset();
    towerRenderer.reset();
    projectileRenderer.reset();
    world.markers.reset();
    rangeRing.hide();
    overlay.hud(run.lives, run.credits, 0, 0, 0);
  };

  // Шина И1+И2: утечка → жизни/экран поражения; килл → кредиты; башни → маркеры и HUD.
  const offs = [
    bus.on("lives_changed", (e) => overlay.hudLives(e.value)),
    bus.on("credits_changed", (e) => overlay.hudCredits(e.value)),
    bus.on("enemy_spawned", () => overlay.hudEnemies(enemies.aliveCount())),
    bus.on("enemy_leaked", (e) => {
      run.leaked++;
      overlay.hudEnemies(enemies.aliveCount());
      loseLife(run, e.damage, bus);
    }),
    bus.on("enemy_killed", (e) => {
      addCredits(run, e.reward, bus);
      run.kills += 1;
      overlay.hudEnemies(enemies.aliveCount());
      overlay.hudKills(run.kills);
    }),
    bus.on("tower_built", (e) => {
      world.markers.setOccupied(towers.padIndexAt(e.cell), true);
      overlay.hudTowers(towers.count());
    }),
    bus.on("tower_build_denied", (e) => {
      world.markers.deny(towers.padIndexAt(e.cell)); // малиновая вспышка отказа (§14)
    }),
    bus.on("game_lost", () => {
      overlay.showGameOver(run.leaked);
      fsm.transition("gameover");
    }),
  ];

  // Диагностика для probe: draw calls и скользящий fps (обновляется раз в 0.5 с).
  let fpsFrames = 0;
  let fpsWindowStart = performance.now();
  let fps = 0;
  const probeTarget: Vec3 = { x: 0, y: 0, z: 0 };

  const loop = new GameLoop({
    update: (dt) => {
      // Переходы цикла И1: Space — старт/рестарт забега, Esc — пауза/продолжить.
      if (fsm.is("title")) {
        if (input.consumeAction("Space")) {
          startRun();
          fsm.transition("playing");
        }
      } else if (fsm.is("playing")) {
        if (input.consumeAction("Escape")) {
          fsm.transition("paused");
          return;
        }
        // Pan с клавиатуры: W = вперёд (север карты, z убывает), D = вправо (x растёт) —
        // зеркалит direction-assertions verify-game.mjs через __gameProbe.
        const s = CAMERA_CONFIG.PAN_KEY_SPEED * dt;
        cameraRig.pan(input.moveX * s, -input.moveZ * s);
        // Pan драгом ПКМ («схватить карту»): тащим вправо — карта едет вправо, цель влево.
        const drag = input.consumePan();
        if (drag.x !== 0 || drag.y !== 0) {
          const k = CAMERA_CONFIG.PAN_DRAG_METERS_PER_PX;
          cameraRig.pan(-drag.x * k, -drag.y * k);
        }
        // И2 (§16): клик ЛКМ → постройка на свободной площадке. Клетка — та же, что
        // подсвечена ховером (курсор не двигался между кликом и этим кадром).
        if (input.consumeClick(clickPos)) {
          const cell = picker.hover();
          const idx = cell ? towers.padIndexAt(cell) : -1;
          if (cell && idx >= 0 && towers.isPadFree(cell)) {
            if (spendCredits(run, TOWER_CONFIG.TYPES.relay.cost, bus)) {
              towers.build(cell);
            } else {
              bus.emit({
                t: "tower_build_denied",
                cell: { col: cell.col, row: cell.row },
                reason: "нет кредитов",
              });
            }
          }
        }
        // И1: забег и враги тикают только в playing — пауза замораживает бой (D7).
        updateRun(run, dt, spawnOne);
        enemies.update(dt);
        towers.update(dt, enemies.list, fire);
        projectiles.update(dt, enemies.list, onHit);
        world.update(dt);
        cameraRig.update(dt);
      } else if (fsm.is("paused")) {
        if (input.consumeAction("Escape")) fsm.transition("playing");
      } else if (fsm.is("gameover")) {
        // Рестарт с экрана поражения: новый забег, поле пустое, враги идут заново (§1).
        if (input.consumeAction("Space")) {
          startRun();
          fsm.transition("playing");
        }
      }
      // На титуле камера тоже дышит (применяем начальную позу), мир не тикает.
      if (fsm.is("title")) cameraRig.update(dt);
    },
    render: (alpha) => {
      // И1: враги пишут матрицы только здесь, в render(alpha) — интерполяция prev → cur.
      enemyRenderer.sync(enemies.list, alpha);
      // И2: башни (головы, вспышки, откат) и снаряды — тоже только в render.
      towerRenderer.sync(towers.list, alpha);
      projectileRenderer.sync(projectiles.list, alpha);

      // Ховер площадки (И2, §14): маркер — янтарный контур, кольцо дальности.
      // Только в playing; вне боя — маркеры в покое, кольцо скрыто.
      if (fsm.is("playing")) {
        const cell = picker.hover();
        const idx = cell ? towers.padIndexAt(cell) : -1;
        if (cell && idx >= 0) {
          world.markers.setHover(idx);
          cellToWorld(cell, probeTarget);
          rangeRing.showAt(probeTarget.x, probeTarget.z, TOWER_CONFIG.TYPES.relay.range);
        } else {
          world.markers.clearHover();
          rangeRing.hide();
        }
      } else {
        world.markers.clearHover();
        rangeRing.hide();
      }
      world.applyVisuals();
      if (composer) {
        renderer.info.reset(); // честные drawCalls за весь кадр (см. комментарий к composer)
        composer.render();
      } else {
        renderer.render(scene, cameraRig.camera);
      }

      fpsFrames++;
      const now = performance.now();
      if (now - fpsWindowStart >= 500) {
        fps = (fpsFrames * 1000) / (now - fpsWindowStart);
        fpsFrames = 0;
        fpsWindowStart = now;
      }
      window.__GAME_READY__ = true; // первый отрендеренный кадр = страница играбельна
    },
  });
  loop.start();

  const onResize = () => {
    cameraRig.resize(window.innerWidth / window.innerHeight);
    renderer.setSize(window.innerWidth, window.innerHeight, false);
    composer?.setSize(window.innerWidth, window.innerHeight);
    world.setRenderHeight(renderer.domElement.height); // масштаб спрайтов пара Л5
  };
  window.addEventListener("resize", onResize);
  world.setRenderHeight(renderer.domElement.height); // начальный размер (setSize уже был)

  // Probe для verify-game.mjs: цель камеры (direction-assertions по pan), диагностика
  // сцены и состояние забега И1. Вызывается редко (самопроверки) — литерал результата
  // допустим; скан ведущего — классический for, без аллокаций.
  window.__gameProbe = () => {
    cameraRig.getTarget(probeTarget);
    let lead: EnemyState | null = null;
    const list = enemies.list;
    for (let i = 0; i < list.length; i++) {
      const e = list[i]!;
      if (e.alive && (lead === null || e.distAlongPath > lead.distAlongPath)) lead = e;
    }
    return {
      x: probeTarget.x,
      y: probeTarget.y,
      z: probeTarget.z,
      drawCalls: renderer.info.render.calls,
      fps,
      lives: run.lives,
      enemies: enemies.aliveCount(),
      state: fsm.state,
      lead: lead
        ? { x: lead.curX, y: lead.curY, z: lead.curZ, dist: lead.distAlongPath }
        : null,
      credits: run.credits,
      kills: run.kills,
      towers: towers.count(),
      // Плоский список клеток построенных башен; probe зовут редко — литерал допустим.
      towerCells: towers.list.reduce<number[]>((acc, t) => {
        if (t.alive) acc.push(t.cell.col, t.cell.row);
        return acc;
      }, []),
      projectiles: projectiles.count(),
      camX: cameraRig.camera.position.x,
      camY: cameraRig.camera.position.y,
      camZ: cameraRig.camera.position.z,
    };
  };

  session = {
    dispose: () => {
      loop.stop();
      window.removeEventListener("resize", onResize);
      offState();
      for (const off of offs) off(); // отписки шины И1
      bus.clear();
      overlay.dispose();
      enemyRenderer.dispose(); // инстанс-буферы врагов (И1)
      towerRenderer.dispose(); // инстанс-буферы башен (И2)
      projectileRenderer.dispose(); // инстанс-буфер снарядов (И2)
      rangeRing.dispose(); // кольцо дальности (И2)
      picker.dispose();
      input.dispose();
      cameraRig.detach();
      world.dispose();
      disposeAll(); // все геометрии/материалы — через кэш (R-3D-5)
      composer?.dispose(); // bloom-проходы и их render targets (Л5)
      renderer.dispose();
      delete window.__gameProbe;
      window.__GAME_READY__ = false;
    },
  };
}

export function stopGame(): void {
  session?.dispose();
  session = null;
}
