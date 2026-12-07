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
import { CAMERA_CONFIG, ENEMY_CONFIG, LIGHT_CONFIG, PALETTE, QUALITY } from "./config";
import { cellToWorld } from "./core/grid";
import { EventBus } from "./core/events";
import { createRunState, loseLife, resetRun, startDebugSquad, updateRun } from "./runState";
import { createEnemySystem } from "./systems/enemies";
import { EnemyRenderer } from "./actors/enemyRenderer";
import { loadLevel1 } from "./world/level1";
import { buildWorld } from "./world/world";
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
    };
    /** Readiness signal — the self-check waits for it before screenshotting/asserting. */
    __GAME_READY__?: boolean;
  }
}

let session: { dispose: () => void } | null = null;

/** DOM-оверлей цикла title/pause/gameover + HUD забега (D10: весь текст — DOM, не WebGL). */
function createOverlay(root: HTMLElement): {
  setState(s: GameState): void;
  /** Записать все три числа HUD (старт забега). */
  hud(lives: number, credits: number, enemies: number): void;
  /** Точечные апдейты — только по событиям шины, не каждый кадр (§10 спеки И1). */
  hudLives(v: number): void;
  hudCredits(v: number): void;
  hudEnemies(n: number): void;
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

  // HUD И1 (арт §7): панель слева сверху. Числа в разметке — заглушки: до Space панель
  // скрыта, а startRun() перезаписывает их значениями конфига до показа.
  const hud = document.createElement("div");
  hud.className = "td-hud";
  hud.innerHTML =
    `<div class="td-hud-row"><span class="td-hud-label">ЖИЗНИ</span><span class="td-hud-value td-hud-lives">0</span></div>` +
    `<div class="td-hud-row"><span class="td-hud-label">КРЕДИТЫ</span><span class="td-hud-value td-hud-credits">0</span></div>` +
    `<div class="td-hud-row"><span class="td-hud-label">ВРАГОВ</span><span class="td-hud-value td-hud-enemies">0</span></div>`;
  const livesEl = hud.querySelector(".td-hud-lives")!;
  const creditsEl = hud.querySelector(".td-hud-credits")!;
  const enemiesEl = hud.querySelector(".td-hud-enemies")!;

  const hint = document.createElement("div");
  hint.className = "td-hintbar";
  hint.textContent = "ПКМ — обзор · WASD — сдвиг камеры · колесо — зум · Esc — пауза";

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
    hud(lives, credits, enemies) {
      livesEl.textContent = String(lives);
      creditsEl.textContent = String(credits);
      enemiesEl.textContent = String(enemies);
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
  const actorRoot = new THREE.Group();
  actorRoot.name = "actorRoot";
  scene.add(actorRoot);
  const enemyRenderer = new EnemyRenderer(actorRoot, ENEMY_CONFIG.POOL_SIZE);

  /** Колбэк спавна для updateRun: создан один раз, в update не аллоцируется (D1'). */
  const spawnOne = (kind: string): void => {
    enemies.spawn(kind);
  };

  /** Новый забег: полный сброс состояния, поля и врагов (рестарт и первый старт — один путь). */
  const startRun = (): void => {
    resetRun(run);
    startDebugSquad(run);
    enemies.reset();
    enemyRenderer.reset();
    overlay.hud(run.lives, run.credits, 0);
  };

  // Шина И1: утечка → жизни/экран поражения; события → HUD (только по событиям).
  const offs = [
    bus.on("lives_changed", (e) => overlay.hudLives(e.value)),
    bus.on("credits_changed", (e) => overlay.hudCredits(e.value)),
    bus.on("enemy_spawned", () => overlay.hudEnemies(enemies.aliveCount())),
    bus.on("enemy_leaked", (e) => {
      run.leaked++;
      overlay.hudEnemies(enemies.aliveCount());
      loseLife(run, e.damage, bus);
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
        // И1: забег и враги тикают только в playing — пауза замораживает бой (D7).
        updateRun(run, dt, spawnOne);
        enemies.update(dt);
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
      // Ховер-подсветка клетки (T6-упрощённо): пересчёт только когда двигался курсор.
      if (fsm.is("playing")) {
        const cell = picker.hover();
        if (cell && level.cellAt(cell) !== "void") {
          cellToWorld(cell, probeTarget); // переиспользуемый Vec3 — без аллокаций
          world.hover.showAt(probeTarget.x, level.deckHeightAt(cell), probeTarget.z);
        } else {
          world.hover.hide();
        }
      } else {
        world.hover.hide();
      }

      // И1: враги пишут матрицы только здесь, в render(alpha) — интерполяция prev → cur.
      enemyRenderer.sync(enemies.list, alpha);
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
