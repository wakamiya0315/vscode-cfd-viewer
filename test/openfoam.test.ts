import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDataset, OpenFoamCase } from "../src/core/datasets";
import { unitFromDimensions } from "../src/readers/foam";
import { tempDir, writeFields, writeTwoCellCase } from "./helpers";

for (const variant of [{}, { binary: true }, { gzip: true }, { binary: true, gzip: true }, { binary: true, wide: true }]) {
  const label = JSON.stringify(variant);
  test(`OpenFOAM two-cell case ${label}`, async () => {
    const root = tempDir("cfdv-of-");
    writeTwoCellCase(root, variant);
    writeFields(root, "0", variant);
    writeFields(root, "0.5", variant);
    writeFields(root, "1e-05", variant);
    const ds = await openDataset(root);
    assert.ok(ds instanceof OpenFoamCase);
    assert.deepEqual(
      ds.steps.map((s) => s.label),
      ["0", "1e-05", "0.5"],
    );
    assert.equal(ds.initialStep, 2);
    const step = await ds.loadStep(2);
    const part = step.parts[0];
    const m = part.mesh;
    assert.equal(m.nCells, 2);
    assert.equal(m.points.length, 36);
    assert.equal(m.faceOffsets.length - 1, 11);
    assert.deepEqual(Array.from(m.neighbour), [1, -1, -1, -1, -1, -1, -1, -1, -1, -1, -1]);
    assert.deepEqual(
      m.patches.map((p) => [p.name, p.type, p.faces.length]),
      [["inlet", "patch", 1], ["outlet", "patch", 1], ["walls", "wall", 4], ["frontAndBack", "empty", 4]],
    );
    assert.deepEqual(
      part.fields.map((f) => [f.name, f.components, f.unit]),
      [["U", 3, "m/s"], ["T", 1, "K"], ["H(s)", 1, ""]],
    );

    const round = (a: ArrayLike<number>) => Array.from(a).map((v) => Math.round(v * 1e5) / 1e5);
    const T = await part.getField("T");
    assert.deepEqual(Array.from(T.values), [573.15, 573.15]);
    assert.deepEqual(Array.from(T.patchValues![0]!), [600]);
    assert.equal(T.patchValues![1], null); // zeroGradient: owner cell value applies

    const U = await part.getField("U");
    assert.deepEqual(round(U.values), [1, 0, 0, 2, 0.5, 0]);
    assert.deepEqual(round(U.patchValues![1]!), [2, 0.5, 0]);
    assert.equal(U.patchValues![3], null); // empty

    // Surface coverage: internal value 0, the values live on the wall patch.
    const H = await part.getField("H(s)");
    assert.deepEqual(Array.from(H.values), [0, 0]);
    assert.deepEqual(round(H.patchValues![2]!), [0.1, 0.2, 0.3, 0.4]);
  });
}

test("mesh-only case (no time directories) has one step without fields", async () => {
  const root = tempDir("cfdv-mesh-");
  writeTwoCellCase(root);
  const ds = await openDataset(join(root, "system", "controlDict"));
  assert.deepEqual(ds.steps, [{ time: null, label: "mesh" }]);
  const step = await ds.loadStep(0);
  assert.equal(step.parts[0].fields.length, 0);
  assert.equal(step.parts[0].mesh.nCells, 2);
});

test("missing mesh gives a clear error", async () => {
  const root = tempDir("cfdv-nomesh-");
  mkdirSync(join(root, "system"), { recursive: true });
  writeFileSync(join(root, "system", "controlDict"), "FoamFile{}\n");
  mkdirSync(join(root, "0.5"));
  await assert.rejects(openDataset(root), /No mesh found/);
});

test("new time directories are picked up by refresh()", async () => {
  const root = tempDir("cfdv-refresh-");
  writeTwoCellCase(root);
  writeFields(root, "0");
  const ds = await openDataset(join(root, "case.foam").replace("case.foam", ""));
  assert.equal(ds.steps.length, 1);
  writeFields(root, "0.1");
  assert.equal(await ds.refresh(), true);
  assert.equal(ds.steps.length, 2);
  assert.equal(await ds.refresh(), false);
});

test("units from OpenFOAM dimensions", () => {
  assert.equal(unitFromDimensions([1, -1, -2, 0, 0, 0, 0]), "Pa");
  assert.equal(unitFromDimensions([0, 0, 0, 0, 0, 0, 0]), "");
  assert.equal(unitFromDimensions([0, 2, -3, 0, 0, 0, 0]), "m^2 s^-3");
  assert.equal(unitFromDimensions(null), undefined);
});

test("patch name patterns: an exact name first, then the last matching pattern", async () => {
  const root = tempDir("cfdv-re-");
  writeTwoCellCase(root);
  writeFields(root, "0.5");
  const head = 'FoamFile\n{\n    version 2.0;\n    format ascii;\n    class volScalarField;\n    object p;\n}\n';
  writeFileSync(
    join(root, "0.5", "p"),
    head +
      "dimensions [0 2 -2 0 0 0 0];\ninternalField uniform 0;\nboundaryField\n{\n" +
      '    outlet { type fixedValue; value uniform 3; }\n' +
      '    "(walls|inlet)" { type fixedValue; value uniform 1; }\n' +
      '    ".*" { type fixedValue; value uniform 2; }\n' +
      '    "wall.*" { type fixedValue; value uniform 4; }\n' +
      '    frontAndBack { type empty; }\n}\n',
  );
  const ds = await openDataset(root);
  const step = await ds.loadStep(ds.steps.length - 1);
  const p = await step.parts[0].getField("p");
  assert.deepEqual(Array.from(p.patchValues![0]!), [2]); // inlet: ".*" comes after "(walls|inlet)"
  assert.deepEqual(Array.from(p.patchValues![1]!), [3]); // outlet: exact name
  assert.deepEqual(Array.from(p.patchValues![2]!), [4, 4, 4, 4]); // walls: "wall.*" is the last match
});
