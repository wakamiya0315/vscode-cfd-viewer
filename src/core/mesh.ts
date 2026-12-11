// Host-side mesh and field model, and conversion of VTK cells into the face-based layout.

import type { Association } from "../shared/protocol";

export interface Patch {
  name: string;
  type: string;
  faces: Int32Array;
}

/** Face-based polyhedral mesh (see MeshPayload). */
export interface Mesh {
  points: Float64Array;
  faceOffsets: Int32Array;
  faceVerts: Int32Array;
  owner: Int32Array;
  neighbour: Int32Array;
  nCells: number;
  nVolumeCells: number;
  patches: Patch[];
}

export interface FieldData {
  name: string;
  association: Association;
  components: number;
  values: Float32Array | Float64Array;
  /** Face values per patch (OpenFOAM boundary values); null entries use the owner cell value. */
  patchValues?: (Float32Array | Float64Array | null)[];
  unit?: string;
}

export function meshBounds(points: Float64Array): [number, number, number, number, number, number] {
  const b: [number, number, number, number, number, number] = [Infinity, -Infinity, Infinity, -Infinity, Infinity, -Infinity];
  for (let i = 0; i < points.length; i += 3) {
    const x = points[i], y = points[i + 1], z = points[i + 2];
    if (x < b[0]) b[0] = x;
    if (x > b[1]) b[1] = x;
    if (y < b[2]) b[2] = y;
    if (y > b[3]) b[3] = y;
    if (z < b[4]) b[4] = z;
    if (z > b[5]) b[5] = z;
  }
  return b;
}

// ---------------------------------------------------------------------------------------------
// VTK cell types -> faces

/** Local faces (as corner indices) of the linear 3D VTK cells, keyed by number of corners used. */
const TETRA = [[0, 2, 1], [0, 1, 3], [1, 2, 3], [2, 0, 3]];
const HEXA = [[0, 3, 2, 1], [4, 5, 6, 7], [0, 1, 5, 4], [1, 2, 6, 5], [2, 3, 7, 6], [3, 0, 4, 7]];
const WEDGE = [[0, 1, 2], [3, 5, 4], [0, 3, 4, 1], [1, 4, 5, 2], [2, 5, 3, 0]];
const PYRAMID = [[0, 3, 2, 1], [0, 1, 4], [1, 2, 4], [2, 3, 4], [3, 0, 4]];

function prismFaces(n: number): number[][] {
  const bottom = Array.from({ length: n }, (_, i) => n - 1 - i);
  const top = Array.from({ length: n }, (_, i) => n + i);
  const faces = [bottom, top];
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    faces.push([i, j, n + j, n + i]);
  }
  return faces;
}

interface Kind3D {
  faces: number[][];
  /** Maps local corner index to the index in the cell's point list (voxel ordering differs). */
  corners?: number[];
}

const VOLUME_KINDS: Record<number, Kind3D> = {
  10: { faces: TETRA },
  11: { faces: HEXA, corners: [0, 1, 3, 2, 4, 5, 7, 6] }, // voxel
  12: { faces: HEXA },
  13: { faces: WEDGE },
  14: { faces: PYRAMID },
  15: { faces: prismFaces(5) },
  16: { faces: prismFaces(6) },
  24: { faces: TETRA }, // quadratic tetra (corners only)
  25: { faces: HEXA }, // quadratic hexahedron
  26: { faces: WEDGE }, // quadratic wedge
  27: { faces: PYRAMID }, // quadratic pyramid
  29: { faces: HEXA }, // triquadratic hexahedron
  31: { faces: WEDGE }, // quadratic linear wedge
  32: { faces: WEDGE }, // biquadratic quadratic wedge
  33: { faces: HEXA }, // biquadratic quadratic hexahedron
  71: { faces: TETRA }, // Lagrange tetrahedron
  72: { faces: HEXA }, // Lagrange hexahedron
  73: { faces: WEDGE }, // Lagrange wedge
  74: { faces: PYRAMID }, // Lagrange pyramid
  37: { faces: PYRAMID }, // triquadratic pyramid
  78: { faces: TETRA }, // Bezier tetrahedron
  79: { faces: HEXA }, // Bezier hexahedron
  80: { faces: WEDGE }, // Bezier wedge
  81: { faces: PYRAMID }, // Bezier pyramid
};

