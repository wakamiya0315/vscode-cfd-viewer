// Datasets: a list of time steps, each made of one or more parts (mesh + fields).
// Readers are pure Node code (no vscode API) so that they can be tested and previewed outside VS Code.

import { existsSync, statSync } from "node:fs";
import { open, readdir, readFile } from "node:fs/promises";
import { basename, dirname, extname, join, resolve } from "node:path";
import { gunzipSync } from "node:zlib";
import type { FieldInfo, StepInfo } from "../shared/protocol";
import {
  FIELD_COMPONENTS,
  foamFileExists,
  parseHeader,
  readBoundary,
  readFaces,
  readLabels,
  readPoints,
  readVolField,
  unitFromDimensions,
  type BoundaryPatch,
} from "../readers/foam";
import { convertVtk, type VtkData } from "../readers/vtkData";
import { readVtkLegacy } from "../readers/vtkLegacy";
import { readVtkXml } from "../readers/vtkXml";
import { children, decodeEntities, find, parseXml, type XmlNode } from "../readers/xml";
import type { FieldData, Mesh } from "./mesh";

export interface LoadedPart {
  name: string;
  mesh: Mesh;
  /** Meshes with the same key are identical (same object or same file). */
  meshKey: string;
  fields: FieldInfo[];
  surfaceOnly: boolean;
  getField(name: string): Promise<FieldData>;
}

export interface LoadedStep {
  parts: LoadedPart[];
  warnings: string[];
}

export interface Dataset {
  title: string;
  /** Folder whose changes may add time steps. */
  watchDir: string;
  steps: StepInfo[];
  initialStep: number;
  loadStep(index: number): Promise<LoadedStep>;
  /** Re-scans the time steps; returns true if the list changed. */
  refresh(): Promise<boolean>;
}

const VTK_EXTS = new Set([".vtu", ".vtp", ".vts", ".vtr", ".vti", ".vtk"]);

/** Opens a file or folder: OpenFOAM case, VTK file (with numbered siblings), .pvd, .vtm or .series. */
export async function openDataset(path: string, options: { loadCompanionFiles?: boolean } = {}): Promise<Dataset> {
  const p = resolve(path);
  if (!existsSync(p)) throw new Error(`Not found: ${p}`);
  if (statSync(p).isDirectory()) return openFolder(p, options);
  const ext = extname(p).toLowerCase();
  if (ext === ".foam" || ext === ".openfoam") return OpenFoamCase.open(dirname(p));
  if (ext === ".pvd") return VtkCollection.fromPvd(p);
  if (ext === ".series") return VtkCollection.fromSeriesJson(p);
  if (ext === ".vtm") return VtkCollection.single(p);
  if (VTK_EXTS.has(ext)) return VtkCollection.fromNumberedFile(p, options.loadCompanionFiles ?? true);
  // A file inside an OpenFOAM case (controlDict, a field, polyMesh/boundary...): open the case.
  const root = findCaseRoot(dirname(p));
  if (root) return OpenFoamCase.open(root);
  throw new Error(`Unsupported file type: ${basename(p)}`);
}

function isOpenFoamCase(dir: string): boolean {
  return (
    existsSync(join(dir, "constant", "polyMesh")) ||
    existsSync(join(dir, "system", "controlDict")) ||
    existsSync(join(dir, "processor0"))
  );
}

function findCaseRoot(dir: string): string | null {
  let d = dir;
  for (let i = 0; i < 6; i++) {
    if (isOpenFoamCase(d)) return d;
    const up = dirname(d);
    if (up === d) break;
    d = up;
  }
  return null;
}

async function openFolder(dir: string, options: { loadCompanionFiles?: boolean }): Promise<Dataset> {
  if (isOpenFoamCase(dir)) return OpenFoamCase.open(dir);
  const files = (await readdir(dir)).sort();
  const pvd = files.filter((f) => f.toLowerCase().endsWith(".pvd"));
  if (pvd.length) return VtkCollection.fromPvd(join(dir, pvd[0]));
  const series = files.filter((f) => f.toLowerCase().endsWith(".series"));
  if (series.length) return VtkCollection.fromSeriesJson(join(dir, series[0]));
  const vtm = files.filter((f) => f.toLowerCase().endsWith(".vtm"));
  if (vtm.length) return VtkCollection.single(join(dir, vtm[0]));
  const vtk = files.filter((f) => VTK_EXTS.has(extname(f).toLowerCase()));
  if (vtk.length) {
    // Prefer volume files so that surfaces are loaded as companions.
    const vtu = vtk.filter((f) => f.endsWith(".vtu"));
    const pick = (vtu.length ? vtu : vtk)[(vtu.length ? vtu : vtk).length - 1];
    return VtkCollection.fromNumberedFile(join(dir, pick), options.loadCompanionFiles ?? true);
  }
  throw new Error(`No OpenFOAM case or VTK files found in ${dir}`);
}

