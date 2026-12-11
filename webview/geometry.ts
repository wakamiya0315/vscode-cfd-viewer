// Geometry built from the face-based mesh: boundary surfaces, edges and planar slices.

import type { MeshPayload } from "../src/shared/protocol";

export interface SurfaceGeom {
  /** Triangle vertex positions (9 floats per triangle). */
  positions: Float32Array;
  /** Patch-local face index of every triangle. */
  triFace: Int32Array;
  /** Mesh point id of every triangle vertex. */
  vertPoint: Int32Array;
  /** Line segments of the polygon edges (6 floats per edge). */
  edges: Float32Array;
}

/** Fan-triangulates the given faces; edges are the unique polygon edges (no diagonals). */
export function buildSurface(mesh: MeshPayload, faces: Int32Array): SurfaceGeom {
  const { faceOffsets: fo, faceVerts: fv, points: P } = mesh;
  let nTri = 0;
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    nTri += Math.max(0, fo[f + 1] - fo[f] - 2);
  }
  const positions = new Float32Array(nTri * 9);
  const triFace = new Int32Array(nTri);
  const vertPoint = new Int32Array(nTri * 3);
  let t = 0;
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const s = fo[f];
    const n = fo[f + 1] - s;
    for (let k = 1; k + 1 < n; k++) {
      const a = fv[s], b = fv[s + k], c = fv[s + k + 1];
      vertPoint[t * 3] = a;
      vertPoint[t * 3 + 1] = b;
      vertPoint[t * 3 + 2] = c;
      positions.set(P.subarray(a * 3, a * 3 + 3), t * 9);
      positions.set(P.subarray(b * 3, b * 3 + 3), t * 9 + 3);
      positions.set(P.subarray(c * 3, c * 3 + 3), t * 9 + 6);
      triFace[t] = i;
      t++;
    }
  }
  // Unique edges.
  const nPts = P.length / 3;
  const seen = new Set<number>();
  const edgeList: number[] = [];
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const s = fo[f];
    const n = fo[f + 1] - s;
    for (let k = 0; k < n; k++) {
      const a = fv[s + k];
      const b = fv[s + ((k + 1) % n)];
      const key = a < b ? a * nPts + b : b * nPts + a;
      if (seen.has(key)) continue;
      seen.add(key);
      edgeList.push(a, b);
    }
  }
  const edges = new Float32Array(edgeList.length * 3);
  for (let e = 0; e < edgeList.length; e++) edges.set(P.subarray(edgeList[e] * 3, edgeList[e] * 3 + 3), e * 3);
  return { positions, triFace, vertPoint, edges };
}

export interface CellFaces {
  start: Int32Array;
  list: Int32Array;
}

/** Faces of every cell (from owner / neighbour). */
export function buildCellFaces(mesh: MeshPayload): CellFaces {
  const { owner, neighbour, nCells } = mesh;
  const start = new Int32Array(nCells + 1);
  for (let f = 0; f < owner.length; f++) {
    start[owner[f] + 1]++;
    if (neighbour[f] >= 0) start[neighbour[f] + 1]++;
  }
  for (let c = 0; c < nCells; c++) start[c + 1] += start[c];
  const fill = start.slice(0, nCells);
  const list = new Int32Array(start[nCells]);
  for (let f = 0; f < owner.length; f++) {
    list[fill[owner[f]]++] = f;
    if (neighbour[f] >= 0) list[fill[neighbour[f]]++] = f;
  }
  return { start, list };
}

export interface SliceGeom {
  positions: Float32Array;
  triCell: Int32Array;
  /** Each vertex lies on the edge vA-vB at parameter vT (for point data). */
  vA: Int32Array;
  vB: Int32Array;
  vT: Float32Array;
  edges: Float32Array;
}

/**
 * Cuts every volume cell with the plane n·x = d. The cut polygon of a convex cell is ordered by angle
 * around its centroid and fan-triangulated.
 */
/** Extent of every cell along one axis, so that slices normal to it only visit the cells they cut. */
export function cellRange(mesh: MeshPayload, cf: CellFaces, axis: number): { lo: Float32Array; hi: Float32Array } {
  const { points: P, faceOffsets: fo, faceVerts: fv } = mesh;
  const lo = new Float32Array(mesh.nCells).fill(Infinity);
  const hi = new Float32Array(mesh.nCells).fill(-Infinity);
  for (let c = 0; c < mesh.nCells; c++)
    for (let k = cf.start[c]; k < cf.start[c + 1]; k++) {
      const f = cf.list[k];
      for (let j = fo[f]; j < fo[f + 1]; j++) {
        const v = P[fv[j] * 3 + axis];
        if (v < lo[c]) lo[c] = v;
        if (v > hi[c]) hi[c] = v;
      }
    }
  return { lo, hi };
}

