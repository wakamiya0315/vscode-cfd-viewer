// Writes small OpenFOAM cases for the tests (ASCII or binary, optionally gzipped).

import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";


export function tempDir(prefix: string): string {
  return mkdtempSync(join(tmpdir(), prefix));
}

export interface CaseOptions {
  binary?: boolean;
  gzip?: boolean;
  /** Binary files with 64-bit labels and 32-bit scalars. */
  wide?: boolean;
}

let arch = '"LSB;label=32;scalar=64"';

function header(cls: string, object: string, binary: boolean): string {
  return `FoamFile
{
    version     2.0;
    format      ${binary ? "binary" : "ascii"};
    ${binary ? `arch        ${arch};` : ""}
    class       ${cls};
    object      ${object};
}
// comment line
/* block
   comment */
`;
}

function f64(values: number[]): Buffer {
  return arch.includes("scalar=32") ? Buffer.from(new Float32Array(values).buffer) : Buffer.from(new Float64Array(values).buffer);
}
function i32(values: number[]): Buffer {
  return arch.includes("label=64")
    ? Buffer.from(new BigInt64Array(values.map((v) => BigInt(v))).buffer)
    : Buffer.from(new Int32Array(values).buffer);
}

function list(values: number[], ncomp: number, kind: "scalar" | "label", binary: boolean): Buffer {
  const n = values.length / ncomp;
  if (binary) return Buffer.concat([Buffer.from(`${n}(`), kind === "label" ? i32(values) : f64(values), Buffer.from(")")]);
  const items: string[] = [];
  for (let i = 0; i < n; i++) {
    const v = values.slice(i * ncomp, (i + 1) * ncomp);
    items.push(ncomp === 1 ? String(v[0]) : `(${v.join(" ")})`);
  }
  return Buffer.from(`${n}\n(\n${items.join("\n")}\n)`);
}

/**
 * Two hexahedral cells along x: cell 0 in [0,1], cell 1 in [1,2] (y, z in [0,1]).
 * Patches: inlet (x=0), outlet (x=2), walls (y=0, y=1: 4 faces), frontAndBack (z=0, z=1: 4 faces, empty).
 */
export function writeTwoCellCase(root: string, opts: CaseOptions = {}): void {
  arch = opts.wide ? '"LSB;label=64;scalar=32"' : '"LSB;label=32;scalar=64"';
  const binary = !!opts.binary;
  const pm = join(root, "constant", "polyMesh");
  mkdirSync(pm, { recursive: true });
  mkdirSync(join(root, "system"), { recursive: true });
  writeFileSync(join(root, "system", "controlDict"), header("dictionary", "controlDict", false) + "application test;\n");
  const P: number[] = [];
  // point id = i + 3*j + 6*k for i in 0..2, j in 0..1, k in 0..1
  for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let i = 0; i < 3; i++) P.push(i, j, k);
  const id = (i: number, j: number, k: number) => i + 3 * j + 6 * k;
  const faces: number[][] = [];
  const owner: number[] = [];
  const neighbour: number[] = [];
  // internal face x=1
  faces.push([id(1, 0, 0), id(1, 1, 0), id(1, 1, 1), id(1, 0, 1)]);
  owner.push(0);
  neighbour.push(1);
  // inlet x=0
  faces.push([id(0, 0, 0), id(0, 0, 1), id(0, 1, 1), id(0, 1, 0)]);
  owner.push(0);
  // outlet x=2
  faces.push([id(2, 0, 0), id(2, 1, 0), id(2, 1, 1), id(2, 0, 1)]);
  owner.push(1);
  // walls y=0 and y=1
  for (const c of [0, 1]) {
    faces.push([id(c, 0, 0), id(c + 1, 0, 0), id(c + 1, 0, 1), id(c, 0, 1)]);
    owner.push(c);
  }
  for (const c of [0, 1]) {
    faces.push([id(c, 1, 0), id(c, 1, 1), id(c + 1, 1, 1), id(c + 1, 1, 0)]);
    owner.push(c);
  }
  // frontAndBack z=0 and z=1
  for (const c of [0, 1]) {
    faces.push([id(c, 0, 0), id(c, 1, 0), id(c + 1, 1, 0), id(c + 1, 0, 0)]);
    owner.push(c);
  }
  for (const c of [0, 1]) {
    faces.push([id(c, 0, 1), id(c + 1, 0, 1), id(c + 1, 1, 1), id(c, 1, 1)]);
    owner.push(c);
  }
  const write = (path: string, content: Buffer) => {
    if (opts.gzip) writeFileSync(path + ".gz", gzipSync(content));
    else writeFileSync(path, content);
  };
  write(join(pm, "points"), Buffer.concat([Buffer.from(header("vectorField", "points", binary)), list(P, 3, "scalar", binary), Buffer.from("\n")]));
  if (binary) {
    const offs = [0];
    const verts: number[] = [];
    for (const f of faces) {
      verts.push(...f);
      offs.push(verts.length);
    }
    write(
      join(pm, "faces"),
      Buffer.concat([Buffer.from(header("faceCompactList", "faces", true)), list(offs, 1, "label", true), Buffer.from("\n"), list(verts, 1, "label", true), Buffer.from("\n")]),
    );
  } else {
    write(join(pm, "faces"), Buffer.from(header("faceList", "faces", false) + `${faces.length}\n(\n${faces.map((f) => `${f.length}(${f.join(" ")})`).join("\n")}\n)\n`));
  }
  write(join(pm, "owner"), Buffer.concat([Buffer.from(header("labelList", "owner", binary)), list(owner, 1, "label", binary)]));
  write(join(pm, "neighbour"), Buffer.concat([Buffer.from(header("labelList", "neighbour", binary)), list(neighbour, 1, "label", binary)]));
  writeFileSync(
    join(pm, "boundary"),
    header("polyBoundaryMesh", "boundary", false) +
      `4
(
    inlet
    {
        type            patch;
        nFaces          1;
        startFace       1;
    }
    outlet
    {
        type            patch;
        nFaces          1;
        startFace       2;
    }
    walls
    {
        type            wall;
        inGroups        List<word> 1(wall);
        nFaces          4;
        startFace       3;
    }
    frontAndBack
    {
        type            empty;
        inGroups        List<word> 1(empty);
        nFaces          4;
        startFace       7;
    }
)
`,
  );
}

