// Reader for VTK XML datasets: .vtu, .vtp, .vts, .vtr, .vti
// Supports ascii, inline binary (base64) and appended (raw or base64) data, zlib compression,
// UInt32/UInt64 headers, both byte orders, and polyhedron cells (old "faces"/"faceoffsets" and the
// VTK 9.4 "face_connectivity"/"polyhedron_to_faces" layouts).

import { inflateSync } from "node:zlib";
import { structuredCells, type VtkCells } from "../core/mesh";
import { bytesToArray, concatArrays, parseNumbers, toFloat32, toFloat64, toInt32, type NumArray } from "./numeric";
import { child, children, parseXml, type XmlNode } from "./xml";
import type { VtkArray, VtkData } from "./vtkData";

interface Ctx {
  buf: Buffer;
  text: string;
  littleEndian: boolean;
  headerType: "UInt32" | "UInt64";
  compressor: string | null;
  appendedStart: number;
  appendedEnd: number;
  appendedEncoding: "raw" | "base64";
}

export function readVtkXml(buf: Buffer): VtkData {
  const appendedTag = buf.indexOf("<AppendedData");
  const xmlEnd = appendedTag >= 0 ? appendedTag : buf.length;
  const text = buf.toString("latin1", 0, xmlEnd);
  const root = parseXml(text);
  const file = child(root, "VTKFile");
  if (!file) throw new Error("Not a VTK XML file (no <VTKFile> element).");
  const ctx: Ctx = {
    buf,
    text,
    littleEndian: (file.attrs.byte_order ?? "LittleEndian") !== "BigEndian",
    headerType: file.attrs.header_type === "UInt64" ? "UInt64" : "UInt32",
    compressor: file.attrs.compressor || null,
    appendedStart: -1,
    appendedEnd: buf.length,
    appendedEncoding: "raw",
  };
  if (appendedTag >= 0) {
    const gt = buf.indexOf(">", appendedTag);
    const tagText = buf.toString("latin1", appendedTag, gt + 1);
    ctx.appendedEncoding = /encoding\s*=\s*["']base64["']/.test(tagText) ? "base64" : "raw";
    const underscore = buf.indexOf("_", gt);
    ctx.appendedStart = underscore + 1;
    const endTag = buf.lastIndexOf("</AppendedData>");
    ctx.appendedEnd = endTag > ctx.appendedStart ? endTag : buf.length;
  }
  const type = file.attrs.type;
  const ds = child(file, type ?? "");
  if (!type || !ds) throw new Error(`Unsupported or missing VTK dataset type "${type ?? ""}".`);
  const pieces = children(ds, "Piece");
  if (pieces.length === 0) throw new Error("The VTK file contains no <Piece>.");
  const parts = pieces.map((p) => readPiece(type, ds, p, ctx));
  return mergePieces(parts);
}

interface PieceData {
  points: Float64Array;
  cells: VtkCells;
  pointData: VtkArray[];
  cellData: VtkArray[];
  surfaceOnly: boolean;
  warnings: string[];
}

function readPiece(type: string, ds: XmlNode, piece: XmlNode, ctx: Ctx): PieceData {
  const warnings: string[] = [];
  let points: Float64Array;
  let cells: VtkCells;
  let surfaceOnly = false;
  if (type === "UnstructuredGrid") {
    points = readPoints(piece, ctx);
    cells = readUnstructuredCells(piece, ctx);
  } else if (type === "PolyData") {
    points = readPoints(piece, ctx);
    cells = readPolyCells(piece, ctx);
    surfaceOnly = true;
  } else if (type === "StructuredGrid" || type === "RectilinearGrid" || type === "ImageData") {
    const ext = parseExtent(piece.attrs.Extent ?? ds.attrs.WholeExtent);
    const dims: [number, number, number] = [ext[1] - ext[0] + 1, ext[3] - ext[2] + 1, ext[5] - ext[4] + 1];
    if (type === "StructuredGrid") points = readPoints(piece, ctx);
    else if (type === "RectilinearGrid") {
      const coords = child(piece, "Coordinates");
      if (!coords) throw new Error("RectilinearGrid piece without <Coordinates>.");
      const arrays = children(coords, "DataArray").map((d) => toFloat64(decodeDataArray(d, ctx)));
      points = gridPoints(dims, (i, j, k) => [arrays[0][i], arrays[1][j], arrays[2][k]]);
    } else {
      const origin = numbers(ds.attrs.Origin, [0, 0, 0]);
      const spacing = numbers(ds.attrs.Spacing, [1, 1, 1]);
      const dir = numbers(ds.attrs.Direction, [1, 0, 0, 0, 1, 0, 0, 0, 1]);
      points = gridPoints(dims, (i, j, k) => {
        const a = (ext[0] + i) * spacing[0];
        const b = (ext[2] + j) * spacing[1];
        const c = (ext[4] + k) * spacing[2];
        return [
          origin[0] + dir[0] * a + dir[1] * b + dir[2] * c,
          origin[1] + dir[3] * a + dir[4] * b + dir[5] * c,
          origin[2] + dir[6] * a + dir[7] * b + dir[8] * c,
        ];
      });
    }
    cells = structuredCells(dims);
    surfaceOnly = dims.filter((d) => d > 1).length < 3;
  } else {
    throw new Error(`VTK XML dataset type "${type}" is not supported.`);
  }
  const nPoints = points.length / 3;
  const nCells = cells.types.length;
  const pointData = readDataSection(child(piece, "PointData"), nPoints, ctx, warnings);
  const cellData = readDataSection(child(piece, "CellData"), nCells, ctx, warnings);
  return { points, cells, pointData, cellData, surfaceOnly, warnings };
}

function parseExtent(s: string | undefined): number[] {
  const e = numbers(s, []);
  if (e.length !== 6) throw new Error("Missing or invalid Extent.");
  return e;
}

function numbers(s: string | undefined, fallback: number[]): number[] {
  if (!s || !s.trim()) return fallback;
  return s.trim().split(/\s+/).map(Number);
}

function gridPoints(dims: [number, number, number], at: (i: number, j: number, k: number) => number[]): Float64Array {
  const [nx, ny, nz] = dims;
  const out = new Float64Array(nx * ny * nz * 3);
  let o = 0;
  for (let k = 0; k < nz; k++)
    for (let j = 0; j < ny; j++)
      for (let i = 0; i < nx; i++) {
        const p = at(i, j, k);
        out[o++] = p[0];
        out[o++] = p[1];
        out[o++] = p[2];
      }
  return out;
}

function readPoints(piece: XmlNode, ctx: Ctx): Float64Array {
  const pts = child(piece, "Points");
  const da = pts && child(pts, "DataArray");
  if (!da) return new Float64Array(0);
  return toFloat64(decodeDataArray(da, ctx));
}

function namedArrays(section: XmlNode | undefined, ctx: Ctx): Map<string, NumArray | Float64Array> {
  const map = new Map<string, NumArray | Float64Array>();
  if (!section) return map;
  for (const da of children(section, "DataArray")) map.set(da.attrs.Name ?? "", decodeDataArray(da, ctx));
  return map;
}

/** Offsets arrays may hold end offsets (VTK XML) or start offsets with a leading 0 (n + 1 values). */
function startOffsets(offsets: ArrayLike<number>, count: number): Int32Array {
  const out = new Int32Array(count + 1);
  if (offsets.length === count + 1 && offsets[0] === 0) out.set(offsets as ArrayLike<number>);
  else for (let i = 0; i < count; i++) out[i + 1] = offsets[i];
  return out;
}

function readUnstructuredCells(piece: XmlNode, ctx: Ctx): VtkCells {
  const nCells = Number(piece.attrs.NumberOfCells ?? 0);
  const a = namedArrays(child(piece, "Cells"), ctx);
  const conn = a.get("connectivity");
  const offs = a.get("offsets");
  const types = a.get("types");
  if (nCells === 0) return { types: new Uint8Array(0), offsets: new Int32Array(1), connectivity: new Int32Array(0) };
  if (!conn || !offs || !types) throw new Error("<Cells> needs connectivity, offsets and types arrays.");
  const cells: VtkCells = {
    types: Uint8Array.from(types),
    offsets: startOffsets(offs, nCells),
    connectivity: toInt32(conn),
  };
  const faces = a.get("faces");
  const faceOffsets = a.get("faceoffsets");
  if (faces && faceOffsets) {
    // Old layout: per polyhedron cell, [nFaces, nPts0, ids..., nPts1, ids...]; faceoffsets is -1 for other cells.
    const cf = new Int32Array(nCells + 1);
    const pfOff: number[] = [0];
    const pfVerts: number[] = [];
    let pos = 0;
    for (let c = 0; c < nCells; c++) {
      cf[c] = pfOff.length - 1;
      if (faceOffsets[c] >= 0 && cells.types[c] === 42) {
        const nf = faces[pos++];
        for (let f = 0; f < nf; f++) {
          const np = faces[pos++];
          for (let k = 0; k < np; k++) pfVerts.push(faces[pos++]);
          pfOff.push(pfVerts.length);
        }
        pos = faceOffsets[c] > 0 ? faceOffsets[c] : pos;
      }
    }
    cf[nCells] = pfOff.length - 1;
    cells.polyCellFaceOffsets = cf;
    cells.polyFaceOffsets = Int32Array.from(pfOff);
    cells.polyFaceVerts = Int32Array.from(pfVerts);
  } else if (a.get("face_connectivity") && a.get("face_offsets") && a.get("polyhedron_to_faces") && a.get("polyhedron_offsets")) {
    // VTK >= 9.4 layout: face list plus per-cell list of face ids.
    const fc = a.get("face_connectivity")!;
    const fo = a.get("face_offsets")!;
    const p2f = a.get("polyhedron_to_faces")!;
    const po = a.get("polyhedron_offsets")!;
    const nFacesTotal = fo.length === 0 ? 0 : fo[0] === 0 && fo.length > 1 ? fo.length - 1 : fo.length;
    const faceStart = startOffsets(fo, nFacesTotal);
    const cellStart = startOffsets(po, nCells);
    const cf = new Int32Array(nCells + 1);
    const pfOff: number[] = [0];
    const pfVerts: number[] = [];
    for (let c = 0; c < nCells; c++) {
      cf[c] = pfOff.length - 1;
      if (cells.types[c] !== 42) continue;
      for (let k = cellStart[c]; k < cellStart[c + 1]; k++) {
        const f = p2f[k];
        for (let v = faceStart[f]; v < faceStart[f + 1]; v++) pfVerts.push(fc[v]);
        pfOff.push(pfVerts.length);
      }
    }
    cf[nCells] = pfOff.length - 1;
    cells.polyCellFaceOffsets = cf;
    cells.polyFaceOffsets = Int32Array.from(pfOff);
    cells.polyFaceVerts = Int32Array.from(pfVerts);
  }
  return cells;
}

function readPolyCells(piece: XmlNode, ctx: Ctx): VtkCells {
  const typesOut: number[] = [];
  const connParts: ArrayLike<number>[] = [];
  const offsOut: number[] = [0];
  let base = 0;
  const sections: [string, number][] = [["Verts", 2], ["Lines", 4], ["Strips", 6], ["Polys", 7]];
  for (const [name, vtkType] of sections) {
    const count = Number(piece.attrs[`NumberOf${name}`] ?? 0);
    if (!count) continue;
    const a = namedArrays(child(piece, name), ctx);
    const conn = a.get("connectivity");
    const offs = a.get("offsets");
    if (!conn || !offs) throw new Error(`<${name}> needs connectivity and offsets arrays.`);
    const starts = startOffsets(offs, count);
    for (let c = 0; c < count; c++) {
      typesOut.push(vtkType);
      offsOut.push(base + starts[c + 1]);
    }
    connParts.push(conn);
    base += conn.length;
  }
  return {
    types: Uint8Array.from(typesOut),
    offsets: Int32Array.from(offsOut),
    connectivity: toInt32(concatArrays(connParts)),
  };
}

function readDataSection(section: XmlNode | undefined, count: number, ctx: Ctx, warnings: string[]): VtkArray[] {
  if (!section) return [];
  const out: VtkArray[] = [];
  for (const da of children(section, "DataArray")) {
    const name = da.attrs.Name ?? "unnamed";
    const type = da.attrs.type ?? "Float32";
    if (type === "String" || type === "Bit") continue;
    if (name === "vtkGhostType" || name === "vtkValidPointMask") continue;
    const ncomp = Number(da.attrs.NumberOfComponents ?? 1) || 1;
    const values = decodeDataArray(da, ctx);
    if (values.length !== count * ncomp) {
      warnings.push(`Array "${name}" has ${values.length} values, expected ${count * ncomp}; skipped.`);
      continue;
    }
    out.push({ name, components: ncomp, values: toFloat32(values) });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// DataArray decoding

export function decodeDataArray(da: XmlNode, ctx: Ctx): NumArray | Float64Array {
  const type = da.attrs.type ?? "Float32";
  const format = da.attrs.format ?? "ascii";
  // Inline data ends where the first child element (e.g. <InformationKey>) starts.
  const lt = ctx.text.indexOf("<", da.contentStart);
  const end = lt >= 0 && lt < da.contentEnd ? lt : da.contentEnd;
  if (format === "ascii") return parseNumbers(ctx.text, da.contentStart, end);
  if (format === "binary") {
    const b64 = ctx.text.slice(da.contentStart, end).replace(/\s+/g, "");
    return bytesToArray(decodeBase64Stream(b64, 0, ctx), type, ctx.littleEndian);
  }
  if (format === "appended") {
    if (ctx.appendedStart < 0) throw new Error("DataArray uses appended data but the file has no <AppendedData>.");
    const offset = Number(da.attrs.offset ?? 0);
    if (ctx.appendedEncoding === "raw") {
      return bytesToArray(decodeRaw(ctx.buf, ctx.appendedStart + offset, ctx), type, ctx.littleEndian);
    }
    const text = ctx.buf.toString("latin1", ctx.appendedStart + offset, ctx.appendedEnd).replace(/\s+/g, "");
    return bytesToArray(decodeBase64Stream(text, 0, ctx), type, ctx.littleEndian);
  }
  throw new Error(`Unsupported DataArray format "${format}".`);
}

function headerSize(ctx: Ctx): number {
  return ctx.headerType === "UInt64" ? 8 : 4;
}

function readHeaderValue(bytes: Uint8Array, offset: number, ctx: Ctx): number {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (ctx.headerType === "UInt64") return Number(view.getBigUint64(offset, ctx.littleEndian));
  return view.getUint32(offset, ctx.littleEndian);
}

function checkCompressor(ctx: Ctx): void {
  if (ctx.compressor && ctx.compressor !== "vtkZLibDataCompressor") {
    throw new Error(`Compressor ${ctx.compressor} is not supported (only zlib). Re-save the file without compression or with zlib.`);
  }
}

/** Raw appended data at byte position pos. */
function decodeRaw(buf: Buffer, pos: number, ctx: Ctx): Uint8Array {
  const hs = headerSize(ctx);
  if (!ctx.compressor) {
    const n = readHeaderValue(buf, pos, ctx);
    return buf.subarray(pos + hs, pos + hs + n);
  }
  checkCompressor(ctx);
  const nb = readHeaderValue(buf, pos, ctx);
  const sizes: number[] = [];
  for (let b = 0; b < nb; b++) sizes.push(readHeaderValue(buf, pos + (3 + b) * hs, ctx));
  let p = pos + (3 + nb) * hs;
  const blocks: Buffer[] = [];
  for (const s of sizes) {
    blocks.push(inflateSync(buf.subarray(p, p + s)));
    p += s;
  }
  return Buffer.concat(blocks);
}

function b64(text: string, start: number, nChars: number): Buffer {
  return Buffer.from(text.slice(start, start + nChars), "base64");
}

/** Base64 data starting at character `start` of whitespace-free text. */
function decodeBase64Stream(text: string, start: number, ctx: Ctx): Uint8Array {
  const hs = headerSize(ctx);
  if (!ctx.compressor) {
    // Header and data are encoded together.
    const head = b64(text, start, 4 * Math.ceil(hs / 3));
    const n = readHeaderValue(head, 0, ctx);
    const all = b64(text, start, 4 * Math.ceil((hs + n) / 3));
    return all.subarray(hs, hs + n);
  }
  checkCompressor(ctx);
  // The compression header is encoded on its own, followed by the encoded blocks.
  const first = b64(text, start, 4 * hs); // 3 header values = 3*hs bytes (a multiple of 3)
  const nb = readHeaderValue(first, 0, ctx);
  const headerChars = 4 * Math.ceil(((3 + nb) * hs) / 3);
  const header = b64(text, start, headerChars);
  const sizes: number[] = [];
  let total = 0;
  for (let b = 0; b < nb; b++) {
    const s = readHeaderValue(header, (3 + b) * hs, ctx);
    sizes.push(s);
    total += s;
  }
  const data = b64(text, start + headerChars, 4 * Math.ceil(total / 3));
  const blocks: Buffer[] = [];
  let p = 0;
  for (const s of sizes) {
    blocks.push(inflateSync(data.subarray(p, p + s)));
    p += s;
  }
  return Buffer.concat(blocks);
}

// ---------------------------------------------------------------------------------------------

function mergePieces(parts: PieceData[]): VtkData {
  if (parts.length === 1) {
    const p = parts[0];
    return { ...p };
  }
  const warnings = parts.flatMap((p) => p.warnings);
  const points = concatArrays(parts.map((p) => p.points));
  let pointBase = 0;
  let connBase = 0;
  const types: number[] = [];
  const offsets: number[] = [0];
  const conn: number[] = [];
  const hasPoly = parts.some((p) => p.cells.polyCellFaceOffsets);
  const cf: number[] = [];
  const pfOff: number[] = [0];
  const pfVerts: number[] = [];
  for (const p of parts) {
    const c = p.cells;
    for (let i = 0; i < c.types.length; i++) {
      types.push(c.types[i]);
      offsets.push(connBase + c.offsets[i + 1]);
      if (hasPoly) {
        cf.push(pfOff.length - 1);
        if (c.polyCellFaceOffsets && c.polyFaceOffsets && c.polyFaceVerts) {
          for (let f = c.polyCellFaceOffsets[i]; f < c.polyCellFaceOffsets[i + 1]; f++) {
            for (let k = c.polyFaceOffsets[f]; k < c.polyFaceOffsets[f + 1]; k++) pfVerts.push(c.polyFaceVerts[k] + pointBase);
            pfOff.push(pfVerts.length);
          }
        }
      }
    }
    for (let k = 0; k < c.connectivity.length; k++) conn.push(c.connectivity[k] + pointBase);
    connBase += c.connectivity.length;
    pointBase += p.points.length / 3;
  }
  if (hasPoly) cf.push(pfOff.length - 1);
  const mergeData = (key: "pointData" | "cellData"): VtkArray[] => {
    const first = parts[0][key];
    const out: VtkArray[] = [];
    for (const a of first) {
      const all = parts.map((p) => p[key].find((b) => b.name === a.name && b.components === a.components));
      if (all.some((x) => !x)) {
        warnings.push(`Array "${a.name}" is missing in some pieces; skipped.`);
        continue;
      }
      out.push({ name: a.name, components: a.components, values: toFloat32(concatArrays(all.map((x) => x!.values))) });
    }
    return out;
  };
  return {
    points,
    cells: {
      types: Uint8Array.from(types),
      offsets: Int32Array.from(offsets),
      connectivity: Int32Array.from(conn),
      ...(hasPoly
        ? { polyCellFaceOffsets: Int32Array.from(cf), polyFaceOffsets: Int32Array.from(pfOff), polyFaceVerts: Int32Array.from(pfVerts) }
        : {}),
    },
    pointData: mergeData("pointData"),
    cellData: mergeData("cellData"),
    surfaceOnly: parts.every((p) => p.surfaceOnly),
    warnings,
  };
}

