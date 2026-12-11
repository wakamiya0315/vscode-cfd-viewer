// Webview entry: UI, state, and coloring. Data arrive from the extension host (see src/core/session.ts).

import * as THREE from "three";
import type { Association, FieldInfo, HostMessage, MeshPayload, PartPayload, StepInfo, ViewMessage, ViewerSettings } from "../src/shared/protocol";
import { assignPatchColors, COLORMAP_NAMES, lut } from "./colormaps";
import { LineMaterial } from "three/examples/jsm/lines/LineMaterial.js";
import { LineSegments2 } from "three/examples/jsm/lines/LineSegments2.js";
import { LineSegmentsGeometry } from "three/examples/jsm/lines/LineSegmentsGeometry.js";
import {
  buildCellFaces,
  cellRange,
  buildOutline,
  buildSlice,
  buildSurface,
  componentNames,
  componentValue,
  facesBounds,
  isEnclosed,
  vectorArea,
  type CellFaces,
  type OutlineGeom,
  type SliceGeom,
  type SurfaceGeom,
} from "./geometry";
import { cellCenter, cellPoints, pointVectors, sample, seedsOnFaces, Tracer, volumeCells, type Seed, type Streamlines } from "./flow";
import { mergeGeometries } from "three/examples/jsm/utils/BufferGeometryUtils.js";
import { View3D, type ViewDir } from "./view3d";

declare function acquireVsCodeApi(): { postMessage(m: ViewMessage): void };
const vscode = acquireVsCodeApi();
const post = (m: ViewMessage) => vscode.postMessage(m);

// ---------------------------------------------------------------------------------------------
// DOM helpers

type Attrs = Record<string, string | number | boolean | ((e: Event) => void)>;
function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...kids: (Node | string)[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (typeof v === "function") el.addEventListener(k.replace(/^on/, ""), v as EventListener);
    else if (typeof v === "boolean") {
      if (v) el.setAttribute(k, "");
    } else el.setAttribute(k, String(v));
  }
  for (const k of kids) el.append(k);
  return el;
}
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

function fmtTick(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a < 1e-3 || a >= 1e5) return v.toExponential(2).replace(/\.?0+e/, "e");
  return Number(v.toPrecision(4)).toString();
}

function fmt(v: number): string {
  if (!Number.isFinite(v)) return String(v);
  if (v === 0) return "0";
  const a = Math.abs(v);
  if (a < 1e-3 || a >= 1e5) return v.toExponential(3).replace(/\.?0+e/, "e");
  return Number(v.toPrecision(5)).toString();
}

// ---------------------------------------------------------------------------------------------
// State

interface LoadedField {
  name: string;
  components: number;
  association: Association;
  values: Float32Array;
  patchValues: (Float32Array | null)[] | null;
}

interface PatchView {
  name: string;
  type: string;
  index: number;
  faces: Int32Array;
  geom: SurfaceGeom;
  surface: THREE.Mesh;
  edges: THREE.LineSegments;
  colors: Float32Array;
  /** 2D cases: the patch seen edge-on, drawn as thick lines in the same colors as the surface would have. */
  outline: OutlineView | null;
}

interface OutlineView {
  axis: number;
  geom: OutlineGeom;
  line: LineSegments2;
  colors: Float32Array;
}

interface SliceView {
  geom: SliceGeom;
  surface: THREE.Mesh;
  edges: THREE.LineSegments;
  colors: Float32Array;
}

interface PartView {
  name: string;
  meshId: number;
  mesh: MeshPayload;
  fields: FieldInfo[];
  surfaceOnly: boolean;
  group: THREE.Group;
  patches: PatchView[];
  cellFaces: CellFaces | null;
  /** Cell extents along the slice axes (built when first needed). */
  ranges: ({ lo: Float32Array; hi: Float32Array } | undefined)[];
  slice: SliceView | null;
  field: LoadedField | null;
  /** Vector field for arrows and streamlines. */
  vec: LoadedField | null;
  tracer: Tracer | null;
  arrows: THREE.InstancedMesh | null;
  stream: { line: LineSegments2; data: Streamlines; colors: Float32Array } | null;
}

const SOLID = "";

const state = {
  title: "",
  source: "",
  steps: [] as StepInfo[],
  stepIndex: -1,
  requestedStep: -1,
  parts: [] as PartView[],
  meshCache: new Map<number, MeshPayload>(),
  fieldName: null as string | null,
  component: -1,
  colormap: "Turbo",
  range: [0, 1] as [number, number],
  autoRange: true,
  logScale: false,
  representation: "surface" as "surface" | "surfaceEdges" | "wireframe",
  smooth: false,
  slice: { on: false, axis: 2, pos: 0.5, clip: true },
  hidden: new Set<string>(),
  /** Patches drawn see-through, so that what is inside shows. */
  ghost: new Set<string>(),
  patchColors: new Map<string, [number, number, number]>(),
  flow: {
    field: null as string | null,
    arrows: false,
    arrowScale: 1,
    maxArrows: 3000,
    lines: false,
    seeds: 40,
    seedFrom: "inflow" as "inflow" | "slice",
    /** Plain white or black (stands out on the colored surfaces), or colored like the surfaces. */
    color: "plain" as "plain" | "field",
  },
  playing: false,
  settings: { background: "theme", colormap: "Turbo", zoomSpeed: 1 } as ViewerSettings,
  firstStep: true,
  warnings: [] as string[],
  thinAxis: null as number | null,
  pendingFields: 0,
  /** Duration of the last rebuilds in ms (for checking large meshes). */
  timings: { slice: 0, arrows: 0, lines: 0 },
};

// ---------------------------------------------------------------------------------------------
// Layout

document.getElementById("app")!.append(
  h(
    "div",
    { class: "layout" },
    h(
      "aside",
      { class: "sidebar" },
      h("div", { class: "title" }, h("span", { class: "logo" }, "◈"), h("span", { id: "title" }, "CFD Viewer")),
      h("div", { class: "source", id: "source" }),
      section("Parts", h("div", { id: "tree", class: "tree" })),
      section(
        "Color by",
        h("input", { id: "fieldFilter", class: "filter hidden", type: "search", placeholder: "Filter fields" }),
        h("div", { id: "fieldList", class: "list" }),
        h("div", { id: "componentRow", class: "row hidden" }, h("label", {}, "Component"), h("select", { id: "component" })),
      ),
      section(
        "Color map",
        h("select", { id: "colormap" }, ...COLORMAP_NAMES.map((n) => h("option", { value: n }, n))),
        h(
          "div",
          { class: "row range" },
          h("input", { id: "rmin", type: "text", title: "Minimum" }),
          h("span", {}, "–"),
          h("input", { id: "rmax", type: "text", title: "Maximum" }),
        ),
        h(
          "div",
          { class: "row" },
          checkbox("autoRange", "Auto range", true),
          h("button", { id: "rescale", class: "small", title: "Fit the range to the current data" }, "Rescale"),
        ),
        checkbox("logScale", "Log scale", false),
      ),
      section(
        "Display",
        h(
          "select",
          { id: "repr" },
          h("option", { value: "surface" }, "Surface"),
          h("option", { value: "surfaceEdges" }, "Surface with edges"),
          h("option", { value: "wireframe" }, "Wireframe"),
        ),
        checkbox("smooth", "Smooth colors", false),
        checkbox("lighting", "Lighting", true),
        checkbox("parallel", "Parallel projection", false),
      ),
      section(
        "Slice",
        checkbox("sliceOn", "Show slice", false),
        h(
          "div",
          { class: "row seg", id: "sliceAxis" },
          ...["X", "Y", "Z"].map((a, i) => h("button", { "data-axis": i, class: i === 2 ? "on" : "" }, `Normal ${a}`)),
        ),
        h("div", { class: "row" }, h("input", { id: "slicePos", type: "range", min: 0, max: 1000, value: 500 }), h("span", { id: "slicePosLabel", class: "mono" })),
        checkbox("sliceClip", "Clip surface at slice", true),
      ),
      h(
        "section",
        { id: "vectorSection", class: "hidden" },
        h("h2", {}, "Vectors"),
        h("div", { class: "row" }, h("label", {}, "Field"), h("select", { id: "vecField" })),
        h(
          "div",
          { class: "row" },
          checkbox("arrowsOn", "Arrows", false),
          h("input", { id: "arrowSize", type: "range", min: -20, max: 20, value: 0, title: "Arrow size" }),
        ),
        h(
          "div",
          { class: "row" },
          checkbox("linesOn", "Streamlines", false),
          h("input", { id: "lineCount", type: "range", min: 5, max: 500, step: 5, value: 40, title: "Number of streamlines" }),
          h("span", { id: "lineCountLabel", class: "mono" }, "40"),
        ),
        h(
          "div",
          { class: "row" },
          h("label", {}, "Seeds"),
          h(
            "select",
            { id: "seedFrom", title: "Where streamlines start" },
            h("option", { value: "inflow" }, "Inflow boundary"),
            h("option", { value: "slice" }, "Slice plane"),
          ),
        ),
        h(
          "div",
          { class: "row" },
          h("label", {}, "Color"),
          h(
            "select",
            { id: "flowColor", title: "Color of arrows and streamlines" },
            h("option", { value: "plain" }, "White / black"),
            h("option", { value: "field" }, "Shown field"),
          ),
        ),
      ),
      section(
        "Export",
        h(
          "div",
          { class: "row" },
          h("label", {}, "Image"),
          h(
            "select",
            { id: "imgScale", title: "Resolution of saved and copied images" },
            h("option", { value: "1" }, "Screen"),
            h("option", { value: "2" }, "2× screen"),
            h("option", { value: "4" }, "4× screen"),
          ),
        ),
        checkbox("imgTransparent", "Transparent background", false),
        h(
          "div",
          { class: "row" },
          h("button", { id: "savePng", class: "small", title: "Save the view as a PNG file" }, "Save PNG"),
          h("button", { id: "copyPng", class: "small", title: "Copy the view to the clipboard" }, "Copy image"),
        ),
        h(
          "div",
          { class: "row" },
          h("label", {}, "CSV"),
          h(
            "select",
            { id: "csvScope", title: "Rows of the CSV file" },
            h("option", { value: "cells" }, "Cells"),
            h("option", { value: "faces" }, "Boundary faces"),
            h("option", { value: "slice" }, "Cells on the slice"),
          ),
          h(
            "select",
            { id: "csvFields", title: "Columns of the CSV file" },
            h("option", { value: "shown" }, "Shown field"),
            h("option", { value: "all" }, "All fields"),
          ),
        ),
        h("div", { class: "row" }, h("button", { id: "saveCsv", class: "small", title: "Save the data of this time step as CSV" }, "Save CSV")),
      ),
      section("Info", h("div", { id: "info", class: "info" }), h("div", { id: "probe", class: "info probe" }), h("div", { id: "warnings", class: "warnings" })),
    ),
    h(
      "main",
      { class: "main" },
      h(
        "div",
        { class: "viewport", id: "viewport" },
        h(
          "div",
          { class: "toolbar" },
          ...(["iso", "+X", "-X", "+Y", "-Y", "+Z", "-Z"] as ViewDir[]).map((d) =>
            h("button", { "data-view": d, title: d === "iso" ? "Reset view" : `Look from ${d}` }, d === "iso" ? "⟲ Reset" : d),
          ),
          h("span", { class: "sep" }),
          h("button", { id: "shot", title: "Save the view as PNG" }, "PNG"),
          h("button", { id: "reload", title: "Re-scan the files for new time steps" }, "⟳"),
        ),
        h("canvas", { id: "legend", class: "legend" }),
        h("div", { id: "busy", class: "busy hidden" }),
        h("div", { id: "hint", class: "hint hidden" }),
        h("div", { id: "error", class: "error hidden" }),
      ),
      h(
        "div",
        { class: "timebar hidden", id: "timebar" },
        h("button", { id: "tFirst", title: "First step" }, "⏮"),
        h("button", { id: "tPrev", title: "Previous step" }, "◀"),
        h("button", { id: "tPlay", title: "Play" }, "▶"),
        h("button", { id: "tNext", title: "Next step" }, "▶|"),
        h("button", { id: "tLast", title: "Last step" }, "⏭"),
        h("input", { id: "tSlider", type: "range", min: 0, max: 0, value: 0 }),
        h("span", { id: "tLabel", class: "mono" }),
      ),
    ),
  ),
);

