// Reader for legacy VTK files (.vtk), ASCII and BINARY (big-endian), versions 2.0 to 5.1.
// Datasets: UNSTRUCTURED_GRID, POLYDATA, STRUCTURED_GRID, RECTILINEAR_GRID, STRUCTURED_POINTS.

import { structuredCells, type VtkCells } from "../core/mesh";
import { bytesToArray, toFloat32, toFloat64, toInt32, toNumber, typeSize } from "./numeric";
import type { VtkArray, VtkData } from "./vtkData";

const LEGACY_TYPES: Record<string, string> = {
  bit: "UInt8",
  unsigned_char: "UInt8",
  char: "Int8",
  unsigned_short: "UInt16",
  short: "Int16",
  unsigned_int: "UInt32",
  int: "Int32",
  unsigned_long: "UInt64",
  long: "Int64",
  float: "Float32",
  double: "Float64",
  vtktypeint64: "Int64",
  vtktypeuint64: "UInt64",
  vtkidtype: "Int64",
};

class Cursor {
  pos = 0;
  readonly text: string;
  constructor(readonly buf: Buffer, readonly binary: boolean) {
    this.text = buf.toString("latin1");
  }
  eof(): boolean {
    return this.pos >= this.buf.length;
  }
  line(): string {
    const nl = this.text.indexOf("\n", this.pos);
    const end = nl < 0 ? this.text.length : nl;
    const s = this.text.slice(this.pos, end);
    this.pos = end + 1;
    return s.trim();
  }
  /** Next non-empty line split into tokens, or null at end of file. */
  tokens(): string[] | null {
    while (!this.eof()) {
      const l = this.line();
      if (l) return l.split(/\s+/);
    }
    return null;
  }
  /** Peeks the next non-empty line without consuming it. */
  peekTokens(): string[] | null {
    const save = this.pos;
    const t = this.tokens();
    this.pos = save;
    return t;
  }
  values(count: number, legacyType: string): Float64Array | ArrayLike<number> {
    const type = LEGACY_TYPES[legacyType.toLowerCase()];
    if (!type) throw new Error(`Unknown legacy VTK data type "${legacyType}".`);
    if (!this.binary) return this.ascii(count);
    if (legacyType.toLowerCase() === "bit") throw new Error("Binary 'bit' arrays are not supported.");
    const size = typeSize(type);
    const bytes = this.buf.subarray(this.pos, this.pos + count * size);
    if (bytes.length < count * size) throw new Error("Unexpected end of file in binary data.");
    this.pos += count * size;
    // Skip the newline that follows binary data.
    if (this.buf[this.pos] === 13) this.pos++;
    if (this.buf[this.pos] === 10) this.pos++;
    return bytesToArray(bytes, type, false);
  }
  ascii(count: number): Float64Array {
    const out = new Float64Array(count);
    const t = this.text;
    let i = this.pos;
    const n = t.length;
    for (let k = 0; k < count; k++) {
      let c = t.charCodeAt(i);
      while (i < n && (c === 32 || c === 10 || c === 13 || c === 9)) c = t.charCodeAt(++i);
      if (i >= n) throw new Error("Unexpected end of file in ASCII data.");
      const s = i;
      while (i < n) {
        c = t.charCodeAt(i);
        if (c === 32 || c === 10 || c === 13 || c === 9) break;
        i++;
      }
      out[k] = toNumber(t.slice(s, i));
    }
    // Move to the start of the next line.
    const nl = t.indexOf("\n", i);
    this.pos = nl < 0 ? n : nl + 1;
    return out;
  }
}

/** Reads "CELLS a b"-style connectivity in the old (counts inline) or 5.1 (OFFSETS/CONNECTIVITY) layout. */
function readCellBlock(cur: Cursor, a: number, b: number): { offsets: Int32Array; conn: Int32Array; raw?: Float64Array } {
  const next = cur.peekTokens();
  if (next && next[0].toUpperCase() === "OFFSETS") {
    cur.tokens();
    const offs = cur.values(a, next[1] ?? "vtktypeint64");
    const ct = cur.tokens();
    if (!ct || ct[0].toUpperCase() !== "CONNECTIVITY") throw new Error("Expected CONNECTIVITY after OFFSETS.");
    const conn = cur.values(b, ct[1] ?? "vtktypeint64");
    return { offsets: toInt32(offs), conn: toInt32(conn) };
  }
  // Old layout: a cells, b integers in total, each cell is [n, id0, ..., id(n-1)].
  const raw = toFloat64(cur.values(b, "int"));
  const offsets = new Int32Array(a + 1);
  const conn: number[] = [];
  let p = 0;
  for (let c = 0; c < a; c++) {
    const n = raw[p++];
    for (let k = 0; k < n; k++) conn.push(raw[p++]);
    offsets[c + 1] = conn.length;
  }
  return { offsets, conn: Int32Array.from(conn), raw };
}

