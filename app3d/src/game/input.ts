/**
 * input.ts — keyboard/mouse + touch input. **Control-mapping conventions are fixed** (the most
 * frequent playtest defect is a reversed direction mapping):
 *
 *   W / ArrowUp    = move forward (moveZ = +1)
 *   S / ArrowDown  = move backward (moveZ = -1)
 *   A / ArrowLeft  = move left (moveX = -1)
 *   D / ArrowRight = move right (moveX = +1)
 *
 *   Mouse moving right => camera/crosshair turns right (yaw decreases, right-handed convention;
 *                          if you need it inverted, explicitly enable INVERT_* in config)
 *   Mouse moving up    => camera looks up (pitch increases)
 *   Touch left stick   = same directions as WASD; right-side drag = same as mouse
 *
 * When changing these conventions you must also update the direction assertions in scripts/verify-game.mjs.
 */

import { INPUT_CONFIG } from "./config";

const KEYMAP: Record<string, [axis: "moveX" | "moveZ", dir: 1 | -1]> = {
  KeyW: ["moveZ", 1], ArrowUp: ["moveZ", 1],
  KeyS: ["moveZ", -1], ArrowDown: ["moveZ", -1],
  KeyA: ["moveX", -1], ArrowLeft: ["moveX", -1],
  KeyD: ["moveX", 1], ArrowRight: ["moveX", 1],
};

export class Input {
  /** Normalized movement axes: moveX ∈ [-1,1] (left negative, right positive), moveZ ∈ [-1,1] (backward negative, forward positive). */
  moveX = 0;
  moveZ = 0;
  /** Camera delta for this frame (radians). Multiply by sensitivity and INVERT config when applying. */
  yawDelta = 0;
  pitchDelta = 0;
  /** Instantaneous actions (true on the frame the key is pressed; auto-cleared once consumed). */
  readonly actions = new Set<string>();
  /**
   * Накопленный pan-драг ПКМ в пикселях (TD-камера, D5'). Заполняется только когда
   * превышен порог драга PAN_DRAG_THRESHOLD_PX — микродрожь при клике камеру не двигает.
   */
  panX = 0;
  panY = 0;
  private rmbDown = false;
  private rmbDragAcc = 0;
  /** Клик ЛКМ (И2, §15): точка нажатия и флаг «есть непоглощённый клик без драга». */
  private lmbDown = false;
  private lmbX = 0;
  private lmbY = 0;
  private clickX = 0;
  private clickY = 0;
  private clickPending = false;
  private held = new Set<string>();
  private touchMoveId: number | null = null;
  private touchAimId: number | null = null;
  private touchMoveOrigin = { x: 0, y: 0 };
  private touchAimOrigin = { x: 0, y: 0 };

  /** Listener teardown — collected at construction so dispose() can unwind every subscription. */
  private unsubscribe: Array<() => void> = [];

  constructor(private target: HTMLElement = document.body) {
    const on = <T extends Event>(
      el: Window | Document | HTMLElement,
      type: string,
      fn: (e: T) => void,
      opts?: AddEventListenerOptions,
    ) => {
      const handler = fn as EventListener;
      el.addEventListener(type, handler, opts);
      this.unsubscribe.push(() => el.removeEventListener(type, handler, opts));
    };

    on<KeyboardEvent>(window, "keydown", (e) => {
      if (e.repeat) return;
      const m = KEYMAP[e.code];
      if (m) this.held.add(e.code);
      this.actions.add(e.code); // e.g. "KeyE" / "Escape" / "Space" are consumed directly by code
      this.recomputeAxes();
    });
    on<KeyboardEvent>(window, "keyup", (e) => {
      this.held.delete(e.code);
      this.recomputeAxes();
    });
    // Focus loss must release everything: a keyup that happens while unfocused never arrives,
    // otherwise the character keeps walking by itself after Alt-Tab.
    on(window, "blur", () => this.resetAll());
    on(document, "visibilitychange", () => { if (document.hidden) this.resetAll(); });
    on<MouseEvent>(window, "mousemove", (e) => {
      if (document.pointerLockElement || e.buttons > 0) {
        const sx = INPUT_CONFIG.MOUSE_SENS_X * (INPUT_CONFIG.INVERT_X ? -1 : 1);
        const sy = INPUT_CONFIG.MOUSE_SENS_Y * (INPUT_CONFIG.INVERT_Y ? -1 : 1);
        // mouse right => camera right (yaw decreases in a right-handed system); mouse up => camera up (pitch increases)
        this.yawDelta -= e.movementX * sx;
        this.pitchDelta += -e.movementY * sy;
      }
      // TD pan (D5'): только ПКМ, только после порога драга — ЛКМ и клики камеру не двигают.
      if (this.rmbDown && (e.buttons & 2) !== 0) {
        this.rmbDragAcc += Math.abs(e.movementX) + Math.abs(e.movementY);
        if (this.rmbDragAcc > INPUT_CONFIG.PAN_DRAG_THRESHOLD_PX) {
          this.panX += e.movementX;
          this.panY += e.movementY;
        }
      }
    });
    on<MouseEvent>(window, "mousedown", (e) => {
      if (e.button === 2) {
        this.rmbDown = true;
        this.rmbDragAcc = 0;
      }
      // Клик ЛКМ (И2): запомнить точку нажатия — отпускание решит, клик это или драг.
      if (e.button === 0) {
        this.lmbDown = true;
        this.lmbX = e.clientX;
        this.lmbY = e.clientY;
      }
    });
    on<MouseEvent>(window, "mouseup", (e) => {
      if (e.button === 2) {
        this.rmbDown = false;
        this.rmbDragAcc = 0;
      }
      if (e.button === 0 && this.lmbDown) {
        this.lmbDown = false;
        // Клик без драга: смещение от нажатия не больше порога по обеим осям.
        if (
          Math.abs(e.clientX - this.lmbX) <= INPUT_CONFIG.CLICK_DRAG_THRESHOLD_PX &&
          Math.abs(e.clientY - this.lmbY) <= INPUT_CONFIG.CLICK_DRAG_THRESHOLD_PX
        ) {
          this.clickX = e.clientX;
          this.clickY = e.clientY;
          this.clickPending = true;
        }
      }
    });
    on<TouchEvent>(target, "touchstart", (e) => this.onTouch(e, true), { passive: true });
    on<TouchEvent>(target, "touchmove", (e) => this.onTouch(e, false), { passive: true });
    on<TouchEvent>(target, "touchend", (e) => this.onTouchEnd(e), { passive: true });
    on<TouchEvent>(target, "touchcancel", (e) => this.onTouchEnd(e), { passive: true });
  }

