/**
 * world/life.ts — «Жизнь сцены» (Л5): мерцание неона, пар, течение воды,
 * покачивание проводов, дыхание роботов, дрейф тумана.
 *
 * Жёсткие правила этапа: ноль аллокаций в update/apply (все буферы и объекты
 * созданы в конструкторе), числа — только из config.ts, GPU-ресурсы — через
 * assets.ts (disposeAll сессии выгружает). Время копится в update(dt) (пауза
 * замораживает жизнь — как пульс маркеров), применяется в apply() из render.
 *
 * Мерцание — state machine на preallocated Float32Array: события редкие
 * (FLICKER_CONFIG.GAP), запись в aGlow/instanceColor только при смене ступени,
 * needsUpdate — по флагу dirty. Пар — GPU-петля (uTime), CPU буферы не трогает.
 */

import * as THREE from "three";
import {
  AMBIENT_CONFIG,
  CAMERA_CONFIG,
  FLICKER_CONFIG,
  LIGHT_CONFIG,
  STEAM_CONFIG,
  WATER_CONFIG,
} from "../config";
import {
  attachGlowAttr,
  getMat,
  getTex,
  makeFlickerable,
  makeSteamGeo,
  makeSwayable,
  swayTimeUniform,
} from "./assets";
import type { CityLifeHandles } from "./citykit";

/** Детерминированный PRNG (тот же mulberry32, что в world.ts/citykit.ts — стиль проекта). */
function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/**
 * Канал мерцания: state machine по инстансам одного меша.
 * write/flush — стратегия записи: aGlow-атрибут (emissive) или instanceColor (unlit).
 */
interface FlickerChannel {
  readonly count: number;
  /** Текущий множитель яркости по инстансам (1 = горит штатно). */
  readonly glow: Float32Array;
  /** Время следующего события, с (по накопленному времени жизни). */
  readonly nextEvent: Float32Array;
  /** Конец текущего провала, с. */
  readonly eventEnd: Float32Array;
  /** Время смены ступеньки дрожания внутри провала, с. */
  readonly stepAt: Float32Array;
  /** Уровень провала текущего события. */
  readonly level: Float32Array;
  readonly active: Uint8Array;
  readonly enabled: Uint8Array;
  /** Множители по типу узла (экраны — реже и мельче, лампочки — чаще). */
  readonly gapMult: number;
  readonly dipMult: number;
  dirty: boolean;
  write(i: number, v: number): void;
  flush(): void;
}

/** Базовая поза инстанса робота: декомпозирована один раз в конструкторе. */
interface RobotPose {
  torso: number;
  head: number;
  phase: number;
  tPos: THREE.Vector3;
  tQuat: THREE.Quaternion;
  tScale: THREE.Vector3;
  hPos: THREE.Vector3;
  hQuat: THREE.Quaternion;
  hScale: THREE.Vector3;
}

export class SceneLife {
  private time = 0;
  private waterOffset = 0;
  private readonly rand = mulberry32(FLICKER_CONFIG.SEED);
  private readonly channels: FlickerChannel[] = [];
  private readonly steamMat: THREE.ShaderMaterial | null = null;
  private readonly steamPoints: THREE.Points | null = null;
  private readonly waterTex: THREE.Texture;
  private readonly fog: THREE.FogExp2 | null;
  private readonly rustMesh: THREE.InstancedMesh | null;
  private readonly robots: RobotPose[] = [];
  private readonly tmpM = new THREE.Matrix4();
  private readonly tmpQ = new THREE.Quaternion();
  private readonly tmpTurnQ = new THREE.Quaternion();
  private readonly tmpS = new THREE.Vector3();
  private readonly tmpC = new THREE.Color();
  private static readonly AXIS_Y = new THREE.Vector3(0, 1, 0);

