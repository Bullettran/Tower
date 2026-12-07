/**
 * boot.ts — оркестрация сессии TD (Л1 «Каркас сцены»).
 *
 * Контракт с React-оболочкой (src/pages/Home.tsx) и scripts/verify-game.mjs — НЕИЗМЕНЕН:
 *   startGame(canvas)  монтирует renderer + цикл на существующий <canvas>
 *   stopGame()         полный teardown (цикл, renderer, слушатели, GPU-ресурсы, probe)
 *   __GAME_READY__     true после первого отрендеренного кадра
 *   __gameProbe()      позиция цели камеры {x,y,z} (+ диагностика drawCalls/fps) —
 *                      verify-game.mjs делает direction-assertions по ней:
 *                      W = вперёд (z убывает), D = вправо (x растёт) — pan камеры следует этому.
 * Повторный startGame безопасен: предыдущая сессия останавливается (StrictMode double mount).
 *
 * Заглушка цикла Л1: title («Нажми Space») → playing (сцена) ⇄ paused (Esc). gameover — позже.
 */

import * as THREE from "three";
import { EffectComposer } from "three/addons/postprocessing/EffectComposer.js";
import { RenderPass } from "three/addons/postprocessing/RenderPass.js";
import { UnrealBloomPass } from "three/addons/postprocessing/UnrealBloomPass.js";
import { OutputPass } from "three/addons/postprocessing/OutputPass.js";
import { GameLoop } from "./engine";
import { GameStateMachine, type GameState } from "./state";
import { Input } from "./input";
import { CAMERA_CONFIG, LIGHT_CONFIG, PALETTE, QUALITY } from "./config";
import { cellToWorld } from "./core/grid";
import { loadLevel1 } from "./world/level1";
import { buildWorld } from "./world/world";
import { TDCamera } from "./world/camera";
import { GridPicker } from "./world/picking";
import { disposeAll } from "./world/assets";
import type { Vec3 } from "./types";

declare global {
  interface Window {
    /** Probe цели камеры + диагностика — scripts/verify-game.mjs asserts direction mapping through it. */
    __gameProbe?: () => { x: number; y: number; z: number; drawCalls: number; fps: number };
    /** Readiness signal — the self-check waits for it before screenshotting/asserting. */
    __GAME_READY__?: boolean;
  }
}

let session: { dispose: () => void } | null = null;

/** DOM-оверлей цикла title/pause (D10: весь текст — DOM, не WebGL). */
function createOverlay(root: HTMLElement): {
  setState(s: GameState): void;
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

  const hint = document.createElement("div");
  hint.className = "td-hintbar";
  hint.textContent = "ПКМ — обзор · WASD — сдвиг камеры · колесо — зум · Esc — пауза";

  root.append(title, pause, hint);

  return {
    setState(s) {
      title.style.display = s === "title" ? "flex" : "none";
      pause.style.display = s === "paused" ? "flex" : "none";
      hint.style.display = s === "playing" ? "block" : "none";
    },
    dispose() {
      title.remove();
      pause.remove();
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

  // Диагностика для probe: draw calls и скользящий fps (обновляется раз в 0.5 с).
  let fpsFrames = 0;
  let fpsWindowStart = performance.now();
  let fps = 0;
  const probeTarget: Vec3 = { x: 0, y: 0, z: 0 };

  const loop = new GameLoop({
    update: (dt) => {
      // Переходы цикла Л1: Space — старт, Esc — пауза/продолжить.
      if (fsm.is("title")) {
        if (input.consumeAction("Space")) fsm.transition("playing");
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
        world.update(dt);
        cameraRig.update(dt);
      } else if (fsm.is("paused")) {
        if (input.consumeAction("Escape")) fsm.transition("playing");
      }
      // На титуле камера тоже дышит (применяем начальную позу), мир не тикает.
      if (fsm.is("title")) cameraRig.update(dt);
    },
    render: () => {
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

  // Probe для verify-game.mjs: цель камеры (direction-assertions по pan) + диагностика сцены.
  window.__gameProbe = () => {
    cameraRig.getTarget(probeTarget);
    return {
      x: probeTarget.x,
      y: probeTarget.y,
      z: probeTarget.z,
      drawCalls: renderer.info.render.calls,
      fps,
    };
  };

  session = {
    dispose: () => {
      loop.stop();
      window.removeEventListener("resize", onResize);
      offState();
      overlay.dispose();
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
