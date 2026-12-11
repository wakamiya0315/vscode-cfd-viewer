// CSV export: rows per cell, per boundary face (without empty planes), and per cell on a slice.

import { test } from "node:test";
import assert from "node:assert/strict";
import { openDataset } from "../src/core/datasets";
import { cellCenters, writeCsv } from "../src/core/csv";
import { tempDir, writeFields, writeTwoCellCase } from "./helpers";

async function step() {
  const root = tempDir("cfdv-csv-");
  writeTwoCellCase(root);
  writeFields(root, "0.5");
  const ds = await openDataset(root);
  return ds.loadStep(ds.steps.length - 1);
}

async function csv(req: Parameters<typeof writeCsv>[1]): Promise<string[]> {
  const s = await step();
  let text = "";
  await writeCsv(s, req, (c) => {
    text += c;
  });
  return text.trim().split("\n");
}

test("cell centres", async () => {
  const s = await step();
  assert.deepEqual([...cellCenters(s.parts[0].mesh)], [0.5, 0.5, 0.5, 1.5, 0.5, 0.5]);
});

test("cells with all fields", async () => {
  const lines = await csv({ scope: "cells", fields: "all", shown: null, slice: null });
  const head = lines[0].split(",");
  assert.deepEqual(head.slice(0, 4), ["cell", "x", "y", "z"]);
  for (const c of ["T", "U_x", "U_y", "U_z", "H(s)"]) assert.ok(head.includes(c), `${c} in ${head}`);
  assert.equal(lines.length, 3);
  const row = lines[1].split(",");
  assert.equal(row[head.indexOf("T")], "573.15");
  assert.deepEqual(row.slice(1, 4), ["0.5", "0.5", "0.5"]);
});

test("boundary faces carry patch values and skip empty planes", async () => {
  const lines = await csv({ scope: "faces", fields: "shown", shown: "H(s)", slice: null });
  assert.equal(lines[0], "patch,face,x,y,z,H(s)");
  const patches = lines.slice(1).map((l) => l.split(",")[0]);
  assert.ok(!patches.includes("frontAndBack"));
  assert.deepEqual([...new Set(patches)], ["inlet", "outlet", "walls"]);
});

test("cells on a slice plane", async () => {
  const lines = await csv({ scope: "slice", fields: "shown", shown: "T", slice: { axis: 0, position: 1.5 } });
  assert.deepEqual(lines, ["cell,x,y,z,T", "1,1.5,0.5,0.5,573.15"]);
});