// ---------------------------------------------------------------------------------------------
// OpenFOAM

const TIME_RE = /^[-+]?(\d+\.?\d*|\.\d+)([eE][-+]?\d+)?$/;
const SKIP_FILE = /(\.orig|\.bak|~|\.swp)$/;

interface FoamMesh {
  mesh: Mesh;
  boundary: BoundaryPatch[];
}

export class OpenFoamCase implements Dataset {
  title: string;
  watchDir: string;
  steps: StepInfo[] = [];
  initialStep = 0;
  private times: string[] = [];
  private meshes = new Map<string, Promise<FoamMesh>>();
  private fieldLists = new Map<string, Promise<FieldInfo[]>>();

  private constructor(readonly root: string) {
    this.title = basename(root);
    this.watchDir = root;
  }

  static async open(root: string): Promise<OpenFoamCase> {
    const c = new OpenFoamCase(root);
    if (!foamFileExists(join(root, "constant", "polyMesh", "faces"))) {
      if (existsSync(join(root, "processor0"))) {
        throw new Error(`${root} is a decomposed case. Reconstruct it first (reconstructPar); decomposed cases are not supported yet.`);
      }
      if (existsSync(join(root, "constant", "polyMesh.tar.gz"))) {
        throw new Error(`The mesh of ${root} is archived as constant/polyMesh.tar.gz. Extract it to constant/polyMesh first.`);
      }
      throw new Error(`No mesh found: ${join(root, "constant", "polyMesh")} does not exist (run blockMesh, or write the mesh first).`);
    }
    await c.scanTimes();
    c.initialStep = c.steps.length - 1;
    return c;
  }

  private async scanTimes(): Promise<void> {
    const entries = await readdir(this.root, { withFileTypes: true });
    const times = entries
      .filter((e) => e.isDirectory() && TIME_RE.test(e.name))
      .map((e) => e.name)
      .sort((a, b) => Number(a) - Number(b));
    this.times = times;
    this.steps = times.length
      ? times.map((t) => ({ time: Number(t), label: t }))
      : [{ time: null, label: "mesh" }];
  }

  async refresh(): Promise<boolean> {
    const before = this.times.join("|");
    await this.scanTimes();
    this.fieldLists.clear();
    return before !== this.times.join("|");
  }

  private polyMeshDir(time: string | undefined): string {
    if (time !== undefined) {
      const d = join(this.root, time, "polyMesh");
      if (foamFileExists(join(d, "points"))) return d;
    }
    return join(this.root, "constant", "polyMesh");
  }

  private loadMesh(dir: string): Promise<FoamMesh> {
    let m = this.meshes.get(dir);
    if (!m) {
      m = readPolyMesh(dir, join(this.root, "constant", "polyMesh"));
      m.catch(() => this.meshes.delete(dir));
      this.meshes.set(dir, m);
    }
    return m;
  }

  async loadStep(index: number): Promise<LoadedStep> {
    const time = this.times[index];
    const meshDir = this.polyMeshDir(time);
    const { mesh, boundary } = await this.loadMesh(meshDir);
    const fields = time === undefined ? [] : await this.listFields(time);
    const warnings: string[] = [];
    const part: LoadedPart = {
      name: this.title,
      mesh,
      meshKey: meshDir,
      fields,
      surfaceOnly: false,
      getField: async (name) => {
        const info = fields.find((f) => f.name === name);
        if (!info || time === undefined) throw new Error(`Field ${name} not found.`);
        const f = await readVolField(join(this.root, time, name), name, mesh.nCells, boundary);
        return {
          name,
          association: "cell",
          components: f.components,
          values: f.internal,
          patchValues: f.patchValues,
          unit: unitFromDimensions(f.dimensions),
        };
      },
    };
    return { parts: [part], warnings };
  }

  private listFields(time: string): Promise<FieldInfo[]> {
    let p = this.fieldLists.get(time);
    if (!p) {
      p = listFieldFiles(join(this.root, time));
      this.fieldLists.set(time, p);
    }
    return p;
  }
}

async function readHead(path: string): Promise<string> {
  if (path.endsWith(".gz")) {
    return gunzipSync(await readFile(path)).toString("latin1", 0, 4096);
  }
  const fh = await open(path, "r");
  try {
    const b = Buffer.alloc(4096);
    const { bytesRead } = await fh.read(b, 0, 4096, 0);
    return b.toString("latin1", 0, bytesRead);
  } finally {
    await fh.close();
  }
}

