/**
 * world/markers.ts — маркеры площадок под башни и кольцо дальности (И2, арт §6 v2.2).
 *
 * Все контуры — один InstancedMesh, все заливки — второй: 2 draw calls на всю карту.
 * Цвет контура задаёт instanceColor (материал markerRing — белый-мультипликатор):
 *   свободна — циан, пульс 0.55 ↔ 0.95, период 2.4 с, фаза по индексу;
 *   ховер   — янтарь, постоянная яркость, «дыхание» масштаба 1 ↔ 1+HOVER_SCALE (0.8 с);
 *   занята  — циан × OCCUPIED_LEVEL, без пульса (тонкий ободок под башней);
 *   отказ   — малина × DENY_LEVEL, вспышка DENY_TIME (приоритет выше всех).
 * Приоритет в кадре: отказ → ховер → занята → свободна. Заливка видна только у
 * свободных (у занятых — нулевой масштаб). Время копится в update(dt), применяется
 * в render (apply) — разделение логики и рендера соблюдено.
 * Ховер-заливка клетки (HoverHighlight И1) удалена: ховер — состояние маркера площадки.
 */

import * as THREE from "three";
import { MARKER_CONFIG, PALETTE } from "../config";
import { cellToWorld, type LevelMap } from "../core/grid";
import { getGeo, getMat } from "./assets";
import type { Vec3 } from "../types";

const TWO_PI = Math.PI * 2;

export class PadMarkers {
  private readonly rings: THREE.InstancedMesh;
  private readonly fills: THREE.InstancedMesh;
  private readonly tmpColor = new THREE.Color();
  private readonly tmpMat = new THREE.Matrix4();
  private pulseTime = 0;
  private readonly count: number;
  private readonly occupied: Uint8Array;
  private readonly denyTimer: Float32Array;
  private hoverIndex = -1;
  // Центры площадок (высота маркера учтена) — восстановление матриц после ховера.
  private readonly baseX: Float64Array;
  private readonly baseY: Float64Array;
  private readonly baseZ: Float64Array;