/** 2D cell types: number of corner points used (polygon order), or -1 for "all points". */
const SURFACE_KINDS: Record<number, number> = {
  5: 3, // triangle
  7: -1, // polygon
  9: 4, // quad
  22: 3, // quadratic triangle
  23: 4, // quadratic quad
  28: 4, // biquadratic quad
  30: 4, // quadratic linear quad
  34: 3, // biquadratic triangle
  69: 3, // Lagrange triangle
  70: 4, // Lagrange quadrilateral
  76: 3, // Bezier triangle
  77: 4, // Bezier quadrilateral
};

export interface VtkCells {
  /** VTK cell type per cell. */
  types: Uint8Array;
  /** Offsets into connectivity (length nCells + 1). */
  offsets: Int32Array;
  connectivity: Int32Array;
  /** Polyhedron faces per cell: offsets into polyFaceOffsets (length nCells + 1), only for type 42. */
  polyCellFaceOffsets?: Int32Array;
  /** Offsets into polyFaceVerts for every polyhedron face (length nPolyFaces + 1). */
  polyFaceOffsets?: Int32Array;
  polyFaceVerts?: Int32Array;
}

export interface CellConversion {
  mesh: Mesh;
  warnings: string[];
}

/**
 * Builds the face-based mesh from VTK cells. Faces of 3D cells that appear twice become internal faces;
 * the remaining ones form the "boundary" patch. 2D cells become their own faces in the "surface" patch.
 * Lines and vertices are not drawn (only counted).
 */
