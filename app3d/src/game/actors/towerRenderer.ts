/**
 * actors/towerRenderer.ts — визуал башни «Ретранслятор доводов» (И2, арт §5.1).
 *
 * Все башни — 4 InstancedMesh = 4 draw calls на любую численность (бюджет ≤ 5):
 * сталь (основание + мачта + 3 уса), ржавый корпус, обод, линза. Индекс инстанса =
 * id башни = слот системы. «База» (основание, корпус, обод) статична; «голова»
 * (мачта, линза, усы) поворачивается к цели: rotY = π/2 − yaw, yaw интерполируется
 * prevYaw → yaw по кратчайшей дуге. Вспышка выстрела (линза ×5 и ×1.35 на 90 мс,
 * спад обода 2.2 → 1.4 за 250 мс, откат головы 4 см за 150 мс) — из sinceShot
 * логического состояния. Цвета — instanceColor, пишутся только при смене состояния
 * слота; needsUpdate — только в тот кадр (§11). Аллокаций в sync нет (D1').
 */

import * as THREE from "three";
import { PALETTE, TOWER_CONFIG } from "../config";
import { getGeo, getMat } from "../world/assets";
import type { TowerState } from "../types";

const DEG = Math.PI / 180;
const HALF_PI = Math.PI / 2;
const TWO_PI = Math.PI * 2;
const UP_AXIS = new THREE.Vector3(0, 1, 0);

export class TowerRenderer {
  private readonly steel: THREE.InstancedMesh; // 5i основание, 5i+1 мачта, 5i+2..4 усы
  private readonly body: THREE.InstancedMesh; // i — ржавый корпус
  private readonly ring: THREE.InstancedMesh; // i — обод-кольцо
  private readonly lens: THREE.InstancedMesh; // i — линза
  private readonly capacity: number;

  // Последнее записанное состояние цвета на слот: писать только при смене (§11).
  private readonly lensFlashState: Uint8Array; // 1 — вспышка линзы
  private readonly ringDecayState: Uint8Array; // 1 — обод в спаде после выстрела

  // Временные объекты рендера — созданы один раз, в sync не аллоцируются (D1').
  private readonly baseMat = new THREE.Matrix4();
  private readonly headMat = new THREE.Matrix4();
  private readonly localMat = new THREE.Matrix4();
  private readonly partMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpDir = new THREE.Vector3();
  private readonly tmpColor = new THREE.Color();

  constructor(parent: THREE.Object3D, capacity: number) {
    this.capacity = capacity;
    const V = TOWER_CONFIG.VIEW;
    this.steel = new THREE.InstancedMesh(getGeo("cyl"), getMat("towerSteel"), capacity * 5);
    this.body = new THREE.InstancedMesh(getGeo("box"), getMat("rust"), capacity);
    this.ring = new THREE.InstancedMesh(getGeo("towerRing"), getMat("towerGlow"), capacity);
    this.lens = new THREE.InstancedMesh(getGeo("lens"), getMat("towerGlow"), capacity);
    for (const m of [this.steel, this.body, this.ring, this.lens]) {
      // Инстансы по всей карте — culling по bounds не считается; теневая карта
      // статичная (R-3D-2), движущиеся головы она не рисует.
      m.frustumCulled = false;
      m.castShadow = false;
    }
    this.steel.receiveShadow = true;
    this.body.receiveShadow = true;

    this.lensFlashState = new Uint8Array(capacity);
    this.ringDecayState = new Uint8Array(capacity);

    // Цвета инстансов инициализированы (урок Л1). Сталь/корпус — «как есть»;
    // неон — состояния покоя, дальше пишется только при смене состояния слота.
    this.tmpColor.setScalar(1);
    for (let i = 0; i < capacity * 5; i++) this.steel.setColorAt(i, this.tmpColor);
    for (let i = 0; i < capacity; i++) this.body.setColorAt(i, this.tmpColor);
    this.tmpColor.set(PALETTE.neonCyan).multiplyScalar(V.RING_GLOW);
    for (let i = 0; i < capacity; i++) this.ring.setColorAt(i, this.tmpColor);
    this.tmpColor.set(PALETTE.neonCyan).multiplyScalar(V.LENS_GLOW);
    for (let i = 0; i < capacity; i++) this.lens.setColorAt(i, this.tmpColor);

    this.reset(); // пустой пул — нулевой масштаб: ничего не рисуется
    parent.add(this.steel, this.body, this.ring, this.lens);
  }

