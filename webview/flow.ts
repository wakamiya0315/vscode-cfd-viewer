// Velocity arrows and streamlines on face-based polyhedral meshes (pure functions, no three.js).
//
// Streamlines are traced cell by cell: the velocity inside a cell is interpolated from the velocities at its points
// (inverse-distance weights), a midpoint (RK2) step moves about a third of the cell size, and the new position is
// located by walking through the faces it lies beyond. A line ends where it leaves the domain, where the flow stops,
// or after a maximum number of steps.

import type { MeshPayload } from "../src/shared/protocol";
import type { CellFaces } from "./geometry";

export interface Seed {
  x: [number, number, number];
  cell: number;
}

export interface Streamlines {
  /** Vertex positions, 3 floats each. */
  positions: Float32Array;
  /** Velocity at every vertex, 3 floats each. */
  velocity: Float32Array;
  /** Cell of every vertex. */
  cells: Int32Array;
  /** Offsets of the lines in the vertex list (length = lines + 1). */
  lineStart: Int32Array;
}

export interface TraceOptions {
  /** Steps per direction. */
  maxSteps: number;
  /** Trace backwards from the seed as well (seeds inside the domain). */
  both: boolean;
  /** Step length as a fraction of the cell size. */
  stepFraction: number;
}

/** Points of a cell without repeats, written into `out` (returns the count). */
export function cellPoints(mesh: MeshPayload, cf: CellFaces, c: number, out: Int32Array): number {
  const { faceOffsets: fo, faceVerts: fv } = mesh;
  let n = 0;
  for (let k = cf.start[c]; k < cf.start[c + 1]; k++) {
    const f = cf.list[k];
    for (let j = fo[f]; j < fo[f + 1]; j++) {
      const p = fv[j];
      let seen = false;
      for (let i = 0; i < n; i++)
        if (out[i] === p) {
          seen = true;
          break;
        }
      if (!seen && n < out.length) out[n++] = p;
    }
  }
  return n;
}

/** Centre of a cell: the mean of its points. */
export function cellCenter(mesh: MeshPayload, cf: CellFaces, c: number, out: number[], scratch = new Int32Array(256)): void {
  const n = cellPoints(mesh, cf, c, scratch);
  const P = mesh.points;
  out[0] = out[1] = out[2] = 0;
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) out[a] += P[scratch[i] * 3 + a];
  for (let a = 0; a < 3; a++) out[a] /= Math.max(1, n);
}

/** Cells with at least 4 faces (VTK surface data have single-face cells). */
export function volumeCells(mesh: MeshPayload, cf: CellFaces): Int32Array {
  const out: number[] = [];
  for (let c = 0; c < mesh.nCells; c++) if (cf.start[c + 1] - cf.start[c] >= 4) out.push(c);
  return Int32Array.from(out);
}

/** Vectors at the points: the mean over the volume cells around each point. */
export function pointVectors(mesh: MeshPayload, cf: CellFaces, cellValues: Float32Array, comps: number): Float32Array {
  const nPts = mesh.points.length / 3;
  const sum = new Float32Array(nPts * 3);
  const cnt = new Uint16Array(nPts);
  const pts = new Int32Array(256);
  for (let c = 0; c < mesh.nCells; c++) {
    if (cf.start[c + 1] - cf.start[c] < 4) continue;
    const n = cellPoints(mesh, cf, c, pts);
    for (let i = 0; i < n; i++) {
      const p = pts[i];
      for (let a = 0; a < 3; a++) sum[p * 3 + a] += cellValues[c * comps + a];
      if (cnt[p] < 65535) cnt[p]++;
    }
  }
  for (let p = 0; p < nPts; p++) if (cnt[p]) for (let a = 0; a < 3; a++) sum[p * 3 + a] /= cnt[p];
  return sum;
}

/** Deterministic pseudo-random numbers in [0, 1). */
export function random(seed = 1): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Up to `count` of the given items, picked at random (the same ones every time). */
export function sample(items: Int32Array, count: number, seed = 1): Int32Array {
  if (items.length <= count) return items;
  const a = Int32Array.from(items);
  const rnd = random(seed);
  for (let i = 0; i < count; i++) {
    const j = i + Math.floor(rnd() * (a.length - i));
    const t = a[i];
    a[i] = a[j];
    a[j] = t;
  }
  return a.slice(0, count);
}

/**
 * `count` seeds spread evenly (by area, at random) over the given boundary faces, just inside their owner cells.
 * In 2D cases (flatAxis) they are put on the mid-plane of each face.
 */
