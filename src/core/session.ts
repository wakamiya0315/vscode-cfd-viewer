// Host side of one viewer: answers the webview's requests from a Dataset.
// Independent of the vscode API so that the same code drives the browser preview and the tests.

import type { FieldData, Mesh } from "./mesh";
import { meshBounds } from "./mesh";
import { openDataset, type Dataset, type LoadedStep } from "./datasets";
import { writeCsv } from "./csv";
import type { HostMessage, MeshPayload, PartPayload, ViewMessage, ViewerSettings } from "../shared/protocol";

export { openDataset };
export { writeStream } from "./csv";
export type { Dataset };

export interface SessionHost {
  post(message: HostMessage): void;
  settings(): ViewerSettings;
  saveImage?(dataUrl: string, suggestedName: string): Promise<string | null>;
  /** Asks where to save a CSV file and lets `fill` write it; returns the path, or null when cancelled. */
  saveCsv?(suggestedName: string, fill: (write: (chunk: string) => Promise<void> | void) => Promise<number>): Promise<string | null>;
  log?(message: string): void;
}

export class ViewerSession {
  private meshIds = new Map<string, { id: number; mesh: Mesh }>();
  private lastMeshByPart = new Map<string, { id: number; mesh: Mesh }>();
  private nextMeshId = 1;
  private origin: [number, number, number] | null = null;
  private loaded: { index: number; step: Promise<LoadedStep> } | null = null;
  private requestCounter = 0;

  constructor(
    private dataset: Dataset,
    private host: SessionHost,
  ) {}

  async handle(msg: ViewMessage): Promise<void> {
    try {
      switch (msg.type) {
        case "ready":
          this.meshIds.clear();
          this.lastMeshByPart.clear();
          this.host.post({
            type: "init",
            title: this.dataset.title,
            source: this.dataset.watchDir,
            steps: this.dataset.steps,
            initialStep: this.dataset.initialStep,
            settings: this.host.settings(),
          });
          break;
        case "requestStep":
          if (msg.resend) {
            this.meshIds.clear();
            this.lastMeshByPart.clear();
          }
          await this.sendStep(msg.index);
          break;
        case "requestField":
          await this.sendField(msg.step, msg.part, msg.name);
          break;
        case "reload":
          await this.reload();
          break;
        case "saveImage": {
          if (!this.host.saveImage) break;
          const path = await this.host.saveImage(msg.dataUrl, msg.suggestedName);
          if (path) this.host.post({ type: "imageSaved", path });
          break;
        }
        case "exportCsv": {
          if (!this.host.saveCsv) break;
          const step = await this.getStep(msg.step);
          const path = await this.host.saveCsv(msg.suggestedName, (write) =>
            writeCsv(step, { scope: msg.scope, fields: msg.fields, shown: msg.shown, slice: msg.slice }, write),
          );
          if (path) this.host.post({ type: "imageSaved", path });
          break;
        }
        case "log":
          this.host.log?.(msg.message);
          break;
      }
    } catch (e) {
      const message = e instanceof Error ? e.message : String(e);
      this.host.log?.(`Error: ${message}`);
      this.host.post({ type: "busy", message: null });
      this.host.post({ type: "error", message, context: msg.type });
    }
  }

  /** Called when files in the watched folder change. */
  async reload(): Promise<void> {
    const changed = await this.dataset.refresh();
    this.loaded = null;
    if (changed) {
      this.host.log?.(`time steps: ${this.dataset.steps.length}`);
      this.host.post({ type: "steps", steps: this.dataset.steps });
    }
  }

  private getStep(index: number): Promise<LoadedStep> {
    if (!this.loaded || this.loaded.index !== index) {
      const step = this.dataset.loadStep(index);
      this.loaded = { index, step };
      step.catch(() => {
        if (this.loaded?.step === step) this.loaded = null;
      });
    }
    return this.loaded.step;
  }

  private async sendStep(index: number): Promise<void> {
    const request = ++this.requestCounter;
    const label = this.dataset.steps[index]?.label ?? String(index);
    this.host.post({ type: "busy", message: `Loading ${label}...` });
    const step = await this.getStep(index);
    if (request !== this.requestCounter) return; // a newer request superseded this one
    const parts: PartPayload[] = step.parts.map((p) => ({
      name: p.name,
      mesh: this.meshPayload(p.name, p.meshKey, p.mesh),
      fields: p.fields,
      surfaceOnly: p.surfaceOnly,
    }));
    this.host.post({ type: "step", index, parts, warnings: step.warnings });
    this.host.post({ type: "busy", message: null });
  }

  private async sendField(stepIndex: number, partIndex: number, name: string): Promise<void> {
    const step = await this.getStep(stepIndex);
    const part = step.parts[partIndex];
    if (!part) throw new Error(`No part ${partIndex} in step ${stepIndex}.`);
    const f: FieldData = await part.getField(name);
    this.host.post({
      type: "field",
      step: stepIndex,
      part: partIndex,
      name,
      values: f.values instanceof Float32Array ? f.values : Float32Array.from(f.values),
      components: f.components,
      association: f.association,
      patchValues: f.patchValues
        ? f.patchValues.map((v) => (v ? (v instanceof Float32Array ? v : Float32Array.from(v)) : null))
        : null,
    });
  }

  /** Full payload for a new mesh, or the id of a mesh the webview already has. */
  private meshPayload(partName: string, key: string, mesh: Mesh): MeshPayload | number {
    const known = this.meshIds.get(key);
    if (known && known.mesh === mesh) return known.id;
    const last = this.lastMeshByPart.get(partName);
    if (last && sameMesh(last.mesh, mesh)) {
      this.meshIds.set(key, last);
      return last.id;
    }
    const id = this.nextMeshId++;
    const entry = { id, mesh };
    this.meshIds.set(key, entry);
    this.lastMeshByPart.set(partName, entry);
    if (!this.origin) {
      const b = meshBounds(mesh.points);
      this.origin = Number.isFinite(b[0]) ? [(b[0] + b[1]) / 2, (b[2] + b[3]) / 2, (b[4] + b[5]) / 2] : [0, 0, 0];
    }
    const o = this.origin;
    const pts = new Float32Array(mesh.points.length);
    for (let i = 0; i < pts.length; i += 3) {
      pts[i] = mesh.points[i] - o[0];
      pts[i + 1] = mesh.points[i + 1] - o[1];
      pts[i + 2] = mesh.points[i + 2] - o[2];
    }
    return {
      id,
      origin: o,
      points: pts,
      faceOffsets: mesh.faceOffsets,
      faceVerts: mesh.faceVerts,
      owner: mesh.owner,
      neighbour: mesh.neighbour,
      nCells: mesh.nCells,
      nVolumeCells: mesh.nVolumeCells,
      patches: mesh.patches.map((p) => ({ name: p.name, type: p.type, faces: p.faces })),
    };
  }
}

function sameArray(a: ArrayLike<number>, b: ArrayLike<number>): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

function sameMesh(a: Mesh, b: Mesh): boolean {
  return (
    a.nCells === b.nCells &&
    a.patches.length === b.patches.length &&
    sameArray(a.faceOffsets, b.faceOffsets) &&
    sameArray(a.faceVerts, b.faceVerts) &&
    sameArray(a.points, b.points)
  );
}
