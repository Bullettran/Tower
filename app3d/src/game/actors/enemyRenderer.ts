/**
 * actors/enemyRenderer.ts — визуал врагов «Хмырь-робот» (И1, арт §5.2).
 *
 * Один робот = 6 инстансов в шести общих InstancedMesh → 6 draw calls на ЛЮБУЮ
 * численность (бюджет арт §5.2 ≤ 8). Индекс инстанса = id врага = слот пула.
 * Логика (systems/enemies.ts) не знает о THREE: рендерер читает EnemyState и
 * пишет матрицы ТОЛЬКО здесь, внутри render(alpha) — поза интерполируется
 * prev → cur, шаг привязан к пройденным метрам, а не ко времени (не дрожит
 * на 120/144 Гц). Аллокаций в sync нет: временные Matrix4/Vector3/Quaternion/
 * Color — поля класса, созданы один раз.
 *
 * Цвета — через instanceColor с базовым белым (урок Л1: иначе перемножается
 * в чёрное); на враге нет ни циана, ни янтаря — только малина (арт §1.2).
 */

import * as THREE from "three";
import { ENEMY_CONFIG, PALETTE, WALKWAY_CONFIG } from "../config";
import { getGeo, getMat } from "../world/assets";
import { headTiltRad, screenPlacement } from "./enemyLayout";
import type { EnemyState } from "../types";

const DEG = Math.PI / 180;
const HALF_PI = Math.PI / 2;
const TWO_PI = Math.PI * 2;
/** Ось поворота базы: диорама не кренится, робот вращается только вокруг Y. */
const UP_AXIS = new THREE.Vector3(0, 1, 0);

export class EnemyRenderer {
  private readonly body: THREE.InstancedMesh; // 2i — корпус, 2i+1 — голова
  private readonly hump: THREE.InstancedMesh; // i — горб-батарея
  private readonly limbs: THREE.InstancedMesh; // 5i+k: нога L/R, рука L/R, стержень антенны
  private readonly screen: THREE.InstancedMesh; // i — экран-лицо
  private readonly tip: THREE.InstancedMesh; // i — наконечник антенны
  private readonly shadow: THREE.InstancedMesh; // i — контактное пятно
  private readonly capacity: number;

  // Последнее состояние цвета на слот: писать только при смене (§13).
  private readonly flashState: Uint8Array; // 1 — вспышка попадания на корпусе/голове
  private readonly fadeState: Uint8Array; // 1 — экран/наконечник гаснут (смерть)

  // Временные объекты рендера: в sync не аллоцируются (D1').
  private readonly baseMat = new THREE.Matrix4();
  private readonly frameMat = new THREE.Matrix4();
  private readonly localMat = new THREE.Matrix4();
  private readonly rotAux = new THREE.Matrix4();
  private readonly partMat = new THREE.Matrix4();
  private readonly tmpPos = new THREE.Vector3();
  private readonly tmpScale = new THREE.Vector3();
  private readonly tmpQuat = new THREE.Quaternion();
  private readonly tmpColor = new THREE.Color();

  constructor(parent: THREE.Object3D, capacity: number) {
    this.capacity = capacity;
    const V = ENEMY_CONFIG.VIEW;
    this.body = new THREE.InstancedMesh(getGeo("box"), getMat("enemyBody"), capacity * 2);
    this.hump = new THREE.InstancedMesh(getGeo("bulb"), getMat("rust"), capacity);
    this.limbs = new THREE.InstancedMesh(getGeo("cyl"), getMat("rust"), capacity * 5);
    this.screen = new THREE.InstancedMesh(getGeo("wallPlane"), getMat("enemyScreen"), capacity);
    this.tip = new THREE.InstancedMesh(getGeo("bulb"), getMat("enemyGlow"), capacity);
    this.shadow = new THREE.InstancedMesh(getGeo("plane"), getMat("enemyShadow"), capacity);
    for (const m of [this.body, this.hump, this.limbs, this.screen, this.tip, this.shadow]) {
      // Инстансы двигаются по всей карте — culling по bounds не считается (паттерн markers).
      m.frustumCulled = false;
      // Теневая карта статична (R-3D-2): движущихся она не рисует — вместо неё пятно.
      m.castShadow = false;
    }
    this.body.receiveShadow = true;
    this.hump.receiveShadow = true;
    this.limbs.receiveShadow = true;

    this.flashState = new Uint8Array(capacity);
    this.fadeState = new Uint8Array(capacity);

    // Цвета инстансов инициализированы сразу (урок Л1: «как есть» = белый) и больше
    // не меняются: вариативность врага не нужна, яркость акцентов — константы конфига.
    this.tmpColor.setScalar(1);
    for (let i = 0; i < capacity * 2; i++) this.body.setColorAt(i, this.tmpColor);
    for (let i = 0; i < capacity * 5; i++) this.limbs.setColorAt(i, this.tmpColor);
    for (let i = 0; i < capacity; i++) this.hump.setColorAt(i, this.tmpColor);
    for (let i = 0; i < capacity; i++) this.shadow.setColorAt(i, this.tmpColor);
    this.tmpColor.setScalar(V.SCREEN_GLOW); // белый × яркость: малина уже в текстуре лица
    for (let i = 0; i < capacity; i++) this.screen.setColorAt(i, this.tmpColor);
    this.tmpColor.set(PALETTE.neonMagenta).multiplyScalar(V.TIP_GLOW);
    for (let i = 0; i < capacity; i++) this.tip.setColorAt(i, this.tmpColor);

    this.reset(); // пустой пул = нулевой масштаб во всех слотах: ничего не рисуется
    parent.add(this.body, this.hump, this.limbs, this.screen, this.tip, this.shadow);
  }

