import { test } from "node:test";
import assert from "node:assert/strict";
import { copyFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openDataset } from "../src/core/datasets";
import { ViewerSession } from "../src/core/session";
import type { HostMessage } from "../src/shared/protocol";
import { tempDir, writeFields, writeTwoCellCase } from "./helpers";

const VTK = join(__dirname, "..", "..", "test", "fixtures", "vtk");

test("numbered files form a time series; files with the same times are loaded as parts", async () => {
  const dir = tempDir("cfdv-series-");
  for (const t of ["0.1", "0.2", "1e-05"]) {
    copyFileSync(join(VTK, "mixed_ascii.vtu"), join(dir, `cells_${t}.vtu`));
    copyFileSync(join(VTK, "sphere.vtp"), join(dir, `catalyst_${t}.vtp`));
  }
  copyFileSync(join(VTK, "sphere.vtp"), join(dir, "other_0.3.vtp"));
  const ds = await openDataset(join(dir, "cells_0.1.vtu"));
  assert.deepEqual(
    ds.steps.map((s) => s.time),
    [1e-5, 0.1, 0.2],
  );
  assert.equal(ds.initialStep, 1);
  const step = await ds.loadStep(2);
  assert.deepEqual(
    step.parts.map((p) => [p.name, p.surfaceOnly]),
    [["cells", false], ["catalyst", true]],
  );
  const without = await openDataset(join(dir, "cells_0.1.vtu"), { loadCompanionFiles: false });
  assert.equal((await without.loadStep(0)).parts.length, 1);
});

test(".pvd collections", async () => {
  const dir = tempDir("cfdv-pvd-");
  copyFileSync(join(VTK, "mixed_ascii.vtu"), join(dir, "a.vtu"));
  copyFileSync(join(VTK, "mixed_binary_u32.vtu"), join(dir, "b.vtu"));
  writeFileSync(
    join(dir, "run.pvd"),
    `<?xml version="1.0"?>
<VTKFile type="Collection" version="0.1">
  <Collection>
    <DataSet timestep="0.5" group="" part="0" file="b.vtu"/>
    <DataSet timestep="0" group="" part="0" file="a.vtu"/>
  </Collection>
</VTKFile>`,
  );
  const ds = await openDataset(join(dir, "run.pvd"));
  assert.deepEqual(ds.steps.map((s) => s.time), [0, 0.5]);
  const s0 = await ds.loadStep(0);
  const s1 = await ds.loadStep(1);
  assert.equal(s0.parts[0].name, s1.parts[0].name);
});

test(".series files (ParaView file series)", async () => {
  const dir = tempDir("cfdv-json-");
  copyFileSync(join(VTK, "mixed_ascii.vtu"), join(dir, "a.vtu"));
  copyFileSync(join(VTK, "mixed_binary_u32.vtu"), join(dir, "b.vtu"));
  writeFileSync(join(dir, "run.vtu.series"), JSON.stringify({ "file-series-version": "1.0", files: [{ name: "b.vtu", time: 2 }, { name: "a.vtu", time: 1 }] }));
  const ds = await openDataset(join(dir, "run.vtu.series"));
  assert.deepEqual(ds.steps.map((s) => s.time), [1, 2]);
  assert.equal((await ds.loadStep(1)).parts[0].mesh.nCells, 9);
});

test(".vtm multiblock files become one part per block", async () => {
  const dir = tempDir("cfdv-vtm-");
  copyFileSync(join(VTK, "mixed_ascii.vtu"), join(dir, "internal.vtu"));
  copyFileSync(join(VTK, "sphere.vtp"), join(dir, "wall.vtp"));
  writeFileSync(
    join(dir, "case.vtm"),
    `<?xml version="1.0"?>
<VTKFile type="vtkMultiBlockDataSet" version="1.0">
  <vtkMultiBlockDataSet>
    <DataSet index="0" name="internal" file="internal.vtu"/>
    <Block index="1" name="boundary">
      <DataSet index="0" name="wall" file="wall.vtp"/>
    </Block>
  </vtkMultiBlockDataSet>
</VTKFile>`,
  );
  const ds = await openDataset(join(dir, "case.vtm"));
  const step = await ds.loadStep(0);
  assert.deepEqual(step.parts.map((p) => p.name), ["internal", "boundary/wall"]);
});

test("session: mesh is sent once and reused across time steps", async () => {
  const root = tempDir("cfdv-session-");
  writeTwoCellCase(root);
  writeFields(root, "0");
  writeFields(root, "0.1");
  const ds = await openDataset(root);
  const sent: HostMessage[] = [];
  const session = new ViewerSession(ds, { post: (m) => sent.push(m), settings: () => ({ background: "theme", colormap: "Turbo", zoomSpeed: 1 }) });
  await session.handle({ type: "ready" });
  assert.equal(sent[0].type, "init");
  await session.handle({ type: "requestStep", index: 0 });
  await session.handle({ type: "requestStep", index: 1 });
  const steps = sent.filter((m) => m.type === "step") as Extract<HostMessage, { type: "step" }>[];
  assert.equal(typeof steps[0].parts[0].mesh, "object");
  const id = (steps[0].parts[0].mesh as { id: number }).id;
  assert.equal(steps[1].parts[0].mesh, id);
  await session.handle({ type: "requestField", step: 1, part: 0, name: "H(s)" });
  const field = sent.find((m) => m.type === "field") as Extract<HostMessage, { type: "field" }>;
  assert.ok(field.values instanceof Float32Array);
  assert.deepEqual(Array.from(field.patchValues![2]!).map((v) => Math.round(v * 10) / 10), [0.1, 0.2, 0.3, 0.4]);
  await session.handle({ type: "requestField", step: 1, part: 0, name: "nope" });
  assert.equal(sent[sent.length - 1].type, "error");
});
