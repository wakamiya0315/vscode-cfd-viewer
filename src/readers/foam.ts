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

// Exact powers of ten (10^22 is the largest exactly representable one).
const POW10 = Array.from({ length: 23 }, (_, i) => 10 ** i);
const isSep = (c: number) => c === 32 || c === 9 || c === 10 || c === 13 || c === 12 || c === 40 || c === 41;

/**
 * Reads numbers straight from the bytes of a file (latin1 = bytes), without turning the whole file into a string:
 * large meshes have files of hundreds of megabytes.
 */
export class ByteReader {
  /** Open parentheses minus closed ones passed while skipping (vector brackets inside a list). */
  depth = 0;
  constructor(
    readonly b: Uint8Array,
    public i: number,
  ) {}

  /** Skips whitespace and comments. */
  skipWs(): void {
    const b = this.b;
    const n = b.length;
    for (;;) {
      while (this.i < n && WS.has(b[this.i])) this.i++;
      if (b[this.i] === 47 && b[this.i + 1] === 47) {
        while (this.i < n && b[this.i] !== 10) this.i++;
      } else if (b[this.i] === 47 && b[this.i + 1] === 42) {
        this.i += 2;
        while (this.i < n && !(b[this.i] === 42 && b[this.i + 1] === 47)) this.i++;
        this.i += 2;
      } else return;
    }
  }

  /** Skips whitespace and parentheses (the brackets of vectors inside a list). */
  private skipSep(): void {
    const b = this.b;
    while (this.i < b.length && isSep(b[this.i])) {
      if (b[this.i] === 40) this.depth++;
      else if (b[this.i] === 41) this.depth--;
      this.i++;
    }
  }

  /** Non-negative or negative integer. */
  int(): number {
    this.skipSep();
    const b = this.b;
    let neg = false;
    if (b[this.i] === 45) {
      neg = true;
      this.i++;
    }
    let v = 0;
    const s = this.i;
    while (this.i < b.length && b[this.i] >= 48 && b[this.i] <= 57) v = v * 10 + (b[this.i++] - 48);
    if (this.i === s) throw new Error(`Malformed integer near byte ${this.i}.`);
    return neg ? -v : v;
  }

  /** Decimal number, exact (correctly rounded); nan and inf as in OpenFOAM. */
  number(): number {
    this.skipSep();
    const b = this.b;
    const n = b.length;
    const s = this.i;
    let i = s;
    let neg = false;
    if (b[i] === 45) {
      neg = true;
      i++;
    } else if (b[i] === 43) i++;
    let mant = 0;
    let digits = 0;
    let exp = 0;
    let any = false;
    let exact = true;
    while (i < n && b[i] >= 48 && b[i] <= 57) {
      if (digits < 15) {
        mant = mant * 10 + (b[i] - 48);
        if (mant > 0) digits++;
      } else {
        exp++;
        exact = false;
      }
      i++;
      any = true;
    }
    if (b[i] === 46) {
      i++;
      while (i < n && b[i] >= 48 && b[i] <= 57) {
        if (digits < 15) {
          mant = mant * 10 + (b[i] - 48);
          if (mant > 0) digits++;
          exp--;
        } else exact = false;
        i++;
        any = true;
      }
    }
    if (any && (b[i] === 101 || b[i] === 69)) {
      i++;
      let eneg = false;
      if (b[i] === 45) {
        eneg = true;
        i++;
      } else if (b[i] === 43) i++;
      let e = 0;
      while (i < n && b[i] >= 48 && b[i] <= 57) e = e * 10 + (b[i++] - 48);
      exp += eneg ? -e : e;
    }
    if (!any || (i < n && !isSep(b[i]) && b[i] !== 59)) {
      // nan, inf or an unusual token: read it as text.
      let e = s;
      while (e < n && !isSep(b[e]) && b[e] !== 59) e++;
      this.i = e;
      if (e === s) throw new Error(`Unexpected end of list near byte ${s}.`);
      return toNumber(Buffer.from(b.buffer, b.byteOffset + s, e - s).toString("latin1"));
    }
    this.i = i;
    if (!exact || exp > 22 || exp < -22) return Number(Buffer.from(b.buffer, b.byteOffset + s, i - s).toString("latin1"));
    const v = exp >= 0 ? mant * POW10[exp] : mant / POW10[-exp];
    return neg ? -v : v;
  }
}

/**
 * A list `N(...)` of `ncomp`-component values read from the bytes (ASCII or binary). Returns null for other forms
 * (uniform `N{v}` or unsized lists), which the token scanner handles.
 */
