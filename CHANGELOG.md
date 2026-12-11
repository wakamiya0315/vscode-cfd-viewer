# Changelog

## 0.0.2 (2026-12-11)

- Zooming with a two-finger scroll on a trackpad or with a mouse wheel is about 7 times faster (2x per about 350
  pixels of scrolling), and a pinch on a trackpad now follows the fingers.
- New setting `cfdViewer.zoomSpeed` to make wheel and trackpad zoom faster or slower.

## 0.0.1 (2026-12-11)

First preview release.

- Readers for VTK XML (`.vtu` `.vtp` `.vts` `.vtr` `.vti`, `.vtm`, `.pvd`, `.series`), legacy `.vtk`, and OpenFOAM cases
  (ASCII and binary, `.gz`), including polyhedral cells and OpenFOAM boundary values.
- 3D view with field coloring, color maps and legend, parts and patches, surface / edges / wireframe, axis-aligned slices,
  time steps with playback, probing, and PNG export.
- pycatalyticFoam outputs (OpenFOAM layout, `write_vtk` files with the catalyst surface, generated reactor meshes).