export function meshFromVtkCells(points: Float64Array, cells: VtkCells): CellConversion {
  const nCells = cells.types.length;
  const warnings: string[] = [];
  const fOff: number[] = [0];
  const fVerts: number[] = [];
  const fCell: number[] = [];
  const surfOff: number[] = [0];
  const surfVerts: number[] = [];
  const surfCell: number[] = [];
  let nVolume = 0;
  let nLines = 0;
  let nUnknown = 0;
  const unknownTypes = new Set<number>();
  const { types, offsets, connectivity } = cells;

  for (let c = 0; c < nCells; c++) {
    const t = types[c];
    const p0 = offsets[c];
    const p1 = offsets[c + 1];
    const kind = VOLUME_KINDS[t];
    if (kind) {
      nVolume++;
      for (const face of kind.faces) {
        for (const local of face) {
          const k = kind.corners ? kind.corners[local] : local;
          fVerts.push(connectivity[p0 + k]);
        }
        fOff.push(fVerts.length);
        fCell.push(c);
      }
      continue;
    }
    if (t === 42) {
      const cf = cells.polyCellFaceOffsets;
      const pf = cells.polyFaceOffsets;
      const pv = cells.polyFaceVerts;
      if (!cf || !pf || !pv) {
        nUnknown++;
        unknownTypes.add(t);
        continue;
      }
      nVolume++;
      for (let f = cf[c]; f < cf[c + 1]; f++) {
        for (let k = pf[f]; k < pf[f + 1]; k++) fVerts.push(pv[k]);
        fOff.push(fVerts.length);
        fCell.push(c);
      }
      continue;
    }
    const nCorners = SURFACE_KINDS[t];
    if (nCorners !== undefined) {
      const n = nCorners < 0 ? p1 - p0 : nCorners;
      if (n >= 3) {
        for (let k = 0; k < n; k++) surfVerts.push(connectivity[p0 + k]);
        surfOff.push(surfVerts.length);
        surfCell.push(c);
      }
      continue;
    }
    if (t === 8) {
      // pixel: 0 1 3 2
      surfVerts.push(connectivity[p0], connectivity[p0 + 1], connectivity[p0 + 3], connectivity[p0 + 2]);
      surfOff.push(surfVerts.length);
      surfCell.push(c);
      continue;
    }
    if (t === 6) {
      // triangle strip: one face per triangle, all owned by this cell
      for (let k = p0; k + 2 < p1; k++) {
        const even = (k - p0) % 2 === 0;
        surfVerts.push(connectivity[k], connectivity[even ? k + 1 : k + 2], connectivity[even ? k + 2 : k + 1]);
        surfOff.push(surfVerts.length);
        surfCell.push(c);
      }
      continue;
    }
    if (t === 36) {
      // quadratic polygon: corners are the first half of the points
      const n = (p1 - p0) >> 1;
      if (n >= 3) {
        for (let k = 0; k < n; k++) surfVerts.push(connectivity[p0 + k]);
        surfOff.push(surfVerts.length);
        surfCell.push(c);
      }
      continue;
    }
    if (t === 0) continue; // empty cell
    if (t === 1 || t === 2 || t === 3 || t === 4 || t === 21 || t === 35 || t === 68 || t === 75) {
      nLines++;
      continue;
    }
    nUnknown++;
    unknownTypes.add(t);
  }
  if (nLines) warnings.push(`${nLines} line/vertex cells are not displayed.`);
  if (nUnknown) warnings.push(`${nUnknown} cells of unsupported VTK type(s) ${[...unknownTypes].join(", ")} are not displayed.`);

  // Match faces of 3D cells.
  const volOffsets = Int32Array.from(fOff);
  const volVerts = Int32Array.from(fVerts);
  const volCells = Int32Array.from(fCell);
  const { keep, neighbourOfKept } = matchFaces(volOffsets, volVerts, volCells, points.length / 3);

  // Assemble: internal faces first, then boundary faces of 3D cells, then surface cells.
  const internal: number[] = [];
  const boundary: number[] = [];
  for (let f = 0; f < keep.length; f++) {
    if (!keep[f]) continue;
    if (neighbourOfKept[f] >= 0) internal.push(f);
    else boundary.push(f);
  }
  const nFaces = internal.length + boundary.length + surfCell.length;
  const faceOffsets = new Int32Array(nFaces + 1);
  let nv = 0;
  for (const f of internal) nv += volOffsets[f + 1] - volOffsets[f];
  for (const f of boundary) nv += volOffsets[f + 1] - volOffsets[f];
  nv += surfVerts.length;
  const faceVerts = new Int32Array(nv);
  const owner = new Int32Array(nFaces);
  const neighbour = new Int32Array(nFaces).fill(-1);
  let fi = 0;
  let vi = 0;
  const pushVol = (f: number) => {
    for (let k = volOffsets[f]; k < volOffsets[f + 1]; k++) faceVerts[vi++] = volVerts[k];
    owner[fi] = volCells[f];
    neighbour[fi] = neighbourOfKept[f];
    fi++;
    faceOffsets[fi] = vi;
  };
  for (const f of internal) pushVol(f);
  for (const f of boundary) pushVol(f);
  for (let s = 0; s < surfCell.length; s++) {
    for (let k = surfOff[s]; k < surfOff[s + 1]; k++) faceVerts[vi++] = surfVerts[k];
    owner[fi] = surfCell[s];
    fi++;
    faceOffsets[fi] = vi;
  }

  const patches: Patch[] = [];
  const nInternal = internal.length;
  if (boundary.length) {
    patches.push({ name: "boundary", type: "boundary", faces: rangeArray(nInternal, boundary.length) });
  }
  if (surfCell.length) {
    patches.push({ name: "surface", type: "surface", faces: rangeArray(nInternal + boundary.length, surfCell.length) });
  }
  return {
    mesh: { points, faceOffsets, faceVerts, owner, neighbour, nCells, nVolumeCells: nVolume, patches },
    warnings,
  };
}

function rangeArray(start: number, n: number): Int32Array {
  const a = new Int32Array(n);
  for (let i = 0; i < n; i++) a[i] = start + i;
  return a;
}

/**
 * Finds faces that appear twice (shared by two cells). Faces are bucketed by their smallest vertex
 * and compared as vertex sets inside each bucket.
 */