  constructor(parent: THREE.Object3D, level: LevelMap) {
    const pads = level.pads;
    this.count = pads.length;

    this.rings = new THREE.InstancedMesh(getGeo("padRing"), getMat("markerRing"), this.count);
    this.fills = new THREE.InstancedMesh(getGeo("padFill"), getMat("markerFill"), this.count);
    // Инстансы статичны и все внутри карты; отключаем culling, чтобы не считать bounds инстансов.
    this.rings.frustumCulled = false;
    this.fills.frustumCulled = false;

    this.occupied = new Uint8Array(this.count);
    this.denyTimer = new Float32Array(this.count);
    this.baseX = new Float64Array(this.count);
    this.baseY = new Float64Array(this.count);
    this.baseZ = new Float64Array(this.count);

    const m = new THREE.Matrix4();
    const p: Vec3 = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < this.count; i++) {
      cellToWorld(pads[i]!, p);
      const y = level.deckHeightAt(pads[i]!) + MARKER_CONFIG.LIFT;
      m.makeTranslation(p.x, y, p.z);
      this.rings.setMatrixAt(i, m);
      this.fills.setMatrixAt(i, m);
      this.baseX[i] = p.x;
      this.baseY[i] = y;
      this.baseZ[i] = p.z;
      // Начальный цвет — обязателен: instanceColor появляется только после первого setColorAt.
      this.rings.setColorAt(i, this.tmpColor.setScalar(1));
    }
    parent.add(this.rings, this.fills);
  }

  /** Копит время пульса и гасит таймеры отказа. Вызывается из update(dt) в playing. */
  update(dt: number): void {
    this.pulseTime += dt;
    for (let i = 0; i < this.count; i++) {
      if (this.denyTimer[i] > 0) this.denyTimer[i] = this.denyTimer[i] > dt ? this.denyTimer[i] - dt : 0;
    }
  }

  /** Применяет состояния к instanceColor (и матрицу дыхания ховера). Только из render. */
  apply(): void {
    const { PULSE_MIN, PULSE_MAX, PULSE_PERIOD, PULSE_PHASE_STEP } = MARKER_CONFIG;
    for (let i = 0; i < this.count; i++) {
      // Приоритет: отказ → ховер → занята → свободна (§14).
      if (this.denyTimer[i] > 0) {
        this.tmpColor.set(PALETTE.neonMagenta).multiplyScalar(MARKER_CONFIG.DENY_LEVEL);
        this.rings.setColorAt(i, this.tmpColor);
        continue;
      }
      if (i === this.hoverIndex) {
        // Ховер: янтарь, постоянная яркость; «дыхание» масштаба по синусу периода.
        this.tmpColor.set(PALETTE.neonAmber);
        this.rings.setColorAt(i, this.tmpColor);
        const phase = (this.pulseTime / MARKER_CONFIG.HOVER_PERIOD) * TWO_PI;
        const s = 1 + MARKER_CONFIG.HOVER_SCALE * (0.5 + 0.5 * Math.sin(phase));
        this.tmpMat.makeScale(s, s, s);
        this.tmpMat.setPosition(this.baseX[i], this.baseY[i], this.baseZ[i]);
        this.rings.setMatrixAt(i, this.tmpMat);
        this.rings.instanceMatrix.needsUpdate = true;
        continue;
      }
      if (this.occupied[i] === 1) {
        // Занята: приглушённый циан, без пульса.
        this.tmpColor.set(PALETTE.neonCyan).multiplyScalar(MARKER_CONFIG.OCCUPIED_LEVEL);
        this.rings.setColorAt(i, this.tmpColor);
        continue;
      }
      // Свободна: циан, пульс яркости 0.55 ↔ 0.95, фаза по индексу — «дышат» не в унисон.
      const phase = (this.pulseTime / PULSE_PERIOD) * TWO_PI + i * PULSE_PHASE_STEP;
      const s = PULSE_MIN + (PULSE_MAX - PULSE_MIN) * (0.5 + 0.5 * Math.sin(phase));
      this.tmpColor.setScalar(s);
      this.rings.setColorAt(i, this.tmpColor);
    }
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  /** Отметить площадку под курсором (boot, только в playing, только площадки). */
  setHover(i: number): void {
    // Перелёт курсора с площадки на площадку за один кадр: boot зовёт setHover без
    // clearHover — прежнему контуру нужно вернуть базовый масштаб, иначе он навсегда
    // остаётся раздутым «дыханием» ховера (дефект приёмки И2).
    if (this.hoverIndex >= 0 && this.hoverIndex !== i) this.restoreMatrix(this.hoverIndex);
    this.hoverIndex = i;
  }

  /** Снять ховер и вернуть базовую матрицу контуру (масштаб дыхания уходит). */
  clearHover(): void {
    if (this.hoverIndex >= 0) {
      const i = this.hoverIndex;
      this.hoverIndex = -1;
      this.restoreMatrix(i);
    }
  }

  /** Вернуть контуру базовую матрицу (масштаб 1, позиция площадки) — без аллокаций (D1'). */
  private restoreMatrix(i: number): void {
    this.tmpMat.makeScale(1, 1, 1);
    this.tmpMat.setPosition(this.baseX[i], this.baseY[i], this.baseZ[i]);
    this.rings.setMatrixAt(i, this.tmpMat);
    this.rings.instanceMatrix.needsUpdate = true;
  }

  /** Пометить площадку занятой/свободной (после постройки/сброса башен). */
  setOccupied(i: number, occupied: boolean): void {
    this.occupied[i] = occupied ? 1 : 0;
  }

  /** Запустить малиновую вспышку отказа (клик без кредитов, §14). */
  deny(i: number): void {
    if (i >= 0 && i < this.count) this.denyTimer[i] = MARKER_CONFIG.DENY_TIME;
  }

  /** Все свободны, без ховера и отказов (новый забег). */
  reset(): void {
    this.occupied.fill(0);
    this.denyTimer.fill(0);
    this.clearHover();
  }

  dispose(): void {
    this.rings.dispose(); // освобождает instanced-буферы; общие geo/mat живут в assets.ts
    this.fills.dispose();
    this.rings.removeFromParent();
    this.fills.removeFromParent();
  }
}

/**
 * Кольцо дальности башни (И2, арт §6): тонкий циановый круг радиуса = дальность типа;
 * показывается при ховере площадки (предпросмотр) и над построенной башней не нужен
 * в M1 — только ховер. Один Mesh — 1 draw call.
 */
export class RangeRing {
  private readonly mesh: THREE.Mesh;

  constructor(parent: THREE.Object3D) {
    this.mesh = new THREE.Mesh(getGeo("rangeRing"), getMat("rangeRing"));
    // На 0.05 м над палубой (площадки всегда на y=0, D3) — не залипает в доски.
    this.mesh.position.y = 0.05;
    this.mesh.visible = false;
    parent.add(this.mesh);
  }

  /** Показать кольцо радиуса `radius` над площадкой (мировые координаты центра). */
  showAt(x: number, z: number, radius: number): void {
    this.mesh.position.x = x;
    this.mesh.position.z = z;
    this.mesh.scale.setScalar(radius);
    this.mesh.visible = true;
  }

  hide(): void {
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.removeFromParent(); // общие geo/mat живут в assets.ts
  }
}
