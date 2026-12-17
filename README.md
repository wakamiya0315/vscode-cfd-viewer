# CFD Viewer

View CFD results and meshes in 3D inside VS Code. It opens VTK and OpenFOAM data directly and needs no ParaView or Python.
It is developed alongside [pycatalyticFoam](https://github.com/ishikawa-group/pycatalyticFoam) (catalytic reacting flows) and
works for any solver that writes VTK or OpenFOAM files.

> **Status:** early preview.

![CFD Viewer showing a cutaway of a 65k-cell reactor mesh with four catalyst spheres](docs/images/mesh-slice.jpg)

## Installation

- In VS Code, open the Extensions view (`Ctrl+Shift+X`, on macOS `⇧⌘X`), search for **CFD Viewer** and click **Install**,
  or install it from the [VS Code Marketplace](https://marketplace.visualstudio.com/items?itemName=wakamiya0315.cfd-viewer).
- From a terminal: `code --install-extension wakamiya0315.cfd-viewer`

Requires VS Code 1.90 or later.

## Features

- **Open with a click**: `.vtu` `.vtp` `.vts` `.vtr` `.vti` `.vtm` `.pvd` `.vtk` `.series` `.foam` files open in the viewer.
  For an OpenFOAM case, right-click the case folder (or any file in it) and choose **Open in CFD Viewer**.
- **3D view**: rotate, pan and zoom; views along ±X/±Y/±Z; perspective or parallel projection. 2D and axisymmetric
  cases open looking along the thin direction, with their walls, inlets and outlets drawn as colored lines.
- **Color by field**: cell or point data, vector magnitude or components, 8 color maps, automatic, fixed or log range,
  and a color legend with units.
- **Parts and patches**: show, hide or make see-through each part and boundary patch. Meshes without fields are colored
  by patch.
- **Mesh display**: surface, surface with edges, or wireframe.
- **Slice**: a plane normal to X, Y or Z through the cells, optionally clipping the boundary to look inside.
- **Vectors**: arrows of a vector field such as `U`, and streamlines from the inlet or from the slice plane.
- **Time steps**: OpenFOAM time folders, numbered VTK files, `.pvd` and `.series`; step through them or play them.
  Time steps that a running solver writes appear by themselves.
- **Probe**: click the surface or the slice to read the position, cell and value.
- **Export**: PNG (up to 4× the screen resolution, optionally with a transparent background), copy to the clipboard, or
  CSV of the cells, the boundary faces or the slice.

![Streamlines and arrows on a slice in a tube (synthetic swirling flow on a pycatalyticFoam tube mesh)](docs/images/streamlines.jpg)

## Supported data

| Format | Details |
|---|---|
| OpenFOAM | Reconstructed cases (`constant/polyMesh` and time folders), ASCII or binary, `.gz` files. `vol*Field` fields, with their boundary values on the patches. A case without time folders opens as a mesh. |
| VTK XML | `.vtu` `.vtp` `.vts` `.vtr` `.vti`: ascii, binary, appended and zlib-compressed data, polyhedral cells. |
| Collections | `.pvd`, `.vtm` (multiblock), `.series`, and numbered files in one folder. |
| Legacy VTK | `.vtk` ASCII and binary, up to version 5.1. |

Not supported yet: decomposed OpenFOAM cases (run `reconstructPar` first), OpenFOAM point and surface fields, Lagrangian
data, and LZ4/LZMA-compressed VTK files.

## pycatalyticFoam results

![H2O mass fraction (log scale) in a pycatalyticFoam channel run with a catalytic top wall](docs/images/channel-h2o.jpg)

| pycatalyticFoam output | How to open it |
|---|---|
| A run in OpenFOAM layout (`solver.run()` with a `case_dir`, `solver.write()`) | Click `reactor.foam` in the case folder, or right-click the folder → **Open in CFD Viewer**. All time steps are available. |
| `result.write_vtk(dir)` → `cells_<t>.vtu` and `catalyst_<t>.vtp` | Click `cells_<t>.vtu`. The `catalyst_<t>.vtp` file with the same time is loaded as a second part, so gas-phase fields and surface coverages are in one view. |
| Generated reactors (`Reactor.channel`, `tube`, `monolith`, `sphere`, `packed_bed` → `.write(dir)`) | Click `reactor.foam` (or open the folder) to inspect the mesh and its patches, including the catalytic walls. |

![A packed bed with Pt (silver), Rh (teal) and Pd (light cyan) catalyst particles inside a see-through tube](docs/images/packed-bed-catalysts.jpg)

**Catalyst types.** Each catalyst mechanism has its own patch (`catalyst`, or `catalyst_<name>` when there are several),
and inert walls are in `walls`. With **Solid color** each patch has its own color; a patch named after an element
(`catalyst_Pt`, `catalyst_Rh`, ...) gets that element's Jmol color, kept distinct from the other patches. In packed beds
and sphere reactors the vessel starts see-through so that the particles show. The `catalyst_<t>.vtp` file of `write_vtk`
does not keep the catalyst type; open the OpenFOAM layout to see it.

**Surface coverages** such as `H(s)` are stored on the catalytic wall patches, and the viewer colors those patches with
them (in 2D cases, the colored wall lines).

## Using the viewer

| Action | How |
|---|---|
| Rotate | Left drag |
| Zoom | Mouse wheel, two-finger scroll or pinch on a trackpad, or middle drag |
| Pan | Right drag |
| Reset the view | **⟲ Reset** or the `r` key |
| Previous / next time step | ◀ ▶ buttons or the ←/→ keys |
| Read a value | Click on the surface or the slice |
| Show only one patch | Double-click it in the Parts list (**Show all** restores the others) |
| Make a patch see-through | Click its color box in the Parts list |
| Arrows and streamlines | **Vectors** section: pick the field (`U`), tick **Arrows** or **Streamlines** |
| Save or copy the picture, save CSV | **Export** section |

## Settings

| Setting | Default | Description |
|---|---|---|
| `cfdViewer.background` | `theme` | Background of the 3D view: `theme`, `dark`, `light`, `white` or `black`. |
| `cfdViewer.colormap` | `Turbo` | Color map of new views. |
| `cfdViewer.loadCompanionFiles` | `true` | When a numbered VTK file is opened, also load numbered files in the same folder with exactly the same times (such as `catalyst_<t>.vtp`). |
| `cfdViewer.zoomSpeed` | `1` | Speed of zooming with the mouse wheel or a trackpad. |

## Development

See [CONTRIBUTING.md](CONTRIBUTING.md) for building, testing and releasing.

## License

[MIT](LICENSE)