function section(title: string, ...kids: (Node | string)[]): HTMLElement {
  return h("section", {}, h("h2", {}, title), ...kids);
}

function checkbox(id: string, label: string, checked: boolean): HTMLElement {
  return h("label", { class: "check" }, h("input", { id, type: "checkbox", checked }), label);
}

const view = new View3D($("viewport"));

// Report script errors to the extension's output channel and on screen.
window.addEventListener("error", (e) => {
  post({ type: "log", message: `webview error: ${e.message} (${e.filename}:${e.lineno})` });
  showError(`Viewer error: ${e.message}`);
});
window.addEventListener("unhandledrejection", (e) => {
  post({ type: "log", message: `webview error: ${String(e.reason)}` });
  showError(`Viewer error: ${String(e.reason)}`);
});
view.onAfterRender = () => drawLegend();
// The clipped half is always the one on the camera's side of the slice, so the cut stays visible.
view.onBeforeRender = (camera) => {
  const cw = view.renderer.domElement.clientWidth, ch = view.renderer.domElement.clientHeight;
  for (const m of [outlineMat, streamMat, streamTopMat]) m.resolution.set(cw, ch);
  if (!(state.slice.on && state.slice.clip)) return;
  const axis = state.slice.axis;
  const d = sliceOffset();
  const side = camera.position.getComponent(axis) >= d ? 1 : -1;
  clipPlane.normal.set(0, 0, 0).setComponent(axis, -side);
  clipPlane.constant = side * d;
};

// Materials -----------------------------------------------------------------------------------

const clipPlane = new THREE.Plane(new THREE.Vector3(0, 0, -1), 0);
const surfMat = new THREE.MeshPhongMaterial({
  vertexColors: true,
  flatShading: true,
  side: THREE.DoubleSide,
  shininess: 12,
  specular: new THREE.Color(0x111111),
  polygonOffset: true,
  polygonOffsetFactor: 2,
  polygonOffsetUnits: 2,
});
// Surface-only parts (e.g. catalyst surfaces) are pushed back less, so they show in front of coincident
// volume faces, while edges (no offset) stay in front of both.
const overlayMat = surfMat.clone();
overlayMat.polygonOffsetFactor = 1;
overlayMat.polygonOffsetUnits = 1;
const sliceMat = surfMat.clone();
// See-through patches: drawn after the opaque ones, without hiding what lies behind.
const ghostMat = surfMat.clone();
ghostMat.transparent = true;
ghostMat.opacity = 0.16;
ghostMat.depthWrite = false;
const edgeMat = new THREE.LineBasicMaterial({ color: 0x111111, transparent: true, opacity: 0.45 });
const sliceEdgeMat = edgeMat.clone();
// Lines of patches seen edge-on in 2D cases, a few pixels wide (resolution is set before each render).
const outlineMat = new LineMaterial({ vertexColors: true, linewidth: 4, worldUnits: false });

function updateMaterials(): void {
  const clip = state.slice.on && state.slice.clip ? [clipPlane] : [];
  surfMat.clippingPlanes = clip;
  overlayMat.clippingPlanes = clip;
  ghostMat.clippingPlanes = clip;
  edgeMat.clippingPlanes = clip;
  outlineMat.clippingPlanes = clip;
  const wire = state.representation === "wireframe";
  const lightBg = backgroundIsLight();
  const color = wire ? (lightBg ? 0x303030 : 0xd0d6e0) : 0x101010;
  edgeMat.color.setHex(color);
  edgeMat.opacity = wire ? 0.85 : 0.42;
  sliceEdgeMat.color.setHex(0x101010);
  for (const m of [surfMat, overlayMat, ghostMat, edgeMat, outlineMat]) m.needsUpdate = true;
}

// ---------------------------------------------------------------------------------------------
// Messages from the host

window.addEventListener("message", (e: MessageEvent<HostMessage>) => {
  const m = e.data;
  switch (m.type) {
    case "init":
      onInit(m.title, m.source, m.steps, m.initialStep, m.settings);
      break;
    case "steps":
      state.steps = m.steps;
      updateTimebar();
      break;
    case "step":
      onStep(m.index, m.parts, m.warnings);
      break;
    case "field":
      onField(m);
      break;
    case "busy":
      setBusy(m.message);
      break;
    case "error":
      showError(m.message);
      state.pendingFields = 0;
      break;
    case "settings":
      applySettings(m.settings);
      break;
    case "imageSaved":
      break;
    case "snapshot":
      saveImage();
      break;
    case "selfTest":
      void selfTest();
      break;
  }
});

/** Automated check: arrows and streamlines on, then CSV of all fields and a PNG. */
async function selfTest(): Promise<void> {
  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
  if (!$("vectorSection").classList.contains("hidden")) {
    for (const id of ["arrowsOn", "linesOn"]) {
      const el = $(id) as HTMLInputElement;
      el.checked = true;
      el.dispatchEvent(new Event("change"));
    }
    const waiting = () => state.parts.some((p) => !p.surfaceOnly && p.mesh.nVolumeCells > 0 && p.fields.some((f) => f.name === state.flow.field) && !p.vec);
    for (let i = 0; i < 200 && waiting(); i++) await sleep(100);
    await sleep(500);
  }
  const arrows = state.parts.reduce((n, p) => n + (p.arrows?.count ?? 0), 0);
  const lines = state.parts.reduce((n, p) => n + (p.stream ? p.stream.data.lineStart.length - 1 : 0), 0);
  post({ type: "log", message: `self test: ${arrows} arrows, ${lines} streamlines` });
  ($("csvScope") as HTMLSelectElement).value = "cells";
  ($("csvFields") as HTMLSelectElement).value = "all";
  exportCsv();
  saveImage();
}

function onInit(title: string, source: string, steps: StepInfo[], initial: number, settings: ViewerSettings): void {
  state.title = title;
  state.source = source;
  state.steps = steps;
  state.colormap = settings.colormap;
  ($("colormap") as HTMLSelectElement).value = settings.colormap;
  applySettings(settings);
  $("title").textContent = title;
  $("source").textContent = source;
  $("source").title = source;
  updateTimebar();
  requestStep(Math.max(0, Math.min(initial, steps.length - 1)));
}

function requestStep(index: number): void {
  if (index < 0 || index >= state.steps.length) return;
  state.requestedStep = index;
  updateTimebar();
  post({ type: "requestStep", index });
}

function onStep(index: number, payloads: PartPayload[], warnings: string[]): void {
  // Keep every mesh that arrives, even for a superseded request: the host will refer to it by id later.
  for (const p of payloads) if (typeof p.mesh !== "number") state.meshCache.set(p.mesh.id, p.mesh);
  if (index !== state.requestedStep) return;
  if (payloads.some((p) => typeof p.mesh === "number" && !state.meshCache.has(p.mesh))) {
    post({ type: "requestStep", index, resend: true });
    return;
  }
  hideError();
  state.stepIndex = index;
  state.warnings = warnings;
  const old = new Map(state.parts.map((p) => [p.name, p]));
  const next: PartView[] = [];
  const fresh: PartView[] = [];
  for (const p of payloads) {
    const mesh = typeof p.mesh === "number" ? state.meshCache.get(p.mesh)! : p.mesh;
    const prev = old.get(p.name);
    if (prev && prev.meshId === mesh.id) {
      prev.fields = p.fields;
      prev.field = null;
      prev.vec = null;
      prev.tracer = null;
      old.delete(p.name);
      next.push(prev);
    } else {
      const part = buildPart(p.name, mesh, p.fields, p.surfaceOnly);
      next.push(part);
      fresh.push(part);
    }
  }
  for (const p of old.values()) disposePart(p);
  state.parts = next;
  // Forget meshes that are no longer used.
  const used = new Set(next.map((p) => p.meshId));
  for (const id of [...state.meshCache.keys()]) if (!used.has(id)) state.meshCache.delete(id);

  assignColors();
  updateBounds();
  updateOutlines();
  if (state.firstStep) {
    state.firstStep = false;
    defaultGhosts();
    view.isoDir.copy(isoDirection());
    // 2D cases: parallel projection, so that the front and back lines of a boundary fall on each other.
    if (state.thinAxis !== null) {
      ($("parallel") as HTMLInputElement).checked = true;
      view.setParallel(true);
    }
    view.view("iso", state.thinAxis);
    chooseDefaultField();
    if (state.thinAxis !== null) {
      state.slice.axis = state.thinAxis;
      syncSliceAxisButtons();
    }
  }
  buildTree();
  buildFieldList();
  applyVisibility();
  if (state.slice.on) rebuildSlices();
  for (const p of fresh) recolorPart(p);
  buildVectorFieldList();
  loadFieldForParts();
  loadVectors();
  updateInfo();
  updateTimebar();
  view.requestRender();
  post({
    type: "log",
    message: `showing step ${index + 1}/${state.steps.length}: ${state.parts.map((p) => `${p.name} (${p.mesh.nCells} cells, ${p.patches.length} patches)`).join(", ")}`,
  });
}