async function listFieldFiles(dir: string): Promise<FieldInfo[]> {
  const entries = await readdir(dir, { withFileTypes: true });
  const out: FieldInfo[] = [];
  for (const e of entries) {
    if (!e.isFile() || SKIP_FILE.test(e.name) || e.name.startsWith(".")) continue;
    const name = e.name.replace(/\.gz$/, "");
    try {
      const head = await readHead(join(dir, e.name));
      const h = parseHeader(head);
      const components = FIELD_COMPONENTS[h.cls];
      if (!components) continue;
      const dm = /dimensions\s*\[([^\]]*)\]/.exec(head.slice(h.bodyStart));
      const dims = dm ? dm[1].trim().split(/\s+/).map(Number) : null;
      out.push({ name, association: "cell", components, unit: unitFromDimensions(dims) });
    } catch {
      /* not an OpenFOAM field */
    }
  }
  return out.sort(compareFieldNames);
}

/** Puts common primary fields first, then the rest alphabetically (case-insensitive). */
export function compareFieldNames(a: FieldInfo, b: FieldInfo): number {
  const order = ["U", "p", "p_rgh", "T", "rho"];
  const ia = order.indexOf(a.name);
  const ib = order.indexOf(b.name);
  if (ia >= 0 || ib >= 0) return (ia < 0 ? 99 : ia) - (ib < 0 ? 99 : ib);
  return a.name.localeCompare(b.name, undefined, { sensitivity: "base", numeric: true });
}

async function readPolyMesh(dir: string, constantDir: string): Promise<FoamMesh> {
  const [points, faces, owner, neighbourInternal] = await Promise.all([
    readPoints(join(dir, "points")),
    readFaces(join(dir, "faces")),
    readLabels(join(dir, "owner")),
    readLabels(join(dir, "neighbour")),
  ]);
  const boundaryPath = foamFileExists(join(dir, "boundary")) ? join(dir, "boundary") : join(constantDir, "boundary");
  const boundary = await readBoundary(boundaryPath);
  const nFaces = faces.offsets.length - 1;
  if (owner.length !== nFaces) throw new Error(`polyMesh: ${owner.length} owner entries for ${nFaces} faces.`);
  const neighbour = new Int32Array(nFaces).fill(-1);
  neighbour.set(neighbourInternal);
  let nCells = 0;
  for (let i = 0; i < nFaces; i++) if (owner[i] + 1 > nCells) nCells = owner[i] + 1;
  for (let i = 0; i < neighbourInternal.length; i++) if (neighbourInternal[i] + 1 > nCells) nCells = neighbourInternal[i] + 1;
  const patches = boundary
    .filter((b) => b.type !== "processor" && b.type !== "processorCyclic")
    .map((b) => {
      const f = new Int32Array(b.nFaces);
      for (let i = 0; i < b.nFaces; i++) f[i] = b.startFace + i;
      return { name: b.name, type: b.type, faces: f };
    });
  return {
    mesh: { points, faceOffsets: faces.offsets, faceVerts: faces.verts, owner, neighbour, nCells, nVolumeCells: nCells, patches },
    boundary: boundary.filter((b) => b.type !== "processor" && b.type !== "processorCyclic"),
  };
}

// ---------------------------------------------------------------------------------------------
// VTK

interface StepFiles {
  info: StepInfo;
  files: { part: string; path: string }[];
}

interface ParsedFile {
  parts: { name: string; converted: ReturnType<typeof convertVtk> }[];
}

const NUMBERED = /^(.*?)(\d*\.?\d+(?:[eE][-+]?\d+)?)$/;

function splitNumbered(file: string): { prefix: string; num: string; ext: string } | null {
  const ext = extname(file);
  const stem = file.slice(0, file.length - ext.length);
  const m = NUMBERED.exec(stem);
  if (!m) return null;
  return { prefix: m[1], num: m[2], ext: ext.toLowerCase() };
}

function partNameFromPrefix(prefix: string, ext: string): string {
  const p = prefix.replace(/[_\-.\s]+$/, "");
  return p || ext.slice(1);
}

export class VtkCollection implements Dataset {
  title: string;
  watchDir: string;
  steps: StepInfo[] = [];
  initialStep = 0;
  private stepFiles: StepFiles[] = [];
  private cache = new Map<string, Promise<ParsedFile>>();
  private cacheOrder: string[] = [];

