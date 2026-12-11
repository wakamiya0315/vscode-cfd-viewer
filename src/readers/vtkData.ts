// In-memory form of a VTK dataset (independent of the file format) and its conversion to the viewer mesh.

import { meshFromVtkCells, type FieldData, type Mesh, type VtkCells } from "../core/mesh";

export interface VtkArray {
  name: string;
  components: number;
  values: Float32Array;
}

export interface VtkData {
  points: Float64Array;
  cells: VtkCells;
  pointData: VtkArray[];
  cellData: VtkArray[];
  /** True for poly data and 2D structured grids. */
  surfaceOnly: boolean;
  warnings: string[];
}

export interface ConvertedVtk {
  mesh: Mesh;
  fields: FieldData[];
  surfaceOnly: boolean;
  warnings: string[];
}

export function convertVtk(data: VtkData): ConvertedVtk {
  const { mesh, warnings } = meshFromVtkCells(data.points, data.cells);
  const fields: FieldData[] = [];
  const seen = new Set<string>();
  // Cell data first: it is what CFD solvers usually write.
  for (const a of data.cellData) {
    fields.push({ name: a.name, association: "cell", components: a.components, values: a.values });
    seen.add(a.name);
  }
  for (const a of data.pointData) {
    const name = seen.has(a.name) ? `${a.name} (point)` : a.name;
    fields.push({ name, association: "point", components: a.components, values: a.values });
  }
  return { mesh, fields, surfaceOnly: data.surfaceOnly || mesh.nVolumeCells === 0, warnings: [...data.warnings, ...warnings] };
}