/** Writes fields T (uniform), U (nonuniform vector), H(s) (patch-only values) into root/time. */
export function writeFields(root: string, time: string, opts: CaseOptions = {}): void {
  arch = opts.wide ? '"LSB;label=64;scalar=32"' : '"LSB;label=32;scalar=64"';
  const binary = !!opts.binary;
  const dir = join(root, time);
  mkdirSync(join(dir, "uniform"), { recursive: true });
  writeFileSync(join(dir, "uniform", "time"), header("dictionary", "time", false) + "value 0;\n");
  const write = (name: string, content: Buffer) => {
    if (opts.gzip) writeFileSync(join(dir, name + ".gz"), gzipSync(content));
    else writeFileSync(join(dir, name), content);
  };
  write(
    "T",
    Buffer.from(
      header("volScalarField", "T", binary) +
        `dimensions      [0 0 0 1 0 0 0];
internalField   uniform 573.15;
boundaryField
{
    #includeEtc "caseDicts/setConstraintTypes"
    inlet { type fixedValue; value uniform 600; }
    outlet { type zeroGradient; }
    ".*" { type zeroGradient; }
}
`,
    ),
  );
  write(
    "U",
    Buffer.concat([
      Buffer.from(header("volVectorField", "U", binary) + "dimensions      [0 1 -1 0 0 0 0];\ninternalField   nonuniform List<vector> "),
      list([1, 0, 0, 2, 0.5, 0], 3, "scalar", binary),
      Buffer.from(`;
boundaryField
{
    inlet { type fixedValue; value uniform (1 0 0); }
    outlet { type inletOutlet; inletValue uniform (0 0 0); value nonuniform List<vector> `),
      list([2, 0.5, 0], 3, "scalar", binary),
      Buffer.from(`; }
    wall { type noSlip; }
    frontAndBack { type empty; }
}
`),
    ]),
  );
  write(
    "H(s)",
    Buffer.concat([
      Buffer.from(header("volScalarField", "H(s)", binary) + "dimensions      [0 0 0 0 0 0 0];\ninternalField   uniform 0;\nboundaryField\n{\n    walls\n    {\n        type            fixedValue;\n        value           nonuniform List<scalar> "),
      list([0.1, 0.2, 0.3, 0.4], 1, "scalar", binary),
      Buffer.from(";\n    }\n    inlet { type zeroGradient; }\n    outlet { type zeroGradient; }\n    frontAndBack { type empty; }\n}\n"),
    ]),
  );
  // A surface field that must not be listed as a volume field.
  writeFileSync(join(dir, "phi"), header("surfaceScalarField", "phi", false) + "dimensions [1 0 -1 0 0 0 0];\ninternalField nonuniform List<scalar> 1(0.5);\n");
}
