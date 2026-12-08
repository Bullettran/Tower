/**
 * actors/projectileRenderer.ts — снаряды «мазок довода» (И2, арт §5.3).
 *
 * Один InstancedMesh(capsule, projectile) на все снаряды = 1 draw call на любую
 * численность. Позиция интерполируется prev → cur; ориентация — ось Y капсюля
 * вдоль вектора полёта; масштаб (1, 1 + v × stretchPerSpeed, 1) — «мазок»
 * вытягивается по скорости. Материал additive-unlit, цвет из конфига палитры.
 * Аллокаций в sync нет (D1').
 */

import * as THREE from "three";
import { PROJECTILE_CONFIG, TOWER_CONFIG } from "../config";
import { getGeo, getMat } from "../world/assets";
import type { ProjectileState } from "../types";

const UP_AXIS = new THREE.Vector3(0, 1, 0);
/** Нулевое направление — неориентированный снаряд ещё не летел (не должно быть видно). */
const ZERO_AXIS = new THREE.Vector3(0, 0, 0);

export class ProjectileRenderer {
  private readonly mesh: THREE.InstancedMesh;
  private readonly capacity: number;

  // Временные объекты рендера — созданы один раз, в sync не аллоцируются (D1').
  private readonly baseMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpDir = new THREE.Vector3();

  constructor(parent: THREE.Object3D, capacity: number) {
    this.capacity = capacity;
    this.mesh = new THREE.InstancedMesh(
      getGeo("capsule"),
      getMat("projectile"),
      capacity,
    );
    this.mesh.frustumCulled = false; // снаряды по всей карте — bounds не считаем
    this.mesh.castShadow = false; // additive-мазок теней не отбрасывает
    this.mesh.receiveShadow = false;

    // Скорость полёта — свойство типа башни: выстрел задаёт её снаряду (§12).
    const speed = TOWER_CONFIG.TYPES.relay.projectileSpeed;
    this.stretchY = 1 + speed * PROJECTILE_CONFIG.VIEW.stretchPerSpeed;

    this.reset();
    parent.add(this.mesh);
  }

  /** Вытягивание капсюля по скорости (посчитано один раз в конструкторе). */
  private readonly stretchY: number;

  /** Только из render(alpha). Читает список снарядов, пишет матрицы. */
  sync(list: readonly ProjectileState[], alpha: number): void {
    const n = Math.min(list.length, this.capacity);
    let anyAlive = false;
    for (let i = 0; i < n; i++) {
      const p = list[i]!;
      if (!p.alive) {
        this.baseMat.makeScale(0, 0, 0);
        this.mesh.setMatrixAt(i, this.baseMat);
        continue;
      }
      anyAlive = true;
      // Интерполяция полёта между логическими шагами (120/144 Гц без дрожания).
      const x = p.prevX + (p.curX - p.prevX) * alpha;
      const y = p.prevY + (p.curY - p.prevY) * alpha;
      const z = p.prevZ + (p.curZ - p.prevZ) * alpha;
      // Ориентация: ось Y капсюля вдоль вектора полёта (масштаб растягивает по Y).
      this.tmpDir.set(p.dirX, p.dirY, p.dirZ);
      if (this.tmpDir.lengthSq() > 1e-12) this.tmpQuat.setFromUnitVectors(UP_AXIS, this.tmpDir);
      else this.tmpQuat.setFromUnitVectors(UP_AXIS, ZERO_AXIS); // нулевой вектор — не бывает видимым
      this.tmpPos.set(x, y, z);
      this.tmpScale.set(1, this.stretchY, 1);
      this.baseMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.mesh.setMatrixAt(i, this.baseMat);
    }
    this.mesh.visible = anyAlive; // пустой пул — 0 draw calls
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Скрыть всех (рестарт): нулевой масштаб во всех слотах. */
  reset(): void {
    this.baseMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.capacity; i++) this.mesh.setMatrixAt(i, this.baseMat);
    this.mesh.instanceMatrix.needsUpdate = true;
  }

  /** Освободить инстанс-буфер и снять с графа; общие geo/mat живут в assets.ts. */
  dispose(): void {
    this.mesh.dispose();
    this.mesh.removeFromParent();
  }
}