function onField(m: Extract<HostMessage, { type: "field" }>): void {
  state.pendingFields = Math.max(0, state.pendingFields - 1);
  if (m.step !== state.stepIndex) return;
  const part = state.parts[m.part];
  if (!part) return;
  const loaded: LoadedField = { name: m.name, components: m.components, association: m.association, values: m.values, patchValues: m.patchValues };
  if (m.name === state.flow.field && (state.flow.arrows || state.flow.lines) && part.vec?.name !== m.name) {
    part.vec = loaded;
    part.tracer = null;
    updateFlowPart(part);
    view.requestRender();
  }
  if (m.name !== state.fieldName) return;
  part.field = loaded;
  if (state.autoRange) computeRange();
  recolorPart(part);
  if (state.autoRange) state.parts.forEach((p) => p !== part && recolorPart(p));
  updateRangeInputs();
  updateHint();
  view.requestRender();
}

// ---------------------------------------------------------------------------------------------
// Parts

function buildPart(name: string, mesh: MeshPayload, fields: FieldInfo[], surfaceOnly: boolean): PartView {
  const group = new THREE.Group();
  group.name = name;
  const patches: PatchView[] = mesh.patches.map((p, index) => {
    const geom = buildSurface(mesh, p.faces);
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(geom.positions, 3));
    const colors = new Float32Array(geom.positions.length);
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    g.computeBoundingSphere();
    const surface = new THREE.Mesh(g, surfaceOnly ? overlayMat : surfMat);
    surface.userData = { part: name, patch: index };
    const eg = new THREE.BufferGeometry();
    eg.setAttribute("position", new THREE.BufferAttribute(geom.edges, 3));
    const edges = new THREE.LineSegments(eg, edgeMat);
    group.add(surface, edges);
    return { name: p.name, type: p.type, index, faces: p.faces, geom, surface, edges, colors, outline: null };
  });
  view.root.add(group);
  return { name, meshId: mesh.id, mesh, fields, surfaceOnly, group, patches, cellFaces: null, ranges: [], slice: null, field: null, vec: null, tracer: null, arrows: null, stream: null };
}

function disposePart(p: PartView): void {
  view.root.remove(p.group);
  for (const pv of p.patches) {
    pv.surface.geometry.dispose();
    pv.edges.geometry.dispose();
    pv.outline?.line.geometry.dispose();
  }
  disposeSlice(p);
  removeArrows(p);
  removeStream(p);
}

/** Builds (or drops) the edge-on lines of every patch for the current thin axis. */
function updateOutlines(): void {
  const changed = new Set<PartView>();
  for (const p of state.parts)
    for (const pv of p.patches) {
      // VTK volume data have one "boundary" patch: its outline would only repeat the cell colors at the border.
      const axis = state.thinAxis !== null && pv.type !== "boundary" ? state.thinAxis : null;
      if ((pv.outline?.axis ?? null) === axis) continue;
      if (pv.outline) {
        p.group.remove(pv.outline.line);
        pv.outline.line.geometry.dispose();
        pv.outline = null;
      }
      if (axis === null) continue;
      const geom = buildOutline(p.mesh, pv.faces, axis);
      if (!geom.segFace.length) continue;
      const g = new LineSegmentsGeometry();
      g.setPositions(geom.positions);
      const colors = new Float32Array(geom.positions.length);
      g.setColors(colors); // keeps this array: recoloring writes into it
      const line = new LineSegments2(g, outlineMat);
      p.group.add(line);
      pv.outline = { axis, geom, line, colors };
      changed.add(p);
    }
  for (const p of changed) recolorPart(p);
}

/**
 * When some patches lie inside the others (particles in a packed bed, a sphere in a tube), the outer ones are
 * drawn see-through at first, so that the inner surfaces show. 3D data only; the user can change it per patch.
 */
function defaultGhosts(): void {
  state.ghost.clear();
  if (state.thinAxis !== null) return;
  const data = { lo: dataBox.min.toArray(), hi: dataBox.max.toArray() };
  const outer: string[] = [];
  let inner = false;
  for (const p of state.parts)
    for (const pv of p.patches) {
      if (!pv.faces.length || pv.type === "empty" || pv.type === "wedge") continue;
      const b = facesBounds(p.mesh, pv.faces);
      if (b && isEnclosed(b, data)) inner = true;
      else outer.push(patchKey(p, pv));
    }
  if (inner) for (const k of outer) state.ghost.add(k);
}

/** Default view direction, turned so that the camera does not look at a symmetry plane from outside. */
function isoDirection(): THREE.Vector3 {
  const d = new THREE.Vector3(0.55, -1, 0.65).normalize();
  for (const p of state.parts)
    for (const pv of p.patches) {
      if (!/^symmetry/.test(pv.type) || !pv.faces.length) continue;
      const n = new THREE.Vector3(...vectorArea(p.mesh, pv.faces));
      if (n.lengthSq() === 0) continue;
      n.normalize();
      const dn = d.dot(n);
      if (dn > 0) d.addScaledVector(n, -2 * dn);
    }
  return d;
}

function patchColor(p: PartView, pv: PatchView): [number, number, number] {
  return state.patchColors.get(patchKey(p, pv)) ?? [0.62, 0.62, 0.62];
}

/** Patch colors of the whole view (catalysts in their Jmol element colors, the others distinct from them). */
function assignColors(): void {
  const all = state.parts.flatMap((p) => p.patches.map((pv) => ({ key: patchKey(p, pv), name: pv.name, type: pv.type })));
  const colors = assignPatchColors(all);
  state.patchColors = new Map(all.map((a, i) => [a.key, colors[i]]));
}

function disposeSlice(p: PartView): void {
  if (!p.slice) return;
  p.group.remove(p.slice.surface, p.slice.edges);
  p.slice.surface.geometry.dispose();
  p.slice.edges.geometry.dispose();
  p.slice = null;
}

const partKey = (p: PartView) => p.name;
const patchKey = (p: PartView, pv: PatchView) => `${p.name}\u0000${pv.name}`;

function applyVisibility(): void {
  const wire = state.representation === "wireframe";
  const edges = state.representation !== "surface";
  for (const p of state.parts) {
    p.group.visible = !state.hidden.has(partKey(p));
    for (const pv of p.patches) {
      const vis = !state.hidden.has(patchKey(p, pv));
      const ghost = state.ghost.has(patchKey(p, pv));
      pv.surface.material = ghost ? ghostMat : p.surfaceOnly ? overlayMat : surfMat;
      pv.surface.visible = vis && !wire;
      pv.edges.visible = vis && (wire || (edges && !ghost));
      if (pv.outline) pv.outline.line.visible = vis;
    }
    if (p.slice) {
      p.slice.surface.visible = true;
      p.slice.edges.visible = edges;
    }
  }
  view.requestRender();
}

function updateBounds(): void {
  const lo = [Infinity, Infinity, Infinity];
  const hi = [-Infinity, -Infinity, -Infinity];
  for (const p of state.parts) {
    const pts = p.mesh.points;
    for (let i = 0; i < pts.length; i += 3)
      for (let a = 0; a < 3; a++) {
        const v = pts[i + a];
        if (v < lo[a]) lo[a] = v;
        if (v > hi[a]) hi[a] = v;
      }
  }
  const box = new THREE.Box3();
  if (Number.isFinite(lo[0])) box.set(new THREE.Vector3(lo[0], lo[1], lo[2]), new THREE.Vector3(hi[0], hi[1], hi[2]));
  view.setBounds(box);
  dataBox.copy(box);
  // Thin axis: 2D cases are looked at along it. OpenFOAM 2D and axisymmetric cases are recognised by their
  // empty / wedge patches, other data by an extent below 10 % of the largest one.
  state.thinAxis = emptyPatchAxis();
  if (state.thinAxis === null) {
    const size = box.getSize(new THREE.Vector3());
    const dims = [size.x, size.y, size.z];
    const max = Math.max(...dims);
    const min = Math.min(...dims);
    state.thinAxis = max > 0 && min < 0.1 * max ? dims.indexOf(min) : null;
  }
  updateSlicePlane();
}

const dataBox = new THREE.Box3();

/** Dominant normal axis of the first face of an empty or wedge patch, if any. */
function emptyPatchAxis(): number | null {
  for (const p of state.parts)
    for (const pt of p.mesh.patches) {
      if ((pt.type !== "empty" && pt.type !== "wedge") || pt.faces.length === 0) continue;
      const f = pt.faces[0];
      const { faceOffsets: fo, faceVerts: fv, points: P } = p.mesh;
      if (fo[f + 1] - fo[f] < 3) continue;
      const [a, b, c] = [fv[fo[f]], fv[fo[f] + 1], fv[fo[f] + 2]];
      const u = [P[b * 3] - P[a * 3], P[b * 3 + 1] - P[a * 3 + 1], P[b * 3 + 2] - P[a * 3 + 2]];
      const w = [P[c * 3] - P[a * 3], P[c * 3 + 1] - P[a * 3 + 1], P[c * 3 + 2] - P[a * 3 + 2]];
      const n = [Math.abs(u[1] * w[2] - u[2] * w[1]), Math.abs(u[2] * w[0] - u[0] * w[2]), Math.abs(u[0] * w[1] - u[1] * w[0])];
      return n.indexOf(Math.max(...n));
    }
  return null;
}

// ---------------------------------------------------------------------------------------------
// Fields

function allFields(): (FieldInfo & { count: number })[] {
  const map = new Map<string, FieldInfo & { count: number }>();
  for (const p of state.parts)
    for (const f of p.fields) {
      const e = map.get(f.name);
      if (e) e.count++;
      else map.set(f.name, { ...f, count: 1 });
    }
  return [...map.values()];
}

function chooseDefaultField(): void {
  const fields = allFields();
  const prefer = ["U", "T", "p", "p_rgh"];
  const pick = prefer.find((n) => fields.some((f) => f.name === n)) ?? fields[0]?.name ?? SOLID;
  selectField(pick, false);
}

