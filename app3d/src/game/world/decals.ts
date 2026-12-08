/**
 * world/decals.ts — декали-«наклейки» (А2 §4.4–4.5): тонкие квады на 0.02 м от
 * поверхности с альфа-канвас-текстурами (assets.ts). Семейства на фасадах корпусов:
 * ржавые потёки, мох/копоть, трафарет кошки (малиновый/бирюзовый через instanceColor),
 * плющ. На плитах поля — пятна старости (не ближе 0.6 м к геймплейным клеткам —
 * отсечка по 8-соседству с запасом). Меши статичны после сборки: ноль аллокаций
 * в рендере (D1'). Тексты в канвах запрещены (арт §7.5) — только пятна и силуэты.
 */

import * as THREE from "three";
import { DECAL_CONFIG } from "../config";
import { cellToWorld, type LevelMap } from "../core/grid";
import { getGeo, getMat } from "./assets";
import type { Building } from "./citykit";
import type { Vec3 } from "../types";

/** Детерминированный PRNG декалей (свой сид — независим от кит-набора). */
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

/** Видимая ширина фасада корпуса (для разброса декалей по стене). */
const faceW = (b: Building): number => (b.nx !== 0 ? b.d : b.w);

/** Точка на стене корпуса + поворот квада по нормали фасада (стены осевые). */
function faceSpot(
  b: Building,
  u: number,
  y: number,
): { x: number; y: number; z: number; rotY: number } {
  return {
    x: b.x + b.nx * (b.w / 2 + DECAL_CONFIG.LIFT) + (b.nz !== 0 ? u : 0),
    y,
    z: b.z + b.nz * (b.d / 2 + DECAL_CONFIG.LIFT) + (b.nx !== 0 ? u : 0),
    rotY: b.nz === 1 ? 0 : b.nz === -1 ? Math.PI : b.nx === 1 ? Math.PI / 2 : -Math.PI / 2,
  };
}

/**
 * Декали на фасадах городского кольца: ржавые потёки (10–16), мох/копоть (8–12),
 * трафарет кошки (2, на северных фасадах — видны с камеры), плющ (8–12).
 * По одному InstancedMesh на семейство (+4 draw calls).
 */
export function buildFacadeDecals(root: THREE.Group, buildings: readonly Building[]): void {
  const DC = DECAL_CONFIG;
  const rand = mulberry32(DC.SEED);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const tint = new THREE.Color();

  const fill = (
    mesh: THREE.InstancedMesh,
    recs: readonly { spot: { x: number; y: number; z: number; rotY: number }; w: number; h: number; tint?: THREE.Color }[],
  ): void => {
    recs.forEach((r, i) => {
      e.set(0, r.spot.rotY, 0);
      q.setFromEuler(e);
      pos.set(r.spot.x, r.spot.y, r.spot.z);
      scl.set(r.w, r.h, 1);
      m.compose(pos, q, scl);
      mesh.setMatrixAt(i, m);
      mesh.setColorAt(i, r.tint ?? tint.setScalar(1));
    });
    root.add(mesh);
  };

  /* ---- Ржавые потёки: по всем корпусам, верхняя-средняя часть стены ---- */
  {
    const n = Math.round(lerp(DC.RUST_FACADE[0], DC.RUST_FACADE[1], rand()));
    const recs: Array<{ spot: { x: number; y: number; z: number; rotY: number }; w: number; h: number; tint?: THREE.Color }> = [];
    for (let i = 0; i < n; i++) {
      const b = buildings[(rand() * buildings.length) | 0];
      if (!b) continue;
      const u = (rand() - 0.5) * faceW(b) * 0.8;
      const y = b.h * 0.35 + rand() * (b.h * 0.45);
      recs.push({
        spot: faceSpot(b, u, y),
        w: lerp(DC.RUST_W[0], DC.RUST_W[1], rand()),
        h: lerp(DC.RUST_H[0], DC.RUST_H[1], rand()),
        tint: tint.clone().setScalar(1.0 + rand() * 0.4), // А2-приёмка: ржаво-оранжевые — читаются на тёмных фасадах
      });
    }
    fill(new THREE.InstancedMesh(getGeo("wallPlane"), getMat("decalRust"), recs.length), recs);
  }

  /* ---- Мох/копоть: низы стен ---- */
  {
    const n = Math.round(lerp(DC.MOSS_COUNT[0], DC.MOSS_COUNT[1], rand()));
    const recs: Array<{ spot: { x: number; y: number; z: number; rotY: number }; w: number; h: number; tint?: THREE.Color }> = [];
    for (let i = 0; i < n; i++) {
      const b = buildings[(rand() * buildings.length) | 0];
      if (!b) continue;
      const u = (rand() - 0.5) * faceW(b) * 0.8;
      const y = 0.5 + rand() * 1.4; // у низа стен — где сырость
      recs.push({
        spot: faceSpot(b, u, y),
        w: lerp(DC.MOSS_W[0], DC.MOSS_W[1], rand()),
        h: lerp(DC.MOSS_H[0], DC.MOSS_H[1], rand()),
        tint: tint.clone().setScalar(0.9 + rand() * 0.4), // А2-приёмка: мох зеленее и светлее
      });
    }
    fill(new THREE.InstancedMesh(getGeo("wallPlane"), getMat("decalMoss"), recs.length), recs);
  }

  /* ---- Трафарет кошки: 2 шт на северных фасадах (видны с игровой камеры) ---- */
  {
    const north = buildings.filter((b) => b.nz === 1 && b.w >= 5);
    const recs: Array<{ spot: { x: number; y: number; z: number; rotY: number }; w: number; h: number; tint?: THREE.Color }> = [];
    for (let i = 0; i < DC.CAT_COUNT; i++) {
      const b = north[(i * 3 + 1) % Math.max(1, north.length)]; // разные заметные фасады
      if (!b) continue;
      const u = (i === 0 ? -1 : 1) * faceW(b) * 0.22;
      recs.push({
        spot: faceSpot(b, u, 1.6 + i * 0.8),
        w: DC.CAT_H,
        h: DC.CAT_H,
        tint: tint.clone().set(i === 0 ? 0xf03a8c : 0x2be8d8), // малиновый и бирюзовый (арт §1.2)
      });
    }
    fill(new THREE.InstancedMesh(getGeo("wallPlane"), getMat("decalCat"), recs.length), recs);
  }

  /* ---- Плющ: лозы у краёв стен ---- */
  {
    const n = Math.round(lerp(DC.IVY_COUNT[0], DC.IVY_COUNT[1], rand()));
    const recs: Array<{ spot: { x: number; y: number; z: number; rotY: number }; w: number; h: number; tint?: THREE.Color }> = [];
    for (let i = 0; i < n; i++) {
      const b = buildings[(rand() * buildings.length) | 0];
      if (!b) continue;
      const side = rand() < 0.5 ? -1 : 1;
      const u = side * (faceW(b) / 2 - 0.5) + (rand() - 0.5) * 0.3; // у краёв стены
      const y = 0.6 + rand() * (b.h - 2);
      recs.push({
        spot: faceSpot(b, u, y),
        w: lerp(0.6, 1.0, rand()),
        h: lerp(DC.IVY_H[0], DC.IVY_H[1], rand()),
        tint: tint.clone().setScalar(0.9 + rand() * 0.4), // А2-приёмка: плющ светлее — читается на тёмном
      });
    }
    fill(new THREE.InstancedMesh(getGeo("wallPlane"), getMat("decalIvy"), recs.length), recs);
  }
}