function byteList(buf: Buffer, header: FoamHeader, ncomp: number, kind: "scalar" | "label"): Float64Array | Int32Array | null {
  const r = new ByteReader(buf, header.bodyStart);
  r.skipWs();
  if (!(buf[r.i] >= 48 && buf[r.i] <= 57)) return null;
  const count = r.int();
  r.skipWs();
  if (buf[r.i] !== 40) return null;
  r.i++;
  const n = count * ncomp;
  if (header.format === "binary") {
    const size = kind === "label" ? header.labelSize : header.scalarSize;
    const bytes = buf.subarray(r.i, r.i + n * size);
    if (bytes.length < n * size) throw new Error("Unexpected end of file in binary data.");
    if (kind === "label" && size === 4) {
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      return new Int32Array(copy.buffer);
    }
    return decodeBinary(bytes, kind, size);
  }
  if (kind === "label") {
    const out = new Int32Array(n);
    for (let k = 0; k < n; k++) out[k] = r.int();
    return out;
  }
  const out = new Float64Array(n);
  for (let k = 0; k < n; k++) out[k] = r.number();
  return out;
}

export class FoamScanner {
  pos: number;
  private str: string | null = null;
  constructor(readonly buf: Buffer, readonly header: FoamHeader) {
    this.pos = header.bodyStart;
  }

  /** The file as text (made on first use). */
  get text(): string {
    return (this.str ??= this.buf.toString("latin1"));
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
    const r = new ByteReader(this.buf, this.pos);
    for (let k = 0; k < count; k++) out[k] = r.number();
    // Skip to the closing parenthesis of the list, past the closing bracket of the last vector.
    const b = this.buf;
    let i = r.i;
    let depth = 1 + r.depth;
    while (i < b.length && depth > 0) {
      const c = b[i];
      if (c === 40) depth++;
      else if (c === 41) depth--;
      else if (!WS.has(c)) break;
      i++;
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
  const header = parseHeader(buf.toString("latin1", 0, 4096));
  const fast = byteList(buf, header, 3, "scalar");
  if (fast) return fast instanceof Float64Array ? fast : Float64Array.from(fast);
  return new FoamScanner(buf, header).list(3, "scalar");
}

export async function readLabels(path: string): Promise<Int32Array> {
  const buf = await readFoamBuffer(path);
  const header = parseHeader(buf.toString("latin1", 0, 4096));
  const fast = byteList(buf, header, 1, "label");
  if (fast) return fast instanceof Int32Array ? fast : Int32Array.from(fast);
  return Int32Array.from(new FoamScanner(buf, header).list(1, "label"));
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
  // ASCII faceList: N ( k(a b c ...) ... ), read from the bytes into growing typed arrays.
  const r = new ByteReader(buf, header.bodyStart);
  r.skipWs();
  let count = -1;
  if (buf[r.i] >= 48 && buf[r.i] <= 57) {
    count = r.int();
    r.skipWs();
  }
  if (buf[r.i] !== 40) throw new Error(`Unexpected text in faces near byte ${r.i}.`);
  r.i++;
  let offsets = new Int32Array(Math.max(count, 1024) + 1);
  let verts = new Int32Array(Math.max(count, 1024) * 4);
  let nv = 0;
  let f = 0;
  for (; count < 0 || f < count; f++) {
    r.skipWs();
    if (buf[r.i] === 41 /* ) */ || r.i >= buf.length) break;
    const k = r.int();
    r.skipWs();
    if (buf[r.i] !== 40) throw new Error(`Malformed face list near byte ${r.i}.`);
    r.i++;
    if (nv + k > verts.length) {
      const grown = new Int32Array(Math.max(verts.length * 1.5, nv + k) | 0);
      grown.set(verts.subarray(0, nv));
      verts = grown;
    }
    for (let j = 0; j < k; j++) verts[nv++] = r.int();
    r.skipWs();
    if (buf[r.i] !== 41) throw new Error(`Malformed face list near byte ${r.i}.`);
    r.i++;
    if (f + 1 >= offsets.length) {
      const grown = new Int32Array(offsets.length * 2);
      grown.set(offsets);
      offsets = grown;
    }
    offsets[f + 1] = nv;
  }
  return { offsets: offsets.slice(0, f + 1), verts: verts.slice(0, nv) };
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
  // Regular expression keys ("(inlet|outlet)", ".*Wall") and patch groups. As in OpenFOAM, when several patterns
  // match, the last one in the file wins.
  const entries = [...bf];
  for (let i = entries.length - 1; i >= 0; i--) {
    const [k, v] = entries[i];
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