  /** Скрыть всех (рестарт): нулевой масштаб во всех слотах, буферы перезалиты. */
  reset(): void {
    this.localMat.makeScale(0, 0, 0);
    for (let i = 0; i < this.capacity * 2; i++) this.body.setMatrixAt(i, this.localMat);
    for (let i = 0; i < this.capacity * 5; i++) this.limbs.setMatrixAt(i, this.localMat);
    for (let i = 0; i < this.capacity; i++) {
      this.hump.setMatrixAt(i, this.localMat);
      this.screen.setMatrixAt(i, this.localMat);
      this.tip.setMatrixAt(i, this.localMat);
      this.shadow.setMatrixAt(i, this.localMat);
    }
    this.body.instanceMatrix.needsUpdate = true;
    this.hump.instanceMatrix.needsUpdate = true;
    this.limbs.instanceMatrix.needsUpdate = true;
    this.screen.instanceMatrix.needsUpdate = true;
    this.tip.instanceMatrix.needsUpdate = true;
    this.shadow.instanceMatrix.needsUpdate = true;
  }

  /** Только из render(alpha). Читает список врагов, пишет матрицы и цвета частей. */
  sync(list: readonly EnemyState[], alpha: number): void {
    const n = Math.min(list.length, this.capacity);
    let flashDirty = false;
    let fadeDirty = false;
    let anyAlive = false;
    for (let i = 0; i < n; i++) {
      const e = list[i]!;
      if (e.alive) {
        anyAlive = true;
        this.writeEnemy(e, alpha);
        // Вспышка попадания (И2, §13): белый × FLASH_GAIN на корпус и голову,
        // запись только на переходе состояния слота.
        const flashOn = !e.dying && e.flash > 0;
        if (flashOn !== (this.flashState[i] === 1)) {
          this.flashState[i] = flashOn ? 1 : 0;
          this.tmpColor.setScalar(flashOn ? ENEMY_CONFIG.FLASH_GAIN : 1);
          this.body.setColorAt(i * 2, this.tmpColor);
          this.body.setColorAt(i * 2 + 1, this.tmpColor);
          flashDirty = true;
        }
        // Гашение экрана и наконечника при смерти: ×(1 − t); у живого — норма.
        // Состояние 1 после смерти сбрасывается в первом кадре нового слота.
        const fading = e.dying;
        if (fading || this.fadeState[i] === 1) {
          const t = fading ? 1 - e.deathTimer / ENEMY_CONFIG.DEATH_TIME : 0;
          this.tmpColor.setScalar(ENEMY_CONFIG.VIEW.SCREEN_GLOW * (1 - t));
          this.screen.setColorAt(i, this.tmpColor);
          this.tmpColor.set(PALETTE.neonMagenta).multiplyScalar(ENEMY_CONFIG.VIEW.TIP_GLOW * (1 - t));
          this.tip.setColorAt(i, this.tmpColor);
          this.fadeState[i] = fading ? 1 : 0;
          fadeDirty = true;
        }
      } else {
        this.hideEnemy(i);
      }
    }
    // Пустой пул — меши снимаются с отрисовки целиком: на титуле лишних draw calls нет.
    this.body.visible = anyAlive;
    this.hump.visible = anyAlive;
    this.limbs.visible = anyAlive;
    this.screen.visible = anyAlive;
    this.tip.visible = anyAlive;
    this.shadow.visible = anyAlive;
    // Одна пометка на меш за кадр (спека §9): буферы перезаливаются целиком.
    this.body.instanceMatrix.needsUpdate = true;
    this.hump.instanceMatrix.needsUpdate = true;
    this.limbs.instanceMatrix.needsUpdate = true;
    this.screen.instanceMatrix.needsUpdate = true;
    this.tip.instanceMatrix.needsUpdate = true;
    this.shadow.instanceMatrix.needsUpdate = true;
    if (flashDirty && this.body.instanceColor) this.body.instanceColor.needsUpdate = true;
    if (fadeDirty) {
      if (this.screen.instanceColor) this.screen.instanceColor.needsUpdate = true;
      if (this.tip.instanceColor) this.tip.instanceColor.needsUpdate = true;
    }
  }