function matchFaces(offsets: Int32Array, verts: Int32Array, cells: Int32Array, nPoints: number) {
  const nFaces = cells.length;
  const minVert = new Int32Array(nFaces);
  const hash = new Float64Array(nFaces);
  for (let f = 0; f < nFaces; f++) {
    let m = 0x7fffffff;
    let h = 0;
    for (let k = offsets[f]; k < offsets[f + 1]; k++) {
      const v = verts[k];
      if (v < m) m = v;
      h += v * 2654435761 % 1000003 + v;
    }
    minVert[f] = m;
    hash[f] = h * 64 + (offsets[f + 1] - offsets[f]);
  }
  const bucketStart = new Int32Array(nPoints + 2);
  for (let f = 0; f < nFaces; f++) bucketStart[minVert[f] + 1]++;
  for (let i = 0; i <= nPoints; i++) bucketStart[i + 1] += bucketStart[i];
  const fill = bucketStart.slice();
  const order = new Int32Array(nFaces);
  for (let f = 0; f < nFaces; f++) order[fill[minVert[f]]++] = f;

  const keep = new Uint8Array(nFaces).fill(1);
  const neighbourOfKept = new Int32Array(nFaces).fill(-1);
  const matched = new Uint8Array(nFaces);
  for (let b = 0; b < nPoints; b++) {
    const s = bucketStart[b];
    const e = bucketStart[b + 1];
    if (e - s < 2) continue;
    for (let i = s; i < e; i++) {
      const fa = order[i];
      if (matched[fa]) continue;
      for (let j = i + 1; j < e; j++) {
        const fb = order[j];
        if (matched[fb] || hash[fa] !== hash[fb]) continue;
        if (sameVertexSet(offsets, verts, fa, fb)) {
          matched[fa] = 1;
          matched[fb] = 1;
          keep[fb] = 0;
          neighbourOfKept[fa] = cells[fb];
          break;
        }
      }
    }
  }
  return { keep, neighbourOfKept };
}

function sameVertexSet(offsets: Int32Array, verts: Int32Array, a: number, b: number): boolean {
  const na = offsets[a + 1] - offsets[a];
  if (na !== offsets[b + 1] - offsets[b]) return false;
  const sa = Array.from(verts.subarray(offsets[a], offsets[a + 1])).sort((x, y) => x - y);
  const sb = Array.from(verts.subarray(offsets[b], offsets[b + 1])).sort((x, y) => x - y);
  for (let k = 0; k < na; k++) if (sa[k] !== sb[k]) return false;
  return true;
}

/** Structured grid (points ordered with i fastest) -> hexahedra, or quads when one dimension is 1. */
export function structuredCells(dims: [number, number, number]): VtkCells {
  const [nx, ny, nz] = dims;
  const active = dims.filter((d) => d > 1).length;
  const id = (i: number, j: number, k: number) => i + nx * (j + ny * k);
  const conn: number[] = [];
  const typesArr: number[] = [];
  const offs: number[] = [0];
  if (active === 3) {
    for (let k = 0; k < nz - 1; k++)
      for (let j = 0; j < ny - 1; j++)
        for (let i = 0; i < nx - 1; i++) {
          conn.push(
            id(i, j, k), id(i + 1, j, k), id(i + 1, j + 1, k), id(i, j + 1, k),
            id(i, j, k + 1), id(i + 1, j, k + 1), id(i + 1, j + 1, k + 1), id(i, j + 1, k + 1),
          );
          typesArr.push(12);
          offs.push(conn.length);
        }
  } else if (active === 2) {
    // Two varying axes a (faster) and b.
    const axes = [0, 1, 2].filter((a) => dims[a] > 1);
    const na = dims[axes[0]];
    const nb = dims[axes[1]];
    const at = (a: number, b: number) => {
      const ijk = [0, 0, 0];
      ijk[axes[0]] = a;
      ijk[axes[1]] = b;
      return id(ijk[0], ijk[1], ijk[2]);
    };
    for (let b = 0; b < nb - 1; b++)
      for (let a = 0; a < na - 1; a++) {
        conn.push(at(a, b), at(a + 1, b), at(a + 1, b + 1), at(a, b + 1));
        typesArr.push(9);
        offs.push(conn.length);
      }
  } else {
    const n = Math.max(nx, ny, nz);
    for (let a = 0; a < n - 1; a++) {
      conn.push(a, a + 1);
      typesArr.push(3);
      offs.push(conn.length);
    }
  }
  return { types: Uint8Array.from(typesArr), offsets: Int32Array.from(offs), connectivity: Int32Array.from(conn) };
}