  private constructor(
    readonly source: string,
    private readonly scan: () => Promise<StepFiles[]>,
  ) {
    this.title = basename(source);
    this.watchDir = dirname(source);
  }

  static async single(path: string): Promise<VtkCollection> {
    const c = new VtkCollection(path, async () => [{ info: { time: null, label: basename(path) }, files: [{ part: "", path }] }]);
    await c.refresh();
    return c;
  }

  static async fromNumberedFile(path: string, loadCompanions: boolean): Promise<VtkCollection> {
    const dir = dirname(path);
    const file = basename(path);
    const me = splitNumbered(file);
    if (!me) return VtkCollection.single(path);
    const scan = async (): Promise<StepFiles[]> => {
      const files = await readdir(dir);
      const groups = new Map<string, Map<string, string>>(); // prefix|ext -> num -> file
      for (const f of files) {
        const s = splitNumbered(f);
        if (!s || !VTK_EXTS.has(s.ext)) continue;
        const key = `${s.prefix}|${s.ext}`;
        if (!groups.has(key)) groups.set(key, new Map());
        groups.get(key)!.set(s.num, f);
      }
      const mine = groups.get(`${me.prefix}|${me.ext}`) ?? new Map([[me.num, file]]);
      const nums = [...mine.keys()].sort((a, b) => Number(a) - Number(b));
      const myPart = partNameFromPrefix(me.prefix, me.ext);
      const companions: { part: string; files: Map<string, string> }[] = [];
      if (loadCompanions) {
        const sig = nums.join("|");
        for (const [key, g] of groups) {
          if (key === `${me.prefix}|${me.ext}`) continue;
          const gnums = [...g.keys()].sort((a, b) => Number(a) - Number(b));
          if (gnums.join("|") !== sig) continue;
          const [prefix, ext] = key.split("|");
          let part = partNameFromPrefix(prefix, ext);
          if (part === myPart) part = `${part} (${ext.slice(1)})`;
          companions.push({ part, files: g });
        }
      }
      return nums.map((n) => ({
        info: { time: Number(n), label: n },
        files: [
          { part: myPart, path: join(dir, mine.get(n)!) },
          ...companions.map((c) => ({ part: c.part, path: join(dir, c.files.get(n)!) })),
        ],
      }));
    };
    const c = new VtkCollection(path, scan);
    await c.refresh();
    const idx = c.stepFiles.findIndex((s) => s.files[0].path === path);
    c.initialStep = idx >= 0 ? idx : c.steps.length - 1;
    c.title = c.steps.length > 1 ? `${partNameFromPrefix(me.prefix, me.ext)}${me.ext} series` : file;
    return c;
  }

  static async fromPvd(path: string): Promise<VtkCollection> {
    const dir = dirname(path);
    const scan = async (): Promise<StepFiles[]> => {
      const root = parseXml(await readFile(path, "latin1"));
      const coll = find(root, "Collection");
      if (!coll) throw new Error("The .pvd file has no <Collection>.");
      const byTime = new Map<string, StepFiles>();
      for (const ds of children(coll, "DataSet")) {
        const file = decodeEntities(ds.attrs.file ?? "");
        if (!file) continue;
        const ts = ds.attrs.timestep ?? "0";
        if (!byTime.has(ts)) byTime.set(ts, { info: { time: Number(ts), label: ts }, files: [] });
        const step = byTime.get(ts)!;
        const part = ds.attrs.name ?? (ds.attrs.part !== undefined ? `part ${ds.attrs.part}` : partNameFromFile(file));
        step.files.push({ part, path: resolve(dir, file) });
      }
      const steps = [...byTime.values()].sort((a, b) => (a.info.time ?? 0) - (b.info.time ?? 0));
      // A single part per step gets a stable name so that it is matched across steps.
      if (steps.every((s) => s.files.length === 1)) for (const s of steps) s.files[0].part = basename(path, ".pvd");
      return steps;
    };
    const c = new VtkCollection(path, scan);
    await c.refresh();
    c.initialStep = c.steps.length - 1;
    return c;
  }

  static async fromSeriesJson(path: string): Promise<VtkCollection> {
    const dir = dirname(path);
    const scan = async (): Promise<StepFiles[]> => {
      const json = JSON.parse(await readFile(path, "utf8")) as { files?: { name: string; time: number }[] };
      const part = basename(path).replace(/\.series$/i, "").replace(/\.[^.]+$/, "");
      return (json.files ?? [])
        .map((f) => ({ info: { time: Number(f.time), label: String(f.time) }, files: [{ part, path: resolve(dir, f.name) }] }))
        .sort((a, b) => (a.info.time ?? 0) - (b.info.time ?? 0));
    };
    const c = new VtkCollection(path, scan);
    await c.refresh();
    c.initialStep = c.steps.length - 1;
    return c;
  }