export function buildSlice(
  mesh: MeshPayload,
  cf: CellFaces,
  n: [number, number, number],
  d: number,
  range?: { lo: Float32Array; hi: Float32Array },
): SliceGeom {
  const { points: P, faceOffsets: fo, faceVerts: fv } = mesh;
  const nPts = P.length / 3;
  const dist = new Float32Array(nPts);
  for (let i = 0; i < nPts; i++) dist[i] = P[i * 3] * n[0] + P[i * 3 + 1] * n[1] + P[i * 3 + 2] * n[2] - d;

  // In-plane basis.
  const ax = Math.abs(n[0]) < 0.9 ? [1, 0, 0] : [0, 1, 0];
  const u = normalize(cross(n, ax));
  const v = cross(n, u);

  const pos: number[] = [];
  const triCell: number[] = [];
  const vA: number[] = [];
  const vB: number[] = [];
  const vT: number[] = [];
  const edges: number[] = [];
  const isVolume = new Uint8Array(mesh.nCells);
  // Surface cells (single faces without neighbours whose owner has only that face) are skipped.
  for (let c = 0; c < mesh.nCells; c++) isVolume[c] = cf.start[c + 1] - cf.start[c] >= 4 ? 1 : 0;

  const px: number[] = [], py: number[] = [], pz: number[] = [], ea: number[] = [], eb: number[] = [], et: number[] = [];
  const keys: number[] = [];
  for (let c = 0; c < mesh.nCells; c++) {
    if (!isVolume[c] || (range && (range.lo[c] > d || range.hi[c] < d))) continue;
    // Quick rejection using the signs of the cell's vertices.
    let neg = false, pos_ = false;
    for (let k = cf.start[c]; k < cf.start[c + 1] && !(neg && pos_); k++) {
      const f = cf.list[k];
      for (let j = fo[f]; j < fo[f + 1]; j++) {
        if (dist[fv[j]] < 0) neg = true;
        else pos_ = true;
      }
    }
    if (!(neg && pos_)) continue;
    px.length = py.length = pz.length = ea.length = eb.length = et.length = keys.length = 0;
    for (let k = cf.start[c]; k < cf.start[c + 1]; k++) {
      const f = cf.list[k];
      const s = fo[f];
      const m = fo[f + 1] - s;
      for (let j = 0; j < m; j++) {
        const a = fv[s + j];
        const b = fv[s + ((j + 1) % m)];
        const da = dist[a], db = dist[b];
        if (da < 0 === db < 0) continue;
        const key = a < b ? a * nPts + b : b * nPts + a;
        if (keys.includes(key)) continue;
        keys.push(key);
        const t = da / (da - db);
        px.push(P[a * 3] + t * (P[b * 3] - P[a * 3]));
        py.push(P[a * 3 + 1] + t * (P[b * 3 + 1] - P[a * 3 + 1]));
        pz.push(P[a * 3 + 2] + t * (P[b * 3 + 2] - P[a * 3 + 2]));
        ea.push(a);
        eb.push(b);
        et.push(t);
      }
    }
    const m = px.length;
    if (m < 3) continue;
    let cx = 0, cy = 0, cz = 0;
    for (let i = 0; i < m; i++) {
      cx += px[i];
      cy += py[i];
      cz += pz[i];
    }
    cx /= m;
    cy /= m;
    cz /= m;
    const order = Array.from({ length: m }, (_, i) => i);
    const ang = order.map((i) => {
      const dx = px[i] - cx, dy = py[i] - cy, dz = pz[i] - cz;
      return Math.atan2(dx * v[0] + dy * v[1] + dz * v[2], dx * u[0] + dy * u[1] + dz * u[2]);
    });
    order.sort((i, j) => ang[i] - ang[j]);
    const i0 = order[0];
    for (let k = 1; k + 1 < m; k++) {
      for (const i of [i0, order[k], order[k + 1]]) {
        pos.push(px[i], py[i], pz[i]);
        vA.push(ea[i]);
        vB.push(eb[i]);
        vT.push(et[i]);
      }
      triCell.push(c);
    }
    for (let k = 0; k < m; k++) {
      const i = order[k], j = order[(k + 1) % m];
      edges.push(px[i], py[i], pz[i], px[j], py[j], pz[j]);
    }
  }
  return {
    positions: Float32Array.from(pos),
    triCell: Int32Array.from(triCell),
    vA: Int32Array.from(vA),
    vB: Int32Array.from(vB),
    vT: Float32Array.from(vT),
    edges: Float32Array.from(edges),
  };
}

