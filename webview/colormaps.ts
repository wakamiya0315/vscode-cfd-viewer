// Color maps as 256-entry RGB lookup tables (values 0..1, sRGB).

type Stops = [number, number, number][];

const even = (rgb: Stops): [number, [number, number, number]][] =>
  rgb.map((c, i) => [i / (rgb.length - 1), [c[0] / 255, c[1] / 255, c[2] / 255]]);

const STOPS: Record<string, [number, [number, number, number]][]> = {
  Viridis: even([
    [68, 1, 84], [71, 44, 122], [59, 81, 139], [44, 113, 142], [33, 145, 140],
    [39, 173, 129], [92, 200, 99], [170, 220, 50], [253, 231, 37],
  ]),
  Plasma: even([
    [13, 8, 135], [84, 2, 163], [139, 10, 165], [185, 50, 137], [219, 92, 104],
    [244, 136, 73], [254, 188, 43], [240, 249, 33],
  ]),
  Inferno: even([
    [0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66],
    [245, 125, 21], [250, 193, 39], [252, 255, 164],
  ]),
  "Cool to Warm": even([
    [59, 76, 192], [98, 130, 234], [141, 176, 254], [184, 208, 249], [221, 221, 221],
    [245, 196, 173], [244, 154, 123], [222, 96, 77], [180, 4, 38],
  ]),
  Jet: [
    [0, [0, 0, 0.5]], [0.125, [0, 0, 1]], [0.375, [0, 1, 1]], [0.625, [1, 1, 0]], [0.875, [1, 0, 0]], [1, [0.5, 0, 0]],
  ],
  "Blue-White-Red": even([
    [33, 102, 172], [103, 169, 207], [209, 229, 240], [247, 247, 247], [253, 219, 199],
    [239, 138, 98], [178, 24, 43],
  ]),
  Grayscale: [[0, [0, 0, 0]], [1, [1, 1, 1]]],
};

export const COLORMAP_NAMES = ["Turbo", "Viridis", "Plasma", "Inferno", "Cool to Warm", "Jet", "Blue-White-Red", "Grayscale"];

function turbo(x: number): [number, number, number] {
  const c = (v: number) => Math.min(1, Math.max(0, v));
  const r = 0.13572138 + x * (4.6153926 + x * (-42.66032258 + x * (132.13108234 + x * (-152.94239396 + x * 59.28637943))));
  const g = 0.09140261 + x * (2.19418839 + x * (4.84296658 + x * (-14.18503333 + x * (4.27729857 + x * 2.82956604))));
  const b = 0.1066733 + x * (12.64194608 + x * (-60.58204836 + x * (110.36276771 + x * (-89.90310912 + x * 27.34824973))));
  return [c(r), c(g), c(b)];
}

const cache = new Map<string, Float32Array>();

/** 256 x 3 lookup table. */
export function lut(name: string): Float32Array {
  const hit = cache.get(name);
  if (hit) return hit;
  const out = new Float32Array(256 * 3);
  const stops = STOPS[name];
  for (let i = 0; i < 256; i++) {
    const x = i / 255;
    let rgb: [number, number, number];
    if (!stops) rgb = turbo(x);
    else {
      let k = 0;
      while (k < stops.length - 2 && x > stops[k + 1][0]) k++;
      const [x0, c0] = stops[k];
      const [x1, c1] = stops[k + 1];
      const t = x1 > x0 ? Math.min(1, Math.max(0, (x - x0) / (x1 - x0))) : 0;
      rgb = [c0[0] + t * (c1[0] - c0[0]), c0[1] + t * (c1[1] - c0[1]), c0[2] + t * (c1[2] - c0[2])];
    }
    out.set(rgb, i * 3);
  }
  cache.set(name, out);
  return out;
}

/** Distinct colors for patches when no field is shown. */
// Saturated enough to stand apart from each other and from the neutral gray of 2D front and back planes.
export const PATCH_COLORS: [number, number, number][] = [
  [0.33, 0.6, 0.92], [0.95, 0.6, 0.3], [0.42, 0.76, 0.4], [0.88, 0.38, 0.38], [0.7, 0.5, 0.9],
  [0.95, 0.84, 0.3], [0.3, 0.8, 0.8], [0.92, 0.52, 0.78], [0.64, 0.48, 0.34], [0.62, 0.86, 0.28],
  [0.25, 0.38, 0.75], [0.85, 0.72, 0.55],
];
