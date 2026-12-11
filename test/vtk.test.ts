// Compares our VTK readers with what VTK itself reads from the same files (test/fixtures/expected.json,
// written by test/fixtures/make_fixtures.py).

import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { readVtkAny } from "../src/core/datasets";

const FIX = join(__dirname, "..", "..", "test", "fixtures");
const expected = JSON.parse(readFileSync(join(FIX, "expected.json"), "utf8")) as Record<
  string,
  {
    n_points: number;
    n_cells: number;
    n_surface_polys: number;
    arrays: Record<string, { components: number; min: number; max: number; sum: number }>;
  }
>;

function close(a: number, b: number, what: string) {
  const tol = 1e-5 * Math.max(1, Math.abs(b));
  assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} != ${b}`);
}

for (const [file, exp] of Object.entries(expected)) {
  test(`VTK file ${file} matches VTK`, async () => {
    const parsed = await readVtkAny(join(FIX, "vtk", file));
    assert.equal(parsed.parts.length, 1);
    const { mesh, fields } = parsed.parts[0].converted;
    assert.equal(mesh.points.length / 3, exp.n_points, "points");
    assert.equal(mesh.nCells, exp.n_cells, "cells");
    const drawn = mesh.patches.reduce((n, p) => n + p.faces.length, 0);
    assert.equal(drawn, exp.n_surface_polys, "boundary + surface faces");
    for (const [key, a] of Object.entries(exp.arrays)) {
      const [assoc, name] = key.split(":");
      const f = fields.find((x) => x.name === name && x.association === assoc);
      assert.ok(f, `missing ${key} (have ${fields.map((x) => `${x.association}:${x.name}`).join(", ")})`);
      assert.equal(f.components, a.components, `${key} components`);
      let min = Infinity, max = -Infinity, sum = 0;
      for (const v of f.values) {
        min = Math.min(min, v);
        max = Math.max(max, v);
        sum += v;
      }
      close(min, a.min, `${file} ${key} min`);
      close(max, a.max, `${file} ${key} max`);
      close(sum, a.sum, `${file} ${key} sum`);
    }
  });
}

test("mixed grid: shared faces are internal and the polyhedron is closed", async () => {
  const { mesh } = (await readVtkAny(join(FIX, "vtk", "mixed_appended_raw_zlib_u64.vtu"))).parts[0].converted;
  const internal = mesh.neighbour.filter((n) => n >= 0).length;
  // Only hex|hex and hex|wedge share a face (the tets sit on a quad face, the pyramid base is not the wedge face).
  assert.equal(internal, 2);
  // Every volume cell owns or neighbours a closed set of faces.
  const count = new Int32Array(mesh.nCells);
  for (let f = 0; f < mesh.owner.length; f++) {
    count[mesh.owner[f]]++;
    if (mesh.neighbour[f] >= 0) count[mesh.neighbour[f]]++;
  }
  assert.deepEqual(Array.from(count), [6, 6, 5, 5, 4, 4, 6, 1, 0]);
});