export function readVtkLegacy(buf: Buffer): VtkData {
  const head = buf.toString("latin1", 0, Math.min(buf.length, 512)).split("\n");
  if (!/^#\s*vtk DataFile Version/i.test(head[0] ?? "")) throw new Error("Not a legacy VTK file (missing '# vtk DataFile Version').");
  const format = (head[2] ?? "").trim().toUpperCase();
  if (format !== "ASCII" && format !== "BINARY") throw new Error(`Unknown legacy VTK format "${format}".`);
  const cur = new Cursor(buf, format === "BINARY");
  cur.line();
  cur.line();
  cur.line();
  const dsLine = cur.tokens();
  if (!dsLine || dsLine[0].toUpperCase() !== "DATASET") throw new Error("Expected a DATASET line.");
  const dataset = (dsLine[1] ?? "").toUpperCase();

  const warnings: string[] = [];
  let points: Float64Array = new Float64Array(0);
  let dims: [number, number, number] | null = null;
  let origin = [0, 0, 0];
  let spacing = [1, 1, 1];
  const coords: Float64Array[] = [];
  let cellBlock: { offsets: Int32Array; conn: Int32Array; raw?: Float64Array } | null = null;
  let cellTypes: Uint8Array | null = null;
  const polySections: { type: number; offsets: Int32Array; conn: Int32Array }[] = [];
  const pointData: VtkArray[] = [];
  const cellData: VtkArray[] = [];
  let target: VtkArray[] | null = null;
  let targetCount = 0;

  const addArray = (name: string, components: number, values: ArrayLike<number>) => {
    if (!target) throw new Error(`Array "${name}" appears before POINT_DATA or CELL_DATA.`);
    target.push({ name, components, values: toFloat32(values) });
  };

  for (;;) {
    const t = cur.tokens();
    if (!t) break;
    const kw = t[0].toUpperCase();
    switch (kw) {
      case "POINTS": {
        const n = Number(t[1]);
        points = toFloat64(cur.values(n * 3, t[2] ?? "float"));
        break;
      }
      case "CELLS":
        cellBlock = readCellBlock(cur, Number(t[1]), Number(t[2]));
        break;
      case "CELL_TYPES":
        cellTypes = Uint8Array.from(cur.values(Number(t[1]), "int"));
        break;
      case "VERTICES":
      case "LINES":
      case "POLYGONS":
      case "TRIANGLE_STRIPS": {
        const blk = readCellBlock(cur, Number(t[1]), Number(t[2]));
        const n = blk.offsets.length - 1;
        // In the 5.1 layout the OFFSETS list has (cells + 1) entries.
        const count = blk.raw ? Number(t[1]) : n;
        const type = kw === "VERTICES" ? 2 : kw === "LINES" ? 4 : kw === "POLYGONS" ? 7 : 6;
        polySections.push({ type, offsets: blk.raw ? blk.offsets : blk.offsets.subarray(0, count + 1), conn: blk.conn });
        break;
      }
      case "DIMENSIONS":
        dims = [Number(t[1]), Number(t[2]), Number(t[3])];
        break;
      case "ORIGIN":
        origin = [Number(t[1]), Number(t[2]), Number(t[3])];
        break;
      case "SPACING":
      case "ASPECT_RATIO":
        spacing = [Number(t[1]), Number(t[2]), Number(t[3])];
        break;
      case "X_COORDINATES":
      case "Y_COORDINATES":
      case "Z_COORDINATES":
        coords.push(toFloat64(cur.values(Number(t[1]), t[2] ?? "float")));
        break;
      case "POINT_DATA":
        target = pointData;
        targetCount = Number(t[1]);
        break;
      case "CELL_DATA":
        target = cellData;
        targetCount = Number(t[1]);
        break;
      case "SCALARS": {
        const ncomp = Number(t[3] ?? 1) || 1;
        const lt = cur.peekTokens();
        if (lt && lt[0].toUpperCase() === "LOOKUP_TABLE") cur.tokens();
        addArray(t[1], ncomp, cur.values(targetCount * ncomp, t[2] ?? "float"));
        break;
      }
      case "VECTORS":
      case "NORMALS":
        addArray(t[1], 3, cur.values(targetCount * 3, t[2] ?? "float"));
        break;
      case "TENSORS":
        addArray(t[1], 9, cur.values(targetCount * 9, t[2] ?? "float"));
        break;
      case "TENSORS6":
        addArray(t[1], 6, cur.values(targetCount * 6, t[2] ?? "float"));
        break;
      case "TEXTURE_COORDINATES":
        cur.values(targetCount * Number(t[2]), t[3] ?? "float");
        break;
      case "COLOR_SCALARS":
        cur.values(targetCount * Number(t[2]), cur.binary ? "unsigned_char" : "float");
        break;
      case "LOOKUP_TABLE":
        cur.values(Number(t[2]) * 4, cur.binary ? "unsigned_char" : "float");
        break;
      case "FIELD": {
        const nArrays = Number(t[2]);
        for (let a = 0; a < nArrays; a++) {
          const h = cur.tokens();
          if (!h) throw new Error("Unexpected end of file in FIELD.");
          if (h[0] === "NULL_ARRAY") continue;
          const ncomp = Number(h[1]);
          const ntuples = Number(h[2]);
          const values = cur.values(ncomp * ntuples, h[3] ?? "float");
          if (target && ntuples === targetCount) addArray(h[0], ncomp, values);
          skipMetadata(cur);
        }
        break;
      }
      case "METADATA":
        skipMetadataBody(cur);
        break;
      default:
        warnings.push(`Unknown legacy VTK keyword "${t[0]}" ignored.`);
    }
  }

  let cells: VtkCells;
  let surfaceOnly = false;
  if (dataset === "UNSTRUCTURED_GRID") {
    if (!cellBlock || !cellTypes) throw new Error("UNSTRUCTURED_GRID needs CELLS and CELL_TYPES.");
    cells = { types: cellTypes, offsets: cellBlock.offsets, connectivity: cellBlock.conn };
    if (cellTypes.includes(42)) addLegacyPolyhedra(cells, cellBlock, warnings);
  } else if (dataset === "POLYDATA") {
    const order = [2, 4, 6, 7];
    const types: number[] = [];
    const offs: number[] = [0];
    const conn: number[] = [];
    for (const ty of order) {
      for (const s of polySections.filter((p) => p.type === ty)) {
        for (let c = 0; c + 1 < s.offsets.length; c++) {
          for (let k = s.offsets[c]; k < s.offsets[c + 1]; k++) conn.push(s.conn[k]);
          types.push(ty);
          offs.push(conn.length);
        }
      }
    }
    cells = { types: Uint8Array.from(types), offsets: Int32Array.from(offs), connectivity: Int32Array.from(conn) };
    surfaceOnly = true;
  } else if (dataset === "STRUCTURED_POINTS" || dataset === "STRUCTURED_GRID" || dataset === "RECTILINEAR_GRID") {
    if (!dims) throw new Error(`${dataset} needs DIMENSIONS.`);
    const [nx, ny, nz] = dims;
    if (dataset === "STRUCTURED_POINTS") {
      points = new Float64Array(nx * ny * nz * 3);
      let o = 0;
      for (let k = 0; k < nz; k++)
        for (let j = 0; j < ny; j++)
          for (let i = 0; i < nx; i++) {
            points[o++] = origin[0] + i * spacing[0];
            points[o++] = origin[1] + j * spacing[1];
            points[o++] = origin[2] + k * spacing[2];
          }
    } else if (dataset === "RECTILINEAR_GRID") {
      if (coords.length !== 3) throw new Error("RECTILINEAR_GRID needs X, Y and Z coordinates.");
      points = new Float64Array(nx * ny * nz * 3);
      let o = 0;
      for (let k = 0; k < nz; k++)
        for (let j = 0; j < ny; j++)
          for (let i = 0; i < nx; i++) {
            points[o++] = coords[0][i];
            points[o++] = coords[1][j];
            points[o++] = coords[2][k];
          }
    }
    cells = structuredCells(dims);
    surfaceOnly = dims.filter((d) => d > 1).length < 3;
  } else {
    throw new Error(`Legacy VTK dataset "${dataset}" is not supported.`);
  }
  return { points, cells, pointData, cellData, surfaceOnly, warnings };
}

function skipMetadata(cur: Cursor): void {
  const t = cur.peekTokens();
  if (t && t[0].toUpperCase() === "METADATA") {
    cur.tokens();
    skipMetadataBody(cur);
  }
}

function skipMetadataBody(cur: Cursor): void {
  // A METADATA block ends with an empty line.
  while (!cur.eof()) {
    if (!cur.line()) break;
  }
}

/** Polyhedra: in both legacy layouts the cell's connectivity is [nFaces, nPts, ids..., nPts, ids...]. */
function addLegacyPolyhedra(cells: VtkCells, block: { offsets: Int32Array; conn: Int32Array }, warnings: string[]) {
  void warnings;
  const n = cells.types.length;
  const cf = new Int32Array(n + 1);
  const pfOff: number[] = [0];
  const pfVerts: number[] = [];
  for (let c = 0; c < n; c++) {
    cf[c] = pfOff.length - 1;
    if (cells.types[c] !== 42) continue;
    const s = block.offsets[c];
    const stream = block.conn;
    let p = s;
    const nf = stream[p++];
    for (let f = 0; f < nf; f++) {
      const np = stream[p++];
      for (let k = 0; k < np; k++) pfVerts.push(stream[p++]);
      pfOff.push(pfVerts.length);
    }
  }
  cf[n] = pfOff.length - 1;
  cells.polyCellFaceOffsets = cf;
  cells.polyFaceOffsets = Int32Array.from(pfOff);
  cells.polyFaceVerts = Int32Array.from(pfVerts);
}
