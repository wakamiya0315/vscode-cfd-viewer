# Changelog

## 0.0.3 (2026-12-11)

- 2D and axisymmetric cases: walls, catalytic walls, inlets and outlets, which are seen edge-on, are drawn as colored
  lines (in the patch color, or in the field values on that patch such as surface coverages). The front and back
  planes are neutral gray, and these cases open in parallel projection.
- Patches can be made see-through by clicking their color box in the Parts list. When a 3D case has surfaces inside
  others (particles in a packed bed, a sphere in a tube), the outer patches start see-through.
- A case with a symmetry plane opens looking at its outer side, not at the plane.
- More distinct patch colors.
- The README no longer lists a roadmap.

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
