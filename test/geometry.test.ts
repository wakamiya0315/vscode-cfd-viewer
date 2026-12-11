// Webview geometry (pure functions): surfaces, edges, cell faces and slices on known meshes.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDataset } from "../src/core/datasets";
import type { Mesh } from "../src/core/mesh";
import type { MeshPayload } from "../src/shared/protocol";
import { buildCellFaces, buildOutline, buildSlice, buildSurface, facesBounds, isEnclosed, vectorArea } from "../webview/geometry";
import { tempDir, writeTwoCellCase } from "./helpers";

function payload(m: Mesh): MeshPayload {
  return { ...m, id: 1, origin: [0, 0, 0], points: Float32Array.from(m.points), patches: m.patches.map((p) => ({ ...p })) };
}

async function twoCells(): Promise<MeshPayload> {
  const root = tempDir("cfdv-geom-");
  writeTwoCellCase(root);
  const ds = await openDataset(root);
  return payload((await ds.loadStep(0)).parts[0].mesh);
}

test("surface: two triangles per quad face, polygon edges without diagonals", async () => {
  const m = await twoCells();
  const walls = m.patches.find((p) => p.name === "walls")!; // 4 quads: 2 at y=0, 2 at y=1
  const s = buildSurface(m, walls.faces);
  assert.equal(s.triFace.length, 8);
  assert.equal(s.positions.length, 8 * 9);
  // Each wall side is two unit squares sharing an edge: 7 edges per side.
  assert.equal(s.edges.length / 6, 14);
});

test("cell faces: each hexahedron has 6 faces", async () => {
  const m = await twoCells();
  const cf = buildCellFaces(m);
  assert.deepEqual([cf.start[1] - cf.start[0], cf.start[2] - cf.start[1]], [6, 6]);
});

test("slice x = 0.5 cuts cell 0 in a unit square", async () => {
  const m = await twoCells();
  const sl = buildSlice(m, buildCellFaces(m), [1, 0, 0], 0.5);
  assert.ok(sl.triCell.every((c) => c === 0));
  let area = 0;
  const P = sl.positions;
  for (let t = 0; t < sl.triCell.length; t++) {
    const a = [P[t * 9 + 3] - P[t * 9], P[t * 9 + 4] - P[t * 9 + 1], P[t * 9 + 5] - P[t * 9 + 2]];
    const b = [P[t * 9 + 6] - P[t * 9], P[t * 9 + 7] - P[t * 9 + 1], P[t * 9 + 8] - P[t * 9 + 2]];
    area += 0.5 * Math.hypot(a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]);
    for (let k = 0; k < 3; k++) assert.ok(Math.abs(P[t * 9 + k * 3] - 0.5) < 1e-6);
  }
  assert.ok(Math.abs(area - 1) < 1e-6, `area ${area}`);
  assert.equal(sl.edges.length / 6, 4);
});

test("slice z = 0.5 cuts both cells; a plane outside the mesh cuts nothing", async () => {
  const m = await twoCells();
  const cf = buildCellFaces(m);
  const sl = buildSlice(m, cf, [0, 0, 1], 0.5);
  assert.deepEqual([...new Set(sl.triCell)].sort(), [0, 1]);
  assert.equal(buildSlice(m, cf, [0, 0, 1], 5).triCell.length, 0);
});

test("outline: in a 2D case (thin z) walls, inlet and outlet give their in-plane edges, empty faces none", async () => {
  const m = await twoCells();
  const patch = (name: string) => m.patches.find((p) => p.name === name)!.faces;
  const walls = buildOutline(m, patch("walls"), 2);
  assert.equal(walls.segFace.length, 8); // 2 squares per side, 2 edges along x each, 2 sides
  for (let s = 0; s < walls.segFace.length; s++) assert.equal(walls.positions[s * 6 + 2], walls.positions[s * 6 + 5]);
  assert.equal(buildOutline(m, patch("inlet"), 2).segFace.length, 2);
  assert.equal(buildOutline(m, patch("frontAndBack"), 2).segFace.length, 0);
  // Looking along y, the walls face the camera instead.
  assert.equal(buildOutline(m, patch("walls"), 1).segFace.length, 0);
});

test("vector area points out of the domain", async () => {
  const m = await twoCells();
  const inlet = m.patches.find((p) => p.name === "inlet")!.faces; // x = 0, unit square
  const [x, y, z] = vectorArea(m, inlet);
  assert.ok(Math.abs(x + 1) < 1e-6 && Math.abs(y) < 1e-6 && Math.abs(z) < 1e-6, `${x} ${y} ${z}`);
});

test("enclosed: a particle inside the box is, a wall spanning the length is not", async () => {
  const data = { lo: [0, -1, -1], hi: [10, 1, 1] };
  assert.equal(isEnclosed({ lo: [2, -0.5, -0.5], hi: [3, 0.5, 0.5] }, data), true);
  assert.equal(isEnclosed({ lo: [0, -0.5, -0.5], hi: [10, 0.5, 0.5] }, data), false); // monolith channel
  assert.equal(isEnclosed({ lo: [2, -1, -0.5], hi: [3, 0.5, 0.5] }, data), false); // touches the wall
  const m = await twoCells();
  const b = facesBounds(m, m.patches.find((p) => p.name === "walls")!.faces)!;
  assert.deepEqual([b.lo, b.hi], [[0, 0, 0], [2, 1, 1]]);
});
