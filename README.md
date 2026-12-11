# CFD Viewer

View CFD results and meshes in 3D inside VS Code. It opens VTK and OpenFOAM data directly and needs no ParaView or Python.
It is developed alongside [pycatalyticFoam](https://github.com/wakamiya0315/pycatalyticFoam) (catalytic reacting flows) and
works for any solver that writes VTK or OpenFOAM files.

> **Status:** early preview (v0.1.0). The basics of a CFD viewer are in place.

![CFD Viewer showing a cutaway of a 65k-cell reactor mesh with four catalyst spheres](docs/images/mesh-slice.jpg)

## Features

- **Open with a click**: `.vtu` `.vtp` `.vts` `.vtr` `.vti` `.vtm` `.pvd` `.vtk` `.series` `.foam` files open in the viewer.
  For an OpenFOAM case, right-click the case folder (or any file in it) and choose **Open in CFD Viewer**.
- **3D view**: rotate, pan and zoom; views along ±X/±Y/±Z; perspective or parallel projection; axes triad.
  Two-dimensional and axisymmetric cases (one cell thick) open looking along the thin direction, in parallel projection,
  with their walls, inlets and outlets drawn as colored lines.
- **Color by field**: cell or point data, vector magnitude or components, 8 color maps (Turbo, Viridis, Plasma, Inferno,
  Cool to Warm, Jet, Blue-White-Red, Grayscale), automatic or fixed range, log scale, color legend with units
  (from OpenFOAM dimensions).
- **Parts and patches**: show or hide each part and boundary patch (double-click a patch to show only that one), or
  make it see-through (click its color box). Meshes without fields are colored by patch. When a 3D case has surfaces
  inside others, such as particles in a packed bed, the outer patches start see-through.
- **Mesh display**: surface, surface with edges, or wireframe. Edges are the real polygon edges of the cells
  (no triangulation diagonals).
- **Slice**: a plane normal to X, Y or Z cuts all volume cells; the boundary surface can be clipped at the plane to look inside.
- **Vectors**: arrows of a vector field such as `U` (on the slice in 3D, in every cell in 2D), and streamlines started
  from the inflow boundary or from the slice plane. Streamlines follow the flow cell by cell, so they also work
  on unstructured meshes such as the tetrahedral mesh of a packed bed. Both are white or black so that they stand out, or colored like the surfaces.
- **Time steps**: OpenFOAM time folders, numbered VTK files (`cells_0.5.vtu`, `cells_1.vtu`, ...), `.pvd` and `.series`
  collections. Step with the slider, the buttons, or the ←/→ keys, or play them. Time steps that a running solver writes
  appear by themselves.
- **Probe**: click the surface or the slice to read the position, face, cell and value.
- **Export**: save the view as PNG (at the screen resolution or 2× / 4×, optionally with a transparent background,
  always with the color legend), copy it to the clipboard, or save the data of the time step as CSV: one row per cell,
  per boundary face, or per cell on the slice, with the shown field or all fields.
- **Large meshes**: tested up to 4 million cells (see [Large meshes](#large-meshes)).
- **Remote**: the extension runs on the machine that holds the files (a workspace extension), so it is meant to work
  over Remote-SSH, WSL and dev containers (not tested yet).

## Supported data

| Format | Details |
|---|---|
| OpenFOAM | Reconstructed cases: `constant/polyMesh` and time folders; ASCII and binary; `.gz` files; 32/64-bit labels and scalars. `vol*Field` (scalar, vector, tensors). Cases with a mesh but no time folders open as a mesh. |
| VTK XML | `.vtu` `.vtp` `.vts` `.vtr` `.vti`: ascii, inline binary, appended (raw or base64), zlib compression, UInt32/UInt64 headers, little- and big-endian, several pieces, polyhedral cells (both the VTK < 9.4 and ≥ 9.4 layouts). |
| Collections | `.pvd` (time steps and parts), `.vtm` multiblock (one part per block), `.series` (ParaView file series), numbered files in one folder. |
| Legacy VTK | `.vtk` ASCII and BINARY up to version 5.1: unstructured grid, poly data, structured points, structured grid, rectilinear grid. |

Boundary values of OpenFOAM fields are shown on the patches: the patch `value` entry where there is one, zero on `noSlip`
walls, and the adjacent cell value elsewhere (for example `zeroGradient`).

Not supported yet: decomposed OpenFOAM cases (run `reconstructPar` first), OpenFOAM point and surface fields, zones and
Lagrangian data, LZ4/LZMA-compressed VTK files. Higher-order VTK cells are drawn by their corner points; line and vertex
cells are not drawn.

## pycatalyticFoam results

![H2O mass fraction (log scale) in a pycatalyticFoam channel run with a catalytic top wall](docs/images/channel-h2o.jpg)

| pycatalyticFoam output | How to open it |
|---|---|
| A run in OpenFOAM layout (`solver.run()` with a `case_dir`, `solver.write()`) | Click `reactor.foam` in the case folder, or right-click the folder → **Open in CFD Viewer**. All time steps are available. |
| `result.write_vtk(dir)` → `cells_<t>.vtu` and `catalyst_<t>.vtp` | Click `cells_<t>.vtu`. The `catalyst_<t>.vtp` file with the same time is loaded as a second part, so gas-phase fields and surface coverages are in one view. |
| Generated reactors (`Reactor.channel`, `tube`, `monolith`, `sphere`, `packed_bed` → `.write(dir)`) | Click `reactor.foam` (or open the folder) to inspect the mesh and its patches, including the catalytic walls. |

![A packed bed with Pt (silver), Rh (teal) and Pd (light cyan) catalyst particles inside a see-through tube](docs/images/packed-bed-catalysts.jpg)

**Catalyst types.** pycatalyticFoam writes one patch per catalyst mechanism (`catalyst`, or `catalyst_<name>` when there
are several, for example from `set_catalysts`, `set_particle_catalysts`, `set_channel_catalysts` or `mix_catalysts`) and
puts inert walls in `walls`. With **Solid color** each of these patches has its own color, shown next to its name in the
Parts list. A catalyst patch named after an element (`catalyst_Pt`, `catalyst_Rh`, `catalyst_Ni`, ...) gets that element's
Jmol color (Pt silver, Rh teal, Ni green, Cu copper, Au gold, ...); when two of them would look alike (Rh and Pd are both
teal in Jmol) the later one is made lighter or darker, and the other patches take colors that are clearly different.
In a packed bed or a sphere reactor the vessel starts see-through, so the particles show in their catalyst colors;
inert particles belong to `walls` and are see-through with the vessel (click the color box of `walls` to make it solid).
The `catalyst_<t>.vtp` file of `write_vtk` holds all catalytic faces in one surface without their type, so use the
OpenFOAM layout to see the types.

**Surface coverages** such as `H(s)` are stored on the catalytic wall patches; inside the domain the field is uniform.
The viewer colors the patches with these wall values and tells you which patches carry them. In 2D and axisymmetric
cases the walls are seen edge-on, so they are drawn as thick lines in the same colors.

These outputs were checked against VTK's own OpenFOAM and XML readers (cell and point counts, patch sizes, the range of
every field inside the domain and on every patch): a 2D channel run with gas and surface chemistry (33 fields) and every
reactor shape of `pycatalyticfoam.geometry` with several catalyst types: 2D and 3D channels (also with axial sections),
axisymmetric and 3D tubes (also the half tube with a symmetry plane), 2D and 3D monoliths, spheres in 3D, on the axis
and in a plane, and 2D and 3D packed beds, plus the 65k-cell snappyHexMesh sphere reactor.

![Streamlines and arrows on a slice in a tube (synthetic swirling flow on a pycatalyticFoam tube mesh)](docs/images/streamlines.jpg)

## Large meshes

Measured on an Apple Silicon Mac with structured channels from `Reactor.channel` (ASCII OpenFOAM files):

| Cells | Open in VS Code | Move the slice | Streamlines (40 lines) |
|---|---|---|---|
| 1 million | 3.3 s | 0.04–0.13 s | 0.35 s |
| 4 million (808 MB of files) | 9.2 s | 0.1–0.3 s | 0.8 s |

Only the boundary, the slice, the arrows and the streamlines are drawn, so rotating stays smooth at these sizes. Reading
the 4-million-cell case needs about 1.3 GB of memory in the extension host for a moment; binary OpenFOAM files are read
faster than ASCII ones.

## Using the viewer

| Action | How |
|---|---|
| Rotate | Left drag |
| Zoom | Mouse wheel, two-finger scroll or pinch on a trackpad, or middle drag (speed: `cfdViewer.zoomSpeed`) |
| Pan | Right drag |
| Reset the view | **⟲ Reset** or the `r` key |
| Previous / next time step | ◀ ▶ buttons or the ←/→ keys |
| Read a value | Click on the surface or the slice |
| Show only one patch | Double-click it in the Parts list (**Show all** restores the others) |
| Make a patch see-through | Click its color box in the Parts list |
| Arrows and streamlines | **Vectors** section: pick the field (`U`), tick **Arrows** or **Streamlines**; the sliders set the arrow size and the number of lines |
| Save or copy the picture, save CSV | **Export** section (the **PNG** button in the toolbar saves with the same settings) |

## Settings

| Setting | Default | Description |
|---|---|---|
| `cfdViewer.background` | `theme` | Background of the 3D view: `theme`, `dark`, `light`, `white` or `black`. |
| `cfdViewer.colormap` | `Turbo` | Color map of new views. |
| `cfdViewer.loadCompanionFiles` | `true` | When a numbered VTK file is opened, also load numbered files in the same folder with exactly the same times (such as `catalyst_<t>.vtp`). |
| `cfdViewer.zoomSpeed` | `1` | Speed of zooming with the mouse wheel or a trackpad (2x per about 350 pixels of scrolling at 1). |

## Development

```bash
npm install
npm run build        # bundles out/extension.js and out/webview.js
npm test             # reader tests (VTK files written by VTK itself, synthetic OpenFOAM cases)
npm run package      # builds cfd-viewer-<version>.vsix
```

Press F5 in VS Code to start an Extension Development Host. Other tools:

- `node scripts/inspect.mjs <file or case>` prints what the readers see.
- `npm run preview` serves the webview in a normal browser at `http://localhost:5178/?path=<file or case>`.
- `node scripts/vscode-smoke.mjs <out dir> <file or case>...` opens the data in a separate VS Code instance (throwaway
  profile) and saves a screenshot of each through the extension.
- `test/fixtures/make_fixtures.py` (needs `pyvista`) rewrites the VTK test files and the values VTK reads from them.

### Releasing

1. Raise `version` in `package.json` (`npm version <x.y.z> --no-git-tag-version`) and add a `## <x.y.z>` section to
   `CHANGELOG.md`.
2. Commit, push, then tag and push the tag: `git tag v<x.y.z> && git push origin v<x.y.z>`.

The [Release workflow](.github/workflows/release.yml) then runs the tests, publishes the VSIX to the VS Code
Marketplace and creates the GitHub release with the VSIX and the CHANGELOG section. It signs in to the Marketplace
through the publisher's Trusted Publishing policy (OIDC), so the repository holds no Marketplace token.

## License

MIT