  /** Освободить инстанс-буферы и снять с графа; общие geo/mat живут в assets.ts. */
  dispose(): void {
    for (const m of [this.body, this.hump, this.limbs, this.screen, this.tip, this.shadow]) {
      m.dispose(); // освобождает instanced-буферы (паттерн markers.dispose)
      m.removeFromParent();
    }
  }

  /* ============================== Внутреннее ============================== */

  /** Записать все части одного живого врага (локальная система робота — арт §5.2). */
  private writeEnemy(e: EnemyState, alpha: number): void {
    const V = ENEMY_CONFIG.VIEW;
    const i = e.id;
    // Интерполяция позы между логическими шагами: 120/144 Гц без дрожания.
    const x = e.prevX + (e.curX - e.prevX) * alpha;
    const y = e.prevY + (e.curY - e.prevY) * alpha;
    const z = e.prevZ + (e.curZ - e.prevZ) * alpha;
    const dist = e.prevDist + (e.distAlongPath - e.prevDist) * alpha;
    // heading — по кратчайшей дуге: разворот через ±π не крутит робота «через низ».
    let hd = e.curHeading - e.prevHeading;
    hd = ((hd + Math.PI) % TWO_PI + TWO_PI) % TWO_PI - Math.PI;
    const rotY = HALF_PI - (e.prevHeading + hd * alpha);

    // База: точка пути + ВЕРХНЯЯ плоскость настила. Настил — бокс толщиной THICK
    // с центром на LIFT, его верх = LIFT + THICK/2: стой именно на нём (дефект приёмки:
    // при базе на LIFT ноги утопали в доску на THICK/2 = 2.5 см).
    this.tmpPos.set(x, y + WALKWAY_CONFIG.LIFT + WALKWAY_CONFIG.THICK / 2, z);
    this.tmpQuat.setFromAxisAngle(UP_AXIS, rotY);
    this.tmpScale.set(1, 1, 1);
    this.baseMat.compose(this.tmpPos, this.tmpQuat, this.tmpScale);

    // Смерть (И2, §13): валится набок вокруг продольной оси (локальная Z) с
    // замедлением к концу: угол = −90° × (1 − (1 − t)²), t = 1 − deathTimer/DEATH_TIME.
    // Поза шага замирает сама: дистанция умирающего не меняется.
    if (e.dying) {
      const t = 1 - e.deathTimer / ENEMY_CONFIG.DEATH_TIME;
      this.rotAux.makeRotationZ(-HALF_PI * (1 - (1 - t) * (1 - t)));
      this.frameMat.multiplyMatrices(this.baseMat, this.rotAux);
      this.baseMat.copy(this.frameMat);
    }

    // Шаг: фаза = пройденные метры × STEP_RAD_PER_M — привязана к пути, не ко времени.
    const phase = dist * V.STEP_RAD_PER_M;
    const legSwing = Math.sin(phase) * V.LEG_SWING_RAD;
    const armSwing = Math.sin(phase) * V.ARM_SWING_RAD;
    const bob = Math.abs(Math.sin(phase)) * V.BOB;
    const roll = Math.sin(phase) * V.ROLL_RAD;

    const tilt = V.TORSO.tiltDeg * DEG;
    const headY = V.TORSO.y + V.TORSO.h + V.HEAD.h / 2 + bob;
    // Голова сидит на наклонённом корпусе: верхняя грань уехала вперёд на sin(tilt)·h.
    const headZ = Math.sin(tilt) * V.TORSO.h + V.HEAD.forward;

    // Корпус: низ на TORSO.y, наклон вперёд + крен шага; боб поднимает весь верх.
    this.writePart(this.body, i * 2, tilt, roll, 0, V.TORSO.y + V.TORSO.h / 2 + bob, 0, V.TORSO.w, V.TORSO.h, V.TORSO.d);
    // Голова: своя «сгорбленность» вниз (HEAD.tiltDeg) — раскладка в enemyLayout.
    this.writePart(this.body, i * 2 + 1, headTiltRad(), 0, 0, headY, headZ, V.HEAD.w, V.HEAD.h, V.HEAD.d);
    // Горб-батарея: сплюснутая по Y сфера сзади-сверху.
    this.writePart(this.hump, i, 0, 0, 0, V.HUMP.up + bob, -V.HUMP.back, V.HUMP.r, V.HUMP.r * V.HUMP.squash, V.HUMP.r);

    // Ноги: штурвал от бедра на высоте LEG.h (прямая нога касается настила).
    // Центр цилиндра = бедро + R·(0,-h/2,0): y падает по cos, z уходит по -sin.
    const legL = legSwing;
    const legR = -legSwing;
    this.writePart(this.limbs, i * 5, legL, 0, -V.LEG.spread, V.LEG.h - (V.LEG.h / 2) * Math.cos(legL), -(V.LEG.h / 2) * Math.sin(legL), V.LEG.r, V.LEG.h, V.LEG.r);
    this.writePart(this.limbs, i * 5 + 1, legR, 0, V.LEG.spread, V.LEG.h - (V.LEG.h / 2) * Math.cos(legR), -(V.LEG.h / 2) * Math.sin(legR), V.LEG.r, V.LEG.h, V.LEG.r);

    // Руки: свисают вперёд-вниз (hangDeg), качаются противофазно своим ногам.
    // Поворот -hang (а не +) — нижний конец цилиндра уходит в +z, к лицу.
    const hang = V.ARM.hangDeg * DEG;
    const armL = -hang - armSwing;
    const armR = -hang + armSwing;
    this.writePart(this.limbs, i * 5 + 2, armL, 0, -V.ARM.spread, V.ARM.y + bob - (V.ARM.h / 2) * Math.cos(armL), -(V.ARM.h / 2) * Math.sin(armL), V.ARM.r, V.ARM.h, V.ARM.r);
    this.writePart(this.limbs, i * 5 + 3, armR, 0, V.ARM.spread, V.ARM.y + bob - (V.ARM.h / 2) * Math.cos(armR), -(V.ARM.h / 2) * Math.sin(armR), V.ARM.r, V.ARM.h, V.ARM.r);

    // Антенна: стержень из головы вверх-назад; наконечник — на верхнем торце.
    const antZ = headZ - V.ANTENNA.back;
    this.writePart(this.limbs, i * 5 + 4, 0, 0, 0, headY + V.HEAD.h / 2 + V.ANTENNA.h / 2, antZ, V.ANTENNA.r, V.ANTENNA.h, V.ANTENNA.r);
    this.writePart(this.tip, i, 0, 0, 0, headY + V.HEAD.h / 2 + V.ANTENNA.h + V.ANTENNA.tipR, antZ, V.ANTENNA.tipR, V.ANTENNA.tipR, V.ANTENNA.tipR);

    // Экран-лицо: лежит НА наклонённой морде вместе с головой (раскладка — enemyLayout).
    // Вертикальный экран на z = d/2+off утопал в бокс: наклонённая грань нависала
    // над верхней кромкой лица (дефект приёмки И1).
    const screen = screenPlacement();
    this.writePart(this.screen, i, screen.rx, 0, 0, headY + screen.y, headZ + screen.z, V.SCREEN.w, V.SCREEN.h, 1);

    // Контактная тень: пятно над плоскостью стоп (lift от базы робота), развёрнуто по heading.
    this.writePart(this.shadow, i, 0, 0, 0, V.SHADOW.lift, 0, V.SHADOW.w, 1, V.SHADOW.d);
  }

