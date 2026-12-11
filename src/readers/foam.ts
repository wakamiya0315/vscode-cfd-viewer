// Parser for OpenFOAM files: FoamFile header, polyMesh lists and vol*Field files.
// ASCII and binary formats, label and scalar sizes from the "arch" entry, and .gz compression.

import { existsSync } from "node:fs";
import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { toNumber } from "./numeric";

export interface FoamHeader {
  format: "ascii" | "binary";
  cls: string;
  object: string;
  labelSize: 4 | 8;
  scalarSize: 4 | 8;
  /** Character position just after the FoamFile dictionary. */
  bodyStart: number;
}

/** Reads `path`, or `path.gz` if only the compressed file exists. */
export async function readFoamBuffer(path: string): Promise<Buffer> {
  if (existsSync(path)) {
    const b = await readFile(path);
    return path.endsWith(".gz") ? gunzipSync(b) : b;
  }
  if (existsSync(path + ".gz")) return gunzipSync(await readFile(path + ".gz"));
  throw new Error(`File not found: ${path}`);
}

export function foamFileExists(path: string): boolean {
  return existsSync(path) || existsSync(path + ".gz");
}

export function parseHeader(text: string): FoamHeader {
  const start = text.indexOf("FoamFile");
  const header: FoamHeader = { format: "ascii", cls: "", object: "", labelSize: 4, scalarSize: 8, bodyStart: 0 };
  if (start < 0) return header;
  const open = text.indexOf("{", start);
  const close = text.indexOf("}", open);
  if (open < 0 || close < 0) return header;
  const body = stripComments(text.slice(open + 1, close));
  const get = (key: string) => {
    const m = new RegExp(`(?:^|[\\s;])${key}\\s+("[^"]*"|[^;]*);`).exec(body);
    return m ? m[1].trim().replace(/^"|"$/g, "") : "";
  };
  header.format = get("format") === "binary" ? "binary" : "ascii";
  header.cls = get("class");
  header.object = get("object");
  const arch = get("arch");
  if (/label=64/.test(arch)) header.labelSize = 8;
  if (/scalar=32/.test(arch)) header.scalarSize = 4;
  header.bodyStart = close + 1;
  return header;
}