  /** Только из render(alpha). Читает список башен, пишет матрицы и цвета состояний. */
  sync(list: readonly TowerState[], alpha: number): void {
    const V = TOWER_CONFIG.VIEW;
    const n = Math.min(list.length, this.capacity);
    let lensDirty = false;
    let ringDirty = false;
    let anyAlive = false;
    for (let i = 0; i < n; i++) {
      const t = list[i]!;
      if (!t.alive) {
        this.hideTower(i);
        continue;
      }
      anyAlive = true;

      // yaw — по кратчайшей дуге (разворот через ±π не крутит голову «через низ»).
      let hd = t.yaw - t.prevYaw;
      hd = ((hd + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
      const rotY = HALF_PI - (t.prevYaw + hd * alpha);

      // База: центр площадки на палубе (площадки всегда на y=0, D3), не вращается.
      this.tmpPos.set(t.x, 0, t.z);
      this.tmpQuat.identity();
      this.tmpScale.set(1, 1, 1);
      this.baseMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);

      // Голова: поворот к цели + откат назад (локальный −z) после выстрела.
      const recoil =
        t.sinceShot < V.SHOT_RECOIL_TIME ? V.SHOT_RECOIL * (1 - t.sinceShot / V.SHOT_RECOIL_TIME) : 0;
      this.tmpPos.set(t.x, 0, t.z);
      this.tmpQuat.setFromAxisAngle(UP_AXIS, rotY);
      this.tmpScale.set(1, 1, 1);
      this.headMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);
      this.headMat.setPosition(
        t.x - Math.sin(rotY) * recoil,
        0,
        t.z - Math.cos(rotY) * recoil,
      ); // локальный −z × R_y: сдвиг назад по курсу головы

      // База: основание (сталь), корпус (ржавый), обод.
      this.writePart(this.steel, i * 5, this.baseMat, 0, V.BASE.h / 2, 0, V.BASE.r, V.BASE.h, V.BASE.r);
      this.writePart(this.body, i, this.baseMat, 0, V.BODY.y + V.BODY.h / 2, 0, V.BODY.w, V.BODY.h, V.BODY.d);
      this.writePart(this.ring, i, this.baseMat, 0, V.RING.y, 0, 1, 1, 1);

      // Голова: мачта, усы (азимуты 0/120/240°), линза.
      const topY = V.MAST.y + V.MAST.h;
      this.writePart(this.steel, i * 5 + 1, this.headMat, 0, V.MAST.y + V.MAST.h / 2, 0, V.MAST.r, V.MAST.h, V.MAST.r);
      for (let k = 0; k < 3; k++) {
        const az = k * 120 * DEG;
        // Направление уса: наклон tiltDeg от вертикали в азимуте az (0° — вперёд, +z).
        const st = Math.sin(V.WHISKER.tiltDeg * DEG);
        this.tmpDir.set(st * Math.sin(az), Math.cos(V.WHISKER.tiltDeg * DEG), st * Math.cos(az));
        this.tmpQuat.setFromUnitVectors(UP_AXIS, this.tmpDir);
        const half = V.WHISKER.h / 2;
        this.writePartQuat(
          this.steel,
          i * 5 + 2 + k,
          this.headMat,
          this.tmpDir.x * half,
          topY + this.tmpDir.y * half,
          this.tmpDir.z * half,
          this.tmpQuat,
          V.WHISKER.r,
          V.WHISKER.h,
          V.WHISKER.r,
        );
      }
      // Линза: масштаб ×SHOT_LENS_SCALE, пока длится вспышка выстрела (§11).
      const lensFlash = t.sinceShot < V.SHOT_LENS_TIME;
      const lensScale = lensFlash ? V.LENS.r * V.SHOT_LENS_SCALE : V.LENS.r;
      this.writePart(this.lens, i, this.headMat, 0, V.LENS.y, 0, lensScale, lensScale, lensScale);

      // Цвета неона — писать только при смене состояния слота (§11).
      if (lensFlash !== (this.lensFlashState[i] === 1)) {
        this.lensFlashState[i] = lensFlash ? 1 : 0;
        this.tmpColor
          .set(PALETTE.neonCyan)
          .multiplyScalar(lensFlash ? V.SHOT_LENS_GLOW : V.LENS_GLOW);
        this.lens.setColorAt(i, this.tmpColor);
        lensDirty = true;
      }
      // Обод: честный спад яркости 2.2 → 1.4 за SHOT_RING_TIME — цвет пишется
      // каждый кадр окна (до 3 башен × 15 кадров — приемлемо); после окна —
      // разово значение покоя (переход по флагу слота, needsUpdate только в кадрах записи).
      const ringDecay = t.sinceShot < V.SHOT_RING_TIME;
      if (ringDecay || this.ringDecayState[i] === 1) {
        const g =
          V.RING_GLOW +
          (V.SHOT_RING_GLOW - V.RING_GLOW) *
            (ringDecay ? 1 - t.sinceShot / V.SHOT_RING_TIME : 0);
        this.tmpColor.set(PALETTE.neonCyan).multiplyScalar(g);
        this.ring.setColorAt(i, this.tmpColor);
        this.ringDecayState[i] = ringDecay ? 1 : 0;
        ringDirty = true;
      }
    }
    // Пустой пул — меши снимаются с отрисовки целиком (титул без лишних draw calls).
    this.steel.visible = anyAlive;
    this.body.visible = anyAlive;
    this.ring.visible = anyAlive;
    this.lens.visible = anyAlive;
    this.steel.instanceMatrix.needsUpdate = true;
    this.body.instanceMatrix.needsUpdate = true;
    this.ring.instanceMatrix.needsUpdate = true;
    this.lens.instanceMatrix.needsUpdate = true;
    if (lensDirty && this.lens.instanceColor) this.lens.instanceColor.needsUpdate = true;
    if (ringDirty && this.ring.instanceColor) this.ring.instanceColor.needsUpdate = true;
  }