  /**
   * Записать одну часть: world = base ∘ (T(перенос) ∘ R(rx, rz) ∘ S(масштаб)).
   * Все матрицы — переиспользуемые поля класса: аллокаций в кадре нет (D1').
   */
  private writePart(
    mesh: THREE.InstancedMesh,
    index: number,
    rx: number,
    rz: number,
    px: number,
    py: number,
    pz: number,
    sx: number,
    sy: number,
    sz: number,
  ): void {
    this.localMat.makeRotationX(rx);
    if (rz !== 0) {
      this.rotAux.makeRotationZ(rz);
      this.localMat.multiply(this.rotAux);
    }
    this.tmpScale.set(sx, sy, sz);
    this.localMat.scale(this.tmpScale);
    this.localMat.setPosition(px, py, pz);
    this.partMat.multiplyMatrices(this.baseMat, this.localMat);
    mesh.setMatrixAt(index, this.partMat);
  }

  /** Слот без живого врага — нулевой масштаб во всех его инстансах (спека §9). */
  private hideEnemy(i: number): void {
    this.localMat.makeScale(0, 0, 0);
    this.body.setMatrixAt(i * 2, this.localMat);
    this.body.setMatrixAt(i * 2 + 1, this.localMat);
    this.hump.setMatrixAt(i, this.localMat);
    for (let k = 0; k < 5; k++) this.limbs.setMatrixAt(i * 5 + k, this.localMat);
    this.screen.setMatrixAt(i, this.localMat);
    this.tip.setMatrixAt(i, this.localMat);
    this.shadow.setMatrixAt(i, this.localMat);
  }
}