function stripComments(s: string): string {
  return s.replace(/\/\*[\s\S]*?\*\//g, " ").replace(/\/\/[^\n]*/g, " ");
}

// ---------------------------------------------------------------------------------------------
// Low-level scanner

const WS = new Set([32, 9, 10, 13, 12]);

export class FoamScanner {
  pos: number;
  readonly text: string;
  constructor(readonly buf: Buffer, readonly header: FoamHeader) {
    this.text = buf.toString("latin1");
    this.pos = header.bodyStart;
  }

  skipWs(): void {
    const t = this.text;
    const n = t.length;
    for (;;) {
      while (this.pos < n && WS.has(t.charCodeAt(this.pos))) this.pos++;
      if (t.startsWith("//", this.pos)) {
        const nl = t.indexOf("\n", this.pos);
        this.pos = nl < 0 ? n : nl + 1;
      } else if (t.startsWith("/*", this.pos)) {
        const e = t.indexOf("*/", this.pos + 2);
        this.pos = e < 0 ? n : e + 2;
      } else return;
    }
  }

  eof(): boolean {
    this.skipWs();
    return this.pos >= this.text.length;
  }

  peekChar(): string {
    this.skipWs();
    return this.text[this.pos] ?? "";
  }

  /** Next token: punctuation ( ) { } [ ] ; or a word / number / quoted string. */
  next(): string {
    this.skipWs();
    const t = this.text;
    if (this.pos >= t.length) return "";
    const c = t[this.pos];
    if ("(){}[];".includes(c)) {
      this.pos++;
      return c;
    }
    if (c === '"') {
      let e = this.pos + 1;
      while (e < t.length && !(t[e] === '"' && t[e - 1] !== "\\")) e++;
      const s = t.slice(this.pos, e + 1);
      this.pos = e + 1;
      return s;
    }
    const s = this.pos;
    const c1 = t[this.pos + 1] ?? "";
    if (/[0-9]/.test(c) || (/[+\-.]/.test(c) && /[0-9.]/.test(c1))) {
      // Number: ends at any punctuation, so that "1800(" is the size of a list.
      while (this.pos < t.length) {
        const ch = t[this.pos];
        if (WS.has(t.charCodeAt(this.pos)) || ';{}()[]"'.includes(ch)) break;
        this.pos++;
      }
      return t.slice(s, this.pos);
    }
    // Word: parentheses inside a word are allowed when balanced, e.g. H(s) or List<scalar>.
    let depth = 0;
    while (this.pos < t.length) {
      const ch = t[this.pos];
      const code = t.charCodeAt(this.pos);
      if (WS.has(code) || ch === ";" || ch === "{" || ch === "}" || ch === '"' || ch === "[" || ch === "]") break;
      if (ch === "(") {
        if (this.pos === s) break;
        depth++;
      } else if (ch === ")") {
        if (depth === 0) break;
        depth--;
      }
      this.pos++;
    }
    return t.slice(s, this.pos);
  }

  expect(tok: string): void {
    const n = this.next();
    if (n !== tok) throw new Error(`Expected "${tok}" but found "${n.slice(0, 40)}" at position ${this.pos}.`);
  }

  /** Reads `count` numbers, ignoring parentheses (for nested vectors); positioned after the opening "(". */
  asciiNumbers(count: number): Float64Array {
    const out = new Float64Array(count);
    const t = this.text;
    const n = t.length;
    let i = this.pos;
    let depth = 1;
    for (let k = 0; k < count; k++) {
      let c = t.charCodeAt(i);
      while (i < n && (WS.has(c) || c === 40 || c === 41)) {
        if (c === 40) depth++;
        else if (c === 41) depth--;
        c = t.charCodeAt(++i);
      }
      if (i >= n) throw new Error("Unexpected end of file in a list.");
      const s = i;
      while (i < n) {
        c = t.charCodeAt(i);
        if (WS.has(c) || c === 40 || c === 41) break;
        i++;
      }
      out[k] = toNumber(t.slice(s, i));
    }
    // Skip to the closing parenthesis of the list.
    while (i < n && depth > 0) {
      const c = t.charCodeAt(i++);
      if (c === 40) depth++;
      else if (c === 41) depth--;
    }
    this.pos = i;
    return out;
  }

  /** Raw binary payload of `nBytes`, positioned just after "(". Consumes the closing ")". */
  binaryBytes(nBytes: number): Buffer {
    const b = this.buf.subarray(this.pos, this.pos + nBytes);
    if (b.length < nBytes) throw new Error("Unexpected end of file in binary data.");
    this.pos += nBytes;
    this.expect(")");
    return b;
  }

  /**
   * Reads a list of `ncomp`-component values with an optional size prefix: `N(...)`, `N{v}` or `(...)`.
   * `kind` selects the binary element type.
   */
  list(ncomp: number, kind: "scalar" | "label"): Float64Array {
    let tok = this.next();
    let count = -1;
    if (/^\d+$/.test(tok)) {
      count = Number(tok);
      tok = this.next();
    }
    if (tok === "{") {
      // Uniform list N{value}
      const v = this.valueNumbers();
      this.expect("}");
      const out = new Float64Array(Math.max(count, 0) * ncomp);
      for (let i = 0; i < out.length; i++) out[i] = v[i % v.length] ?? 0;
      return out;
    }
    if (tok !== "(") throw new Error(`Expected a list but found "${tok.slice(0, 40)}".`);
    if (count < 0) {
      // Unsized ASCII list: scan to the matching parenthesis.
      const start = this.pos;
      let depth = 1;
      let i = start;
      while (i < this.text.length && depth > 0) {
        const c = this.text.charCodeAt(i++);
        if (c === 40) depth++;
        else if (c === 41) depth--;
      }
      const inner = this.text.slice(start, i - 1).replace(/[()]/g, " ").trim();
      this.pos = i;
      return inner ? Float64Array.from(inner.split(/\s+/), toNumber) : new Float64Array(0);
    }
    if (this.header.format === "binary") {
      const size = kind === "label" ? this.header.labelSize : this.header.scalarSize;
      const bytes = this.binaryBytes(count * ncomp * size);
      return decodeBinary(bytes, kind, size);
    }
    return this.asciiNumbers(count * ncomp);
  }

  /** A single value: number or (n n n). */
  valueNumbers(): number[] {
    const tok = this.next();
    if (tok === "(") {
      const out: number[] = [];
      for (;;) {
        const t = this.next();
        if (t === ")" || t === "") break;
        out.push(toNumber(t));
      }
      return out;
    }
    return [toNumber(tok)];
  }
}

function decodeBinary(bytes: Buffer, kind: "scalar" | "label", size: number): Float64Array {
  const n = bytes.length / size;
  const copy = new Uint8Array(bytes.length);
  copy.set(bytes);
  const out = new Float64Array(n);
  if (kind === "label") {
    if (size === 4) out.set(new Int32Array(copy.buffer));
    else {
      const b = new BigInt64Array(copy.buffer);
      for (let i = 0; i < n; i++) out[i] = Number(b[i]);
    }
  } else if (size === 8) out.set(new Float64Array(copy.buffer));
  else out.set(new Float32Array(copy.buffer));
  return out;
}

// ---------------------------------------------------------------------------------------------
// polyMesh files

export async function readPoints(path: string): Promise<Float64Array> {
  const buf = await readFoamBuffer(path);
  const sc = new FoamScanner(buf, parseHeader(buf.toString("latin1", 0, 4096)));
  return sc.list(3, "scalar");
}

export async function readLabels(path: string): Promise<Int32Array> {
  const buf = await readFoamBuffer(path);
  const sc = new FoamScanner(buf, parseHeader(buf.toString("latin1", 0, 4096)));
  return Int32Array.from(sc.list(1, "label"));
}

export async function readFaces(path: string): Promise<{ offsets: Int32Array; verts: Int32Array }> {
  const buf = await readFoamBuffer(path);
  const header = parseHeader(buf.toString("latin1", 0, 4096));
  const sc = new FoamScanner(buf, header);
  if (header.cls === "faceCompactList" || header.format === "binary") {
    const offsets = Int32Array.from(sc.list(1, "label"));
    const verts = Int32Array.from(sc.list(1, "label"));
    return { offsets, verts };
  }
  // ASCII faceList: N ( k(a b c ...) ... )
  const countTok = sc.next();
  let count = -1;
  if (/^\d+$/.test(countTok)) {
    count = Number(countTok);
    sc.expect("(");
  } else if (countTok !== "(") throw new Error(`Unexpected token "${countTok}" in faces.`);
  const offsets: number[] = [0];
  const verts: number[] = [];
  const t = sc.text;
  let i = sc.pos;
  const n = t.length;
  const readInt = (): number => {
    let c = t.charCodeAt(i);
    while (i < n && WS.has(c)) c = t.charCodeAt(++i);
    let v = 0;
    let any = false;
    while (i < n) {
      c = t.charCodeAt(i);
      if (c < 48 || c > 57) break;
      v = v * 10 + (c - 48);
      i++;
      any = true;
    }
    if (!any) throw new Error(`Malformed face list near position ${i}.`);
    return v;
  };
  const skipTo = (ch: number) => {
    while (i < n && t.charCodeAt(i) !== ch) i++;
    i++;
  };
  for (let f = 0; count < 0 || f < count; f++) {
    let c = t.charCodeAt(i);
    while (i < n && WS.has(c)) c = t.charCodeAt(++i);
    if (c === 41 /* ) */) break;
    const k = readInt();
    skipTo(40); // (
    for (let j = 0; j < k; j++) verts.push(readInt());
    skipTo(41); // )
    offsets.push(verts.length);
  }
  return { offsets: Int32Array.from(offsets), verts: Int32Array.from(verts) };
}

export interface BoundaryPatch {
  name: string;
  type: string;
  nFaces: number;
  startFace: number;
  inGroups: string[];
}

export async function readBoundary(path: string): Promise<BoundaryPatch[]> {
  const buf = await readFoamBuffer(path);
  const header = parseHeader(buf.toString("latin1", 0, 4096));
  const sc = new FoamScanner(buf, { ...header, format: "ascii" });
  let tok = sc.next();
  if (/^\d+$/.test(tok)) tok = sc.next();
  if (tok !== "(") throw new Error("Malformed boundary file.");
  const out: BoundaryPatch[] = [];
  for (;;) {
    const name = sc.next();
    if (name === ")" || name === "") break;
    sc.expect("{");
    const d = parseDict(sc);
    const tokens = (k: string) => (d.get(k) as string[] | undefined) ?? [];
    const groups = tokens("inGroups").filter((x) => !/^\d+$/.test(x) && x !== "(" && x !== ")" && !x.startsWith("List"));
    out.push({
      name: unquote(name),
      type: tokens("type")[0] ?? "patch",
      nFaces: Number(tokens("nFaces")[0] ?? 0),
      startFace: Number(tokens("startFace")[0] ?? 0),
      inGroups: groups.flatMap((g) => g.replace(/^\d*\(|\)$/g, "").split(/\s+/)).filter(Boolean),
    });
  }
  return out;
}

export function unquote(s: string): string {
  return s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1) : s;
}

