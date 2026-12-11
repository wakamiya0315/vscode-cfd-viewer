"""Writes small VTK test files with VTK itself, and the values VTK reads back from them.

Run with a Python that has pyvista installed:  python test/fixtures/make_fixtures.py
The output (test/fixtures/vtk/*, expected.json) is committed; the tests compare our readers against it.
"""

import json
from pathlib import Path

import numpy as np
import pyvista as pv
import vtk

OUT = Path(__file__).parent / "vtk"
OUT.mkdir(exist_ok=True)


def mixed_grid() -> pv.UnstructuredGrid:
    """Two hexahedra, a wedge, a pyramid, two tetrahedra, a polyhedron and a stray triangle and line."""
    pts = [
        [0, 0, 0], [1, 0, 0], [2, 0, 0], [0, 1, 0], [1, 1, 0], [2, 1, 0],
        [0, 0, 1], [1, 0, 1], [2, 0, 1], [0, 1, 1], [1, 1, 1], [2, 1, 1],
        [3, 0, 0], [3, 1, 0], [3, 0, 1], [3, 1, 1],  # wedge / pyramid block
        [4, 0.5, 0.5],  # pyramid apex 16
        [0, 0, 2], [1, 0, 2], [0, 1, 2],  # tet tops 17 18 19
        [5, 0, 0], [6, 0, 0], [5, 1, 0], [6, 1, 0], [5, 0, 1], [6, 0, 1], [5, 1, 1], [6, 1, 1],  # polyhedron cube 20-27
        [8, 0, 0], [9, 0, 0], [8, 1, 0],  # triangle 28-30
    ]
    cells = []
    types = []
    cells += [8, 0, 1, 4, 3, 6, 7, 10, 9]
    types.append(vtk.VTK_HEXAHEDRON)
    cells += [8, 1, 2, 5, 4, 7, 8, 11, 10]
    types.append(vtk.VTK_HEXAHEDRON)
    cells += [6, 2, 12, 5, 8, 14, 11]
    types.append(vtk.VTK_WEDGE)
    cells += [5, 12, 13, 15, 14, 16]
    types.append(vtk.VTK_PYRAMID)
    cells += [4, 6, 7, 9, 17]
    types.append(vtk.VTK_TETRA)
    cells += [4, 7, 10, 9, 18]
    types.append(vtk.VTK_TETRA)
    cube_faces = [[20, 22, 23, 21], [24, 25, 27, 26], [20, 21, 25, 24], [22, 26, 27, 23], [20, 24, 26, 22], [21, 23, 27, 25]]
    stream = [len(cube_faces)]
    for f in cube_faces:
        stream += [len(f), *f]
    cells += [len(stream), *stream]
    types.append(vtk.VTK_POLYHEDRON)
    cells += [3, 28, 29, 30]
    types.append(vtk.VTK_TRIANGLE)
    cells += [2, 0, 28]
    types.append(vtk.VTK_LINE)
    grid = pv.UnstructuredGrid(np.array(cells), np.array(types, dtype=np.uint8), np.array(pts, dtype=float))
    n = grid.n_cells
    grid.cell_data["pressure"] = np.linspace(100.0, 200.0, n)
    grid.cell_data["U"] = np.column_stack([np.arange(n), -np.arange(n) * 0.5, np.ones(n)]).astype(np.float32)
    grid.cell_data["id"] = np.arange(n, dtype=np.int32)
    grid.point_data["T"] = 300.0 + grid.points[:, 0] * 10.0
    return grid


def write_xml(ds, name: str, mode: str, compressor: str | None, header64: bool, big_endian: bool = False, encode_appended: bool = False):
    writer = {
        "vtu": vtk.vtkXMLUnstructuredGridWriter,
        "vtp": vtk.vtkXMLPolyDataWriter,
        "vti": vtk.vtkXMLImageDataWriter,
        "vtr": vtk.vtkXMLRectilinearGridWriter,
        "vts": vtk.vtkXMLStructuredGridWriter,
    }[name.rsplit(".", 1)[1]]()
    writer.SetFileName(str(OUT / name))
    writer.SetInputData(ds)
    {"ascii": writer.SetDataModeToAscii, "binary": writer.SetDataModeToBinary, "appended": writer.SetDataModeToAppended}[mode]()
    if compressor is None:
        writer.SetCompressorTypeToNone()
    else:
        writer.SetCompressorTypeToZLib()
    writer.SetHeaderTypeToUInt64() if header64 else writer.SetHeaderTypeToUInt32()
    if big_endian:
        writer.SetByteOrderToBigEndian()
    writer.SetEncodeAppendedData(encode_appended)
    assert writer.Write() == 1, name


