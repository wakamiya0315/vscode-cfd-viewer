// Patch colors: catalysts in Jmol element colors, kept apart from each other and from the other patches.

import { test } from "node:test";
import assert from "node:assert/strict";
import { assignPatchColors, catalystElement, jmolColor, PLANE_COLOR } from "../webview/colormaps";

test("element from catalyst patch names", () => {
  assert.equal(catalystElement("catalyst_Pt"), "Pt");
  assert.equal(catalystElement("catalyst_Rh_2"), "Rh");
  assert.equal(catalystElement("catalyst_PtSn"), "Pt");
  assert.equal(catalystElement("catalyst_pd"), "Pd");
  assert.equal(catalystElement("catalyst_Ni3Al"), "Ni");
  assert.equal(catalystElement("catalyst"), null);
  assert.equal(catalystElement("catalyst_kinetics"), null);
  assert.equal(catalystElement("catalyst_Copper"), null);
  assert.equal(catalystElement("Pt"), null); // not a catalyst patch name
});

const dist = (a: number[], b: number[]) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

test("Jmol colors for catalysts, distinct colors for the rest", () => {
  const patches = [
    { name: "catalyst_Pt", type: "wall" },
    { name: "catalyst_Rh", type: "wall" },
    { name: "catalyst_Pd", type: "wall" },
    { name: "walls", type: "wall" },
    { name: "inlet", type: "patch" },
    { name: "outlet", type: "patch" },
    { name: "frontAndBack", type: "empty" },
  ];
  const c = assignPatchColors(patches);
  assert.deepEqual(c[0], jmolColor("Pt"));
  assert.deepEqual(c[1], jmolColor("Rh"));
  // Pd is close to Rh in Jmol (both teal): it is shifted in lightness, keeping its hue.
  assert.notDeepEqual(c[2], jmolColor("Pd"));
  assert.ok(dist(c[2], c[1]) > 0.12, `Pd ${c[2]} vs Rh ${c[1]}`);
  assert.deepEqual(c[6], PLANE_COLOR);
  for (let i = 0; i < c.length; i++)
    for (let j = i + 1; j < c.length; j++) assert.ok(dist(c[i], c[j]) > 0.1, `${patches[i].name} vs ${patches[j].name}`);
});

test("a single unnamed catalyst and plain patches get palette colors", () => {
  const c = assignPatchColors([
    { name: "catalyst", type: "wall" },
    { name: "walls", type: "wall" },
  ]);
  assert.ok(dist(c[0], c[1]) > 0.2);
});