export function seedsOnFaces(mesh: MeshPayload, faces: Int32Array, count: number, flatAxis: number | null): Seed[] {
  const { faceOffsets: fo, faceVerts: fv, points: P, owner } = mesh;
  // Fan triangles of all faces with their areas.
  const tri: number[] = [];
  const cum: number[] = [];
  let total = 0;
  for (let i = 0; i < faces.length; i++) {
    const f = faces[i];
    for (let k = fo[f] + 1; k + 1 < fo[f + 1]; k++) {
      const a = fv[fo[f]], b = fv[k], c = fv[k + 1];
      const u = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
      const w = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
      total += 0.5 * Math.hypot(u[1] * w[2] - u[2] * w[1], u[2] * w[0] - u[0] * w[2], u[0] * w[1] - u[1] * w[0]);
      tri.push(f, a, b, c);
      cum.push(total);
    }
  }
  if (!tri.length || !(total > 0)) return [];
  const rnd = random(7);
  const seeds: Seed[] = [];
  for (let s = 0; s < count; s++) {
    // Stratified: one seed per equal share of the area.
    const target = ((s + rnd()) / count) * total;
    let lo = 0, hi = cum.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (cum[mid] < target) lo = mid + 1;
      else hi = mid;
    }
    const [f, a, b, c] = tri.slice(lo * 4, lo * 4 + 4);
    let r1 = rnd(), r2 = rnd();
    if (r1 + r2 > 1) {
      r1 = 1 - r1;
      r2 = 1 - r2;
    }
    const x: [number, number, number] = [0, 0, 0];
    for (let k = 0; k < 3; k++) x[k] = P[a * 3 + k] + r1 * (P[b * 3 + k] - P[a * 3 + k]) + r2 * (P[c * 3 + k] - P[a * 3 + k]);
    if (flatAxis !== null) {
      let m = 0;
      for (let j = fo[f]; j < fo[f + 1]; j++) m += P[fv[j] * 3 + flatAxis];
      x[flatAxis] = m / (fo[f + 1] - fo[f]);
    }
    seeds.push({ x, cell: owner[f] });
  }
  return seeds;
}

/** Tracer for one mesh and one vector field given at the points. */
export class Tracer {
  private pts = new Int32Array(256);
  private v1 = [0, 0, 0];
  private v2 = [0, 0, 0];
  private readonly vmin: number;

  constructor(
    private readonly mesh: MeshPayload,
    private readonly cf: CellFaces,
    private readonly pointVel: Float32Array,
    private readonly flatAxis: number | null,
  ) {
    let vmax = 0;
    for (let i = 0; i < pointVel.length; i += 3) vmax = Math.max(vmax, Math.hypot(pointVel[i], pointVel[i + 1], pointVel[i + 2]));
    this.vmin = vmax * 1e-6;
  }