  constructor(scene: THREE.Scene, handles: CityLifeHandles) {
    const F = FLICKER_CONFIG;

    /** Общий конструктор канала: стартовые события разнесены случайно, чтобы
     *  город не мигнул хором на первых секундах. */
    const mkChannel = (
      count: number,
      gapMult: number,
      dipMult: number,
      write: (i: number, v: number) => void,
      flush: () => void,
    ): FlickerChannel => {
      const ch: FlickerChannel = {
        count,
        glow: new Float32Array(count).fill(1),
        nextEvent: new Float32Array(count),
        eventEnd: new Float32Array(count),
        stepAt: new Float32Array(count),
        level: new Float32Array(count),
        active: new Uint8Array(count),
        enabled: new Uint8Array(count).fill(1),
        gapMult,
        dipMult,
        dirty: false,
        write,
        flush,
      };
      for (let i = 0; i < count; i++) {
        ch.nextEvent[i] = lerp(F.GAP[0], F.GAP[1], this.rand()) * gapMult;
      }
      return ch;
    };

    // Вывески-глифы: aGlow умножает emissive (патч материала + клон геометрии — assets.ts).
    for (const mesh of handles.signMeshes) {
      // У наших мешей материал всегда одиночный (fillBoxes); у типа Object3D.material — union.
      makeFlickerable(mesh.material as THREE.Material);
      const attr = attachGlowAttr(mesh);
      this.channels.push(
        mkChannel(mesh.count, 1, 1, (i, v) => { attr.array[i] = v; }, () => {
          attr.needsUpdate = true;
        }),
      );
    }

    // Гирлянды: мерцают только BULB_COUNT «умирающих» лампочек (точечный штрих, арт §4.7).
    if (handles.bulbMesh) {
      const mesh = handles.bulbMesh;
      makeFlickerable(mesh.material as THREE.Material);
      const attr = attachGlowAttr(mesh);
      const ch = mkChannel(mesh.count, F.BULB_GAP_MULT, 1, (i, v) => { attr.array[i] = v; }, () => {
        attr.needsUpdate = true;
      });
      ch.enabled.fill(0);
      for (let k = 0; k < F.BULB_COUNT && k < mesh.count; k++) {
        ch.enabled[Math.floor(this.rand() * mesh.count)] = 1;
      }
      this.channels.push(ch);
    }

    // Экраны роботов: unlit-материал — мерцание через instanceColor от базового цвета.
    if (handles.screenMesh && handles.screenMesh.instanceColor) {
      const mesh = handles.screenMesh;
      const base = new Float32Array(mesh.count * 3);
      for (let i = 0; i < mesh.count; i++) {
        mesh.getColorAt(i, this.tmpC);
        base[i * 3] = this.tmpC.r;
        base[i * 3 + 1] = this.tmpC.g;
        base[i * 3 + 2] = this.tmpC.b;
      }
      const ch = mkChannel(
        mesh.count,
        F.SCREEN_GAP_MULT,
        F.SCREEN_DIP_MULT,
        (i, v) => {
          this.tmpC.setRGB(base[i * 3]! * v, base[i * 3 + 1]! * v, base[i * 3 + 2]! * v);
          mesh.setColorAt(i, this.tmpC);
        },
        () => {
          if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
        },
      );
      ch.enabled.fill(0);
      for (const idx of handles.flickerScreens) ch.enabled[idx] = 1;
      this.channels.push(ch);
    }

    // Пар: один Points на все эмиттеры; CPU к частицам не возвращается (GPU-петля).
    if (handles.steamSpots.length > 0) {
      const geo = makeSteamGeo(handles.steamSpots, STEAM_CONFIG.PER_EMITTER, STEAM_CONFIG.SEED);
      this.steamMat = getMat("steam") as THREE.ShaderMaterial;
      this.steamPoints = new THREE.Points(geo, this.steamMat);
      this.steamPoints.frustumCulled = false; // частицы поднимаются над базовыми точками
      scene.add(this.steamPoints);
    }

    // Покачивание проводов: патч wire-материала читает общий юниформ времени.
    makeSwayable(getMat("wire"));

    this.waterTex = getTex("waterRipple");
    this.fog = scene.fog instanceof THREE.FogExp2 ? scene.fog : null;

    // Роботы: базовые позы декомпозируем один раз — дальше только compose в tmp.
    this.rustMesh = handles.rustMesh;
    if (this.rustMesh) {
      for (const h of handles.robots) {
        const pose: RobotPose = {
          torso: h.torso,
          head: h.head,
          phase: h.phase,
          tPos: new THREE.Vector3(),
          tQuat: new THREE.Quaternion(),
          tScale: new THREE.Vector3(),
          hPos: new THREE.Vector3(),
          hQuat: new THREE.Quaternion(),
          hScale: new THREE.Vector3(),
        };
        this.rustMesh.getMatrixAt(h.torso, this.tmpM);
        this.tmpM.decompose(pose.tPos, pose.tQuat, pose.tScale);
        this.rustMesh.getMatrixAt(h.head, this.tmpM);
        this.tmpM.decompose(pose.hPos, pose.hQuat, pose.hScale);
        this.robots.push(pose);
      }
    }
  }

