// Reading and applying .cube LUTs (the Adobe/Resolve text format every grading
// app exports), for the before/after preview on /luts. Pure functions on RGBA
// bytes, so they run the same in a test as on a canvas.

export interface Cube {
  title?: string;
  dims: 1 | 3;
  /** Points per side. */
  size: number;
  /** The input values the table spans (0..1 unless the file says otherwise). */
  min: [number, number, number];
  max: [number, number, number];
  /** RGB triples, red changing fastest: size³ of them for 3D, size for 1D. */
  data: Float32Array;
}

// 65 is the largest in common use; 129 still fits in ~25 MB of floats, and a
// bigger claim is more likely a broken file than a real LUT.
const MAX_3D = 129;
const MAX_1D = 65536;

const numberStart = (c: number) => (c >= 48 && c <= 57) || c === 45 || c === 43 || c === 46; // 0-9 - + .

/** Parses a .cube file; throws with a plain reason when it isn't one. */
export function parseCube(text: string): Cube {
  let title: string | undefined;
  let dims: 0 | 1 | 3 = 0;
  let size = 0;
  let min: [number, number, number] = [0, 0, 0];
  let max: [number, number, number] = [1, 1, 1];
  let data: Float32Array | null = null;
  let n = 0;
  const triple = (parts: string[]) => {
    const v = parts.slice(0, 3).map(Number);
    if (v.length < 3 || !v.every(Number.isFinite)) throw new Error("A line of the table isn't three numbers.");
    return v as [number, number, number];
  };

  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim();
    if (!line || line[0] === "#") continue;
    if (numberStart(line.charCodeAt(0))) {
      if (!data) throw new Error("The table starts before the file says its size.");
      if (n >= data.length) throw new Error("The table has more points than its size says.");
      const [r, g, b] = triple(line.split(/\s+/));
      data[n++] = r;
      data[n++] = g;
      data[n++] = b;
      continue;
    }
    const [key, ...rest] = line.split(/\s+/);
    switch (key.toUpperCase()) {
      case "TITLE":
        title = line.slice(5).trim().replace(/^"|"$/g, "") || undefined;
        break;
      case "LUT_3D_SIZE":
      case "LUT_1D_SIZE": {
        if (data) throw new Error("The file gives its size twice.");
        dims = key.toUpperCase() === "LUT_3D_SIZE" ? 3 : 1;
        size = Number.parseInt(rest[0] ?? "", 10);
        if (!(size >= 2 && size <= (dims === 3 ? MAX_3D : MAX_1D))) throw new Error(`A size of ${rest[0] ?? "nothing"} isn't one a LUT uses.`);
        data = new Float32Array((dims === 3 ? size ** 3 : size) * 3);
        break;
      }
      case "DOMAIN_MIN":
        min = triple(rest);
        break;
      case "DOMAIN_MAX":
        max = triple(rest);
        break;
      // Resolve's older spelling of the domain: one range for all three channels.
      case "LUT_1D_INPUT_RANGE":
      case "LUT_3D_INPUT_RANGE": {
        const [a, b] = rest.map(Number);
        if (Number.isFinite(a) && Number.isFinite(b)) {
          min = [a, a, a];
          max = [b, b, b];
        }
        break;
      }
      default:
      // Other keywords (some apps add their own) don't change the table.
    }
  }
  if (!data || !dims) throw new Error("This isn't a .cube LUT: it never says LUT_3D_SIZE or LUT_1D_SIZE.");
  if (n < data.length) throw new Error(`The table stops early: ${n / 3} of ${data.length / 3} points.`);
  if (!min.every((v, i) => max[i] > v)) throw new Error("Its DOMAIN_MAX isn't above its DOMAIN_MIN.");
  return { title, dims, size, min, max, data };
}

/** Just the kind and size, from the start of a file, to show on its card without reading the whole table. */
export function cubeHeader(text: string): { dims: 1 | 3; size: number } | null {
  const m = text.match(/^\s*LUT_(1|3)D_SIZE\s+(\d+)/im);
  return m ? { dims: m[1] === "3" ? 3 : 1, size: Number(m[2]) } : null;
}

/**
 * Where each 8-bit input value falls in the table, per channel: the point
 * below it and how far towards the next. Worked out once for the 256 values
 * instead of for every pixel.
 */
function steps(cube: Cube) {
  const last = cube.size - 1;
  return [0, 1, 2].map((c) => {
    const lo = new Int32Array(256);
    const f = new Float32Array(256);
    for (let v = 0; v < 256; v++) {
      const x = Math.min(last, Math.max(0, ((v / 255 - cube.min[c]) / (cube.max[c] - cube.min[c])) * last));
      // Never the last point, so the one above always exists; f reaches 1 at the top instead.
      const i = Math.min(last - 1, Math.floor(x));
      lo[v] = i;
      f[v] = x - i;
    }
    return { lo, f };
  });
}

const to8 = (v: number) => (v <= 0 ? 0 : v >= 1 ? 255 : Math.round(v * 255));

/**
 * The LUT applied to RGBA pixels (alpha kept): trilinear between the eight
 * surrounding points for a 3D table, linear per channel for 1D. Resolve
 * defaults to tetrahedral for 3D, which comes out slightly different in
 * places: this is for judging a look, not for matching a grade exactly.
 */
export function applyCube(src: Uint8ClampedArray, cube: Cube): Uint8ClampedArray {
  const out = new Uint8ClampedArray(src.length);
  const [R, G, B] = steps(cube);
  const d = cube.data;
  if (cube.dims === 1) {
    for (let p = 0; p < src.length; p += 4) {
      for (let c = 0; c < 3; c++) {
        const s = c === 0 ? R : c === 1 ? G : B;
        const v = src[p + c];
        const i = s.lo[v] * 3 + c;
        out[p + c] = to8(d[i] + (d[i + 3] - d[i]) * s.f[v]);
      }
      out[p + 3] = src[p + 3];
    }
    return out;
  }
  const N = cube.size;
  // Strides through the table for one step in red, green and blue.
  const dr = 3;
  const dg = 3 * N;
  const db = 3 * N * N;
  for (let p = 0; p < src.length; p += 4) {
    const r = src[p];
    const g = src[p + 1];
    const b = src[p + 2];
    const fr = R.f[r];
    const fg = G.f[g];
    const fb = B.f[b];
    const base = R.lo[r] * dr + G.lo[g] * dg + B.lo[b] * db;
    for (let c = 0; c < 3; c++) {
      const i = base + c;
      const c00 = d[i] + (d[i + dr] - d[i]) * fr;
      const c10 = d[i + dg] + (d[i + dg + dr] - d[i + dg]) * fr;
      const c01 = d[i + db] + (d[i + db + dr] - d[i + db]) * fr;
      const c11 = d[i + db + dg] + (d[i + db + dg + dr] - d[i + db + dg]) * fr;
      const c0 = c00 + (c10 - c00) * fg;
      const c1 = c01 + (c11 - c01) * fg;
      out[p + c] = to8(c0 + (c1 - c0) * fb);
    }
    out[p + 3] = src[p + 3];
  }
  return out;
}
