// Messages exchanged between the extension host and the webview.
// Typed arrays are transferred as-is (VS Code serialises ArrayBuffers efficiently).

export interface StepInfo {
  /** Physical time, or null when the step has no time (single file, mesh only). */
  time: number | null;
  label: string;
}

export interface ViewerSettings {
  background: string;
  colormap: string;
  /** Multiplier for wheel and trackpad zoom. */
  zoomSpeed: number;
}

export interface PatchPayload {
  name: string;
  /** Boundary type (OpenFOAM patch type, "boundary" or "surface" for VTK data). */
  type: string;
  /** Indices into the face list of the mesh. */
  faces: Int32Array;
}

/**
 * Polyhedral mesh in the OpenFOAM face-based layout. Every cell is described by its faces:
 * a face belongs to `owner[f]` and, if it is shared, to `neighbour[f]` (-1 for boundary faces).
 * Surface cells (polygons of VTK poly data) are single faces whose owner is the polygon cell.
 */
export interface MeshPayload {
  id: number;
  /** Coordinates were shifted by -origin before conversion to float32. */
  origin: [number, number, number];
  points: Float32Array;
  faceOffsets: Int32Array;
  faceVerts: Int32Array;
  owner: Int32Array;
  neighbour: Int32Array;
  nCells: number;
  /** Number of cells that are 3D (volume) cells; the rest are surface or skipped cells. */
  nVolumeCells: number;
  patches: PatchPayload[];
}

export type Association = "cell" | "point";

export interface FieldInfo {
  name: string;
  association: Association;
  components: number;
  unit?: string;
}

export interface PartPayload {
  name: string;
  /** A full mesh, or the id of a mesh that was already sent. */
  mesh: MeshPayload | number;
  fields: FieldInfo[];
  /** True for parts that only contain a surface (drawn slightly in front of coincident volume faces). */
  surfaceOnly: boolean;
}

export type HostMessage =
  | { type: "init"; title: string; source: string; steps: StepInfo[]; initialStep: number; settings: ViewerSettings }
  | { type: "steps"; steps: StepInfo[] }
  | { type: "step"; index: number; parts: PartPayload[]; warnings: string[] }
  | {
      type: "field";
      step: number;
      part: number;
      name: string;
      values: Float32Array;
      components: number;
      association: Association;
      /** Per patch (same order as the mesh patches) face values, or null where the cell values apply. */
      patchValues: (Float32Array | null)[] | null;
    }
  | { type: "busy"; message: string | null }
  | { type: "error"; message: string; context?: string }
  | { type: "settings"; settings: ViewerSettings }
  | { type: "imageSaved"; path: string }
  /** Save the current view (used by the automated VS Code check). */
  | { type: "snapshot" }
  /** Turn on arrows and streamlines, then save CSV and PNG (used by the automated VS Code check). */
  | { type: "selfTest" };

export type ViewMessage =
  | { type: "ready" }
  /** resend: the webview lost meshes it was told to reuse; send them again. */
  | { type: "requestStep"; index: number; resend?: boolean }
  | { type: "requestField"; step: number; part: number; name: string }
  | { type: "saveImage"; dataUrl: string; suggestedName: string }
  /** Export the data of a step as CSV (see src/core/csv.ts). */
  | {
      type: "exportCsv";
      step: number;
      scope: "cells" | "faces" | "slice";
      fields: "shown" | "all";
      shown: string | null;
      slice: { axis: number; position: number } | null;
      suggestedName: string;
    }
  | { type: "reload" }
  | { type: "log"; message: string };
