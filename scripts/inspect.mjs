// Prints what the viewer reads from a file or case (debugging aid):
//   node scripts/inspect.mjs <path> [--json]
import { createRequire } from "node:module";
import { join, resolve, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { openDataset } = createRequire(import.meta.url)(join(root, "out", "session.js"));
const path = process.argv[2];
const json = process.argv.includes("--json");

const t0 = Date.now();
const ds = await openDataset(path);
const step = await ds.loadStep(ds.initialStep);
const out = { title: ds.title, steps: ds.steps.map((s) => s.label), step: ds.steps[ds.initialStep].label, parts: [], warnings: step.warnings };
for (const p of step.parts) {
  const m = p.mesh;
  const part = {
    name: p.name,
    cells: m.nCells,
    volumeCells: m.nVolumeCells,
    points: m.points.length / 3,
    faces: m.faceOffsets.length - 1,
    patches: m.patches.map((x) => ({ name: x.name, type: x.type, faces: x.faces.length })),
    fields: {},
  };
  for (const f of p.fields) {
    const d = await p.getField(f.name);
    const range = (a, n) => {
      let lo = Infinity, hi = -Infinity;
      for (let i = 0; i < a.length; i++) { if (a[i] < lo) lo = a[i]; if (a[i] > hi) hi = a[i]; }
      return [lo, hi];
    };
    const entry = { assoc: d.association, comps: d.components, unit: d.unit, internal: range(d.values) };
    // Face values on each patch: patch values where given, else owner cell values.
    entry.patches = {};
    m.patches.forEach((pt, i) => {
      if (!pt.faces.length || d.association !== "cell") return;
      const pv = d.patchValues?.[i];
      const vals = [];
      for (let k = 0; k < pt.faces.length; k++)
        for (let c = 0; c < d.components; c++) vals.push(pv ? pv[k * d.components + c] : d.values[m.owner[pt.faces[k]] * d.components + c]);
      entry.patches[pt.name] = range(vals);
    });
    part.fields[f.name] = entry;
  }
  out.parts.push(part);
}
out.ms = Date.now() - t0;
if (json) console.log(JSON.stringify(out));
else {
  console.log(`${out.title}: ${out.steps.length} steps, showing ${out.step} (${out.ms} ms)`);
  for (const p of out.parts) {
    console.log(`  part ${p.name}: ${p.cells} cells (${p.volumeCells} volume), ${p.points} points, ${p.faces} faces`);
    for (const x of p.patches) console.log(`    patch ${x.name} [${x.type}] ${x.faces} faces`);
    const names = Object.keys(p.fields);
    console.log(`    ${names.length} fields: ${names.slice(0, 12).join(", ")}${names.length > 12 ? ", ..." : ""}`);
  }
  for (const w of out.warnings) console.log(`  warning: ${w}`);
}
