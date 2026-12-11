// Number parsing and typed-array helpers shared by the readers.

export type NumArray =
  | Float32Array
  | Float64Array
  | Int8Array
  | Uint8Array
  | Int16Array
  | Uint16Array
  | Int32Array
  | Uint32Array;

/** Parses whitespace separated numbers in text[start, end). Stops after maxCount numbers if given. */
export function parseNumbers(text: string, start: number, end: number, maxCount = Infinity): Float64Array {
  const out: number[] = [];
  let i = start;
  while (i < end && out.length < maxCount) {
    let c = text.charCodeAt(i);
    while (i < end && (c === 32 || c === 10 || c === 13 || c === 9)) c = text.charCodeAt(++i);
    if (i >= end) break;
    const s = i;
    while (i < end) {
      c = text.charCodeAt(i);
      if (c === 32 || c === 10 || c === 13 || c === 9) break;
      i++;
    }
    out.push(toNumber(text.slice(s, i)));
  }
  return Float64Array.from(out);
}

export function toNumber(token: string): number {
  const v = Number(token);
  if (!Number.isNaN(v)) return v;
  const t = token.toLowerCase();
  if (t === "nan" || t === "-nan") return NaN;
  if (t === "inf" || t === "infinity") return Infinity;
  if (t === "-inf" || t === "-infinity") return -Infinity;
  throw new Error(`Not a number: "${token.slice(0, 40)}"`);
}

export function toFloat64(a: ArrayLike<number>): Float64Array {
  return a instanceof Float64Array ? a : Float64Array.from(a);
}

export function toFloat32(a: ArrayLike<number>): Float32Array {
  return a instanceof Float32Array ? a : Float32Array.from(a);
}

export function toInt32(a: ArrayLike<number>): Int32Array {
  return a instanceof Int32Array ? a : Int32Array.from(a);
}

const SIZES: Record<string, number> = {
  Int8: 1, UInt8: 1, Int16: 2, UInt16: 2, Int32: 4, UInt32: 4, Int64: 8, UInt64: 8, Float32: 4, Float64: 8,
};

export function typeSize(type: string): number {
  const s = SIZES[type];
  if (!s) throw new Error(`Unsupported data type "${type}"`);
  return s;
}

/** Interprets bytes (copied, so alignment does not matter) as an array of the given VTK type. */
export function bytesToArray(bytes: Uint8Array, type: string, littleEndian: boolean): NumArray | Float64Array {
  const size = typeSize(type);
  const n = Math.floor(bytes.length / size);
  const copy = new Uint8Array(n * size);
  copy.set(bytes.subarray(0, n * size));
  if (!littleEndian && size > 1) swapBytes(copy, size);
  const buf = copy.buffer;
  switch (type) {
    case "Int8": return new Int8Array(buf);
    case "UInt8": return new Uint8Array(buf);
    case "Int16": return new Int16Array(buf);
    case "UInt16": return new Uint16Array(buf);
    case "Int32": return new Int32Array(buf);
    case "UInt32": return new Uint32Array(buf);
    case "Float32": return new Float32Array(buf);
    case "Float64": return new Float64Array(buf);
    case "Int64": {
      const b = new BigInt64Array(buf);
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) out[i] = Number(b[i]);
      return out;
    }
    case "UInt64": {
      const b = new BigUint64Array(buf);
      const out = new Float64Array(n);
      for (let i = 0; i < n; i++) out[i] = Number(b[i]);
      return out;
    }
  }
  throw new Error(`Unsupported data type "${type}"`);
}

export function swapBytes(bytes: Uint8Array, size: number): void {
  for (let i = 0; i + size <= bytes.length; i += size) {
    for (let a = i, b = i + size - 1; a < b; a++, b--) {
      const t = bytes[a];
      bytes[a] = bytes[b];
      bytes[b] = t;
    }
  }
}

export function concatArrays(parts: ArrayLike<number>[]): Float64Array {
  let n = 0;
  for (const p of parts) n += p.length;
  const out = new Float64Array(n);
  let o = 0;
  for (const p of parts) {
    out.set(p as ArrayLike<number>, o);
    o += p.length;
  }
  return out;
}