  /** Скрыть всех (рестарт): нулевой масштаб во всех слотах. */
  reset(): void {
    this.localMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.capacity * 5; i++) this.steel.setMatrixAt(i, this.localMat);
    for (let i = 0; i < this.capacity; i++) {
      this.body.setMatrixAt(i, this.localMat);
      this.ring.setMatrixAt(i, this.localMat);
      this.lens.setMatrixAt(i, this.localMat);
    }
    this.steel.instanceMatrix.needsUpdate = true;
    this.body.instanceMatrix.needsUpdate = true;
    this.ring.instanceMatrix.needsUpdate = true;
    this.lens.instanceMatrix.needsUpdate = true;
  }

  /** Освободить инстанс-буферы и снять с графа; общие geo/mat живут в assets.ts. */
  dispose(): void {
    for (const m of [this.steel, this.body, this.ring, this.lens]) {
      m.dispose();
      m.removeFromParent();
    }
  }

  /* ============================== Внутреннее ============================== */

  /** Слот без башни — нулевой масштаб во всех его инстансах. */
  private hideTower(i: number): void {
    this.localMat.makeScale(0, 0, 0);
    for (let k = 0; k < 5; k++) this.steel.setMatrixAt(i * 5 + k, this.localMat);
    this.body.setMatrixAt(i, this.localMat);
    this.ring.setMatrixAt(i, this.localMat);
    this.lens.setMatrixAt(i, this.localMat);
  }

  /**
   * Часть с осью по кватерниону-identity (башенные части ориентируются целиком во
   * frame): world = frame ∘ (T(центр) ∘ S(масштаб)). Матрицы — поля класса (D1').
   */
  private writePart(
    mesh: THREE.InstancedMesh,
    index: number,
    frame: THREE.Matrix4,
    px: number,
    py: number,
    pz: number,
    sx: number,
    sy: number,
    sz: number,
  ): void {
    this.tmpQuat.identity();
    this.writePartQuat(mesh, index, frame, px, py, pz, this.tmpQuat, sx, sy, sz);
  }

  /** Часть с произвольной ориентацией (кватернион): world = frame ∘ (T ∘ R(q) ∘ S). */
  private writePartQuat(
    mesh: THREE.InstancedMesh,
    index: number,
    frame: THREE.Matrix4,
    px: number,
    py: number,
    pz: number,
    q: THREE.Quaternion,
    sx: number,
    sy: number,
    sz: number,
  ): void {
    this.localMat.makeRotationFromQuaternion(q);
    this.tmpScale.set(sx, sy, sz);
    this.localMat.scale(this.tmpScale);
    this.localMat.setPosition(px, py, pz);
    this.partMat.multiplyMatrices(frame, this.localMat);
    mesh.setMatrixAt(index, this.partMat);
  }
}