// ---------------------------------------------------------------------------------------------
// Dictionaries and fields

/** Values of a parsed dictionary: nested dictionaries, field values, or raw tokens. */
export type FoamValue = FoamDict | FieldValue | string[];
export type FoamDict = Map<string, FoamValue>;

export interface FieldValue {
  kind: "uniform" | "nonuniform";
  values: Float64Array;
}

function isFieldValue(v: FoamValue | undefined): v is FieldValue {
  return !!v && !(v instanceof Map) && !Array.isArray(v);
}

const LIST_COMPONENTS: Record<string, number> = {
  "List<scalar>": 1,
  "List<vector>": 3,
  "List<sphericalTensor>": 1,
  "List<symmTensor>": 6,
  "List<tensor>": 9,
  "List<label>": 1,
  "List<bool>": 1,
};

/** Parses dictionary entries until the closing "}" (consumed) or end of file. */
export function parseDict(sc: FoamScanner): FoamDict {
  const d: FoamDict = new Map();
  for (;;) {
    const key = sc.next();
    if (key === "}" || key === "") return d;
    if (key === ";") continue;
    if (key.startsWith("#")) {
      // #include, #includeEtc, #inputMode ...: skip to end of line.
      const nl = sc.text.indexOf("\n", sc.pos);
      sc.pos = nl < 0 ? sc.text.length : nl + 1;
      continue;
    }
    if (sc.peekChar() === "{") {
      sc.next();
      d.set(unquote(key), parseDict(sc));
      continue;
    }
    d.set(unquote(key), parseEntryValue(sc));
  }
}

