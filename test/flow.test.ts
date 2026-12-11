// Streamlines and arrows on a known mesh: two unit cubes along x with uniform flow (1, 0, 0).

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDataset } from "../src/core/datasets";
import type { Mesh } from "../src/core/mesh";
import type { MeshPayload } from "../src/shared/protocol";
import { cellCenter, pointVectors, sample, seedsOnFaces, Tracer, volumeCells } from "../webview/flow";
import { buildCellFaces } from "../webview/geometry";
import { tempDir, writeTwoCellCase } from "./helpers";

async function twoCells(): Promise<MeshPayload> {
  const root = tempDir("cfdv-flow-");
  writeTwoCellCase(root);
  const ds = await openDataset(root);
  const m: Mesh = (await ds.loadStep(0)).parts[0].mesh;
  return { ...m, id: 1, origin: [0, 0, 0], points: Float32Array.from(m.points), patches: m.patches.map((p) => ({ ...p })) };
}

test("cell centres, volume cells and point vectors", async () => {
  const m = await twoCells();
  const cf = buildCellFaces(m);
  assert.deepEqual([...volumeCells(m, cf)], [0, 1]);
  const c = [0, 0, 0];
  cellCenter(m, cf, 1, c);
  assert.deepEqual(c, [1.5, 0.5, 0.5]);
  const pv = pointVectors(m, cf, Float32Array.from([1, 0, 0, 1, 0, 0]), 3);
  for (let i = 0; i < pv.length; i += 3) assert.deepEqual([pv[i], pv[i + 1], pv[i + 2]], [1, 0, 0]);
});

test("streamlines from the inlet run straight to the outlet", async () => {
  const m = await twoCells();
  const cf = buildCellFaces(m);
  const tracer = new Tracer(m, cf, pointVectors(m, cf, Float32Array.from([1, 0, 0, 1, 0, 0]), 3), 2);
  assert.equal(tracer.locate([1.5, 0.5, 0.5], 0), 1);
  assert.equal(tracer.locate([2.5, 0.5, 0.5], 0), -1);
  const inlet = m.patches.find((p) => p.name === "inlet")!.faces;
  const seeds = seedsOnFaces(m, inlet, 5, 2);
  assert.equal(seeds.length, 5);
  for (const s of seeds) assert.ok(s.x[0] === 0 && s.x[2] === 0.5 && s.cell === 0);
  const lines = tracer.trace(seeds, { maxSteps: 1000, both: false, stepFraction: 0.3 });
  assert.equal(lines.lineStart.length, 6);
  for (let l = 0; l < 5; l++) {
    const a = lines.lineStart[l], b = lines.lineStart[l + 1];
    const y0 = lines.positions[a * 3 + 1];
    const xEnd = lines.positions[(b - 1) * 3];
    assert.ok(xEnd > 1.65 && xEnd <= 2, `line ${l} ends at x = ${xEnd}`);
    for (let i = a; i < b; i++) {
      assert.ok(Math.abs(lines.positions[i * 3 + 1] - y0) < 1e-6);
      assert.equal(lines.positions[i * 3 + 2], 0.5);
      if (i > a) assert.ok(lines.positions[i * 3] > lines.positions[(i - 1) * 3]);
    }
    assert.equal(lines.cells[b - 1], 1);
  }
});

test("sample picks a fixed subset", () => {
  const all = Int32Array.from({ length: 100 }, (_, i) => i);
  const a = sample(all, 10);
  assert.equal(new Set(a).size, 10);
  assert.deepEqual([...a], [...sample(all, 10)]);
});