  async refresh(): Promise<boolean> {
    const before = this.stepFiles.map((s) => s.files.map((f) => f.path).join(",")).join("|");
    this.stepFiles = await this.scan();
    if (this.stepFiles.length === 0) throw new Error(`${basename(this.source)} lists no data files.`);
    this.steps = this.stepFiles.map((s) => s.info);
    const after = this.stepFiles.map((s) => s.files.map((f) => f.path).join(",")).join("|");
    this.cache.clear();
    this.cacheOrder = [];
    return before !== after;
  }

  private parse(path: string): Promise<ParsedFile> {
    let p = this.cache.get(path);
    if (!p) {
      p = readVtkAny(path);
      this.cache.set(path, p);
      this.cacheOrder.push(path);
      p.catch(() => this.cache.delete(path));
      // Keep the files of about two steps.
      const limit = 2 * Math.max(1, this.stepFiles[0]?.files.length ?? 1) + 2;
      while (this.cacheOrder.length > limit) this.cache.delete(this.cacheOrder.shift()!);
    }
    return p;
  }

  async loadStep(index: number): Promise<LoadedStep> {
    const step = this.stepFiles[index];
    if (!step) throw new Error(`No step ${index}.`);
    const parts: LoadedPart[] = [];
    const warnings: string[] = [];
    for (const f of step.files) {
      if (!existsSync(f.path)) {
        warnings.push(`Missing file: ${f.path}`);
        continue;
      }
      const parsed = await this.parse(f.path);
      for (const p of parsed.parts) {
        const name = [f.part, p.name].filter(Boolean).join("/") || basename(f.path);
        warnings.push(...p.converted.warnings.map((w) => `${basename(f.path)}: ${w}`));
        const fields = p.converted.fields;
        parts.push({
          name,
          mesh: p.converted.mesh,
          meshKey: `${f.path}#${p.name}`,
          fields: fields.map((x) => ({ name: x.name, association: x.association, components: x.components })),
          surfaceOnly: p.converted.surfaceOnly,
          getField: async (n) => {
            const fd = fields.find((x) => x.name === n);
            if (!fd) throw new Error(`Field ${n} not found in ${basename(f.path)}.`);
            return fd;
          },
        });
      }
    }
    return { parts, warnings };
  }
}

function partNameFromFile(file: string): string {
  const b = basename(file);
  const s = splitNumbered(b);
  return s ? partNameFromPrefix(s.prefix, s.ext) : b.replace(/\.[^.]+$/, "");
}

/** Reads a VTK file of any supported kind; .vtm files expand into one part per block. */
export async function readVtkAny(path: string, depth = 0): Promise<ParsedFile> {
  const ext = extname(path).toLowerCase();
  if (ext === ".vtm") {
    if (depth > 8) throw new Error("Nested .vtm files are too deep.");
    const root = parseXml(await readFile(path, "latin1"));
    const mb = find(root, "vtkMultiBlockDataSet") ?? find(root, "vtkPartitionedDataSetCollection") ?? find(root, "vtkPartitionedDataSet");
    if (!mb) throw new Error("The .vtm file has no multiblock dataset.");
    const out: ParsedFile = { parts: [] };
    const walk = async (node: XmlNode, prefix: string) => {
      let index = 0;
      for (const c of node.children) {
        const label = c.attrs.name ?? `${c.name === "DataSet" ? "block" : c.name.toLowerCase()} ${c.attrs.index ?? index}`;
        index++;
        const name = prefix ? `${prefix}/${label}` : label;
        if (c.name === "DataSet" || c.name === "Piece") {
          const file = c.attrs.file;
          if (file) {
            const sub = await readVtkAny(resolve(dirname(path), decodeEntities(file)), depth + 1);
            for (const p of sub.parts) out.parts.push({ name: p.name ? `${name}/${p.name}` : name, converted: p.converted });
          } else if (c.children.length) await walk(c, name);
        } else if (c.children.length) await walk(c, name);
      }
    };
    await walk(mb, "");
    return out;
  }
  const buf = await readFile(path);
  let data: VtkData;
  const head = buf.toString("latin1", 0, Math.min(64, buf.length)).trimStart();
  if (head.startsWith("<")) data = readVtkXml(buf);
  else data = readVtkLegacy(buf);
  return { parts: [{ name: "", converted: convertVtk(data) }] };
}

