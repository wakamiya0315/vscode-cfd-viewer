# Changelog

## 0.1.4 (2026-12-18)

- README links pycatalyticFoam at its public repository, ishikawa-group/pycatalyticFoam.

## 0.1.3 (2026-12-12)

- README images at twice the resolution.

## 0.1.2 (2026-12-11)

- Shorter README with an Installation section; building and releasing moved to CONTRIBUTING.md.

## 0.1.1 (2026-12-11)

- The author and copyright holder is now `wakamiya0315`, the publisher name.
- Releases are published by a GitHub Actions workflow when a version tag is pushed.

## 0.1.0 (2026-12-11)

- Vectors: arrows of a vector field (on the slice in 3D, in every cell in 2D) and streamlines from the inflow boundary or
  the slice plane, traced cell by cell (also on tetrahedral meshes).
- Export: PNG at 2× or 4× the screen resolution and with a transparent background, copy the view to the clipboard, and
  CSV of the cells, the boundary faces or the cells on the slice, with the shown field or all fields.
- Catalyst patches named after an element (`catalyst_Pt`, ...) get the element's Jmol color, kept apart from each other
  and from the other patches.
- More distinct colors for walls, inlets and outlets next to catalyst colors.
- OpenFOAM fields: when several patch-name patterns in `boundaryField` match a patch, the last one applies, as in
  OpenFOAM (the first one was used before).
- Large meshes: OpenFOAM mesh files are read straight into typed arrays (4 million cells: 1.3 GB instead of 3.3 GB of
  memory while reading), and slices only visit the cells they cut.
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
