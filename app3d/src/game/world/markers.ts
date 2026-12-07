/**
 * world/markers.ts — маркеры площадок под башни и ховер-подсветка клетки (арт §6, T6-упрощённо).
 *
 * Все контуры — один InstancedMesh, все заливки — второй: 2 draw calls на всю карту.
 * Пульс свободных площадок — через instanceColor (яркость 0.55 ↔ 0.95, период 2.4 с,
 * фаза по индексу, чтобы не «дышали» в унисон). Время копится в update(dt),
 * применяется в render — разделение логики и рендера соблюдено.
 *
 * Режима постройки и кликов по площадкам здесь НЕТ — это Л2/геймплей.
 */

import * as THREE from "three";
import { MARKER_CONFIG } from "../config";
import { cellToWorld, type LevelMap } from "../core/grid";
import { getGeo, getMat } from "./assets";
import type { Vec3 } from "../types";

const TWO_PI = Math.PI * 2;

export class PadMarkers {
  private readonly rings: THREE.InstancedMesh;
  private readonly fills: THREE.InstancedMesh;
  private readonly tmpColor = new THREE.Color();
  private pulseTime = 0;
  private readonly count: number;

  constructor(parent: THREE.Object3D, level: LevelMap) {
    const pads = level.pads;
    this.count = pads.length;

    this.rings = new THREE.InstancedMesh(getGeo("padRing"), getMat("markerRing"), this.count);
    this.fills = new THREE.InstancedMesh(getGeo("padFill"), getMat("markerFill"), this.count);
    // Инстансы статичны и все внутри карты; отключаем culling, чтобы не считать bounds инстансов.
    this.rings.frustumCulled = false;
    this.fills.frustumCulled = false;

    const m = new THREE.Matrix4();
    const p: Vec3 = { x: 0, y: 0, z: 0 };
    for (let i = 0; i < this.count; i++) {
      cellToWorld(pads[i]!, p);
      const y = level.deckHeightAt(pads[i]!) + MARKER_CONFIG.LIFT;
      m.makeTranslation(p.x, y, p.z);
      this.rings.setMatrixAt(i, m);
      this.fills.setMatrixAt(i, m);
      // Начальный цвет — обязателен: instanceColor появляется только после первого setColorAt.
      this.rings.setColorAt(i, this.tmpColor.setScalar(1));
    }
    parent.add(this.rings, this.fills);
  }

  /** Копит время пульса. Вызывается из update(dt) и только в состоянии playing. */
  update(dt: number): void {
    this.pulseTime += dt;
  }

  /** Применяет пульс к instanceColor. Вызывается из render — читает только накопленное время. */
  apply(): void {
    const { PULSE_MIN, PULSE_MAX, PULSE_PERIOD, PULSE_PHASE_STEP } = MARKER_CONFIG;
    for (let i = 0; i < this.count; i++) {
      const phase = (this.pulseTime / PULSE_PERIOD) * TWO_PI + i * PULSE_PHASE_STEP;
      const s = PULSE_MIN + (PULSE_MAX - PULSE_MIN) * (0.5 + 0.5 * Math.sin(phase));
      this.rings.setColorAt(i, this.tmpColor.setScalar(s));
    }
    if (this.rings.instanceColor) this.rings.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.rings.dispose(); // освобождает instanced-буферы; общие geo/mat живут в assets.ts
    this.fills.dispose();
    this.rings.removeFromParent();
    this.fills.removeFromParent();
  }
}

/** Ховер-подсветка клетки: одна янтарная плоскость, переставляется за курсором (T6-упрощённо). */
export class HoverHighlight {
  private readonly mesh: THREE.Mesh;

  constructor(parent: THREE.Object3D) {
    this.mesh = new THREE.Mesh(getGeo("plane"), getMat("hover"));
    this.mesh.scale.setScalar(MARKER_CONFIG.HOVER_SIZE);
    this.mesh.visible = false;
    parent.add(this.mesh);
  }

  /** Показать на клетке (мировые координаты центра + высота палубы). */
  showAt(x: number, deckY: number, z: number): void {
    this.mesh.position.set(x, deckY + MARKER_CONFIG.LIFT + 0.01, z);
    this.mesh.visible = true;
  }

  hide(): void {
    this.mesh.visible = false;
  }

  dispose(): void {
    this.mesh.removeFromParent();
  }
}
