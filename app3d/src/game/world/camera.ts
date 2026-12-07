/**
 * world/camera.ts — камера tower defense (D5').
 *
 * Фиксированный yaw (диорама не «крутится», арт §2), pitch ≈ −50° с коридором
 * −45…−55° (ближе = площе, читается сетка), дистанция 18–40 м.
 * Pan — смещение точки прицеливания по XZ (ПКМ-драг с порогом 5 px — в Input,
 * WASD — в boot), zoom — колесом. Цель клампится границами карты.
 *
 * Сглаживание — в update(dt): целевые значения меняются мгновенно,
 * текущие догоняют экспоненциальным лерпом (без аллокаций).
 */

import * as THREE from "three";
import { CAMERA_CONFIG } from "../config";
import type { Vec3 } from "../types";

const DEG = Math.PI / 180;

export class TDCamera {
  readonly camera: THREE.PerspectiveCamera;

  /** Целевая точка прицеливания (куда стремимся) и текущая (сглаженная). */
  private goalX = 0;
  private goalZ = 0;
  private curX = 0;
  private curZ = 0;
  // Явный number: литеральный тип из `as const` конфига иначе сужает поле до константы.
  private goalDist: number = CAMERA_CONFIG.DIST_START;
  private curDist: number = CAMERA_CONFIG.DIST_START;

  private readonly onWheel: (e: WheelEvent) => void;
  private readonly onContextMenu: (e: Event) => void;
  private dom: HTMLElement | null = null;

  constructor(aspect: number) {
    this.camera = new THREE.PerspectiveCamera(
      CAMERA_CONFIG.FOV,
      aspect,
      CAMERA_CONFIG.NEAR,
      CAMERA_CONFIG.FAR,
    );
    // Колесо — зум; contextmenu подавляем, иначе ПКМ-pan открывает меню браузера (D5').
    this.onWheel = (e) => {
      e.preventDefault();
      this.zoomBy(Math.sign(e.deltaY));
    };
    this.onContextMenu = (e) => e.preventDefault();
  }

  /** Подключить слушатели колеса/контекстного меню к канвасу. */
  attach(dom: HTMLElement): void {
    this.dom = dom;
    // passive: false — иначе preventDefault на wheel игнорируется и страница скроллится.
    dom.addEventListener("wheel", this.onWheel, { passive: false });
    dom.addEventListener("contextmenu", this.onContextMenu);
  }

  /** Отключить слушатели — обязательно при dispose сессии. */
  detach(): void {
    if (!this.dom) return;
    this.dom.removeEventListener("wheel", this.onWheel);
    this.dom.removeEventListener("contextmenu", this.onContextMenu);
    this.dom = null;
  }

  /** Сдвинуть цель в мировых единицах (уже с учётом чувствительности/зума на стороне ввода). */
  pan(dx: number, dz: number): void {
    this.goalX = clamp(this.goalX + dx, -CAMERA_CONFIG.CLAMP_X, CAMERA_CONFIG.CLAMP_X);
    this.goalZ = clamp(this.goalZ + dz, -CAMERA_CONFIG.CLAMP_Z, CAMERA_CONFIG.CLAMP_Z);
  }

  /** Колесо: +1 шаг = отдалить, −1 = приблизить. */
  zoomBy(steps: number): void {
    this.goalDist = clamp(
      this.goalDist + steps * CAMERA_CONFIG.ZOOM_STEP,
      CAMERA_CONFIG.DIST_MIN,
      CAMERA_CONFIG.DIST_MAX,
    );
  }

  /** Сглаживание: текущие значения экспоненциально догоняют целевые. */
  update(dt: number): void {
    // k = 1 − e^(−rate·dt): frame-rate independent экспоненциальный лерп.
    const k = 1 - Math.exp(-CAMERA_CONFIG.SMOOTH_RATE * dt);
    this.curX += (this.goalX - this.curX) * k;
    this.curZ += (this.goalZ - this.curZ) * k;
    this.curDist += (this.goalDist - this.curDist) * k;

    // Ближе = площе (арт §2: наклон 45–55° от вертикали фиксирован для данного зума).
    const t =
      (this.curDist - CAMERA_CONFIG.DIST_MIN) / (CAMERA_CONFIG.DIST_MAX - CAMERA_CONFIG.DIST_MIN);
    const pitch =
      (CAMERA_CONFIG.PITCH_NEAR_DEG +
        (CAMERA_CONFIG.PITCH_FAR_DEG - CAMERA_CONFIG.PITCH_NEAR_DEG) * t) *
      DEG;

    // Камера всегда «южнее» цели (yaw = 0): смотрит на север карты (−z).
    const down = -pitch; // > 0: насколько смотрим вниз
    this.camera.position.set(
      this.curX,
      this.curDist * Math.sin(down),
      this.curZ + this.curDist * Math.cos(down),
    );
    this.camera.lookAt(this.curX, 0, this.curZ);
  }

  /** Текущая (сглаженная) точка прицеливания — для __gameProbe и direction-assertions. */
  getTarget(out: Vec3): Vec3 {
    out.x = this.curX;
    out.y = 0;
    out.z = this.curZ;
    return out;
  }

  resize(aspect: number): void {
    this.camera.aspect = aspect;
    this.camera.updateProjectionMatrix();
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