def write_legacy(ds, name: str, binary: bool):
    w = vtk.vtkUnstructuredGridWriter() if isinstance(ds, vtk.vtkUnstructuredGrid) else vtk.vtkPolyDataWriter()
    w.SetFileName(str(OUT / name))
    w.SetInputData(ds)
    w.SetFileTypeToBinary() if binary else w.SetFileTypeToASCII()
    assert w.Write() == 1, name


def stats(path: Path) -> dict:
    ds = pv.read(path)
    out = {"n_points": int(ds.n_points), "n_cells": int(ds.n_cells), "arrays": {}}
    for assoc, data in (("cell", ds.cell_data), ("point", ds.point_data)):
        for k in data.keys():
            a = np.asarray(data[k], dtype=float).reshape(-1)
            if k.startswith("vtk"):
                continue
            ncomp = 1 if np.asarray(data[k]).ndim == 1 else np.asarray(data[k]).shape[1]
            out["arrays"][f"{assoc}:{k}"] = {"components": ncomp, "min": float(a.min()), "max": float(a.max()), "sum": float(a.sum())}
    # Faces that a viewer draws: the outer surface of the 3D cells plus 2D cells (VTK's surface filter).
    surf = ds.extract_surface(pass_pointid=False, pass_cellid=False)
    polys = surf.faces if hasattr(surf, "faces") else []
    n_polys = 0
    i = 0
    while i < len(polys):
        n_polys += 1
        i += polys[i] + 1
    out["n_surface_polys"] = n_polys
    return out


def main():
    expected = {}
    grid = mixed_grid()
    variants = [
        ("mixed_ascii.vtu", dict(mode="ascii", compressor=None, header64=False)),
        ("mixed_binary_u32.vtu", dict(mode="binary", compressor=None, header64=False)),
        ("mixed_binary_zlib_u64.vtu", dict(mode="binary", compressor="zlib", header64=True)),
        ("mixed_appended_raw_zlib_u64.vtu", dict(mode="appended", compressor="zlib", header64=True)),
        ("mixed_appended_raw_u32.vtu", dict(mode="appended", compressor=None, header64=False)),
        ("mixed_appended_b64_zlib_u32.vtu", dict(mode="appended", compressor="zlib", header64=False, encode_appended=True)),
        ("mixed_appended_b64_u64.vtu", dict(mode="appended", compressor=None, header64=True, encode_appended=True)),
        ("mixed_bigendian.vtu", dict(mode="appended", compressor=None, header64=False, big_endian=True)),
    ]
    for name, kw in variants:
        write_xml(grid, name, **kw)
    write_legacy(grid, "mixed_ascii.vtk", binary=False)
    write_legacy(grid, "mixed_binary.vtk", binary=True)

    sphere = pv.Sphere(theta_resolution=12, phi_resolution=8)
    sphere.point_data["height"] = sphere.points[:, 2]
    sphere.cell_data["area"] = sphere.compute_cell_sizes(length=False, volume=False)["Area"]
    write_xml(sphere, "sphere.vtp", mode="appended", compressor="zlib", header64=True)
    write_legacy(sphere, "sphere.vtk", binary=False)

    img = pv.ImageData(dimensions=(4, 3, 2), spacing=(0.5, 1.0, 2.0), origin=(1.0, 2.0, 3.0))
    img.point_data["phi"] = np.arange(img.n_points, dtype=float)
    img.cell_data["c"] = np.arange(img.n_cells, dtype=float) * 2
    write_xml(img, "image.vti", mode="binary", compressor="zlib", header64=False)

    rect = pv.RectilinearGrid(np.array([0, 1, 3.0]), np.array([0, 2.0]), np.array([0, 1, 2, 4.0]))
    rect.cell_data["k"] = np.arange(rect.n_cells, dtype=float)
    write_xml(rect, "rect.vtr", mode="ascii", compressor=None, header64=False)

    xx, yy, zz = np.meshgrid(np.linspace(0, 1, 3), np.linspace(0, 1, 4), np.linspace(0, 1, 2), indexing="ij")
    sg = pv.StructuredGrid(xx + 0.1 * yy, yy, zz)
    sg.point_data["w"] = sg.points[:, 1] * 2
    write_xml(sg, "struct.vts", mode="appended", compressor=None, header64=False)

    for f in sorted(OUT.iterdir()):
        if f.suffix in {".vtu", ".vtp", ".vti", ".vtr", ".vts", ".vtk"}:
            expected[f.name] = stats(f)
    (Path(__file__).parent / "expected.json").write_text(json.dumps(expected, indent=1, sort_keys=True))
    print(f"wrote {len(expected)} files, VTK {vtk.VTK_VERSION}")


if __name__ == "__main__":
    main()
