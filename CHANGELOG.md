# Changelog

## 0.0.1 (2026-12-11)

First preview release.

- Readers for VTK XML (`.vtu` `.vtp` `.vts` `.vtr` `.vti`, `.vtm`, `.pvd`, `.series`), legacy `.vtk`, and OpenFOAM cases
  (ASCII and binary, `.gz`), including polyhedral cells and OpenFOAM boundary values.
- 3D view with field coloring, color maps and legend, parts and patches, surface / edges / wireframe, axis-aligned slices,
  time steps with playback, probing, and PNG export.
- pycatalyticFoam outputs (OpenFOAM layout, `write_vtk` files with the catalyst surface, generated reactor meshes).
