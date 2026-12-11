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

/** Front and back planes of 2D and axisymmetric cases: a neutral gray, so that the colored boundary lines stand out. */
export const PLANE_COLOR: [number, number, number] = [0.52, 0.54, 0.58];

// Jmol element colors (as in Jmol and most molecular viewers).
const JMOL: Record<string, string> = {
  H: "FFFFFF", He: "D9FFFF", Li: "CC80FF", Be: "C2FF00", B: "FFB5B5", C: "909090", N: "3050F8", O: "FF0D0D",
  F: "90E050", Ne: "B3E3F5", Na: "AB5CF2", Mg: "8AFF00", Al: "BFA6A6", Si: "F0C8A0", P: "FF8000", S: "FFFF30",
  Cl: "1FF01F", Ar: "80D1E3", K: "8F40D4", Ca: "3DFF00", Sc: "E6E6E6", Ti: "BFC2C7", V: "A6A6AB", Cr: "8A99C7",
  Mn: "9C7AC7", Fe: "E06633", Co: "F090A0", Ni: "50D050", Cu: "C88033", Zn: "7D80B0", Ga: "C28F8F", Ge: "668F8F",
  As: "BD80E3", Se: "FFA100", Br: "A62929", Kr: "5CB8D1", Rb: "702EB0", Sr: "00FF00", Y: "94FFFF", Zr: "94E0E0",
  Nb: "73C2C9", Mo: "54B5B5", Tc: "3B9E9E", Ru: "248F8F", Rh: "0A7D8C", Pd: "006985", Ag: "C0C0C0", Cd: "FFD98F",
  In: "A67573", Sn: "668080", Sb: "9E63B5", Te: "D47A00", I: "940094", Xe: "429EB0", Cs: "57178F", Ba: "00C900",
  La: "70D4FF", Ce: "FFFFC7", Pr: "D9FFC7", Nd: "C7FFC7", Pm: "A3FFC7", Sm: "8FFFC7", Eu: "61FFC7", Gd: "45FFC7",
  Tb: "30FFC7", Dy: "1FFFC7", Ho: "00FF9C", Er: "00E675", Tm: "00D452", Yb: "00BF38", Lu: "00AB24", Hf: "4DC2FF",
  Ta: "4DA6FF", W: "2194D6", Re: "267DAB", Os: "266696", Ir: "175487", Pt: "D0D0E0", Au: "FFD123", Hg: "B8B8D0",
  Tl: "A6544D", Pb: "575961", Bi: "9E4FB5",
};

/**
 * Element of a catalyst patch named after it: catalyst_Pt, catalyst_Rh_2, catalyst_PtSn (first element), catalyst_pd.
 * Only patch names that contain "catalyst" are looked at.
 */
export function catalystElement(name: string): string | null {
  const m = /catalyst[_\-.]?(.*)$/i.exec(name);
  if (!m) return null;
  for (const token of m[1].split(/[^A-Za-z0-9]+/)) {
    const sym = /^([A-Z][a-z]?)(?![a-z])/.exec(token)?.[1];
    if (sym && JMOL[sym]) return sym;
    if (token.length > 0 && token.length <= 2 && token === token.toLowerCase()) {
      const s = token[0].toUpperCase() + token.slice(1);
      if (JMOL[s]) return s;
    }
  }
  return null;
}

export function jmolColor(element: string): [number, number, number] | null {
  const hex = JMOL[element];
  if (!hex) return null;
  return [0, 2, 4].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255) as [number, number, number];
}

/**
 * Colors of all patches of a view, in order. Catalyst patches named after an element get its Jmol color (made lighter
 * or darker when it is too close to a color already used, e.g. Rh and Pd), front and back planes of 2D cases a neutral
 * gray, and every other patch the first palette color that is clearly different from those.
 */
export function assignPatchColors(patches: { name: string; type: string }[]): [number, number, number][] {
  const out: ([number, number, number] | null)[] = patches.map(() => null);
  const used: Lab[] = [];
  patches.forEach((p, i) => {
    if (p.type === "empty" || p.type === "wedge") out[i] = PLANE_COLOR;
  });
  if (out.some((c) => c)) used.push(toLab(PLANE_COLOR));
  patches.forEach((p, i) => {
    const el = out[i] ? null : catalystElement(p.name);
    if (!el) return;
    const rgb = jmolColor(el)!;
    const base = toLab(rgb);
    let best = base;
    let shifted = false;
    // Lighter or darker, first towards mid lightness (dark colors are hard to see on a dark background).
    const toMid = base[0] < 60 ? 1 : -1;
    for (const k of [0, 1, 2, -1, 3, -2, -3]) {
      const dl = k * 14 * toMid;
      const c: Lab = [Math.min(95, Math.max(12, base[0] + dl)), base[1], base[2]];
      if (minDist(c, used) >= 22) {
        best = c;
        shifted = dl !== 0;
        break;
      }
    }
    used.push(best);
    out[i] = shifted ? fromLab(best) : rgb;
  });
  // The other patches keep well away from the catalyst colors (a light blue wall next to a light blue Pd catalyst
  // is far apart in numbers but still looks alike), and clearly apart from each other.
  const fixed = used.slice();
  patches.forEach((_, i) => {
    if (out[i]) return;
    let pick = PATCH_COLORS[0];
    let pickDist = -1;
    for (const c of PATCH_COLORS) {
      const lab = toLab(c);
      const d = Math.min(minDist(lab, fixed) - 18, minDist(lab, used));
      if (d >= 22) {
        pick = c;
        break;
      }
      if (d > pickDist) {
        pick = c;
        pickDist = d;
      }
    }
    used.push(toLab(pick));
    out[i] = pick;
  });
  return out as [number, number, number][];
}

type Lab = [number, number, number];

function minDist(c: Lab, used: Lab[]): number {
  let m = Infinity;
  for (const u of used) m = Math.min(m, Math.hypot(c[0] - u[0], c[1] - u[1], c[2] - u[2]));
  return m;
}

// sRGB (0..1) <-> CIE L*a*b* (D65).
function toLab(rgb: [number, number, number]): Lab {
  const lin = rgb.map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  const x = (0.4124 * lin[0] + 0.3576 * lin[1] + 0.1805 * lin[2]) / 0.95047;
  const y = 0.2126 * lin[0] + 0.7152 * lin[1] + 0.0722 * lin[2];
  const z = (0.0193 * lin[0] + 0.1192 * lin[1] + 0.9505 * lin[2]) / 1.08883;
  const f = (t: number) => (t > 216 / 24389 ? Math.cbrt(t) : (24389 / 27 * t + 16) / 116);
  return [116 * f(y) - 16, 500 * (f(x) - f(y)), 200 * (f(y) - f(z))];
}

function fromLab([L, a, b]: Lab): [number, number, number] {
  const fy = (L + 16) / 116;
  const fx = fy + a / 500;
  const fz = fy - b / 200;
  const inv = (t: number) => (t ** 3 > 216 / 24389 ? t ** 3 : (116 * t - 16) / (24389 / 27));
  const x = inv(fx) * 0.95047;
  const y = inv(fy);
  const z = inv(fz) * 1.08883;
  const lin = [3.2406 * x - 1.5372 * y - 0.4986 * z, -0.9689 * x + 1.8758 * y + 0.0415 * z, 0.0557 * x - 0.204 * y + 1.057 * z];
  return lin.map((v) => {
    const c = Math.min(1, Math.max(0, v));
    return c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055;
  }) as [number, number, number];
}