function selectField(name: string, load = true): void {
  state.fieldName = name;
  state.component = -1;
  for (const p of state.parts) p.field = null;
  buildFieldList();
  updateComponentRow();
  if (load) loadFieldForParts();
  if (name === SOLID) recolorAll();
}

function loadFieldForParts(): void {
  const name = state.fieldName;
  if (name === SOLID || name === null) {
    recolorAll();
    updateHint();
    return;
  }
  let any = false;
  state.parts.forEach((p, i) => {
    if (p.fields.some((f) => f.name === name)) {
      any = true;
      state.pendingFields++;
      post({ type: "requestField", step: state.stepIndex, part: i, name });
    } else {
      p.field = null;
      recolorPart(p);
    }
  });
  if (!any) {
    // The field does not exist in this step: fall back to solid colors.
    selectField(SOLID, false);
  }
}

function currentFieldInfo(): (FieldInfo & { count: number }) | undefined {
  return allFields().find((f) => f.name === state.fieldName);
}

function buildFieldList(): void {
  const list = $("fieldList");
  list.replaceChildren();
  const fields = allFields();
  const filter = ($("fieldFilter") as HTMLInputElement).value.trim().toLowerCase();
  $("fieldFilter").classList.toggle("hidden", fields.length <= 8);
  const item = (name: string, label: string, detail: string) =>
    h(
      "div",
      {
        class: `item${state.fieldName === name ? " on" : ""}`,
        title: detail,
        onclick: () => selectField(name),
      },
      h("span", { class: "name" }, label),
      h("span", { class: "detail" }, detail),
    );
  list.append(item(SOLID, "Solid color", "by patch"));
  for (const f of fields) {
    if (filter && !f.name.toLowerCase().includes(filter)) continue;
    const kind = f.components === 1 ? "" : f.components === 3 ? "vector" : `${f.components} comp.`;
    const unit = f.unit === undefined ? "" : `[${f.unit || "-"}]`;
    const where = f.association === "point" ? "point" : "";
    list.append(item(f.name, f.name, [kind, where, unit].filter(Boolean).join(" ")));
  }
}

function updateComponentRow(): void {
  const f = currentFieldInfo();
  const row = $("componentRow");
  const sel = $("component") as HTMLSelectElement;
  if (!f || f.components === 1) {
    row.classList.add("hidden");
    return;
  }
  row.classList.remove("hidden");
  sel.replaceChildren(h("option", { value: -1 }, "Magnitude"), ...componentNames(f.components).map((n, i) => h("option", { value: i }, n)));
  sel.value = String(state.component);
}

function computeRange(): void {
  let min = Infinity;
  let max = -Infinity;
  const comp = state.component;
  for (const p of state.parts) {
    const f = p.field;
    if (!f) continue;
    const n = f.values.length / f.components;
    for (let i = 0; i < n; i++) {
      const v = componentValue(f.values, i, f.components, comp);
      if (v < min) min = v;
      if (v > max) max = v;
    }
    if (f.patchValues)
      for (const pv of f.patchValues) {
        if (!pv) continue;
        const m = pv.length / f.components;
        for (let i = 0; i < m; i++) {
          const v = componentValue(pv, i, f.components, comp);
          if (v < min) min = v;
          if (v > max) max = v;
        }
      }
  }
  if (!Number.isFinite(min) || !Number.isFinite(max)) return;
  state.range = [min, max];
}

function effectiveRange(): [number, number, boolean] {
  let [a, b] = state.range;
  let log = state.logScale;
  if (log) {
    if (b <= 0) log = false;
    else {
      if (a <= 0) a = b * 1e-6;
      return [Math.log10(a), Math.log10(b), true];
    }
  }
  if (a === b) {
    const d = Math.abs(a) * 1e-6 || 1e-12;
    a -= d;
    b += d;
  }
  return [a, b, log];
}

function makeMapper(): (v: number, out: Float32Array, o: number) => void {
  const table = lut(state.colormap);
  const [a, b, log] = effectiveRange();
  const inv = 1 / (b - a);
  return (v, out, o) => {
    if (!Number.isFinite(v)) {
      out[o] = out[o + 1] = out[o + 2] = 0.5;
      return;
    }
    let t = ((log ? Math.log10(v > 0 ? v : 1e-300) : v) - a) * inv;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const k = Math.round(t * 255) * 3;
    out[o] = table[k];
    out[o + 1] = table[k + 1];
    out[o + 2] = table[k + 2];
  };
}

function recolorAll(): void {
  for (const p of state.parts) recolorPart(p);
  view.requestRender();
}