/**
 * Пятна старости на плитах поля (А2 §4.5): тёмные квады, лежащие на настиле
 * (y 0.062), opacity материала ≤ 0.25. Клетки — только с чистым 8-соседством
 * (нет пути/площадок/спавна/выхода): до ближайшей геймплейной клетки ≥ 0.6 м
 * с запасом — маршрут читается как раньше.
 */
export function buildDeckStains(root: THREE.Group, level: LevelMap): void {
  const DC = DECAL_CONFIG;
  const rand = mulberry32(DC.SEED ^ 0xdec4);
  const gameplay = (k: string): boolean => k !== "deck" && k !== "void";

  const free: Array<{ col: number; row: number }> = [];
  for (let r = 0; r < level.rows; r++) {
    for (let c = 0; c < level.cols; c++) {
      const cell = { col: c, row: r };
      if (level.cellAt(cell) !== "deck") continue;
      let ok = true;
      for (let dr = -1; dr <= 1 && ok; dr++) {
        for (let dc = -1; dc <= 1; dc++) {
          if (gameplay(level.cellAt({ col: c + dc, row: r + dr }))) {
            ok = false;
            break;
          }
        }
      }
      if (ok) free.push(cell);
    }
  }
  for (let i = free.length - 1; i > 0; i--) {
    const j = (rand() * (i + 1)) | 0;
    [free[i], free[j]] = [free[j]!, free[i]!];
  }

  const n = Math.round(lerp(DC.DECK_STAINS[0], DC.DECK_STAINS[1], rand()));
  const count = Math.min(n, free.length);
  const mesh = new THREE.InstancedMesh(getGeo("plane"), getMat("decalDeck"), count);
  const m = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const e = new THREE.Euler();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  const tint = new THREE.Color();
  const p: Vec3 = { x: 0, y: 0, z: 0 };
  for (let i = 0; i < count; i++) {
    cellToWorld(free[i]!, p);
    const w = lerp(DC.DECK_W[0], DC.DECK_W[1], rand());
    e.set(0, rand() * Math.PI, 0);
    q.setFromEuler(e);
    // Высота — от палубы своей клетки (блоки бывают ±1.5 м): +0.02 над бетоном;
    // настил только на клетках пути, на чистых палубах пятна лежат на плите (А2-приёмка).
    pos.set(p.x + (rand() - 0.5) * 0.6, level.deckHeightAt(free[i]!) + 0.02, p.z + (rand() - 0.5) * 0.6);
    scl.set(w, 1, w);
    m.compose(pos, q, scl);
    mesh.setMatrixAt(i, m);
    // Тонировка пятен: тёмно-бурый / тёмно-зелёный, затемняющий (плиты светлеют —
    // пятна «влаги» читаются на выцветшем бетоне, но остаются ≤ 0.25 спеки).
    const mossy = rand() < 0.45;
    tint.setRGB(mossy ? 0.52 : 0.62, mossy ? 0.66 : 0.46, mossy ? 0.56 : 0.4);
    mesh.setColorAt(i, tint);
  }
  root.add(mesh);
}