  /** Largest extent of a cell. */
  size(c: number): number {
    const n = cellPoints(this.mesh, this.cf, c, this.pts);
    const P = this.mesh.points;
    let ext = 0;
    for (let a = 0; a < 3; a++) {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < n; i++) {
        const v = P[this.pts[i] * 3 + a];
        if (v < lo) lo = v;
        if (v > hi) hi = v;
      }
      if (hi - lo > ext) ext = hi - lo;
    }
    return ext;
  }

  /** Velocity at x inside cell c (inverse-distance weights of the cell's points). */
  velocity(x: number[], c: number, out: number[]): void {
    const n = cellPoints(this.mesh, this.cf, c, this.pts);
    const P = this.mesh.points;
    const V = this.pointVel;
    let sw = 0;
    out[0] = out[1] = out[2] = 0;
    for (let i = 0; i < n; i++) {
      const p = this.pts[i];
      const d2 = (x[0] - P[p * 3]) ** 2 + (x[1] - P[p * 3 + 1]) ** 2 + (x[2] - P[p * 3 + 2]) ** 2;
      if (d2 < 1e-30) {
        out[0] = V[p * 3];
        out[1] = V[p * 3 + 1];
        out[2] = V[p * 3 + 2];
        sw = 1;
        break;
      }
      const w = 1 / d2;
      sw += w;
      for (let a = 0; a < 3; a++) out[a] += w * V[p * 3 + a];
    }
    if (sw > 0 && sw !== 1) for (let a = 0; a < 3; a++) out[a] /= sw;
    if (this.flatAxis !== null) out[this.flatAxis] = 0;
  }

  /** Cell that contains x, walking from cell c through the faces; -1 when x is outside the domain. */
  locate(x: number[], c: number): number {
    const { faceOffsets: fo, faceVerts: fv, points: P, owner, neighbour } = this.mesh;
    let prev = -1;
    for (let hop = 0; hop < 200; hop++) {
      let worst = 0;
      let wf = -1;
      for (let k = this.cf.start[c]; k < this.cf.start[c + 1]; k++) {
        const f = this.cf.list[k];
        // Face centre and (unnormalised) normal out of the owner cell.
        let cx = 0, cy = 0, cz = 0, nx = 0, ny = 0, nz = 0;
        const s = fo[f];
        const m = fo[f + 1] - s;
        for (let j = 0; j < m; j++) {
          const a = fv[s + j] * 3;
          const b = fv[s + ((j + 1) % m)] * 3;
          cx += P[a];
          cy += P[a + 1];
          cz += P[a + 2];
          nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
          ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
          nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
        }
        const len = Math.hypot(nx, ny, nz) || 1;
        const sign = owner[f] === c ? 1 : -1;
        const d = (sign * ((x[0] - cx / m) * nx + (x[1] - cy / m) * ny + (x[2] - cz / m) * nz)) / len;
        if (d > worst) {
          worst = d;
          wf = f;
        }
      }
      if (wf < 0) return c;
      const nb = owner[wf] === c ? neighbour[wf] : owner[wf];
      if (nb < 0) return worst < 1e-9 * (this.size(c) || 1) ? c : -1;
      if (nb === prev) return c; // on the shared face of two cells
      prev = c;
      c = nb;
    }
    return -1;
  }

  /** Traces one streamline per seed. */
  trace(seeds: Seed[], opt: TraceOptions): Streamlines {
    const pos: number[] = [];
    const vel: number[] = [];
    const cells: number[] = [];
    const start: number[] = [0];
    for (const s of seeds) {
      const c0 = this.locate(s.x, s.cell);
      if (c0 < 0) continue;
      const back = opt.both ? this.oneWay(s.x, c0, -1, opt) : { pos: [], vel: [], cells: [] };
      const fwd = this.oneWay(s.x, c0, 1, opt);
      // Backward part reversed, then the forward part (which starts at the seed).
      for (let i = back.cells.length - 1; i >= 1; i--) {
        pos.push(back.pos[i * 3], back.pos[i * 3 + 1], back.pos[i * 3 + 2]);
        vel.push(back.vel[i * 3], back.vel[i * 3 + 1], back.vel[i * 3 + 2]);
        cells.push(back.cells[i]);
      }
      pos.push(...fwd.pos);
      vel.push(...fwd.vel);
      cells.push(...fwd.cells);
      if (cells.length - start[start.length - 1] < 2) {
        pos.length = start[start.length - 1] * 3;
        vel.length = pos.length;
        cells.length = start[start.length - 1];
      } else start.push(cells.length);
    }
    return { positions: Float32Array.from(pos), velocity: Float32Array.from(vel), cells: Int32Array.from(cells), lineStart: Int32Array.from(start) };
  }

  private oneWay(x0: number[], c0: number, dir: number, opt: TraceOptions): { pos: number[]; vel: number[]; cells: number[] } {
    const pos: number[] = [];
    const vel: number[] = [];
    const cells: number[] = [];
    const x = [x0[0], x0[1], x0[2]];
    const xm = [0, 0, 0];
    let c = c0;
    const v1 = this.v1, v2 = this.v2;
    this.velocity(x, c, v1);
    pos.push(x[0], x[1], x[2]);
    vel.push(v1[0], v1[1], v1[2]);
    cells.push(c);
    for (let step = 0; step < opt.maxSteps; step++) {
      const sp = Math.hypot(v1[0], v1[1], v1[2]);
      if (!(sp > this.vmin)) break;
      const dt = (dir * opt.stepFraction * this.size(c)) / sp;
      for (let a = 0; a < 3; a++) xm[a] = x[a] + 0.5 * dt * v1[a];
      const cm = this.locate(xm, c);
      if (cm < 0) break;
      this.velocity(xm, cm, v2);
      if (!(Math.hypot(v2[0], v2[1], v2[2]) > this.vmin)) break;
      for (let a = 0; a < 3; a++) xm[a] = x[a] + dt * v2[a];
      const cn = this.locate(xm, cm);
      if (cn < 0) break;
      x[0] = xm[0];
      x[1] = xm[1];
      x[2] = xm[2];
      c = cn;
      this.velocity(x, c, v1);
      pos.push(x[0], x[1], x[2]);
      vel.push(v1[0], v1[1], v1[2]);
      cells.push(c);
    }
    return { pos, vel, cells };
  }
}