function parseEntryValue(sc: FoamScanner): FoamValue {
  const first = sc.next();
  if (first === "uniform") {
    const v = sc.valueNumbers();
    skipToSemicolon(sc);
    return { kind: "uniform", values: Float64Array.from(v) };
  }
  if (first === "nonuniform") {
    const type = sc.next();
    const ncomp = LIST_COMPONENTS[type];
    if (ncomp === undefined) throw new Error(`Unsupported list type "${type}".`);
    const values = sc.list(ncomp, type === "List<label>" || type === "List<bool>" ? "label" : "scalar");
    skipToSemicolon(sc);
    return { kind: "nonuniform", values };
  }
  // Generic entry: collect tokens up to ";" at depth 0 (nested dictionaries are skipped).
  const tokens: string[] = [];
  let tok = first;
  let depth = 0;
  for (;;) {
    if (tok === "" || (tok === ";" && depth === 0)) break;
    if (tok === "(" || tok === "[" || tok === "{") depth++;
    else if (tok === ")" || tok === "]" || tok === "}") {
      if (depth === 0 && tok === "}") {
        // Malformed entry without ";": give the "}" back to the caller.
        sc.pos--;
        break;
      }
      depth--;
    }
    tokens.push(tok);
    tok = sc.next();
  }
  return tokens;
}

function skipToSemicolon(sc: FoamScanner): void {
  for (;;) {
    const c = sc.peekChar();
    if (c === "" || c === "}") return;
    const t = sc.next();
    if (t === ";") return;
  }
}

export interface FoamField {
  name: string;
  cls: string;
  components: number;
  dimensions: number[] | null;
  /** Expanded internal values (nCells * components). */
  internal: Float64Array;
  /** Per patch face values, or null where the owner cell values should be shown. */
  patchValues: (Float64Array | null)[];
}

export const FIELD_COMPONENTS: Record<string, number> = {
  volScalarField: 1,
  volVectorField: 3,
  volSphericalTensorField: 1,
  volSymmTensorField: 6,
  volTensorField: 9,
};

export async function readFieldHeader(path: string): Promise<FoamHeader> {
  const buf = await readFoamBuffer(path);
  return parseHeader(buf.toString("latin1", 0, Math.min(buf.length, 4096)));
}