  /** Копит время и двигает state machine мерцания. Только из update(1/60) в playing. */
  update(dt: number): void {
    this.time += dt;
    // Течение воды: скролл offset emissiveMap (текстура общая только у воды). Оборот
    // по модулю 1 — float-точность юниформы не деградирует за часы сессии.
    this.waterOffset = (this.waterOffset + dt * WATER_CONFIG.SCROLL_SPEED) % 1;

    const F = FLICKER_CONFIG;
    const t = this.time;
    for (const ch of this.channels) {
      for (let i = 0; i < ch.count; i++) {
        if (!ch.enabled[i]) continue;
        if (ch.active[i]) {
          if (t >= ch.eventEnd[i]!) {
            ch.active[i] = 0; // неон ожил
            ch.glow[i] = 1;
            ch.write(i, 1);
            ch.dirty = true;
          } else if (t >= ch.stepAt[i]!) {
            // Ступенька дрожания: нерегулярные значения вокруг уровня провала.
            ch.glow[i] = ch.level[i]! * (0.55 + 0.45 * this.rand());
            ch.stepAt[i] = t + lerp(F.STEP[0], F.STEP[1], this.rand());
            ch.write(i, ch.glow[i]!);
            ch.dirty = true;
          }
        } else if (t >= ch.nextEvent[i]!) {
          const die = this.rand() < F.DIE_CHANCE;
          ch.level[i] = die
            ? lerp(F.DIE_LEVEL[0], F.DIE_LEVEL[1], this.rand())
            : lerp(F.DIP_LEVEL[0], F.DIP_LEVEL[1], this.rand()) * ch.dipMult;
          const dur = die
            ? lerp(F.DIE_TIME[0], F.DIE_TIME[1], this.rand())
            : lerp(F.DIP_TIME[0], F.DIP_TIME[1], this.rand());
          ch.active[i] = 1;
          ch.eventEnd[i] = t + dur;
          ch.stepAt[i] = t; // первая ступенька — сразу на следующем тике
          ch.nextEvent[i] = t + dur + lerp(F.GAP[0], F.GAP[1], this.rand()) * ch.gapMult;
        }
      }
      if (ch.dirty) {
        ch.flush();
        ch.dirty = false;
      }
    }
  }

  /** Применяет накопленное время к юниформам/текстурам/матрицам. Только из render. */
  apply(): void {
    const A = AMBIENT_CONFIG;
    const t = this.time;
    swayTimeUniform.value = t; // качка проводов
    if (this.steamMat) this.steamMat.uniforms.uTime!.value = t;
    this.waterTex.offset.y = this.waterOffset; // течение вдоль канала
    if (this.fog) {
      this.fog.density = LIGHT_CONFIG.FOG_DENSITY * (1 + A.FOG_DRIFT_AMP * Math.sin(t * A.FOG_DRIFT_SPEED));
    }
    // Дыхание роботов: микро-пульс высоты корпуса + медленный поворот головы.
    if (this.rustMesh) {
      for (const r of this.robots) {
        const breath = 1 + A.BREATH_AMP * Math.sin(t * A.BREATH_SPEED + r.phase);
        this.tmpS.copy(r.tScale);
        this.tmpS.y *= breath;
        this.tmpM.compose(r.tPos, r.tQuat, this.tmpS);
        this.rustMesh.setMatrixAt(r.torso, this.tmpM);
        const turn = A.HEAD_TURN_AMP * Math.sin(t * A.HEAD_TURN_SPEED + r.phase * 1.7);
        this.tmpQ.copy(r.hQuat).multiply(this.tmpTurnQ.setFromAxisAngle(SceneLife.AXIS_Y, turn));
        this.tmpM.compose(r.hPos, this.tmpQ, r.hScale);
        this.rustMesh.setMatrixAt(r.head, this.tmpM);
      }
      this.rustMesh.instanceMatrix.needsUpdate = true;
    }
  }

  /** Масштаб пикселя для gl_PointSize пара: высота буфера / (2·tg(fov/2)). Из boot/resize. */
  setRenderHeight(heightPx: number): void {
    if (!this.steamMat) return;
    const tanHalf = Math.tan((CAMERA_CONFIG.FOV * Math.PI) / 360);
    this.steamMat.uniforms.uPixelScale!.value = heightPx / (2 * tanHalf);
  }

  dispose(): void {
    // Геометрия/материал пара — из кэша assets (выгрузит disposeAll сессии);
    // здесь только снимаем Points с графа. Остальное — чужие меши и юниформы.
    this.steamPoints?.removeFromParent();
  }
}