function cross(a: ArrayLike<number>, b: ArrayLike<number>): [number, number, number] {
  return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function normalize(a: [number, number, number]): [number, number, number] {
  const l = Math.hypot(a[0], a[1], a[2]) || 1;
  return [a[0] / l, a[1] / l, a[2] / l];
}

/** Value of component `comp` (-1 = magnitude) of entry `i`. */
export function componentValue(values: Float32Array, i: number, ncomp: number, comp: number): number {
  if (ncomp === 1) return values[i];
  if (comp >= 0) return values[i * ncomp + comp];
  let s = 0;
  for (let k = 0; k < ncomp; k++) {
    const x = values[i * ncomp + k];
    s += x * x;
  }
  return Math.sqrt(s);
}

export function componentNames(ncomp: number): string[] {
  if (ncomp === 3) return ["X", "Y", "Z"];
  if (ncomp === 6) return ["XX", "XY", "XZ", "YY", "YZ", "ZZ"];
  if (ncomp === 9) return ["XX", "XY", "XZ", "YX", "YY", "YZ", "ZX", "ZY", "ZZ"];
  if (ncomp === 2) return ["X", "Y"];
  return Array.from({ length: ncomp }, (_, i) => String(i));
}

export interface OutlineGeom {
  /** Segment end points (6 floats per segment). */
  positions: Float32Array;
  /** Patch-local face index of every segment. */
  segFace: Int32Array;
  /** Mesh point ids of the two ends of every segment. */
  segPoints: Int32Array;
}

/**
 * Edges of the faces that are seen edge-on when looking along `axis` (face normal nearly perpendicular to it),
 * leaving out the edges that run along the axis. In a 2D case these are the lines of the walls, inlets and outlets
 * on the front and back planes; empty and wedge faces, which face the axis, give none.
 */
export function buildOutline(mesh: MeshPayload, faces: Int32Array, axis: number): OutlineGeom {
  const { faceOffsets: fo, faceVerts: fv, points: P } = mesh;
  const pos: number[] = [];
  const segFace: number[] = [];
  const segPoints: number[] = [];
  const nrm = [0, 0, 0];
  const dir = [0, 0, 0];
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    const s = fo[f];
    const n = fo[f + 1] - s;
    if (n < 3) continue;
    newellNormal(P, fv, s, n, nrm);
    const len = Math.hypot(nrm[0], nrm[1], nrm[2]);
    if (!(len > 0) || Math.abs(nrm[axis]) > 0.3 * len) continue;
    for (let k = 0; k < n; k++) {
      const a = fv[s + k];
      const b = fv[s + ((k + 1) % n)];
      for (let c = 0; c < 3; c++) dir[c] = P[b * 3 + c] - P[a * 3 + c];
      const el = Math.hypot(dir[0], dir[1], dir[2]);
      if (!(el > 0) || Math.abs(dir[axis]) > 0.5 * el) continue;
      pos.push(P[a * 3], P[a * 3 + 1], P[a * 3 + 2], P[b * 3], P[b * 3 + 1], P[b * 3 + 2]);
      segFace.push(i);
      segPoints.push(a, b);
    }
  }
  return { positions: Float32Array.from(pos), segFace: Int32Array.from(segFace), segPoints: Int32Array.from(segPoints) };
}

/** Sum of the face area vectors (Newell normals) of the given faces: area times the mean normal. */
export function vectorArea(mesh: MeshPayload, faces: Int32Array): [number, number, number] {
  const { faceOffsets: fo, faceVerts: fv, points: P } = mesh;
  const sum: [number, number, number] = [0, 0, 0];
  const nrm = [0, 0, 0];
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    if (fo[f + 1] - fo[f] < 3) continue;
    newellNormal(P, fv, fo[f], fo[f + 1] - fo[f], nrm);
    for (let c = 0; c < 3; c++) sum[c] += nrm[c] / 2;
  }
  return sum;
}

/** Bounding box of the points of the given faces, or null for none. */
export function facesBounds(mesh: MeshPayload, faces: Int32Array): { lo: number[]; hi: number[] } | null {
  const { faceOffsets: fo, faceVerts: fv, points: P } = mesh;
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    for (let k = fo[f]; k < fo[f + 1]; k++)
      for (let c = 0; c < 3; c++) {
        const v = P[fv[k] * 3 + c];
        if (v < lo[c]) lo[c] = v;
        if (v > hi[c]) hi[c] = v;
      }
  }
  return Number.isFinite(lo[0]) ? { lo, hi } : null;
}

/**
 * True when the box lies strictly inside the data box on all six sides, such as a particle in a packed bed: such
 * a surface is hidden behind the outer boundaries. A channel wall that runs the whole length is not enclosed.
 */
export function isEnclosed(box: { lo: number[]; hi: number[] }, data: { lo: number[]; hi: number[] }): boolean {
  const diag = Math.hypot(data.hi[0] - data.lo[0], data.hi[1] - data.lo[1], data.hi[2] - data.lo[2]);
  const gap = 1e-4 * diag;
  for (let c = 0; c < 3; c++) if (box.lo[c] <= data.lo[c] + gap || box.hi[c] >= data.hi[c] - gap) return false;
  return true;
}

function newellNormal(P: Float32Array, fv: Int32Array, s: number, n: number, out: number[]): void {
  let x = 0, y = 0, z = 0;
  for (let k = 0; k < n; k++) {
    const a = fv[s + k] * 3;
    const b = fv[s + ((k + 1) % n)] * 3;
    x += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
    y += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
    z += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
  }
  out[0] = x;
  out[1] = y;
  out[2] = z;
}