export async function readVolField(path: string, name: string, nCells: number, patches: BoundaryPatch[]): Promise<FoamField> {
  const buf = await readFoamBuffer(path);
  const header = parseHeader(buf.toString("latin1", 0, 4096));
  const components = FIELD_COMPONENTS[header.cls];
  if (!components) throw new Error(`${name}: class "${header.cls}" is not a volume field.`);
  const sc = new FoamScanner(buf, header);
  const d = parseDict(sc);
  const dimsTok = d.get("dimensions");
  let dimensions: number[] | null = null;
  if (Array.isArray(dimsTok)) {
    const nums = dimsTok.filter((t) => t !== "[" && t !== "]").map(Number);
    if (nums.length >= 5 && nums.every((x) => Number.isFinite(x))) dimensions = nums;
  }
  const internal = expand(d.get("internalField"), nCells, components, `${name} internalField`);
  const bf = d.get("boundaryField");
  const patchValues = patches.map((p) => {
    if (!(bf instanceof Map) || p.nFaces === 0) return null;
    const entry = findPatchEntry(bf, p);
    if (!(entry instanceof Map)) return null;
    const type = entry.get("type");
    if (Array.isArray(type) && (type[0] === "empty" || type[0] === "wedge" || type[0] === "symmetryPlane")) return null;
    // noSlip walls carry no value entry; the wall value is zero.
    if (Array.isArray(type) && type[0] === "noSlip") return new Float64Array(p.nFaces * components);
    const v = entry.get("value");
    if (!isFieldValue(v)) return null;
    if (v.kind === "nonuniform" && v.values.length !== p.nFaces * components) return null;
    return expand(v, p.nFaces, components, `${name} ${p.name}`);
  });
  return { name, cls: header.cls, components, dimensions, internal, patchValues };
}

function findPatchEntry(bf: FoamDict, p: BoundaryPatch): FoamValue | undefined {
  const direct = bf.get(p.name);
  if (direct) return direct;
  // Regular expression keys ("(inlet|outlet)", ".*Wall") and patch groups.
  for (const [k, v] of bf) {
    if (/[.*|()[\]]/.test(k)) {
      try {
        if (new RegExp(`^(?:${k})$`).test(p.name)) return v;
      } catch {
        /* not a valid regular expression */
      }
    }
  }
  for (const g of p.inGroups) {
    const v = bf.get(g);
    if (v) return v;
  }
  return undefined;
}

function expand(v: FoamValue | undefined, n: number, components: number, what: string): Float64Array {
  if (!isFieldValue(v)) throw new Error(`${what}: missing or unsupported value.`);
  if (v.kind === "nonuniform") {
    if (v.values.length !== n * components) throw new Error(`${what}: ${v.values.length / components} values for ${n} entries.`);
    return v.values;
  }
  const out = new Float64Array(n * components);
  const u = v.values;
  for (let i = 0; i < n; i++) for (let c = 0; c < components; c++) out[i * components + c] = u[c] ?? u[0] ?? 0;
  return out;
}

// ---------------------------------------------------------------------------------------------

const BASE_UNITS = ["kg", "m", "s", "K", "mol", "A", "cd"];
const NAMED_UNITS: [string, number[]][] = [
  ["Pa", [1, -1, -2, 0, 0, 0, 0]],
  ["m/s", [0, 1, -1, 0, 0, 0, 0]],
  ["kg/m³", [1, -3, 0, 0, 0, 0, 0]],
  ["kg/s", [1, 0, -1, 0, 0, 0, 0]],
  ["m²/s", [0, 2, -1, 0, 0, 0, 0]],
  ["m²/s²", [0, 2, -2, 0, 0, 0, 0]],
  ["Pa·s", [1, -1, -1, 0, 0, 0, 0]],
  ["W/m²", [1, 0, -3, 0, 0, 0, 0]],
  ["W/m³", [1, -1, -3, 0, 0, 0, 0]],
  ["J/kg", [0, 2, -2, 0, 0, 0, 0]],
  ["1/s", [0, 0, -1, 0, 0, 0, 0]],
  ["kg/m³/s", [1, -3, -1, 0, 0, 0, 0]],
  ["kg/m²/s", [1, -2, -1, 0, 0, 0, 0]],
  ["mol/m³", [0, -3, 0, 0, 1, 0, 0]],
  ["mol/m²", [0, -2, 0, 0, 1, 0, 0]],
];

/** Unit string from OpenFOAM dimensions [kg m s K mol A cd]; "" for dimensionless. */
export function unitFromDimensions(d: number[] | null): string | undefined {
  if (!d) return undefined;
  const dims = [...d, 0, 0, 0, 0, 0, 0, 0].slice(0, 7);
  if (dims.every((x) => x === 0)) return "";
  for (const [name, ref] of NAMED_UNITS) if (ref.every((x, i) => x === dims[i])) return name;
  return dims
    .map((e, i) => (e === 0 ? "" : e === 1 ? BASE_UNITS[i] : `${BASE_UNITS[i]}^${e}`))
    .filter(Boolean)
    .join(" ");
}
