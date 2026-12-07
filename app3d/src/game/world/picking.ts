/**
 * world/picking.ts — выбор клетки мышью (D4').
 *
 * Raycast НЕ по мешам города (там антенны/парапеты — промах сквозь декор, R-3D-3),
 * а на одну математическую плоскость палубы y=0: точка пересечения → worldToCell.
 * Пересчёт — только когда курсор сдвинулся (флаг dirty), не каждый кадр.
 */

import * as THREE from "three";
import { worldToCell, type GridCoord } from "../core/grid";

export class GridPicker {
  private readonly ray = new THREE.Raycaster();
  private readonly ndc = new THREE.Vector2();
  /** Плоскость палубы y=0: n·p + constant = 0. */
  private readonly deckPlane = new THREE.Plane(new THREE.Vector3(0, 1, 0), 0);
  private readonly hit = new THREE.Vector3();
  /** Переиспользуемый результат — без аллокаций на pointermove. */
  private readonly out: GridCoord = { col: 0, row: 0 };

  private clientX = 0;
  private clientY = 0;
  private dirty = false;
  private inside = false;

  private readonly onPointerMove: (e: PointerEvent) => void;
  private readonly onPointerLeave: () => void;

  constructor(
    private readonly camera: THREE.Camera,
    private readonly dom: HTMLElement,
  ) {
    this.onPointerMove = (e) => {
      this.clientX = e.clientX;
      this.clientY = e.clientY;
      this.inside = true;
      this.dirty = true;
    };
    this.onPointerLeave = () => {
      this.inside = false;
      this.dirty = true;
    };
    dom.addEventListener("pointermove", this.onPointerMove);
    dom.addEventListener("pointerleave", this.onPointerLeave);
  }

  /**
   * Клетка под курсором или null (вне поля / курсор ушёл с канваса).
   * Пересчитывает raycast только если курсор двигался с прошлого вызова.
   * Возвращаемый объект переиспользуется — не хранить ссылку между кадрами.
   */
  hover(): GridCoord | null {
    if (!this.dirty) return this.inside ? this.lastHover() : null;
    this.dirty = false;
    if (!this.inside) {
      this.out.col = -1;
      this.out.row = -1;
      return null;
    }
    const rect = this.dom.getBoundingClientRect();
    this.ndc.set(
      ((this.clientX - rect.left) / rect.width) * 2 - 1,
      -((this.clientY - rect.top) / rect.height) * 2 + 1,
    );
    this.ray.setFromCamera(this.ndc, this.camera);
    if (!this.ray.ray.intersectPlane(this.deckPlane, this.hit)) {
      this.out.col = -1;
      this.out.row = -1;
      return null;
    }
    const cell = worldToCell(this.hit.x, this.hit.z);
    if (!cell) {
      this.out.col = -1;
      this.out.row = -1;
      return null;
    }
    this.out.col = cell.col;
    this.out.row = cell.row;
    return this.out;
  }

  private lastHover(): GridCoord | null {
    return this.out.col >= 0 ? this.out : null;
  }

  dispose(): void {
    this.dom.removeEventListener("pointermove", this.onPointerMove);
    this.dom.removeEventListener("pointerleave", this.onPointerLeave);
  }
}
