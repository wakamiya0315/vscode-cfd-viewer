// CSV export of the data of one time step: one row per cell, per boundary face, or per cell on a slice plane.

import type { LoadedStep } from "./datasets";
import type { FieldData, Mesh } from "./mesh";

export interface CsvRequest {
  scope: "cells" | "faces" | "slice";
  /** "shown": only the named field; "all": every field of each part. */
  fields: "shown" | "all";
  shown: string | null;
  /** Slice plane (scope "slice"): coordinate `position` along `axis`. */
  slice: { axis: number; position: number } | null;
}

const num = (v: number) => (Number.isFinite(v) ? String(Math.fround(v) === v ? Number(v.toPrecision(8)) : Number(v.toPrecision(12))) : "");

function columns(f: FieldData): string[] {
  const q = (s: string) => (/[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s);
  if (f.components === 1) return [q(f.name)];
  const suffix = f.components === 3 ? ["x", "y", "z"] : Array.from({ length: f.components }, (_, i) => String(i));
  return suffix.map((s) => q(`${f.name}_${s}`));
}

/** Face centres (vertex means) and areas. */
function faceGeometry(mesh: Mesh): { center: Float64Array; area: Float64Array } {
  const { faceOffsets: fo, faceVerts: fv, points: P } = mesh;
  const nFaces = fo.length - 1;
  const center = new Float64Array(nFaces * 3);
  const area = new Float64Array(nFaces);
  for (let f = 0; f < nFaces; f++) {
    const s = fo[f], n = fo[f + 1] - s;
    let nx = 0, ny = 0, nz = 0;
    for (let j = 0; j < n; j++) {
      const a = fv[s + j] * 3, b = fv[s + ((j + 1) % n)] * 3;
      for (let k = 0; k < 3; k++) center[f * 3 + k] += P[a + k] / n;
      nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
      ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
      nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
    }
    area[f] = 0.5 * Math.hypot(nx, ny, nz) || 1e-300;
  }
  return { center, area };
}

/** Cell centres: area-weighted means of the face centres. */
export function cellCenters(mesh: Mesh): Float64Array {
  const { center, area } = faceGeometry(mesh);
  const sum = new Float64Array(mesh.nCells * 3);
  const w = new Float64Array(mesh.nCells);
  for (let f = 0; f < mesh.owner.length; f++)
    for (const c of [mesh.owner[f], mesh.neighbour[f]]) {
      if (c < 0) continue;
      for (let k = 0; k < 3; k++) sum[c * 3 + k] += area[f] * center[f * 3 + k];
      w[c] += area[f];
    }
  for (let c = 0; c < mesh.nCells; c++) for (let k = 0; k < 3; k++) sum[c * 3 + k] /= w[c] || 1;
  return sum;
}

/** Writes the CSV in chunks. */
export async function writeCsv(step: LoadedStep, req: CsvRequest, write: (chunk: string) => Promise<void> | void): Promise<number> {
  let rows = 0;
  const multi = step.parts.length > 1;
  // One header for all parts: the union of the field columns, in order of appearance.
  const loaded: { fields: FieldData[] }[] = [];
  const header = new Map<string, number>();
  for (const part of step.parts) {
    const names = req.fields === "all" ? part.fields.map((f) => f.name) : part.fields.some((f) => f.name === req.shown) ? [req.shown!] : [];
    const fields: FieldData[] = [];
    for (const n of names) {
      const f = await part.getField(n);
      fields.push(f);
      if (!header.has(f.name)) header.set(f.name, f.components);
    }
    loaded.push({ fields });
  }
  const fieldCols = [...header.entries()].flatMap(([name, components]) => columns({ name, components } as FieldData));
  const lead = req.scope === "faces" ? ["patch", "face"] : ["cell"];
  await write([...(multi ? ["part"] : []), ...lead, "x", "y", "z", ...fieldCols].join(",") + "\n");
  const names = [...header.keys()];

  for (let pi = 0; pi < step.parts.length; pi++) {
    const part = step.parts[pi];
    const mesh = part.mesh;
    const byName = new Map(loaded[pi].fields.map((f) => [f.name, f]));
    const pre = multi ? [part.name] : [];
    let buf = "";
    const flush = async (force = false) => {
      if (buf.length > 1 << 20 || (force && buf)) {
        await write(buf);
        buf = "";
      }
    };
    // Value of a field at a cell (point data: mean of the cell's points) or at a boundary face.
    const pts = cellPointLists(mesh, loaded[pi].fields.some((f) => f.association === "point"));
    const cellCols = (c: number): string[] =>
      names.flatMap((n) => {
        const f = byName.get(n);
        const comps = header.get(n)!;
        if (!f) return Array(comps).fill("");
        return Array.from({ length: comps }, (_, k) => num(f.association === "cell" ? f.values[c * comps + k] : meanAt(f, pts!(c), k)));
      });
    if (req.scope === "cells" || req.scope === "slice") {
      const centers = cellCenters(mesh);
      const keep = req.scope === "slice" && req.slice ? cellsOnPlane(mesh, req.slice.axis, req.slice.position) : null;
      for (let c = 0; c < mesh.nCells; c++) {
        if (keep && !keep[c]) continue;
        buf += [...pre, c, num(centers[c * 3]), num(centers[c * 3 + 1]), num(centers[c * 3 + 2]), ...cellCols(c)].join(",") + "\n";
        rows++;
        await flush();
      }
    } else {
      const { center } = faceGeometry(mesh);
      const fo = mesh.faceOffsets, fv = mesh.faceVerts;
      for (let pIdx = 0; pIdx < mesh.patches.length; pIdx++) {
        const patch = mesh.patches[pIdx];
        // Front and back planes of 2D cases carry no values of their own.
        if (patch.type === "empty" || patch.type === "wedge") continue;
        for (let i = 0; i < patch.faces.length; i++) {
          const face = patch.faces[i];
          const vals = names.flatMap((n) => {
            const f = byName.get(n);
            const comps = header.get(n)!;
            if (!f) return Array(comps).fill("");
            const pv = f.association === "cell" ? f.patchValues?.[pIdx] : null;
            return Array.from({ length: comps }, (_, k) => {
              if (pv) return num(pv[i * comps + k]);
              if (f.association === "cell") return num(f.values[mesh.owner[face] * comps + k]);
              let s = 0;
              for (let j = fo[face]; j < fo[face + 1]; j++) s += f.values[fv[j] * comps + k];
              return num(s / (fo[face + 1] - fo[face]));
            });
          });
          buf += [...pre, patch.name, face, num(center[face * 3]), num(center[face * 3 + 1]), num(center[face * 3 + 2]), ...vals].join(",") + "\n";
          rows++;
          await flush();
        }
      }
    }
    await flush(true);
  }
  return rows;
}

function meanAt(f: FieldData, points: number[], k: number): number {
  let s = 0;
  for (const p of points) s += f.values[p * f.components + k];
  return s / Math.max(1, points.length);
}

/** Points of each cell (only built when point data are exported). */
function cellPointLists(mesh: Mesh, needed: boolean): ((c: number) => number[]) | null {
  if (!needed) return null;
  const lists: Set<number>[] = Array.from({ length: mesh.nCells }, () => new Set<number>());
  const { faceOffsets: fo, faceVerts: fv } = mesh;
  for (let f = 0; f < mesh.owner.length; f++)
    for (const c of [mesh.owner[f], mesh.neighbour[f]]) {
      if (c < 0) continue;
      for (let j = fo[f]; j < fo[f + 1]; j++) lists[c].add(fv[j]);
    }
  return (c) => [...lists[c]];
}

/** Cells whose points lie on both sides of (or on) the plane x[axis] = position. */
function cellsOnPlane(mesh: Mesh, axis: number, position: number): Uint8Array {
  const lo = new Float64Array(mesh.nCells).fill(Infinity);
  const hi = new Float64Array(mesh.nCells).fill(-Infinity);
  const { faceOffsets: fo, faceVerts: fv, points: P } = mesh;
  for (let f = 0; f < mesh.owner.length; f++)
    for (const c of [mesh.owner[f], mesh.neighbour[f]]) {
      if (c < 0) continue;
      for (let j = fo[f]; j < fo[f + 1]; j++) {
        const v = P[fv[j] * 3 + axis];
        if (v < lo[c]) lo[c] = v;
        if (v > hi[c]) hi[c] = v;
      }
    }
  const keep = new Uint8Array(mesh.nCells);
  for (let c = 0; c < mesh.nCells; c++) keep[c] = lo[c] <= position && position <= hi[c] && mesh.nVolumeCells > 0 ? 1 : 0;
  return keep;
}

/** Writes a file from chunks, waiting when the stream is full. Returns what `fill` returns. */
export async function writeStream(path: string, fill: (write: (chunk: string) => Promise<void> | void) => Promise<number>): Promise<number> {
  const { createWriteStream } = await import("node:fs");
  const out = createWriteStream(path, { encoding: "utf8" });
  const done = new Promise<void>((resolve, reject) => {
    out.on("finish", resolve);
    out.on("error", reject);
  });
  try {
    const result = await fill((chunk) => (out.write(chunk) ? undefined : new Promise<void>((r) => out.once("drain", () => r()))));
    out.end();
    await done;
    return result;
  } catch (e) {
    out.destroy();
    throw e;
  }
}