  /** Detach every listener and zero the axes — call it when the game is unmounted (see src/game/boot.ts). */
  dispose(): void {
    for (const off of this.unsubscribe) off();
    this.unsubscribe = [];
    this.actions.clear();
    this.resetAll();
  }

  private onTouch(e: TouchEvent, start: boolean): void {
    const w = window.innerWidth;
    for (const t of Array.from(e.changedTouches)) {
      if (start) {
        if (t.clientX < w / 2 && this.touchMoveId === null) {
          this.touchMoveId = t.identifier;
          this.touchMoveOrigin = { x: t.clientX, y: t.clientY };
        } else if (t.clientX >= w / 2 && this.touchAimId === null) {
          this.touchAimId = t.identifier;
          this.touchAimOrigin = { x: t.clientX, y: t.clientY };
        }
      } else if (t.identifier === this.touchMoveId) {
        // left stick: push up = forward (+moveZ), push right = right (+moveX), exactly matching WASD
        this.moveX = clamp((t.clientX - this.touchMoveOrigin.x) / 60, -1, 1);
        this.moveZ = clamp(-(t.clientY - this.touchMoveOrigin.y) / 60, -1, 1);
      } else if (t.identifier === this.touchAimId) {
        const sx = INPUT_CONFIG.MOUSE_SENS_X * (INPUT_CONFIG.INVERT_X ? -1 : 1);
        const sy = INPUT_CONFIG.MOUSE_SENS_Y * (INPUT_CONFIG.INVERT_Y ? -1 : 1);
        this.yawDelta -= (t.clientX - this.touchAimOrigin.x) * sx * 0.5;
        this.pitchDelta += -(t.clientY - this.touchAimOrigin.y) * sy * 0.5;
        this.touchAimOrigin = { x: t.clientX, y: t.clientY };
      }
    }
  }

  private onTouchEnd(e: TouchEvent): void {
    // Each lifted finger releases only its own stick — lifting the aim hand must not kill movement.
    for (const t of Array.from(e.changedTouches)) {
      if (t.identifier === this.touchMoveId) {
        this.touchMoveId = null;
        this.recomputeAxes(); // fall back to whatever the keyboard still holds (usually nothing)
      } else if (t.identifier === this.touchAimId) {
        this.touchAimId = null;
      }
    }
  }

  private resetAll(): void {
    this.held.clear();
    this.touchMoveId = null;
    this.touchAimId = null;
    this.yawDelta = 0;
    this.pitchDelta = 0;
    this.panX = 0;
    this.panY = 0;
    this.rmbDown = false;
    this.rmbDragAcc = 0;
    this.lmbDown = false;
    this.clickPending = false; // зажатый клик уходит вместе с фокусом
    this.recomputeAxes();
  }

  private recomputeAxes(): void {
    let x = 0, z = 0;
    for (const code of this.held) {
      const m = KEYMAP[code];
      if (m) {
        if (m[0] === "moveX") x += m[1]; else z += m[1];
      }
    }
    this.moveX = clamp(x, -1, 1);
    this.moveZ = clamp(z, -1, 1);
  }

  /** Consume the camera delta before each frame render (take and zero it). */
  consumeLook(): { yaw: number; pitch: number } {
    const r = { yaw: this.yawDelta, pitch: this.pitchDelta };
    this.yawDelta = 0;
    this.pitchDelta = 0;
    return r;
  }

  /** Consume the accumulated RMB pan drag in pixels (take and zero it). */
  consumePan(): { x: number; y: number } {
    const r = { x: this.panX, y: this.panY };
    this.panX = 0;
    this.panY = 0;
    return r;
  }

  /** Consume an instantaneous action: was this key pressed during the current frame. */
  consumeAction(code: string): boolean {
    const has = this.actions.has(code);
    if (has) this.actions.delete(code);
    return has;
  }

  /**
   * Клик ЛКМ без драга (И2): забрать координаты последнего клика в `out` и погасить флаг.
   * @returns был ли клик с прошлого вызова.
   */
  consumeClick(out: { x: number; y: number }): boolean {
    if (!this.clickPending) return false;
    this.clickPending = false;
    out.x = this.clickX;
    out.y = this.clickY;
    return true;
  }
}

function clamp(v: number, lo: number, hi: number): number {
  return v < lo ? lo : v > hi ? hi : v;
}