function recolorPart(p: PartView): void {
  const map = makeMapper();
  const solid = state.fieldName === SOLID || state.fieldName === null;
  const f = p.field;
  const comp = state.component;
  const tmp = new Float32Array(3);
  for (const pv of p.patches) {
    const colors = pv.colors;
    const ol = pv.outline;
    const nTri = pv.geom.triFace.length;
    if (solid || !f) {
      const c = solid ? patchColor(p, pv) : [0.62, 0.62, 0.62];
      for (let i = 0; i < colors.length; i += 3) colors.set(c, i);
      if (ol) for (let i = 0; i < ol.colors.length; i += 3) ol.colors.set(c, i);
    } else if (f.association === "point") {
      const vp = pv.geom.vertPoint;
      for (let k = 0; k < vp.length; k++) map(componentValue(f.values, vp[k], f.components, comp), colors, k * 3);
      if (ol) {
        const sp = ol.geom.segPoints;
        for (let k = 0; k < sp.length; k++) map(componentValue(f.values, sp[k], f.components, comp), ol.colors, k * 3);
      }
    } else {
      const pvals = f.patchValues?.[pv.index] ?? null;
      const owner = p.mesh.owner;
      const faceValue = (i: number) =>
        pvals ? componentValue(pvals, i, f.components, comp) : componentValue(f.values, owner[pv.faces[i]], f.components, comp);
      if (state.smooth) {
        // Average the face values of this patch at its points.
        const vp = pv.geom.vertPoint;
        const sum = new Map<number, number>();
        const cnt = new Map<number, number>();
        const fo = p.mesh.faceOffsets;
        const fv = p.mesh.faceVerts;
        for (let i = 0; i < pv.faces.length; i++) {
          const v = faceValue(i);
          const fidx = pv.faces[i];
          for (let k = fo[fidx]; k < fo[fidx + 1]; k++) {
            const pt = fv[k];
            sum.set(pt, (sum.get(pt) ?? 0) + v);
            cnt.set(pt, (cnt.get(pt) ?? 0) + 1);
          }
        }
        const at = (pt: number) => sum.get(pt)! / cnt.get(pt)!;
        for (let k = 0; k < vp.length; k++) map(at(vp[k]), colors, k * 3);
        if (ol) {
          const sp = ol.geom.segPoints;
          for (let k = 0; k < sp.length; k++) map(at(sp[k]), ol.colors, k * 3);
        }
      } else {
        const tf = pv.geom.triFace;
        let lastFace = -1;
        for (let t = 0; t < nTri; t++) {
          if (tf[t] !== lastFace) {
            lastFace = tf[t];
            map(faceValue(lastFace), tmp, 0);
          }
          colors.set(tmp, t * 9);
          colors.set(tmp, t * 9 + 3);
          colors.set(tmp, t * 9 + 6);
        }
        if (ol) {
          const sf = ol.geom.segFace;
          for (let s = 0; s < sf.length; s++) {
            map(faceValue(sf[s]), tmp, 0);
            ol.colors.set(tmp, s * 6);
            ol.colors.set(tmp, s * 6 + 3);
          }
        }
      }
    }
    (pv.surface.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
    if (ol) (ol.line.geometry.getAttribute("instanceColorStart") as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
  }
  if (p.slice) colorSlice(p, map);
  colorFlow(p, map);
}

function colorSlice(p: PartView, map: (v: number, out: Float32Array, o: number) => void): void {
  const s = p.slice!;
  const f = p.field;
  const colors = s.colors;
  const solid = state.fieldName === SOLID || state.fieldName === null;
  if (solid || !f) {
    const c = solid ? [0.85, 0.85, 0.85] : [0.62, 0.62, 0.62];
    for (let i = 0; i < colors.length; i += 3) colors.set(c, i);
  } else if (f.association === "point") {
    const { vA, vB, vT } = s.geom;
    for (let k = 0; k < vA.length; k++) {
      const a = componentValue(f.values, vA[k], f.components, state.component);
      const b = componentValue(f.values, vB[k], f.components, state.component);
      map(a + vT[k] * (b - a), colors, k * 3);
    }
  } else {
    const tc = s.geom.triCell;
    const tmp = new Float32Array(3);
    for (let t = 0; t < tc.length; t++) {
      map(componentValue(f.values, tc[t], f.components, state.component), tmp, 0);
      colors.set(tmp, t * 9);
      colors.set(tmp, t * 9 + 3);
      colors.set(tmp, t * 9 + 6);
    }
  }
  (s.surface.geometry.getAttribute("color") as THREE.BufferAttribute).needsUpdate = true;
}

/** Explains fields that only vary on patches (e.g. surface coverages stored on catalytic walls). */
function updateHint(): void {
  const hint = $("hint");
  let text = "";
  const f0 = state.parts.find((p) => p.field)?.field;
  if (f0 && f0.association === "cell" && f0.patchValues) {
    const p = state.parts.find((x) => x.field === f0)!;
    let lo = Infinity, hi = -Infinity;
    for (let i = 0; i < f0.values.length; i++) {
      if (f0.values[i] < lo) lo = f0.values[i];
      if (f0.values[i] > hi) hi = f0.values[i];
    }
    const varying = p.patches.filter((pv) => {
      const v = f0.patchValues![pv.index];
      if (!v) return false;
      for (let i = 1; i < v.length; i++) if (v[i] !== v[0]) return true;
      return v.length > 0 && v[0] !== lo;
    });
    if (lo === hi && varying.length) {
      const where = varying.map((v) => v.name).join(", ");
      text = varying.every((v) => v.outline)
        ? `${f0.name} is uniform inside the domain and varies on: ${where} (the colored lines at the boundary).`
        : `${f0.name} is uniform inside the domain and varies on: ${where}. Rotate the view or hide other patches to see it.`;
    }
  }
  hint.textContent = text;
  hint.classList.toggle("hidden", !text);
}

// ---------------------------------------------------------------------------------------------
// Slice

function sliceOffset(): number {
  const axis = state.slice.axis;
  const lo = dataBox.min.getComponent(axis);
  const hi = dataBox.max.getComponent(axis);
  return lo + state.slice.pos * (hi - lo);
}

function updateSlicePlane(): void {
  const axis = state.slice.axis;
  const d = sliceOffset();
  const n = new THREE.Vector3().setComponent(axis, 1);
  clipPlane.normal.copy(n).negate();
  clipPlane.constant = d;
  const origin = state.parts[0]?.mesh.origin ?? [0, 0, 0];
  const value = d + origin[axis];
  const tiny = 1e-6 * (dataBox.max.getComponent(axis) - dataBox.min.getComponent(axis));
  $("slicePosLabel").textContent = `${"XYZ"[axis]} = ${fmt(Math.abs(value) < tiny ? 0 : value)}`;
}

function rebuildSlices(): void {
  const t0 = performance.now();
  const axis = state.slice.axis;
  const n: [number, number, number] = [0, 0, 0];
  n[axis] = 1;
  const d = sliceOffset();
  const map = makeMapper();
  for (const p of state.parts) {
    disposeSlice(p);
    if (!state.slice.on || p.surfaceOnly || p.mesh.nVolumeCells === 0) continue;
    if (!p.cellFaces) p.cellFaces = buildCellFaces(p.mesh);
    const range = (p.ranges[axis] ??= cellRange(p.mesh, p.cellFaces, axis));
    const geom = buildSlice(p.mesh, p.cellFaces, n, d, range);
    if (geom.triCell.length === 0) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute("position", new THREE.BufferAttribute(geom.positions, 3));
    const colors = new Float32Array(geom.positions.length);
    g.setAttribute("color", new THREE.BufferAttribute(colors, 3));
    const surface = new THREE.Mesh(g, sliceMat);
    surface.userData = { part: p.name, slice: true };
    const eg = new THREE.BufferGeometry();
    eg.setAttribute("position", new THREE.BufferAttribute(geom.edges, 3));
    const edges = new THREE.LineSegments(eg, sliceEdgeMat);
    p.group.add(surface, edges);
    p.slice = { geom, surface, edges, colors };
    colorSlice(p, map);
  }
  state.timings.slice = performance.now() - t0;
  applyVisibility();
  // Only what sits on the slice follows it: arrows in 3D, and streamlines seeded on the slice.
  const arrows = state.flow.arrows && state.thinAxis === null;
  const lines = state.flow.lines && state.flow.seedFrom === "slice";
  if (arrows || lines) scheduleFlow({ arrows, lines });
}

let sliceTimer = 0;
function scheduleSlice(): void {
  cancelAnimationFrame(sliceTimer);
  sliceTimer = requestAnimationFrame(() => {
    rebuildSlices();
    view.requestRender();
  });
}

function syncSliceAxisButtons(): void {
  document.querySelectorAll<HTMLButtonElement>("#sliceAxis button").forEach((b) => b.classList.toggle("on", Number(b.dataset.axis) === state.slice.axis));
  updateSlicePlane();
}

// ---------------------------------------------------------------------------------------------
// Tree, info, time bar

function buildTree(): void {
  const tree = $("tree");
  tree.replaceChildren();
  for (const p of state.parts) {
    const partBox = h("input", { type: "checkbox", checked: !state.hidden.has(partKey(p)) });
    partBox.addEventListener("change", () => {
      toggle(partKey(p), (partBox as HTMLInputElement).checked);
    });
    const cells = p.mesh.nVolumeCells ? `${p.mesh.nVolumeCells.toLocaleString()} cells` : `${p.mesh.nCells.toLocaleString()} faces`;
    tree.append(h("label", { class: "part" }, partBox, h("span", { class: "name" }, p.name), h("span", { class: "detail" }, cells)));
    for (const pv of p.patches) {
      const box = h("input", { type: "checkbox", checked: !state.hidden.has(patchKey(p, pv)) });
      box.addEventListener("change", () => toggle(patchKey(p, pv), (box as HTMLInputElement).checked));
      const swatch = patchColor(p, pv);
      const ghost = state.ghost.has(patchKey(p, pv));
      const chip = h("span", {
        class: ghost ? "swatch ghost" : "swatch",
        style: `background: rgb(${swatch.map((c) => Math.round(c * 255)).join(",")})`,
        title: ghost ? "See-through. Click to make it solid." : "Click to make it see-through.",
      });
      chip.addEventListener("click", (e) => {
        e.preventDefault(); // inside the label: do not toggle the checkbox
        e.stopPropagation();
        const key = patchKey(p, pv);
        if (!state.ghost.delete(key)) state.ghost.add(key);
        buildTree();
        applyVisibility();
      });
      const row = h(
        "label",
        {
          class: "patch",
          title: `${pv.name} (${pv.type}, ${pv.faces.length} faces). Click the color box to make it see-through; double-click to show only this patch.`,
        },
        box,
        chip,
        h("span", { class: "name" }, pv.name),
        h("span", { class: "detail" }, pv.faces.length ? pv.type : "empty"),
      );
      row.addEventListener("dblclick", (e) => {
        e.preventDefault();
        for (const q of state.parts) for (const qv of q.patches) state.hidden.add(patchKey(q, qv));
        state.hidden.delete(patchKey(p, pv));
        state.hidden.delete(partKey(p));
        buildTree();
        applyVisibility();
      });
      tree.append(row);
    }
  }
  tree.append(
    h(
      "div",
      { class: "row small-links" },
      h("button", { class: "link", onclick: () => { state.hidden.clear(); buildTree(); applyVisibility(); } }, "Show all"),
    ),
  );
}

function toggle(key: string, visible: boolean): void {
  if (visible) state.hidden.delete(key);
  else state.hidden.add(key);
  applyVisibility();
}

function updateInfo(): void {
  const info = $("info");
  const lines: string[] = [];
  const step = state.steps[state.stepIndex];
  if (step && step.time !== null) lines.push(`Time: ${step.label}`);
  for (const p of state.parts) {
    const m = p.mesh;
    const parts = [`${m.nVolumeCells.toLocaleString()} cells`, `${(m.faceOffsets.length - 1).toLocaleString()} faces`, `${(m.points.length / 3).toLocaleString()} points`];
    if (!m.nVolumeCells) parts[0] = `${m.nCells.toLocaleString()} surface cells`;
    lines.push(`<b>${escapeHtml(p.name)}</b>: ${parts.join(", ")}`);
  }
  if (!dataBox.isEmpty()) {
    const o = state.parts[0]?.mesh.origin ?? [0, 0, 0];
    const r = (a: number) => `${fmt(dataBox.min.getComponent(a) + o[a])} … ${fmt(dataBox.max.getComponent(a) + o[a])}`;
    lines.push(`Bounds: x ${r(0)}<br>&nbsp;&nbsp;y ${r(1)}<br>&nbsp;&nbsp;z ${r(2)}`);
  }
  info.innerHTML = lines.join("<br>");
  const w = $("warnings");
  w.replaceChildren(...state.warnings.slice(0, 20).map((x) => h("div", {}, `⚠ ${x}`)));
}

function escapeHtml(s: string): string {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

function updateTimebar(): void {
  const bar = $("timebar");
  const n = state.steps.length;
  bar.classList.toggle("hidden", n <= 1);
  const slider = $("tSlider") as HTMLInputElement;
  slider.max = String(Math.max(0, n - 1));
  const idx = state.requestedStep >= 0 ? state.requestedStep : 0;
  slider.value = String(idx);
  const s = state.steps[idx];
  $("tLabel").textContent = s ? `${s.time !== null ? `t = ${s.label}` : s.label}  (${idx + 1}/${n})` : "";
  $("tPlay").textContent = state.playing ? "⏸" : "▶";
}

let playTimer = 0;
function setPlaying(on: boolean): void {
  state.playing = on;
  clearInterval(playTimer);
  if (on) {
    playTimer = window.setInterval(() => {
      if (state.requestedStep !== state.stepIndex || state.pendingFields > 0) return;
      if (state.stepIndex >= state.steps.length - 1) setPlaying(false);
      else requestStep(state.stepIndex + 1);
    }, 350);
  }
  updateTimebar();
}

// ---------------------------------------------------------------------------------------------
// Overlays, legend, settings

function setBusy(message: string | null): void {
  const b = $("busy");
  b.textContent = message ?? "";
  b.classList.toggle("hidden", !message);
}

function showError(message: string): void {
  const e = $("error");
  e.replaceChildren(h("b", {}, "Could not show the data"), h("div", {}, message), h("button", { class: "small", onclick: hideError }, "Dismiss"));
  e.classList.remove("hidden");
  setBusy(null);
}

function hideError(): void {
  $("error").classList.add("hidden");
}

function backgroundSpec(): { css: string; top: string; bottom: string } {
  const bg = state.settings.background;
  if (bg === "dark") return { css: "linear-gradient(#2b3240, #161a21)", top: "#2b3240", bottom: "#161a21" };
  if (bg === "light") return { css: "linear-gradient(#fbfcfd, #d5dbe4)", top: "#fbfcfd", bottom: "#d5dbe4" };
  if (bg === "white") return { css: "#ffffff", top: "#ffffff", bottom: "#ffffff" };
  if (bg === "black") return { css: "#000000", top: "#000000", bottom: "#000000" };
  const c = getComputedStyle(document.body).getPropertyValue("--vscode-editor-background").trim() || "#1e1e1e";
  return { css: c, top: c, bottom: c };
}

function backgroundIsLight(): boolean {
  const c = new THREE.Color();
  try {
    c.setStyle(backgroundSpec().bottom);
  } catch {
    return false;
  }
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b > 0.5;
}

function applySettings(s: ViewerSettings): void {
  state.settings = s;
  view.zoomSpeed = s.zoomSpeed > 0 ? s.zoomSpeed : 1;
  $("viewport").style.background = backgroundSpec().css;
  $("viewport").classList.toggle("light-bg", backgroundIsLight());
  updateMaterials();
  for (const p of state.parts) colorFlow(p, makeMapper());
  view.requestRender();
}

function legendTitle(): string {
  const f = currentFieldInfo();
  if (!f) return "";
  let t = f.name;
  if (f.components > 1) t += state.component < 0 ? " (magnitude)" : ` (${componentNames(f.components)[state.component]})`;
  if (f.unit) t += ` [${f.unit}]`;
  return t;
}

/** Draws the color legend into ctx (also used for screenshots). */
function paintLegend(ctx: CanvasRenderingContext2D, width: number, height: number, scale: number): void {
  const solid = state.fieldName === SOLID || state.fieldName === null;
  const light = backgroundIsLight();
  const fg = light ? "#1d1f23" : "#e8ebf0";
  ctx.font = `${12 * scale}px system-ui, -apple-system, "Segoe UI", sans-serif`;
  ctx.fillStyle = fg;
  if (solid) return;
  const barW = Math.min(420 * scale, width * 0.6);
  const barH = 12 * scale;
  const x0 = (width - barW) / 2;
  const y0 = height - 40 * scale;
  const table = lut(state.colormap);
  for (let i = 0; i < barW; i++) {
    const k = Math.round((i / (barW - 1)) * 255) * 3;
    ctx.fillStyle = `rgb(${Math.round(table[k] * 255)},${Math.round(table[k + 1] * 255)},${Math.round(table[k + 2] * 255)})`;
    ctx.fillRect(x0 + i, y0, 1.5, barH);
  }
  ctx.strokeStyle = light ? "rgba(0,0,0,0.35)" : "rgba(255,255,255,0.35)";
  ctx.lineWidth = scale;
  ctx.strokeRect(x0, y0, barW, barH);
  ctx.fillStyle = fg;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  ctx.fillText(legendTitle(), width / 2, y0 - 5 * scale);
  ctx.textBaseline = "top";
  const [a, b, log] = effectiveRange();
  const n = barW >= 330 * scale ? 4 : 2;
  for (let i = 0; i <= n; i++) {
    const t = i / n;
    const v = log ? Math.pow(10, a + t * (b - a)) : a + t * (b - a);
    ctx.textAlign = i === 0 ? "left" : i === n ? "right" : "center";
    ctx.fillText(fmtTick(i === 0 && !log ? state.range[0] : i === n && !log ? state.range[1] : v), x0 + t * barW, y0 + barH + 4 * scale);
  }
}

function drawLegend(): void {
  const c = $("legend") as HTMLCanvasElement;
  const vp = $("viewport");
  const dpr = window.devicePixelRatio || 1;
  const w = vp.clientWidth;
  const hgt = 70;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(hgt * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(hgt * dpr);
    c.style.width = `${w}px`;
    c.style.height = `${hgt}px`;
  }
  const ctx = c.getContext("2d")!;
  ctx.clearRect(0, 0, c.width, c.height);
  paintLegend(ctx, c.width, c.height, dpr);
}

function updateRangeInputs(): void {
  ($("rmin") as HTMLInputElement).value = fmt(state.range[0]);
  ($("rmax") as HTMLInputElement).value = fmt(state.range[1]);
  drawLegend();
}

/** The view as an image: at the chosen resolution, over the background (unless transparent), with the legend. */
function composeImage(): HTMLCanvasElement {
  const scale = Number(($("imgScale") as HTMLSelectElement).value) || 1;
  const transparent = ($("imgTransparent") as HTMLInputElement).checked;
  const gl = view.snapshotAt(scale);
  const out = document.createElement("canvas");
  out.width = gl.width;
  out.height = gl.height;
  const ctx = out.getContext("2d")!;
  if (!transparent) {
    const bg = backgroundSpec();
    const grad = ctx.createLinearGradient(0, 0, 0, out.height);
    grad.addColorStop(0, bg.top);
    grad.addColorStop(1, bg.bottom);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, out.width, out.height);
  }
  ctx.drawImage(gl, 0, 0);
  const dpr = gl.width / Math.max(1, $("viewport").clientWidth);
  ctx.save();
  ctx.translate(0, out.height - 70 * dpr);
  paintLegend(ctx, out.width, 70 * dpr, dpr);
  ctx.restore();
  return out;
}

function exportName(suffix: string): string {
  const step = state.steps[state.stepIndex];
  const field = state.fieldName ? `_${state.fieldName}` : "";
  const time = step && step.time !== null ? `_t${step.label}` : "";
  return `${state.title}${field}${time}${suffix}`.replace(/[^\w.\-()]+/g, "_");
}

function saveImage(): void {
  post({ type: "saveImage", dataUrl: composeImage().toDataURL("image/png"), suggestedName: exportName(".png") });
}

async function copyImage(): Promise<void> {
  try {
    const canvas = composeImage();
    const blob = await new Promise<Blob>((ok, fail) => canvas.toBlob((b) => (b ? ok(b) : fail(new Error("no image"))), "image/png"));
    await navigator.clipboard.write([new ClipboardItem({ "image/png": blob })]);
    flash("Copied the view to the clipboard");
  } catch (e) {
    post({ type: "log", message: `copy image: ${String(e)}` });
    flash("Copying images is not available here: use Save PNG");
  }
}

function exportCsv(): void {
  const scope = ($("csvScope") as HTMLSelectElement).value as "cells" | "faces" | "slice";
  const fields = ($("csvFields") as HTMLSelectElement).value as "shown" | "all";
  const shown = state.fieldName && state.fieldName !== SOLID ? state.fieldName : null;
  let slice: { axis: number; position: number } | null = null;
  if (scope === "slice") {
    if (!state.slice.on) {
      flash("Show the slice first (Slice → Show slice)");
      return;
    }
    const origin = state.parts[0]?.mesh.origin ?? [0, 0, 0];
    slice = { axis: state.slice.axis, position: sliceOffset() + origin[state.slice.axis] };
  }
  const what = fields === "all" ? "_all" : "";
  const name = `${state.title}${fields === "shown" && shown ? `_${shown}` : what}${(() => {
    const step = state.steps[state.stepIndex];
    return step && step.time !== null ? `_t${step.label}` : "";
  })()}_${scope}.csv`.replace(/[^\w.\-()]+/g, "_");
  post({ type: "exportCsv", step: state.stepIndex, scope, fields, shown, slice, suggestedName: name });
}

let flashTimer = 0;
function flash(message: string): void {
  setBusy(message);
  clearTimeout(flashTimer);
  flashTimer = window.setTimeout(() => setBusy(null), 1800);
}

$("savePng").addEventListener("click", saveImage);
$("copyPng").addEventListener("click", () => void copyImage());
$("saveCsv").addEventListener("click", exportCsv);

// ---------------------------------------------------------------------------------------------
// Vectors: arrows and streamlines

// Unit arrow along +y from 0 to 1: shaft and head.
const ARROW_GEOM = (() => {
  const shaft = new THREE.CylinderGeometry(0.035, 0.035, 0.7, 10).translate(0, 0.35, 0);
  const head = new THREE.ConeGeometry(0.1, 0.3, 14).translate(0, 0.85, 0);
  return mergeGeometries([shaft, head])!;
})();
const arrowMat = new THREE.MeshPhongMaterial({ color: 0xffffff, shininess: 20 });
// 2D cases: the arrows and lines lie inside the one-cell-thick slab, behind its front plane, so they are drawn on top.
const arrowTopMat = arrowMat.clone();
arrowTopMat.depthTest = false;
const streamMat = new LineMaterial({ vertexColors: true, linewidth: 2, worldUnits: false });
const streamTopMat = new LineMaterial({ vertexColors: true, linewidth: 2, worldUnits: false, depthTest: false });

function contrastColor(): [number, number, number] {
  return backgroundIsLight() ? [0.15, 0.15, 0.17] : [0.95, 0.95, 0.97];
}

function buildVectorFieldList(): void {
  const vectors = allFields().filter((f) => f.components === 3);
  $("vectorSection").classList.toggle("hidden", vectors.length === 0);
  if (!vectors.length) return;
  if (!vectors.some((f) => f.name === state.flow.field)) state.flow.field = (vectors.find((f) => f.name === "U") ?? vectors[0]).name;
  const sel = $("vecField") as HTMLSelectElement;
  sel.replaceChildren(...vectors.map((f) => h("option", { value: f.name }, f.name)));
  sel.value = state.flow.field!;
}

/** Requests the vector field of every part that has it, when arrows or streamlines are on. */
function loadVectors(): void {
  if (!(state.flow.arrows || state.flow.lines) || !state.flow.field) {
    updateFlow();
    return;
  }
  const name = state.flow.field;
  state.parts.forEach((p, i) => {
    if (p.vec?.name !== name && p.field?.name === name) {
      // Already loaded for coloring.
      p.vec = p.field;
      p.tracer = null;
    }
    if (p.vec?.name === name) {
      updateFlowPart(p);
      return;
    }
    p.vec = null;
    p.tracer = null;
    if (p.surfaceOnly || !p.mesh.nVolumeCells || !p.fields.some((f) => f.name === name && f.components === 3)) {
      updateFlowPart(p);
      return;
    }
    // The same field is on its way for coloring: onField takes it for the vectors too.
    if (state.fieldName === name && !p.field) return;
    state.pendingFields++;
    post({ type: "requestField", step: state.stepIndex, part: i, name });
  });
}

let flowTimer = 0;
const flowPending = { arrows: false, lines: false };
function scheduleFlow(what = { arrows: true, lines: true }): void {
  flowPending.arrows ||= what.arrows;
  flowPending.lines ||= what.lines;
  clearTimeout(flowTimer);
  flowTimer = window.setTimeout(() => {
    const map = makeMapper();
    for (const p of state.parts) {
      if (flowPending.arrows) buildArrows(p);
      if (flowPending.lines) buildStreamlines(p);
      colorFlow(p, map);
    }
    flowPending.arrows = flowPending.lines = false;
    view.requestRender();
  }, 120);
}

function updateFlow(): void {
  for (const p of state.parts) updateFlowPart(p);
  view.requestRender();
}

function updateFlowPart(p: PartView): void {
  buildArrows(p);
  buildStreamlines(p);
  colorFlow(p, makeMapper());
}

function removeArrows(p: PartView): void {
  if (!p.arrows) return;
  p.group.remove(p.arrows);
  p.arrows.dispose();
  p.arrows = null;
}

function removeStream(p: PartView): void {
  if (!p.stream) return;
  p.group.remove(p.stream.line);
  p.stream.line.geometry.dispose();
  p.stream = null;
}

/** Vector of cell c (cell data, or the mean of its points for point data). */
function cellVector(p: PartView, c: number, out: number[], pts: Int32Array): void {
  const f = p.vec!;
  if (f.association === "cell") {
    for (let a = 0; a < 3; a++) out[a] = f.values[c * 3 + a];
    return;
  }
  const n = cellPoints(p.mesh, p.cellFaces!, c, pts);
  out[0] = out[1] = out[2] = 0;
  for (let i = 0; i < n; i++) for (let a = 0; a < 3; a++) out[a] += f.values[pts[i] * 3 + a] / n;
}

/** Cells on the slice plane (3D) or all cells (2D) where arrows go, and the plane to put them on. */
function arrowCells(p: PartView): { cells: Int32Array; plane: { axis: number; d: number } | null } | null {
  if (state.thinAxis !== null) return { cells: volumeCells(p.mesh, p.cellFaces!), plane: null };
  if (!p.slice) return null;
  const cells = Int32Array.from(new Set(p.slice.geom.triCell));
  return { cells, plane: { axis: state.slice.axis, d: sliceOffset() } };
}

function buildArrows(p: PartView): void {
  const t0 = performance.now();
  removeArrows(p);
  if (!state.flow.arrows || !p.vec || p.surfaceOnly || !p.mesh.nVolumeCells) return;
  if (!p.cellFaces) p.cellFaces = buildCellFaces(p.mesh);
  const where = arrowCells(p);
  if (!where || !where.cells.length) return;
  const cells = sample(where.cells, state.flow.maxArrows);
  // Spacing of the arrows: the area they cover shared among them.
  const size = dataBox.getSize(new THREE.Vector3()).toArray();
  const flat = where.plane ? where.plane.axis : state.thinAxis!;
  const area = size.reduce((acc, v, a) => (a === flat ? acc : acc * Math.max(v, 1e-30)), 1);
  const spacing = Math.sqrt(area / where.cells.length) * Math.sqrt(where.cells.length / cells.length);
  const pts = new Int32Array(256);
  const v = [0, 0, 0];
  const centers = new Float32Array(cells.length * 3);
  const vecs = new Float32Array(cells.length * 3);
  let vmax = 0;
  const c3 = [0, 0, 0];
  for (let i = 0; i < cells.length; i++) {
    cellCenter(p.mesh, p.cellFaces, cells[i], c3, pts);
    if (where.plane) c3[where.plane.axis] = where.plane.d;
    centers.set(c3, i * 3);
    cellVector(p, cells[i], v, pts);
    vecs.set(v, i * 3);
    vmax = Math.max(vmax, Math.hypot(v[0], v[1], v[2]));
  }
  if (!(vmax > 0)) return;
  const mesh = new THREE.InstancedMesh(ARROW_GEOM, state.thinAxis !== null ? arrowTopMat : arrowMat, cells.length);
  mesh.renderOrder = 5;
  const m4 = new THREE.Matrix4();
  const q = new THREE.Quaternion();
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const pos = new THREE.Vector3();
  const scl = new THREE.Vector3();
  for (let i = 0; i < cells.length; i++) {
    dir.set(vecs[i * 3], vecs[i * 3 + 1], vecs[i * 3 + 2]);
    const mag = dir.length();
    const len = mag > 0 ? 0.9 * spacing * state.flow.arrowScale * (mag / vmax) : 0;
    if (mag > 0) q.setFromUnitVectors(up, dir.divideScalar(mag));
    pos.set(centers[i * 3], centers[i * 3 + 1], centers[i * 3 + 2]);
    // Centre the arrow on the cell centre.
    if (mag > 0) pos.addScaledVector(dir, -0.5 * len);
    scl.setScalar(len);
    m4.compose(pos, q, scl);
    mesh.setMatrixAt(i, m4);
  }
  mesh.userData = { vecs, cells };
  mesh.instanceMatrix.needsUpdate = true;
  mesh.computeBoundingSphere();
  p.group.add(mesh);
  p.arrows = mesh;
  state.timings.arrows = performance.now() - t0;
}

/** Boundary faces where the flow enters the domain (velocity against the outward normal). */
function inflowFaces(p: PartView): Int32Array {
  const f = p.vec!;
  const { faceOffsets: fo, faceVerts: fv, points: P, owner } = p.mesh;
  const out: number[] = [];
  const v = [0, 0, 0];
  const pts = new Int32Array(256);
  for (const pv of p.patches) {
    // Flow enters through inlets, not walls (a wall with a zeroGradient velocity would otherwise seed lines).
    if (pv.type === "empty" || pv.type === "wedge" || pv.type === "wall" || /^symmetry/.test(pv.type)) continue;
    const pvals = f.association === "cell" ? (f.patchValues?.[pv.index] ?? null) : null;
    for (let i = 0; i < pv.faces.length; i++) {
      const face = pv.faces[i];
      if (pvals) for (let a = 0; a < 3; a++) v[a] = pvals[i * 3 + a];
      else if (f.association === "cell") for (let a = 0; a < 3; a++) v[a] = f.values[owner[face] * 3 + a];
      else cellVector(p, owner[face], v, pts);
      let nx = 0, ny = 0, nz = 0;
      const s0 = fo[face], m = fo[face + 1] - s0;
      for (let j = 0; j < m; j++) {
        const a = fv[s0 + j] * 3, b = fv[s0 + ((j + 1) % m)] * 3;
        nx += (P[a + 1] - P[b + 1]) * (P[a + 2] + P[b + 2]);
        ny += (P[a + 2] - P[b + 2]) * (P[a] + P[b]);
        nz += (P[a] - P[b]) * (P[a + 1] + P[b + 1]);
      }
      if (v[0] * nx + v[1] * ny + v[2] * nz < 0) out.push(face);
    }
  }
  return Int32Array.from(out);
}

function buildStreamlines(p: PartView): void {
  const tStart = performance.now();
  removeStream(p);
  if (!state.flow.lines || !p.vec || p.surfaceOnly || !p.mesh.nVolumeCells) return;
  if (!p.cellFaces) p.cellFaces = buildCellFaces(p.mesh);
  const cf = p.cellFaces;
  if (!p.tracer) {
    const pointVel = p.vec.association === "point" ? p.vec.values : pointVectors(p.mesh, cf, p.vec.values, 3);
    p.tracer = new Tracer(p.mesh, cf, pointVel, state.thinAxis);
  }
  const n = state.flow.seeds;
  let seeds: Seed[] = [];
  let both = false;
  if (state.flow.seedFrom === "inflow") {
    const faces = inflowFaces(p);
    if (faces.length) seeds = seedsOnFaces(p.mesh, faces, n, state.thinAxis);
  }
  if (!seeds.length) {
    // From cells on the slice plane (or anywhere when there is no slice), in both directions.
    both = true;
    const cells = sample(p.slice ? Int32Array.from(new Set(p.slice.geom.triCell)) : volumeCells(p.mesh, cf), n, 3);
    const pts = new Int32Array(256);
    for (const c of cells) {
      const x: [number, number, number] = [0, 0, 0];
      cellCenter(p.mesh, cf, c, x, pts);
      if (p.slice) x[state.slice.axis] = sliceOffset();
      seeds.push({ x, cell: c });
    }
  }
  const t0 = performance.now();
  const data = p.tracer.trace(seeds, { maxSteps: 3000, both, stepFraction: 0.3 });
  const nLines = data.lineStart.length - 1;
  if (!nLines) return;
  const nSeg = data.cells.length - nLines;
  const segPos = new Float32Array(nSeg * 6);
  let k = 0;
  for (let l = 0; l < nLines; l++)
    for (let i = data.lineStart[l]; i + 1 < data.lineStart[l + 1]; i++, k++) {
      segPos.set(data.positions.subarray(i * 3, i * 3 + 3), k * 6);
      segPos.set(data.positions.subarray(i * 3 + 3, i * 3 + 6), k * 6 + 3);
    }
  const g = new LineSegmentsGeometry();
  g.setPositions(segPos);
  const colors = new Float32Array(nSeg * 6);
  g.setColors(colors);
  const line = new LineSegments2(g, state.thinAxis !== null ? streamTopMat : streamMat);
  line.renderOrder = 4;
  p.group.add(line);
  p.stream = { line, data, colors };
  state.timings.lines = performance.now() - tStart;
  post({ type: "log", message: `streamlines: ${nLines} lines, ${data.cells.length} points in ${Math.round(performance.now() - t0)} ms` });
}

/** Colors of arrows and streamlines: by the shown field (the legend applies), or plain when coloring is solid. */
function colorFlow(p: PartView, map: (v: number, out: Float32Array, o: number) => void): void {
  if (!p.arrows && !p.stream) return;
  const f = p.field;
  const comp = state.component;
  const sameField = !!f && f.name === p.vec?.name;
  const plain = contrastColor();
  const tmp = new Float32Array(3);
  const vecValue = (vx: number, vy: number, vz: number) => (comp < 0 ? Math.hypot(vx, vy, vz) : [vx, vy, vz][comp]);
  const pts = new Int32Array(256);
  const cellValue = (c: number): number => {
    if (!f) return NaN;
    if (f.association === "cell") return componentValue(f.values, c, f.components, comp);
    const n = cellPoints(p.mesh, p.cellFaces!, c, pts);
    let sum = 0;
    for (let i = 0; i < n; i++) sum += componentValue(f.values, pts[i], f.components, comp);
    return sum / Math.max(1, n);
  };
  const byField = state.flow.color === "field" && !!f && state.fieldName !== SOLID;
  if (p.arrows) {
    const vecs = p.arrows.userData.vecs as Float32Array;
    const arrowCells = p.arrows.userData.cells as Int32Array;
    const col = new THREE.Color();
    for (let i = 0; i < p.arrows.count; i++) {
      if (byField && sameField) map(vecValue(vecs[i * 3], vecs[i * 3 + 1], vecs[i * 3 + 2]), tmp, 0);
      else if (byField) map(cellValue(arrowCells[i]), tmp, 0);
      else tmp.set(plain);
      p.arrows.setColorAt(i, col.setRGB(tmp[0], tmp[1], tmp[2]));
    }
    if (p.arrows.instanceColor) p.arrows.instanceColor.needsUpdate = true;
  }
  if (p.stream) {
    const { data, colors } = p.stream;
    const nLines = data.lineStart.length - 1;
    const vertexColor = (i: number) => {
      if (byField && sameField) map(vecValue(data.velocity[i * 3], data.velocity[i * 3 + 1], data.velocity[i * 3 + 2]), tmp, 0);
      else if (byField) map(cellValue(data.cells[i]), tmp, 0);
      else tmp.set(plain);
    };
    let k = 0;
    for (let l = 0; l < nLines; l++)
      for (let i = data.lineStart[l]; i + 1 < data.lineStart[l + 1]; i++, k++) {
        vertexColor(i);
        colors.set(tmp, k * 6);
        vertexColor(i + 1);
        colors.set(tmp, k * 6 + 3);
      }
    (p.stream.line.geometry.getAttribute("instanceColorStart") as THREE.InterleavedBufferAttribute).data.needsUpdate = true;
  }
}

/** 3D: what lies inside is hidden by the boundary, so arrows need the slice plane and streamlines a see-through boundary. */
function prepareFlowView(kind: "arrows" | "lines"): void {
  if (state.thinAxis !== null) return;
  if (kind === "arrows" && !state.slice.on) {
    state.slice.on = true;
    ($("sliceOn") as HTMLInputElement).checked = true;
    updateMaterials();
    rebuildSlices();
  }
  if (kind === "lines" && state.ghost.size === 0) {
    for (const p of state.parts) for (const pv of p.patches) if (pv.faces.length && pv.type !== "empty" && pv.type !== "wedge") state.ghost.add(patchKey(p, pv));
    buildTree();
    applyVisibility();
  }
}

onInput("vecField", "change", (el) => {
  state.flow.field = el.value;
  loadVectors();
});
onInput("arrowsOn", "change", (el) => {
  state.flow.arrows = el.checked;
  if (el.checked) prepareFlowView("arrows");
  loadVectors();
});
onInput("arrowSize", "input", (el) => {
  state.flow.arrowScale = 2 ** (Number(el.value) / 10);
  for (const p of state.parts) {
    buildArrows(p);
    colorFlow(p, makeMapper());
  }
  view.requestRender();
});
onInput("linesOn", "change", (el) => {
  state.flow.lines = el.checked;
  if (el.checked) prepareFlowView("lines");
  loadVectors();
});
onInput("lineCount", "input", (el) => {
  state.flow.seeds = Number(el.value);
  $("lineCountLabel").textContent = el.value;
  scheduleFlow();
});
onInput("flowColor", "change", (el) => {
  state.flow.color = el.value as "plain" | "field";
  for (const p of state.parts) colorFlow(p, makeMapper());
  view.requestRender();
});
onInput("seedFrom", "change", (el) => {
  state.flow.seedFrom = el.value as "inflow" | "slice";
  if (el.value === "slice" && !state.slice.on && state.thinAxis === null) {
    state.slice.on = true;
    ($("sliceOn") as HTMLInputElement).checked = true;
    updateMaterials();
    rebuildSlices();
  }
  scheduleFlow();
});

// ---------------------------------------------------------------------------------------------
// Picking

let downAt: [number, number] | null = null;
const canvas = view.renderer.domElement;
canvas.addEventListener("pointerdown", (e) => (downAt = [e.clientX, e.clientY]));
canvas.addEventListener("pointerup", (e) => {
  if (!downAt || Math.hypot(e.clientX - downAt[0], e.clientY - downAt[1]) > 4) return;
  downAt = null;
  probe(e.clientX, e.clientY);
});

function probe(x: number, y: number): void {
  const objects: THREE.Object3D[] = [];
  for (const p of state.parts) {
    if (!p.group.visible) continue;
    for (const pv of p.patches) if (pv.surface.visible && pv.surface.material !== ghostMat) objects.push(pv.surface);
    if (p.slice) objects.push(p.slice.surface);
  }
  const clipping = state.slice.on && state.slice.clip;
  const hits = view.pick(x, y, objects).filter((h) => !clipping || h.object.userData.slice || clipPlane.distanceToPoint(h.point) >= -1e-9);
  const out = $("probe");
  if (!hits.length) {
    out.innerHTML = "";
    return;
  }
  const hit = hits[0];
  const part = state.parts.find((p) => p.name === hit.object.userData.part)!;
  const tri = hit.faceIndex ?? 0;
  const o = part.mesh.origin;
  // Coordinates are float32 relative to the origin: hide round-off below 1e-6 of the domain size.
  const tiny = 1e-6 * dataBox.getSize(new THREE.Vector3()).length();
  const pos = [hit.point.x + o[0], hit.point.y + o[1], hit.point.z + o[2]].map((c) => (Math.abs(c) < tiny ? 0 : c));
  const lines = [`<b>Probe</b> ${escapeHtml(part.name)}`, `at (${pos.map(fmt).join(", ")})`];
  const f = part.field;
  if (hit.object.userData.slice) {
    const cell = part.slice!.geom.triCell[tri];
    lines.push(`slice, cell ${cell}`);
    if (f && f.association === "cell") lines.push(`${escapeHtml(f.name)} = ${valueText(f, f.values, cell)}`);
  } else {
    const pv = part.patches[hit.object.userData.patch as number];
    const local = pv.geom.triFace[tri];
    const face = pv.faces[local];
    const cell = part.mesh.owner[face];
    lines.push(`patch ${escapeHtml(pv.name)}, face ${face}, cell ${cell}`);
    if (f && f.association === "cell") {
      const pvals = f.patchValues?.[pv.index];
      lines.push(`${escapeHtml(f.name)} = ${pvals ? valueText(f, pvals, local) + " (patch value)" : valueText(f, f.values, cell)}`);
    } else if (f) {
      const vp = pv.geom.vertPoint;
      let best = vp[tri * 3];
      let bd = Infinity;
      for (let k = 0; k < 3; k++) {
        const id = vp[tri * 3 + k];
        const P = part.mesh.points;
        const d = Math.hypot(P[id * 3] - hit.point.x, P[id * 3 + 1] - hit.point.y, P[id * 3 + 2] - hit.point.z);
        if (d < bd) {
          bd = d;
          best = id;
        }
      }
      lines.push(`${escapeHtml(f.name)} = ${valueText(f, f.values, best)} (point ${best})`);
    }
  }
  out.innerHTML = lines.join("<br>");
}

function valueText(f: LoadedField, values: Float32Array, i: number): string {
  if (f.components === 1) return fmt(values[i]);
  const comps = Array.from(values.subarray(i * f.components, (i + 1) * f.components)).map(fmt);
  return `(${comps.join(", ")}) |${fmt(componentValue(values, i, f.components, -1))}|`;
}

// ---------------------------------------------------------------------------------------------
// Controls

function onInput(id: string, ev: string, fn: (el: HTMLInputElement & HTMLSelectElement) => void): void {
  const el = $(id) as HTMLInputElement & HTMLSelectElement;
  el.addEventListener(ev, () => fn(el));
}

onInput("fieldFilter", "input", () => buildFieldList());
onInput("component", "change", (el) => {
  state.component = Number(el.value);
  if (state.autoRange) computeRange();
  updateRangeInputs();
  recolorAll();
});
onInput("colormap", "change", (el) => {
  state.colormap = el.value;
  recolorAll();
  drawLegend();
});
const rangeChanged = () => {
  const a = Number(($("rmin") as HTMLInputElement).value);
  const b = Number(($("rmax") as HTMLInputElement).value);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return;
  state.range = [Math.min(a, b), Math.max(a, b)];
  state.autoRange = false;
  ($("autoRange") as HTMLInputElement).checked = false;
  recolorAll();
  drawLegend();
};
onInput("rmin", "change", rangeChanged);
onInput("rmax", "change", rangeChanged);
onInput("autoRange", "change", (el) => {
  state.autoRange = el.checked;
  if (el.checked) {
    computeRange();
    updateRangeInputs();
    recolorAll();
  }
});
$("rescale").addEventListener("click", () => {
  computeRange();
  updateRangeInputs();
  recolorAll();
});
onInput("logScale", "change", (el) => {
  state.logScale = el.checked;
  recolorAll();
  drawLegend();
});
onInput("repr", "change", (el) => {
  state.representation = el.value as typeof state.representation;
  updateMaterials();
  applyVisibility();
});
onInput("smooth", "change", (el) => {
  state.smooth = el.checked;
  recolorAll();
});
onInput("lighting", "change", (el) => view.setLighting(el.checked));
onInput("parallel", "change", (el) => view.setParallel(el.checked));
onInput("sliceOn", "change", (el) => {
  state.slice.on = el.checked;
  updateMaterials();
  rebuildSlices();
  view.requestRender();
});
onInput("sliceClip", "change", (el) => {
  state.slice.clip = el.checked;
  updateMaterials();
  view.requestRender();
});
onInput("slicePos", "input", (el) => {
  state.slice.pos = Number(el.value) / 1000;
  updateSlicePlane();
  if (state.slice.on) scheduleSlice();
});
document.querySelectorAll<HTMLButtonElement>("#sliceAxis button").forEach((b) =>
  b.addEventListener("click", () => {
    state.slice.axis = Number(b.dataset.axis);
    syncSliceAxisButtons();
    if (state.slice.on) scheduleSlice();
  }),
);
document.querySelectorAll<HTMLButtonElement>(".toolbar button[data-view]").forEach((b) =>
  b.addEventListener("click", () => view.view(b.dataset.view as ViewDir, state.thinAxis)),
);
$("shot").addEventListener("click", saveImage);
$("reload").addEventListener("click", () => post({ type: "reload" }));
$("tFirst").addEventListener("click", () => requestStep(0));
$("tPrev").addEventListener("click", () => requestStep(state.requestedStep - 1));
$("tNext").addEventListener("click", () => requestStep(state.requestedStep + 1));
$("tLast").addEventListener("click", () => requestStep(state.steps.length - 1));
$("tPlay").addEventListener("click", () => setPlaying(!state.playing));
let sliderTimer = 0;
onInput("tSlider", "input", (el) => {
  clearTimeout(sliderTimer);
  const idx = Number(el.value);
  sliderTimer = window.setTimeout(() => requestStep(idx), 120);
});
window.addEventListener("keydown", (e) => {
  if ((e.target as HTMLElement).tagName === "INPUT" || (e.target as HTMLElement).tagName === "SELECT") return;
  if (e.key === "ArrowRight") requestStep(state.requestedStep + 1);
  else if (e.key === "ArrowLeft") requestStep(state.requestedStep - 1);
  else if (e.key === "r") view.view("iso", state.thinAxis);
});

// Expose a small hook for automated checks in the browser preview.
(window as unknown as { cfdViewer: unknown }).cfdViewer = { state, view, selectField, requestStep };

post({ type: "ready" });
