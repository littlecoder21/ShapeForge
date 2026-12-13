import { clamp, curlNoise, DEG, fbm, hash2, lerp, mulberry32, TAU } from './math';
import type { PatternConfig, PatternInfo, PatternType } from './types';
import type { PointWarp } from './warp';

/* ═══════════ Pattern engine ═══════════
 * Decides WHERE halftone elements go. It knows nothing about shapes, colours or tone mapping: it returns a set of
 * points, each with the local spacing ("pitch"), a local direction and a stable random rank. Spacing is expressed only
 * through the pattern controls, so changing it can never alter dot size, opacity or contrast.
 */

export interface PointSet {
  n: number;
  x: Float32Array; y: Float32Array;
  /** typical distance to the neighbours: the cell size used to fit dots without overlap */
  pitch: Float32Array;
  /** local direction in radians (lattice angle, spoke direction, flow tangent …) */
  ang: Float32Array;
  /** 0…1 position along the pattern (row / ring / arm index) */
  u: Float32Array;
  /** stable random 0…1 per element, used for density culling and per-element variation */
  rank: Float32Array;
  capped: boolean;
  /** the spacing multiplier that had to be applied to stay under the element cap (1 = none) */
  inflate: number;
  /** index of the first infill point (finer dots that only appear where the density engine asks for more than 1) */
  infill?: number;
}

export interface PatternContext {
  W: number; H: number; maxElements: number;
  /** 0…1 "how much ink" at a position — drives density for the tone-following distributions */
  weight?: (x: number, y: number) => number;
  /** vector at a position, for the vector-field pattern */
  flow?: (x: number, y: number) => [number, number];
  /** warp applied to every generated point (pattern-independent) */
  warp?: PointWarp | null;
}

class Builder {
  x: number[] = []; y: number[] = []; p: number[] = []; a: number[] = []; u: number[] = [];
  /** optional explicit rank per point (progressive patterns rank by insertion order); otherwise ranks are hashed */
  rk: number[] = [];
  constructor(readonly cap: number) {}
  get full() { return this.x.length >= this.cap; }
  push(x: number, y: number, pitch: number, ang = 0, u = 0) {
    if (this.x.length >= this.cap || !Number.isFinite(x) || !Number.isFinite(y)) return;
    this.x.push(x); this.y.push(y); this.p.push(pitch); this.a.push(ang); this.u.push(u);
  }
}

const SQ3 = Math.sqrt(3);
const lbl = (o: PatternInfo['labels']) => o;

export const PATTERN_INFO: Record<PatternType, PatternInfo> = {
  square: { label: 'Square grid', group: 'Grid', blurb: 'Classic square screen. Rotate it for the traditional 45° print angle.', params: ['spacingX', 'rotation', 'subdivision'] },
  rect: { label: 'Rectangular grid', group: 'Grid', blurb: 'Independent horizontal and vertical spacing.', params: ['spacingX', 'spacingY', 'rotation', 'subdivision'] },
  rotated: { label: 'Rotated / skewed grid', group: 'Grid', blurb: 'A square grid sheared by the skew angle.', params: ['spacingX', 'rotation', 'skew', 'subdivision'] },
  staggered: { label: 'Staggered grid', group: 'Grid', blurb: 'Rows shifted against each other by the stagger amount.', params: ['spacingX', 'spacingY', 'rotation', 'stagger', 'subdivision'] },
  hex: { label: 'Hexagonal grid', group: 'Grid', blurb: 'Close-packed hexagonal lattice.', params: ['spacingX', 'rotation', 'subdivision'] },
  diamond: { label: 'Diamond grid', group: 'Grid', blurb: 'Checkerboard lattice: dots sit on the diagonals of a rectangular grid.', params: ['spacingX', 'spacingY', 'rotation', 'subdivision'] },
  isometric: { label: 'Isometric grid', group: 'Grid', blurb: 'Honeycomb vertices — an isometric / triangular-cell lattice with every third point open.', params: ['spacingX', 'rotation', 'subdivision'] },
  radial: { label: 'Radial', group: 'Radial', blurb: 'Fixed number of spokes from the origin.', params: ['spacingX', 'arms', 'rotation', 'phase'], labels: lbl({ spacingX: 'Ring spacing', arms: 'Spokes' }) },
  concentric: { label: 'Concentric rings', group: 'Radial', blurb: 'Rings with an even dot spacing along each ring.', params: ['spacingX', 'spacingY', 'stagger', 'phase'], labels: lbl({ spacingX: 'Ring spacing', spacingY: 'Dot spacing on ring' }) },
  spiral: { label: 'Spiral', group: 'Radial', blurb: 'Archimedean spiral arms.', params: ['spacingX', 'spacingY', 'arms', 'rotation'], labels: lbl({ spacingX: 'Arm spacing', spacingY: 'Dot spacing along arm', arms: 'Arms' }) },
  'double-spiral': { label: 'Double spiral', group: 'Radial', blurb: 'Two spirals winding in opposite directions.', params: ['spacingX', 'spacingY', 'rotation'], labels: lbl({ spacingX: 'Arm spacing', spacingY: 'Dot spacing along arm' }) },
  'angular-radial': { label: 'Angular radial', group: 'Radial', blurb: 'Spokes that split in two as the rings grow, keeping the spacing even.', params: ['spacingX', 'arms', 'rotation'], labels: lbl({ spacingX: 'Ring spacing', arms: 'Spokes at centre' }) },
  'expanding-radial': { label: 'Expanding radial', group: 'Radial', blurb: 'Ring spacing grows with distance.', params: ['spacingX', 'arms', 'twist', 'rotation'], labels: lbl({ twist: 'Growth', arms: 'Dots per ring' }) },
  'rotating-radial': { label: 'Rotating radial', group: 'Radial', blurb: 'Each ring is rotated against the previous one.', params: ['spacingX', 'spacingY', 'arms', 'twist'], labels: lbl({ twist: 'Ring rotation', arms: 'Min. dots per ring' }) },
  random: { label: 'Random', group: 'Organic', blurb: 'Uniform random scatter.', params: ['spacingX', 'spacingY'] },
  'weighted-random': { label: 'Weighted random', group: 'Organic', blurb: 'Random scatter that gathers where the source is dark.', params: ['spacingX', 'spacingY', 'bias'], usesTone: true },
  stochastic: { label: 'Stochastic (blue noise)', group: 'Organic', blurb: 'Evenly spaced stipple whose spacing follows the source: dense in the dark, open in the light.', params: ['spacingX', 'bias'], usesTone: true, labels: lbl({ spacingX: 'Base spacing', bias: 'Density contrast' }) },
  clustered: { label: 'Clustered', group: 'Organic', blurb: 'Dots gather in Gaussian clusters.', params: ['spacingX', 'clusters'] },
  'organic-cluster': { label: 'Organic clustering', group: 'Organic', blurb: 'Noise decides where the dots crowd together or spread out.', params: ['spacingX', 'frequency', 'amplitude'], labels: lbl({ frequency: 'Cluster size', amplitude: 'Clumping' }) },
  'noise-dist': { label: 'Noise distribution', group: 'Organic', blurb: 'Dots appear only where a noise field is high.', params: ['spacingX', 'frequency', 'amplitude'], labels: lbl({ frequency: 'Patch size', amplitude: 'Patch contrast' }) },
  cellular: { label: 'Cellular', group: 'Organic', blurb: 'One dot per jittered cell (Worley points).', params: ['spacingX'] },
  voronoi: { label: 'Voronoi (relaxed)', group: 'Organic', blurb: 'Random points relaxed into an even, cell-like arrangement.', params: ['spacingX', 'relax'], labels: lbl({ relax: 'Relaxation passes' }) },
  directional: { label: 'Directional lines', group: 'Flow', blurb: 'Parallel rows with a random shift per row.', params: ['spacingX', 'spacingY', 'rotation', 'stagger'], labels: lbl({ stagger: 'Row shift' }) },
  wave: { label: 'Wave', group: 'Flow', blurb: 'Rows that ripple like waves.', params: ['spacingX', 'spacingY', 'rotation', 'frequency', 'amplitude', 'phase', 'twist'], labels: lbl({ twist: 'Phase per row' }) },
  'circular-flow': { label: 'Circular flow', group: 'Flow', blurb: 'Wobbling concentric rings.', params: ['spacingX', 'spacingY', 'frequency', 'amplitude', 'phase', 'twist'], labels: lbl({ spacingX: 'Ring spacing', spacingY: 'Dot spacing', twist: 'Phase per ring' }) },
  vortex: { label: 'Vortex', group: 'Flow', blurb: 'Logarithmic spiral arms that tighten toward the centre.', params: ['spacingX', 'spacingY', 'arms', 'twist'], labels: lbl({ twist: 'Swirl' }) },
  'flow-field': { label: 'Flow field', group: 'Flow', blurb: 'Dots along streamlines of a curl-noise flow.', params: ['spacingX', 'spacingY', 'frequency', 'twist'], labels: lbl({ frequency: 'Flow scale', twist: 'Swirl' }) },
  'curved-flow': { label: 'Curved flow', group: 'Flow', blurb: 'Rows bent into arcs.', params: ['spacingX', 'spacingY', 'rotation', 'curvature'] },
  'vector-field': { label: 'Vector field (from Fields)', group: 'Flow', blurb: 'Dots follow the vectors of the layer\'s fields (vortex, flow, vector, attraction …).', params: ['spacingX', 'spacingY', 'rotation'], labels: lbl({ rotation: 'Base direction' }) },
  'noise-flow': { label: 'Noise flow', group: 'Flow', blurb: 'Streamlines whose direction is steered by smooth noise.', params: ['spacingX', 'spacingY', 'frequency', 'twist', 'rotation'], labels: lbl({ frequency: 'Noise scale', twist: 'Steering' }) },
  nested: { label: 'Nested rosettes', group: 'Experimental', blurb: 'A coarse grid of small concentric rosettes.', params: ['spacingX', 'iterations', 'rotation'], labels: lbl({ iterations: 'Rings per rosette' }) },
  'dual-grid': { label: 'Dual grids', group: 'Experimental', blurb: 'Two grids at different angles and scales laid over each other.', params: ['spacingX', 'rotation', 'dualAngle', 'dualScale'] },
  interference: { label: 'Interference', group: 'Experimental', blurb: 'Dots kept only where two ring systems reinforce each other (moiré).', params: ['spacingX', 'frequency', 'dualAngle', 'curvature'], labels: lbl({ frequency: 'Ring period (× spacing)', dualAngle: 'Second centre direction', curvature: 'Threshold' }) },
  symmetry: { label: 'Symmetrical', group: 'Experimental', blurb: 'A lattice folded into N-fold rotational symmetry.', params: ['spacingX', 'symmetry', 'mirror', 'rotation'] },
  kaleidoscope: { label: 'Kaleidoscope', group: 'Experimental', blurb: 'Random scatter mirrored into a kaleidoscope.', params: ['spacingX', 'symmetry', 'rotation'] },
  fractal: { label: 'Fractal (Sierpiński carpet)', group: 'Experimental', blurb: 'A self-similar carpet of dots.', params: ['spacingX', 'iterations', 'rotation'], labels: lbl({ iterations: 'Recursion depth' }) },
  'multi-axis': { label: 'Multi-axis', group: 'Experimental', blurb: 'Several line lattices at evenly spread angles.', params: ['spacingX', 'spacingY', 'axes', 'rotation'] },
  hybrid: { label: 'Hybrid', group: 'Experimental', blurb: 'Two patterns blended through a noise mask.', params: ['spacingX', 'hybrid', 'rotation'] },
  poisson: { label: 'Poisson disk (blue noise)', group: 'Organic', blurb: 'Even, natural scatter: every dot keeps a minimum distance from all the others, so nothing clumps or touches.', params: ['spacingX', 'minDistance'] },
  'lloyd-weighted': { label: 'Relaxed stipple (weighted Lloyd)', group: 'Organic', blurb: 'Dots migrate toward the dark parts of the source and settle into an even stipple. More passes = smoother.', params: ['spacingX', 'bias', 'relax'], usesTone: true, labels: lbl({ spacingX: 'Base spacing', bias: 'Density contrast', relax: 'Relaxation passes' }) },
  progressive: { label: 'Progressive blue noise', group: 'Organic', blurb: 'Dots are placed one at a time, each as far from the others as possible — lowering Density removes dots evenly, never in clumps.', params: ['spacingX'] },
  quadtree: { label: 'Adaptive quadtree', group: 'Grid', blurb: 'A grid that subdivides where the source is dark: big cells in the light, fine cells in the detail.', params: ['spacingX', 'iterations', 'bias', 'rotation'], usesTone: true, labels: lbl({ spacingX: 'Finest cell', iterations: 'Subdivision levels', bias: 'Subdivide more / less' }) },
};

/** Values that make a freshly selected pattern type look right (applied by the UI when the type changes). */
export const PATTERN_TYPE_DEFAULTS: Partial<Record<PatternType, Partial<PatternConfig>>> = {
  radial: { arms: 24, rotation: 0 }, concentric: { rotation: 0, stagger: 0.5 }, spiral: { arms: 2, rotation: 0 }, 'double-spiral': { rotation: 0 },
  'angular-radial': { arms: 8, rotation: 0 }, 'expanding-radial': { arms: 18, twist: 0.4, rotation: 0 }, 'rotating-radial': { arms: 8, twist: 0.5, rotation: 0 },
  wave: { rotation: 0, frequency: 3, amplitude: 12, twist: 0.06 }, 'circular-flow': { frequency: 5, amplitude: 14, twist: 0.4 }, vortex: { arms: 14, twist: 0.8 },
  'flow-field': { frequency: 2.5, twist: 0.5, rotation: 0 }, 'curved-flow': { rotation: 0, curvature: 0.5 }, 'noise-flow': { frequency: 3, twist: 0.5, rotation: 0 },
  directional: { rotation: 0, stagger: 0.5 }, nested: { iterations: 3, rotation: 0 }, 'dual-grid': { rotation: 15, dualAngle: 30, dualScale: 1.4 }, interference: { frequency: 3, curvature: 0.1, rotation: 0 },
  symmetry: { symmetry: 6, mirror: true, rotation: 0 }, kaleidoscope: { symmetry: 8, rotation: 0 }, fractal: { iterations: 3, rotation: 0 }, 'multi-axis': { axes: 3, rotation: 0 },
  hex: { rotation: 0 }, isometric: { rotation: 0 }, staggered: { rotation: 0 }, diamond: { rotation: 0 }, rotated: { rotation: 30, skew: 12 },
  stochastic: { spacingX: 7, bias: 0.6, rotation: 0 }, 'weighted-random': { rotation: 0, bias: 0 }, clustered: { clusters: 36, rotation: 0 }, 'organic-cluster': { frequency: 3, amplitude: 60, rotation: 0 },
  'noise-dist': { frequency: 4, amplitude: 60, rotation: 0 }, voronoi: { relax: 2, rotation: 0 }, cellular: { rotation: 0 }, random: { rotation: 0 },
  poisson: { spacingX: 14, rotation: 0 }, 'lloyd-weighted': { spacingX: 8, bias: 0.5, relax: 3, rotation: 0 }, progressive: { spacingX: 10, rotation: 0 }, quadtree: { spacingX: 7, iterations: 3, bias: 0, rotation: 0 },
};

/* ───────────── geometry helpers ───────────── */

interface Frame { ox: number; oy: number; cos: number; sin: number; W: number; H: number }
const toWorld = (f: Frame, lx: number, ly: number): [number, number] => [f.ox + lx * f.cos - ly * f.sin, f.oy + lx * f.sin + ly * f.cos];
/** bounding box of the canvas (grown by `margin`) in the local, un-rotated lattice frame */
function localBounds(f: Frame, margin: number): { x0: number; x1: number; y0: number; y1: number } {
  const xs: number[] = [], ys: number[] = [];
  for (const [cx, cy] of [[0, 0], [f.W, 0], [f.W, f.H], [0, f.H]]) {
    const dx = cx - f.ox, dy = cy - f.oy;
    xs.push(dx * f.cos + dy * f.sin); ys.push(-dx * f.sin + dy * f.cos);
  }
  return { x0: Math.min(...xs) - margin, x1: Math.max(...xs) + margin, y0: Math.min(...ys) - margin, y1: Math.max(...ys) + margin };
}
const maxRadius = (f: Frame) => Math.max(...[[0, 0], [f.W, 0], [f.W, f.H], [0, f.H]].map(([x, y]) => Math.hypot(x - f.ox, y - f.oy)));

/* ───────────── lattices ───────────── */

/** `cull` ≥ 0 drops lattice points further than that from the frame. A rotated lattice is walked over the bounding box of the canvas, so without this
 *  the corners that can never be seen would use up the element cap and a dense 45° screen would be cut off along a diagonal. */
function lattice(pb: Builder, f: Frame, sx: number, sy: number, mode: 'grid' | 'stagger' | 'diamond' | 'iso', cfg: PatternConfig, rowShift: number, tagU = 0, cull = -1) {
  const b = localBounds(f, Math.max(sx, sy) * 2 + Math.abs(Math.tan(cfg.skew * DEG)) * (f.W + f.H));
  const tanSkew = Math.tan(cfg.skew * DEG);
  const j0 = Math.floor(b.y0 / sy) - 1, j1 = Math.ceil(b.y1 / sy) + 1;
  const pitch = mode === 'diamond' ? Math.hypot(sx, sy) : mode === 'iso' ? sx : Math.min(sx, sy);
  const ang = Math.atan2(f.sin, f.cos);
  for (let j = j0; j <= j1 && !pb.full; j++) {
    const shift = mode === 'stagger' ? (j & 1 ? rowShift * sx : 0) : mode === 'iso' ? (j & 1 ? sx / 2 : 0) : 0;
    const i0 = Math.floor((b.x0 - shift - j * sy * tanSkew) / sx) - 1, i1 = Math.ceil((b.x1 - shift - j * sy * tanSkew) / sx) + 1;
    for (let i = i0; i <= i1 && !pb.full; i++) {
      if (mode === 'diamond' && ((i + j) & 1)) continue;
      if (mode === 'iso') {
        // honeycomb vertices of a triangular lattice: drop every third point (axial coordinates)
        const q = i - Math.floor(j / 2);
        if ((((q - j) % 3) + 3) % 3 === 0) continue;
      }
      const lx = i * sx + shift + j * sy * tanSkew, ly = j * sy;
      const [x, y] = toWorld(f, lx, ly);
      if (cull >= 0 && (x < -cull || x > f.W + cull || y < -cull || y > f.H + cull)) continue;
      pb.push(x, y, pitch, ang, tagU || (ly - b.y0) / Math.max(1, b.y1 - b.y0));
    }
  }
}

/* ───────────── radial family ───────────── */

function ring(pb: Builder, f: Frame, r: number, count: number, theta0: number, pitch: number, u: number) {
  for (let k = 0; k < count && !pb.full; k++) {
    const th = theta0 + (k / count) * TAU;
    pb.push(f.ox + Math.cos(th) * r, f.oy + Math.sin(th) * r, pitch, th + Math.PI / 2, u);
  }
}
function spiralArm(pb: Builder, f: Frame, turnSpacing: number, arcStep: number, theta0: number, dir: number, R: number) {
  const a = turnSpacing / TAU;
  let th = 0, r = 0;
  while (r < R && !pb.full) {
    r = a * th;
    const phi = theta0 + dir * th;
    pb.push(f.ox + Math.cos(phi) * r, f.oy + Math.sin(phi) * r, arcStep, phi + dir * Math.PI / 2, clamp(r / R));
    th += arcStep / Math.max(r, arcStep * 0.6);
  }
}

/* ───────────── stochastic helpers ───────────── */

/** Variable-radius Poisson-disc sampling (Bridson). `radiusAt` returns the local minimum spacing. */
function bridson(pb: Builder, W: number, H: number, rMin: number, rMax: number, radiusAt: (x: number, y: number) => number, rng: () => number, margin: number) {
  const cell = rMin / Math.SQRT2, x0 = -margin, y0 = -margin, w = W + 2 * margin, h = H + 2 * margin;
  const gw = Math.ceil(w / cell), gh = Math.ceil(h / cell);
  if (gw * gh > 6_000_000) return;
  const grid = new Int32Array(gw * gh).fill(-1);
  const px: number[] = [], py: number[] = [], pr: number[] = [];
  const reach = Math.ceil(rMax / cell);
  const active: number[] = [];
  const add = (x: number, y: number) => {
    const r = radiusAt(x, y), id = px.length;
    px.push(x); py.push(y); pr.push(r); active.push(id);
    grid[Math.floor((y - y0) / cell) * gw + Math.floor((x - x0) / cell)] = id;
    pb.push(x, y, r, 0, 0);
  };
  add(x0 + rng() * w, y0 + rng() * h);
  while (active.length && !pb.full) {
    const ai = Math.floor(rng() * active.length), base = active[ai];
    let found = false;
    for (let t = 0; t < 22; t++) {
      const ang = rng() * TAU, bx = px[base], by = py[base];
      const cr = radiusAt(bx + Math.cos(ang) * pr[base] * 1.5, by + Math.sin(ang) * pr[base] * 1.5);
      const dist = cr * (1 + rng());
      const x = bx + Math.cos(ang) * dist, y = by + Math.sin(ang) * dist;
      if (x < x0 || y < y0 || x >= x0 + w || y >= y0 + h) continue;
      const gx = Math.floor((x - x0) / cell), gy = Math.floor((y - y0) / cell);
      const rc = radiusAt(x, y);
      let ok = true;
      for (let j = Math.max(0, gy - reach); j <= Math.min(gh - 1, gy + reach) && ok; j++) {
        for (let i = Math.max(0, gx - reach); i <= Math.min(gw - 1, gx + reach); i++) {
          const id = grid[j * gw + i];
          if (id < 0) continue;
          const d = Math.hypot(px[id] - x, py[id] - y);
          if (d < (rc + pr[id]) * 0.5) { ok = false; break; }
        }
      }
      if (ok) { add(x, y); found = true; break; }
    }
    if (!found) { active[ai] = active[active.length - 1]; active.pop(); }
  }
}

/** Lloyd relaxation: move each point to the centroid of its Voronoi cell (estimated on a sample grid). */
function lloyd(xs: number[], ys: number[], W: number, H: number, passes: number) {
  const n = xs.length;
  if (n < 3) return;
  const cs = Math.max(4, Math.sqrt((W * H) / n) * 1.2), gw = Math.ceil(W / cs) + 1, gh = Math.ceil(H / cs) + 1;
  const step = Math.max(2, Math.sqrt((W * H) / n) / 3.2);
  for (let pass = 0; pass < passes; pass++) {
    const cells: number[][] = Array.from({ length: gw * gh }, () => []);
    for (let i = 0; i < n; i++) {
      const gx = clamp(Math.floor(xs[i] / cs), 0, gw - 1), gy = clamp(Math.floor(ys[i] / cs), 0, gh - 1);
      cells[gy * gw + gx].push(i);
    }
    const sx = new Float64Array(n), sy = new Float64Array(n), cnt = new Int32Array(n);
    for (let y = step / 2; y < H; y += step) for (let x = step / 2; x < W; x += step) {
      const gx = clamp(Math.floor(x / cs), 0, gw - 1), gy = clamp(Math.floor(y / cs), 0, gh - 1);
      let best = -1, bd = Infinity;
      for (let ring = 1; ring <= 3 && best < 0; ring++) {
        for (let j = Math.max(0, gy - ring); j <= Math.min(gh - 1, gy + ring); j++) for (let i = Math.max(0, gx - ring); i <= Math.min(gw - 1, gx + ring); i++) {
          for (const id of cells[j * gw + i]) { const d = (xs[id] - x) ** 2 + (ys[id] - y) ** 2; if (d < bd) { bd = d; best = id; } }
        }
      }
      if (best >= 0) { sx[best] += x; sy[best] += y; cnt[best]++; }
    }
    for (let i = 0; i < n; i++) if (cnt[i] > 0) { xs[i] = lerp(xs[i], sx[i] / cnt[i], 0.9); ys[i] = lerp(ys[i], sy[i] / cnt[i], 0.9); }
  }
}


/** Weighted Lloyd relaxation: every point moves to the weight-centroid of its Voronoi cell, so dots settle evenly while
 *  gathering where the weight is high. Weights are sampled once on a grid (sampling the source is the expensive part). */
function lloydWeighted(xs: number[], ys: number[], W: number, H: number, margin: number, passes: number, weight: ((x: number, y: number) => number) | undefined, expo: number) {
  const n = xs.length;
  if (n < 3) return;
  const x0 = -margin, y0 = -margin, w = W + 2 * margin, h = H + 2 * margin;
  const avg = Math.sqrt((w * h) / n), cs = Math.max(4, avg * 1.2), gw = Math.ceil(w / cs) + 1, gh = Math.ceil(h / cs) + 1;
  let step = Math.max(2, avg / 3);
  while ((w / step) * (h / step) > 360000) step *= 1.25;
  const nx = Math.ceil(w / step), ny = Math.ceil(h / step), sw = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) sw[j * nx + i] = weight ? Math.pow(Math.max(0.03, clamp(weight(x0 + (i + 0.5) * step, y0 + (j + 0.5) * step))), expo) : 1;
  const head = new Int32Array(gw * gh), next = new Int32Array(n), accX = new Float64Array(n), accY = new Float64Array(n), accW = new Float64Array(n);
  for (let pass = 0; pass < passes; pass++) {
    head.fill(-1); accX.fill(0); accY.fill(0); accW.fill(0);
    for (let i = 0; i < n; i++) {
      const gx = clamp(Math.floor((xs[i] - x0) / cs), 0, gw - 1), gy = clamp(Math.floor((ys[i] - y0) / cs), 0, gh - 1), k = gy * gw + gx;
      next[i] = head[k]; head[k] = i;
    }
    for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
      const x = x0 + (i + 0.5) * step, y = y0 + (j + 0.5) * step, gx = clamp(Math.floor((x - x0) / cs), 0, gw - 1), gy = clamp(Math.floor((y - y0) / cs), 0, gh - 1);
      let best = -1, bd = Infinity;
      for (let ring = 1; ring <= 3 && best < 0; ring++) {
        for (let cj = Math.max(0, gy - ring); cj <= Math.min(gh - 1, gy + ring); cj++) for (let ci = Math.max(0, gx - ring); ci <= Math.min(gw - 1, gx + ring); ci++) {
          for (let id = head[cj * gw + ci]; id >= 0; id = next[id]) { const d = (xs[id] - x) ** 2 + (ys[id] - y) ** 2; if (d < bd) { bd = d; best = id; } }
        }
      }
      if (best >= 0) { const wv = sw[j * nx + i]; accX[best] += x * wv; accY[best] += y * wv; accW[best] += wv; }
    }
    for (let i = 0; i < n; i++) if (accW[i] > 0) { xs[i] = lerp(xs[i], accX[i] / accW[i], 0.9); ys[i] = lerp(ys[i], accY[i] / accW[i], 0.9); }
  }
}

/** Mitchell best-candidate sampling: every new point is the candidate farthest from all existing points. Points are
 *  ranked by insertion order, so keeping the first k of them is always an evenly spread (blue-noise) subset. */
function progressive(pb: Builder, W: number, H: number, margin: number, total: number, rng: () => number) {
  const x0 = -margin, y0 = -margin, w = W + 2 * margin, h = H + 2 * margin;
  const avg = Math.sqrt((w * h) / Math.max(1, total)), gw = Math.ceil(w / avg) + 1, gh = Math.ceil(h / avg) + 1;
  if (gw * gh > 4_000_000) return;
  const head = new Int32Array(gw * gh).fill(-1), next = new Int32Array(total), px = new Float64Array(total), py = new Float64Array(total);
  const cand = 10;
  const nearest = (x: number, y: number, count: number): number => {
    const gx = clamp(Math.floor((x - x0) / avg), 0, gw - 1), gy = clamp(Math.floor((y - y0) / avg), 0, gh - 1);
    let best = Infinity;
    for (let ring = 0; ring <= Math.max(gw, gh); ring++) {
      for (let cj = gy - ring; cj <= gy + ring; cj++) {
        if (cj < 0 || cj >= gh) continue;
        const edgeRow = cj === gy - ring || cj === gy + ring;
        for (let ci = gx - ring; ci <= gx + ring; ci += edgeRow ? 1 : Math.max(1, 2 * ring)) {
          if (ci < 0 || ci >= gw) continue;
          for (let id = head[cj * gw + ci]; id >= 0; id = next[id]) { const d = (px[id] - x) ** 2 + (py[id] - y) ** 2; if (d < best) best = d; }
        }
      }
      if (best < Infinity && Math.sqrt(best) <= ring * avg) break;
      if (count === 0) break;
    }
    return best;
  };
  for (let i = 0; i < total && !pb.full; i++) {
    let bx = 0, by = 0, bd = -1;
    for (let c = 0; c < (i === 0 ? 1 : cand); c++) {
      const x = x0 + rng() * w, y = y0 + rng() * h, d = i === 0 ? 1 : nearest(x, y, i);
      if (d > bd) { bd = d; bx = x; by = y; }
    }
    px[i] = bx; py[i] = by;
    const k = clamp(Math.floor((by - y0) / avg), 0, gh - 1) * gw + clamp(Math.floor((bx - x0) / avg), 0, gw - 1);
    next[i] = head[k]; head[k] = i;
    const r = i / total;
    pb.push(bx, by, avg, 0, r); pb.rk.push(r);
  }
}

/** Adaptive quadtree: big cells where the weight is low, subdivided down to `fine` where it is high. One dot per leaf. */
function quadtree(pb: Builder, f: Frame, fine: number, depth: number, margin: number, bias: number, weight: ((x: number, y: number) => number) | undefined) {
  const b = localBounds(f, margin), root = fine * 2 ** depth, ang = Math.atan2(f.sin, f.cos);
  const thr = (L: number) => clamp(((depth - L + 0.5) / (depth + 1)) * 0.9 - bias * 0.2, 0.02, 0.97);
  const wAt = (lx: number, ly: number) => { const [x, y] = toWorld(f, lx, ly); return weight ? clamp(weight(x, y)) : 0.5; };
  const visit = (lx: number, ly: number, size: number, L: number) => {
    if (pb.full) return;
    const q = size / 4, c = size / 2;
    const w = L > 0 ? (wAt(lx + c, ly + c) * 2 + wAt(lx + q, ly + q) + wAt(lx + c + q, ly + q) + wAt(lx + q, ly + c + q) + wAt(lx + c + q, ly + c + q)) / 6 : 0;
    if (L > 0 && w > thr(L)) { const hs = size / 2; visit(lx, ly, hs, L - 1); visit(lx + hs, ly, hs, L - 1); visit(lx, ly + hs, hs, L - 1); visit(lx + hs, ly + hs, hs, L - 1); return; }
    const [x, y] = toWorld(f, lx + c, ly + c);
    pb.push(x, y, size, ang, L / Math.max(1, depth));
  };
  const i0 = Math.floor(b.x0 / root), i1 = Math.ceil(b.x1 / root), j0 = Math.floor(b.y0 / root), j1 = Math.ceil(b.y1 / root);
  for (let j = j0; j < j1; j++) for (let i = i0; i < i1; i++) visit(i * root, j * root, root, depth);
}

/** Trace streamlines through a direction field and drop points at a fixed arc length. */
function streamlines(pb: Builder, W: number, H: number, dirAt: (x: number, y: number) => [number, number], seedStep: number, dotStep: number, sep: number, rng: () => number, margin: number) {
  const cs = Math.max(2, sep), gw = Math.ceil((W + 2 * margin) / cs) + 1;
  const grid = new Map<number, number[]>();
  const key = (x: number, y: number) => Math.floor((y + margin) / cs) * gw + Math.floor((x + margin) / cs);
  const px: number[] = [], py: number[] = [];
  const near = (x: number, y: number) => {
    const gx = Math.floor((x + margin) / cs), gy = Math.floor((y + margin) / cs);
    for (let j = gy - 1; j <= gy + 1; j++) for (let i = gx - 1; i <= gx + 1; i++) {
      const list = grid.get(j * gw + i);
      if (list) for (const id of list) if ((px[id] - x) ** 2 + (py[id] - y) ** 2 < sep * sep) return true;
    }
    return false;
  };
  const place = (x: number, y: number, a: number) => {
    if (near(x, y)) return false;
    const id = px.length; px.push(x); py.push(y);
    const k = key(x, y); const l = grid.get(k); if (l) l.push(id); else grid.set(k, [id]);
    pb.push(x, y, dotStep, a, 0);
    return true;
  };
  const h = dotStep / 3, maxSteps = Math.ceil((Math.hypot(W, H) * 1.3) / h);
  const trace = (x0: number, y0: number, sign: number) => {
    let x = x0, y = y0, acc = 0, lastA = 0, misses = 0;
    for (let s = 0; s < maxSteps && !pb.full; s++) {
      const [vx, vy] = dirAt(x, y), m = Math.hypot(vx, vy);
      if (m < 1e-6) break;
      const ux = (vx / m) * sign, uy = (vy / m) * sign;
      // midpoint integration keeps curved streamlines smooth
      const [mx, my] = dirAt(x + ux * h * 0.5, y + uy * h * 0.5), mm = Math.hypot(mx, my) || 1;
      x += (mx / mm) * sign * h; y += (my / mm) * sign * h;
      if (x < -margin || y < -margin || x > W + margin || y > H + margin) break;
      lastA = Math.atan2(uy, ux);
      acc += h;
      if (acc >= dotStep) { acc = 0; if (!place(x, y, lastA)) { if (++misses > 2) break; } else misses = 0; }
    }
  };
  const jx = seedStep * 0.45;
  for (let y = -margin; y < H + margin && !pb.full; y += seedStep) for (let x = -margin; x < W + margin && !pb.full; x += seedStep) {
    const sx = x + (rng() - 0.5) * jx * 2, sy = y + (rng() - 0.5) * jx * 2;
    if (near(sx, sy)) continue;
    const [vx, vy] = dirAt(sx, sy);
    place(sx, sy, Math.atan2(vy, vx));
    trace(sx, sy, 1); trace(sx, sy, -1);
  }
}

/* ───────────── generator ───────────── */

const GRID_TYPES = new Set<PatternType>(['square', 'rect', 'rotated', 'staggered', 'hex', 'diamond', 'isometric']);

function core(cfg: PatternConfig, ctx: PatternContext, sx: number, sy: number, rng: () => number, frame: Frame, pb: Builder, type: PatternType) {
  const { W, H } = ctx;
  const R = maxRadius(frame), margin = Math.max(sx, sy) * 2;
  const rot = Math.atan2(frame.sin, frame.cos);
  const sub = Math.max(1, cfg.subdivision);
  switch (type) {
    case 'square': lattice(pb, frame, sx / sub, sx / sub, 'grid', { ...cfg, skew: 0 }, 0, 0, margin); break;
    case 'rect': lattice(pb, frame, sx / sub, sy / sub, 'grid', { ...cfg, skew: 0 }, 0, 0, margin); break;
    case 'rotated': lattice(pb, frame, sx / sub, sx / sub, 'grid', cfg, 0, 0, margin); break;
    case 'staggered': lattice(pb, frame, sx / sub, sy / sub, 'stagger', { ...cfg, skew: 0 }, cfg.stagger, 0, margin); break;
    case 'hex': lattice(pb, frame, sx / sub, (sx / sub) * (SQ3 / 2), 'stagger', { ...cfg, skew: 0 }, 0.5, 0, margin); break;
    case 'diamond': lattice(pb, frame, sx / sub, sy / sub, 'diamond', { ...cfg, skew: 0 }, 0, 0, margin); break;
    case 'isometric': lattice(pb, frame, sx / sub, (sx / sub) * (SQ3 / 2), 'iso', { ...cfg, skew: 0 }, 0, 0, margin); break;

    case 'radial': {
      const spokes = Math.max(1, cfg.arms), phase = cfg.phase * DEG + rot;
      pb.push(frame.ox, frame.oy, sx, 0, 0);
      for (let k = 1; k * sx < R + sx && !pb.full; k++) ring(pb, frame, k * sx, spokes, phase, Math.min(sx, (TAU * k * sx) / spokes), (k * sx) / R);
      break;
    }
    case 'concentric': {
      pb.push(frame.ox, frame.oy, sx, 0, 0);
      for (let k = 1; k * sx < R + sx && !pb.full; k++) {
        const r = k * sx, n = Math.max(3, Math.round((TAU * r) / sy)), dTheta = TAU / n;
        ring(pb, frame, r, n, cfg.phase * DEG + rot + k * cfg.stagger * dTheta, Math.min(sx, sy), r / R);
      }
      break;
    }
    case 'spiral': {
      const arms = Math.max(1, Math.min(8, cfg.arms));
      for (let a = 0; a < arms; a++) spiralArm(pb, frame, sx * arms, sy, rot + (a / arms) * TAU, 1, R + sx);
      break;
    }
    case 'double-spiral': {
      spiralArm(pb, frame, sx * 2, sy, rot, 1, R + sx);
      spiralArm(pb, frame, sx * 2, sy, rot, -1, R + sx);
      break;
    }
    case 'angular-radial': {
      const n0 = Math.max(3, cfg.arms);
      pb.push(frame.ox, frame.oy, sx, 0, 0);
      for (let k = 1; k * sx < R + sx && !pb.full; k++) {
        const r = k * sx, count = n0 * 2 ** Math.max(0, Math.floor(Math.log2(Math.max(1, (TAU * r) / (n0 * sx * 1.45)))));
        ring(pb, frame, r, count, rot + (k & 1 ? Math.PI / count : 0), Math.min(sx, (TAU * r) / count), r / R);
      }
      break;
    }
    case 'expanding-radial': {
      const g = 1 + 0.12 * (1 + cfg.twist), n = Math.max(3, cfg.arms);
      let r = sx * 0.6, k = 0;
      pb.push(frame.ox, frame.oy, sx, 0, 0);
      while (r < R + sx && !pb.full && k < 400) {
        ring(pb, frame, r, n, rot + (k & 1 ? Math.PI / n : 0), Math.min(r * 0.35, (TAU * r) / n), r / R);
        r = r * g + sx * 0.2; k++;
      }
      break;
    }
    case 'rotating-radial': {
      const nMin = Math.max(3, cfg.arms);
      pb.push(frame.ox, frame.oy, sx, 0, 0);
      for (let k = 1; k * sx < R + sx && !pb.full; k++) {
        const r = k * sx, n = Math.max(nMin, Math.round((TAU * r) / sy));
        ring(pb, frame, r, n, rot + k * cfg.twist * 0.35, Math.min(sx, sy), r / R);
      }
      break;
    }

    case 'random': {
      const n = Math.min(pb.cap, Math.round(((W + 2 * margin) * (H + 2 * margin)) / (sx * sy)));
      for (let i = 0; i < n; i++) pb.push(-margin + rng() * (W + 2 * margin), -margin + rng() * (H + 2 * margin), sx, rng() * TAU, rng());
      break;
    }
    case 'weighted-random': {
      const n = Math.min(pb.cap, Math.round(((W + 2 * margin) * (H + 2 * margin)) / (sx * sy)) * 3);
      const bias = cfg.bias;
      for (let i = 0; i < n && !pb.full; i++) {
        const x = -margin + rng() * (W + 2 * margin), y = -margin + rng() * (H + 2 * margin);
        const w = ctx.weight ? ctx.weight(x, y) : 0.5, p = Math.pow(clamp(w), 1 + Math.max(0, bias) * 2) * (1 + Math.min(0, bias));
        if (rng() < p) pb.push(x, y, sx / Math.sqrt(0.2 + 2.4 * w), rng() * TAU, w);
      }
      break;
    }
    case 'stochastic': {
      const contrast = 0.35 + 0.6 * clamp(cfg.bias, 0, 1);
      const rLo = Math.max(1.5, sx * (1 - contrast * 0.62)), rHi = sx * (1 + contrast * 1.4);
      const radiusAt = (x: number, y: number) => {
        const w = ctx.weight ? clamp(ctx.weight(x, y)) : 0.5;
        return lerp(rHi, rLo, Math.pow(w, 0.9));
      };
      bridson(pb, W, H, rLo, rHi, radiusAt, rng, margin);
      break;
    }
    case 'poisson': {
      const r = Math.max(1.5, sx * 0.92);
      bridson(pb, W, H, r, r, () => r, rng, margin);
      break;
    }
    case 'lloyd-weighted': {
      const contrast = 0.35 + 0.6 * clamp(cfg.bias, 0, 1), rLo = Math.max(1.5, sx * (1 - contrast * 0.62)), rHi = sx * (1 + contrast * 1.4);
      const radiusAt = (x: number, y: number) => lerp(rHi, rLo, Math.pow(ctx.weight ? clamp(ctx.weight(x, y)) : 0.5, 0.9));
      const start = new Builder(pb.cap);
      bridson(start, W, H, rLo, rHi, radiusAt, rng, margin);
      const xs = start.x.slice(), ys = start.y.slice();
      lloydWeighted(xs, ys, W, H, margin, Math.max(1, cfg.relax), ctx.weight, 1 + 2 * clamp(cfg.bias, 0, 1));
      for (let i = 0; i < xs.length; i++) pb.push(xs[i], ys[i], radiusAt(xs[i], ys[i]), 0, 0);
      break;
    }
    case 'progressive': {
      const total = Math.min(pb.cap, Math.round(((W + 2 * margin) * (H + 2 * margin)) / (sx * sy)));
      progressive(pb, W, H, margin, total, rng);
      break;
    }
    case 'quadtree': {
      quadtree(pb, frame, Math.min(sx, sy), clamp(Math.round(cfg.iterations), 1, 5), margin, cfg.bias, ctx.weight);
      break;
    }
    case 'clustered': {
      const nc = Math.max(1, cfg.clusters), total = Math.min(pb.cap, Math.round((W * H) / (sx * sy))), per = Math.max(1, Math.round(total / nc));
      const sigma = Math.sqrt((W * H) / nc) * 0.28;
      for (let c = 0; c < nc && !pb.full; c++) {
        const cx = rng() * W, cy = rng() * H;
        for (let i = 0; i < per; i++) {
          const u1 = Math.max(1e-6, rng()), g = Math.sqrt(-2 * Math.log(u1)), th = rng() * TAU;
          pb.push(cx + g * Math.cos(th) * sigma, cy + g * Math.sin(th) * sigma, sx, th, c / nc);
        }
      }
      break;
    }
    case 'organic-cluster': {
      const f = 1 / (sx * Math.max(1, 14 / Math.max(0.2, cfg.frequency))), strength = clamp(cfg.amplitude / 100, 0, 3);
      const radiusAt = (x: number, y: number) => sx * clamp(1.5 - strength * 1.4 * fbm(x * f, y * f, cfg.seed + 5, 3) + 0.05, 0.35, 2.4);
      bridson(pb, W, H, sx * 0.35, sx * 2.4, radiusAt, rng, margin);
      break;
    }
    case 'noise-dist': {
      const n = Math.min(pb.cap, Math.round(((W + 2 * margin) * (H + 2 * margin)) / (sx * sy)) * 3), f = 1 / (sx * Math.max(1, 20 / Math.max(0.2, cfg.frequency))), k = 1 + clamp(cfg.amplitude / 100, 0, 6) * 3;
      for (let i = 0; i < n && !pb.full; i++) {
        const x = -margin + rng() * (W + 2 * margin), y = -margin + rng() * (H + 2 * margin), v = fbm(x * f, y * f, cfg.seed + 9, 3);
        if (rng() < Math.pow(clamp((v - 0.2) / 0.6), k)) pb.push(x, y, sx / 1.4, rng() * TAU, v);
      }
      break;
    }
    case 'cellular': {
      for (let j = Math.floor(-margin / sx); j * sx < H + margin && !pb.full; j++) for (let i = Math.floor(-margin / sx); i * sx < W + margin && !pb.full; i++) {
        pb.push((i + hash2(i, j, cfg.seed)) * sx, (j + hash2(i, j, cfg.seed + 77)) * sx, sx, hash2(i, j, cfg.seed + 3) * TAU, hash2(i, j, cfg.seed + 5));
      }
      break;
    }
    case 'voronoi': {
      const n = Math.min(pb.cap, Math.round((W * H) / (sx * sy) * 0.9));
      const xs: number[] = [], ys: number[] = [];
      for (let i = 0; i < n; i++) { xs.push(rng() * W); ys.push(rng() * H); }
      lloyd(xs, ys, W, H, cfg.relax);
      for (let i = 0; i < n; i++) pb.push(xs[i], ys[i], sx, rng() * TAU, rng());
      break;
    }

    case 'directional': {
      const b = localBounds(frame, margin);
      for (let j = Math.floor(b.y0 / sy); j * sy < b.y1 && !pb.full; j++) {
        const shift = hash2(j, 3, cfg.seed) * sx * 2 * cfg.stagger;
        for (let i = Math.floor((b.x0 - shift) / sx); i * sx + shift < b.x1 && !pb.full; i++) {
          const [x, y] = toWorld(frame, i * sx + shift, j * sy);
          pb.push(x, y, Math.min(sx, sy), rot, (j * sy - b.y0) / Math.max(1, b.y1 - b.y0));
        }
      }
      break;
    }
    case 'wave': {
      const b = localBounds(frame, margin), k = (TAU * cfg.frequency) / Math.max(1, b.x1 - b.x0 - 2 * margin);
      for (let j = Math.floor(b.y0 / sy); j * sy < b.y1 && !pb.full; j++) {
        const ph = cfg.phase * DEG + j * cfg.twist;
        for (let i = Math.floor(b.x0 / sx); i * sx < b.x1 && !pb.full; i++) {
          const lx = i * sx, ly = j * sy + cfg.amplitude * Math.sin(k * lx + ph);
          const slope = Math.atan(cfg.amplitude * k * Math.cos(k * lx + ph));
          const [x, y] = toWorld(frame, lx, ly);
          pb.push(x, y, Math.min(sx, sy), rot + slope, (j * sy - b.y0) / Math.max(1, b.y1 - b.y0));
        }
      }
      break;
    }
    case 'circular-flow': {
      pb.push(frame.ox, frame.oy, sx, 0, 0);
      for (let k = 1; k * sx < R + sx + cfg.amplitude && !pb.full; k++) {
        const r0 = k * sx, n = Math.max(3, Math.round((TAU * r0) / sy));
        for (let m = 0; m < n && !pb.full; m++) {
          const th = (m / n) * TAU, r = r0 + cfg.amplitude * Math.sin(cfg.frequency * th + cfg.phase * DEG + k * cfg.twist);
          pb.push(frame.ox + Math.cos(th + rot) * r, frame.oy + Math.sin(th + rot) * r, Math.min(sx, sy), th + rot + Math.PI / 2, r0 / R);
        }
      }
      break;
    }
    case 'vortex': {
      const arms = Math.max(1, cfg.arms), r0 = sy * 0.5, tight = sx * 4;
      for (let a = 0; a < arms && !pb.full; a++) {
        const th0 = rot + (a / arms) * TAU;
        for (let r = r0; r < R + sx && !pb.full; r += sx * 0.85) {
          const th = th0 + cfg.twist * 4 * Math.log(1 + r / tight);
          pb.push(frame.ox + Math.cos(th) * r, frame.oy + Math.sin(th) * r, Math.min(sx, (TAU * r) / arms), th + Math.PI / 2, r / R);
        }
      }
      break;
    }
    case 'flow-field': {
      const f = cfg.frequency / Math.max(W, H), swirl = cfg.twist * 2.2;
      const dirAt = (x: number, y: number): [number, number] => {
        const [cx, cy] = curlNoise(x * f * 2, y * f * 2, cfg.seed + 1, 3);
        const base = Math.cos(rot), by = Math.sin(rot);
        return [cx * swirl * 4 + base * 0.35, cy * swirl * 4 + by * 0.35];
      };
      streamlines(pb, W, H, dirAt, Math.max(sy, 3), Math.max(2, sx), Math.max(2, sy * 0.62), rng, margin);
      break;
    }
    case 'curved-flow': {
      const b = localBounds(frame, margin), k = cfg.curvature / Math.max(1, W);
      for (let j = Math.floor(b.y0 / sy); j * sy < b.y1 + 2000 && !pb.full; j++) {
        for (let i = Math.floor(b.x0 / sx); i * sx < b.x1 && !pb.full; i++) {
          const lx = i * sx, dx = lx - (b.x0 + b.x1) / 2, ly = j * sy + k * dx * dx;
          if (ly > b.y1 + sy || ly < b.y0 - sy) continue;
          const [x, y] = toWorld(frame, lx, ly);
          pb.push(x, y, Math.min(sx, sy), rot + Math.atan(2 * k * dx), (ly - b.y0) / Math.max(1, b.y1 - b.y0));
        }
      }
      break;
    }
    case 'vector-field': {
      const base: [number, number] = [Math.cos(rot), Math.sin(rot)];
      const dirAt = (x: number, y: number): [number, number] => {
        const v = ctx.flow ? ctx.flow(x, y) : [0, 0];
        const m = Math.hypot(v[0], v[1]);
        return m < 1e-4 ? base : [v[0] / m, v[1] / m];
      };
      streamlines(pb, W, H, dirAt, Math.max(sy, 3), Math.max(2, sx), Math.max(2, sy * 0.62), rng, margin);
      break;
    }
    case 'noise-flow': {
      const f = cfg.frequency / Math.max(W, H), steer = Math.min(2.5, Math.abs(cfg.twist) * 2.2) * TAU;
      const dirAt = (x: number, y: number): [number, number] => {
        const a = rot + (fbm(x * f, y * f, cfg.seed + 2, 3) - 0.5) * steer;
        return [Math.cos(a), Math.sin(a)];
      };
      streamlines(pb, W, H, dirAt, Math.max(sy, 3), Math.max(2, sx), Math.max(2, sy * 0.62), rng, margin);
      break;
    }

    case 'nested': {
      const lv = Math.max(1, cfg.iterations), cell = sx * (2 * lv * 0.9 + 1.4);
      const tmp: PatternConfig = { ...cfg, skew: 0 };
      const coarse = new Builder(pb.cap);
      lattice(coarse, frame, cell, cell, 'stagger', tmp, 0.5);
      for (let c = 0; c < coarse.x.length && !pb.full; c++) {
        const cx = coarse.x[c], cy = coarse.y[c];
        pb.push(cx, cy, sx, 0, 0);
        for (let l = 1; l <= lv; l++) ring(pb, { ...frame, ox: cx, oy: cy }, sx * 0.9 * l, 6 * l, rot + l * 0.2, sx * 0.9, l / lv);
      }
      break;
    }
    case 'dual-grid': {
      lattice(pb, frame, sx, sx, 'grid', { ...cfg, skew: 0 }, 0, 0.001, margin);
      const a2 = rot + cfg.dualAngle * DEG;
      lattice(pb, { ...frame, cos: Math.cos(a2), sin: Math.sin(a2) }, sx * cfg.dualScale, sx * cfg.dualScale, 'grid', { ...cfg, skew: 0 }, 0, 0.999, margin);
      break;
    }
    case 'interference': {
      const fine = new Builder(pb.cap * 4);
      lattice(fine, frame, sx * 0.62, sx * 0.62 * (SQ3 / 2), 'stagger', { ...cfg, skew: 0 }, 0.5);
      const lambda = sx * Math.max(1.2, cfg.frequency), a2 = cfg.dualAngle * DEG, c2x = frame.ox + Math.cos(a2) * lambda * 2.3, c2y = frame.oy + Math.sin(a2) * lambda * 2.3;
      const thr = cfg.curvature * 0.5 - 0.1;
      for (let i = 0; i < fine.x.length && !pb.full; i++) {
        const v = (Math.sin((TAU * Math.hypot(fine.x[i] - frame.ox, fine.y[i] - frame.oy)) / lambda) + Math.sin((TAU * Math.hypot(fine.x[i] - c2x, fine.y[i] - c2y)) / (lambda * 1.07))) / 2;
        if (v > thr) pb.push(fine.x[i], fine.y[i], sx * 0.62, fine.a[i], clamp((v + 1) / 2));
      }
      break;
    }
    case 'symmetry': case 'kaleidoscope': {
      const n = Math.max(1, cfg.symmetry), wedge = TAU / n;
      const mirror = type === 'kaleidoscope' ? true : cfg.mirror, half = mirror ? wedge / 2 : wedge;
      const base = new Builder(pb.cap);
      if (type === 'symmetry') lattice(base, frame, sx, sx * (SQ3 / 2), 'stagger', { ...cfg, skew: 0 }, 0.5);
      else {
        // random scatter inside one fundamental wedge; the folds below turn it into a kaleidoscope
        const count = Math.min(pb.cap, Math.round(((R * R * half) / 2 / (sx * sx)) * 1.1));
        for (let i = 0; i < count; i++) { const r = Math.sqrt(rng()) * R, th = rng() * half; base.push(frame.ox + Math.cos(rot + th) * r, frame.oy + Math.sin(rot + th) * r, sx, th, r / R); }
      }
      for (let i = 0; i < base.x.length && !pb.full; i++) {
        const dx = base.x[i] - frame.ox, dy = base.y[i] - frame.oy, r = Math.hypot(dx, dy), th = mod2(Math.atan2(dy, dx) - rot, TAU);
        if (th >= half) continue; // only the fundamental domain; the rotations below fill in the rest
        for (let k = 0; k < n && !pb.full; k++) {
          const a = rot + k * wedge + th;
          pb.push(frame.ox + Math.cos(a) * r, frame.oy + Math.sin(a) * r, sx, a + Math.PI / 2, r / R);
          if (mirror && th > 1e-3 && half - th > 1e-3) {
            const a2 = rot + k * wedge - th;
            pb.push(frame.ox + Math.cos(a2) * r, frame.oy + Math.sin(a2) * r, sx, a2 + Math.PI / 2, r / R);
          }
        }
      }
      break;
    }
    case 'fractal': {
      const levels = Math.max(1, Math.min(5, cfg.iterations)), period = 3 ** levels;
      const tmp = new Builder(pb.cap);
      const b = localBounds(frame, margin);
      for (let j = Math.floor(b.y0 / sx); j * sx < b.y1 && !tmp.full; j++) for (let i = Math.floor(b.x0 / sx); i * sx < b.x1 && !tmp.full; i++) {
        let hole = false, a = ((i % period) + period) % period, c = ((j % period) + period) % period;
        for (let l = 0; l < levels; l++) { if (a % 3 === 1 && c % 3 === 1) { hole = true; break; } a = Math.floor(a / 3); c = Math.floor(c / 3); }
        if (hole) continue;
        const [x, y] = toWorld(frame, i * sx, j * sx);
        tmp.push(x, y, sx, rot, (((i % period) + period) % period) / period);
      }
      for (let i = 0; i < tmp.x.length; i++) pb.push(tmp.x[i], tmp.y[i], tmp.p[i], tmp.a[i], tmp.u[i]);
      break;
    }
    case 'multi-axis': {
      const k = Math.max(2, cfg.axes);
      for (let a = 0; a < k && !pb.full; a++) {
        const ang = rot + (a * Math.PI) / k;
        lattice(pb, { ...frame, cos: Math.cos(ang), sin: Math.sin(ang) }, sx, sy, 'grid', { ...cfg, skew: 0 }, 0, (a + 1) / (k + 1), margin);
      }
      break;
    }
    case 'hybrid': {
      const A = new Builder(pb.cap), B = new Builder(pb.cap);
      const subCfg = { ...cfg, hybridA: cfg.hybridA, hybridB: cfg.hybridB };
      core(subCfg, ctx, sx, sy, mulberry32(cfg.seed + 31), frame, A, cfg.hybridA);
      core(subCfg, ctx, sx, sy, mulberry32(cfg.seed + 57), frame, B, cfg.hybridB);
      const f = 1 / (sx * 14);
      const side = (x: number, y: number) => fbm(x * f, y * f, cfg.seed + 13, 3) < cfg.hybridMix;
      for (let i = 0; i < A.x.length; i++) if (side(A.x[i], A.y[i])) pb.push(A.x[i], A.y[i], A.p[i], A.a[i], A.u[i] * 0.5);
      for (let i = 0; i < B.x.length; i++) if (!side(B.x[i], B.y[i])) pb.push(B.x[i], B.y[i], B.p[i], B.a[i], 0.5 + B.u[i] * 0.5);
      break;
    }
  }
}
const mod2 = (a: number, n: number) => ((a % n) + n) % n;

/** Estimated element count for a pattern (used to keep very dense settings responsive). */
export function estimateCount(cfg: PatternConfig, W: number, H: number, sx: number, sy: number): number {
  const area = (W + 4 * sx) * (H + 4 * sy);
  const sub = GRID_TYPES.has(cfg.type) ? Math.max(1, cfg.subdivision) ** 2 : 1;
  const mult = cfg.type === 'multi-axis' ? cfg.axes : cfg.type === 'dual-grid' ? 1 + 1 / (cfg.dualScale * cfg.dualScale) : cfg.type === 'nested' ? 2.2 : 1;
  return (area / (sx * sy)) * sub * mult;
}

const emptySet = (n: number, capped: boolean, inflate: number): PointSet => ({ n, x: new Float32Array(n), y: new Float32Array(n), pitch: new Float32Array(n), ang: new Float32Array(n), u: new Float32Array(n), rank: new Float32Array(n), capped, inflate });

/** Drop points that sit closer than `minDistance × local pitch` to a point of lower rank (deterministic, rank-ordered). */
export function enforceMinDistance(set: PointSet, minDistance: number): PointSet {
  if (minDistance <= 0 || set.n < 2) return set;
  let sum = 0, maxP = 0;
  for (let i = 0; i < set.n; i++) { sum += set.pitch[i]; if (set.pitch[i] > maxP) maxP = set.pitch[i]; }
  const g = Math.max(2, (sum / set.n) * minDistance), cells = new Map<number, number[]>(), key = (i: number, j: number) => j * 100003 + i;
  const order = Array.from({ length: set.n }, (_, i) => i).sort((a, b) => set.rank[a] - set.rank[b] || a - b);
  const kept: number[] = [], reach = Math.ceil((maxP * minDistance) / g);
  for (const i of order) {
    const x = set.x[i], y = set.y[i], gx = Math.floor(x / g), gy = Math.floor(y / g);
    let ok = true;
    for (let j = gy - reach; j <= gy + reach && ok; j++) for (let k = gx - reach; k <= gx + reach && ok; k++) {
      const list = cells.get(key(k, j));
      if (!list) continue;
      for (const o of list) { const d = minDistance * 0.5 * (set.pitch[i] + set.pitch[o]); if ((set.x[o] - x) ** 2 + (set.y[o] - y) ** 2 < d * d) { ok = false; break; } }
    }
    if (!ok) continue;
    kept.push(i);
    const kk = key(gx, gy), l = cells.get(kk); if (l) l.push(i); else cells.set(kk, [i]);
  }
  if (kept.length === set.n) return set;
  kept.sort((a, b) => a - b);
  const out = emptySet(kept.length, set.capped, set.inflate);
  kept.forEach((i, k) => { out.x[k] = set.x[i]; out.y[k] = set.y[i]; out.pitch[k] = set.pitch[i]; out.ang[k] = set.ang[i]; out.u[k] = set.u[i]; out.rank[k] = set.rank[i]; });
  return out;
}

/** Apply a warp to every point of a set, then keep only what can be seen (a little beyond the canvas edge). */
export function warpSet(set: PointSet, warp: PointWarp, W: number, H: number, margin: number): PointSet {
  const t = new Float64Array(4), keep: number[] = [];
  const x = new Float32Array(set.n), y = new Float32Array(set.n), p = new Float32Array(set.n), a = new Float32Array(set.n);
  for (let i = 0; i < set.n; i++) {
    warp.frame(set.x[i], set.y[i], set.pitch[i], t);
    x[i] = t[0]; y[i] = t[1]; p[i] = set.pitch[i] * t[2]; a[i] = set.ang[i] + t[3];
    if (x[i] >= -margin && x[i] <= W + margin && y[i] >= -margin && y[i] <= H + margin) keep.push(i);
  }
  const out = emptySet(keep.length, set.capped, set.inflate);
  keep.forEach((i, k) => { out.x[k] = x[i]; out.y[k] = y[i]; out.pitch[k] = p[i]; out.ang[k] = a[i]; out.u[k] = set.u[i]; out.rank[k] = set.rank[i]; });
  return out;
}

function generateTile(cfg: PatternConfig, ctx: PatternContext): PointSet {
  const { W, H } = ctx;
  const scale = Math.max(0.1, cfg.scale);
  let sx = Math.max(2, cfg.spacingX * scale), sy = Math.max(2, (cfg.uniform ? cfg.spacingX : cfg.spacingY) * scale);
  const warp = ctx.warp ?? null;
  // a warp can pull points in from outside the canvas, so the pattern is generated over a padded area and shifted back
  const pad = warp ? Math.min(Math.ceil(warp.maxDisplacement * 1.15), Math.max(W, H) * 0.6) : 0;
  const PW = W + 2 * pad, PH = H + 2 * pad;
  let inflate = 1;
  const est = estimateCount(cfg, PW, PH, sx, sy);
  if (est > ctx.maxElements * 1.05) { inflate = Math.sqrt(est / ctx.maxElements); sx *= inflate; sy *= inflate; }

  const rot = cfg.rotation * DEG;
  const frame: Frame = { ox: (cfg.originX / 100) * W + cfg.offsetX + pad, oy: (cfg.originY / 100) * H + cfg.offsetY + pad, cos: Math.cos(rot), sin: Math.sin(rot), W: PW, H: PH };
  const pb = new Builder(ctx.maxElements);
  const rng = mulberry32(cfg.seed * 7919 + 13);
  let pctx: PatternContext = ctx;
  if (warp || pad) {
    // tone / flow are sampled where a dot will END UP (after the warp), so dots keep following the image
    const t = new Float64Array(2), w0 = ctx.weight, f0 = ctx.flow;
    pctx = {
      ...ctx, W: PW, H: PH,
      weight: w0 ? (x, y) => { if (warp) { warp.point(x - pad, y - pad, t); return w0(t[0], t[1]); } return w0(x - pad, y - pad); } : undefined,
      flow: f0 ? (x, y) => { if (warp) { warp.point(x - pad, y - pad, t); return f0(t[0], t[1]); } return f0(x - pad, y - pad); } : undefined,
    };
  }
  core(cfg, pctx, sx, sy, rng, frame, pb, cfg.type);
  if (pad) for (let i = 0; i < pb.x.length; i++) { pb.x[i] -= pad; pb.y[i] -= pad; }
  const n0 = pb.x.length;
  if (warp) {
    const t = new Float64Array(4);
    for (let i = 0; i < n0; i++) { warp.frame(pb.x[i], pb.y[i], pb.p[i], t); pb.x[i] = t[0]; pb.y[i] = t[1]; pb.p[i] *= t[2]; pb.a[i] += t[3]; }
  }

  // keep only what can be seen (a little beyond the edge so jitter and displacement never reveal an empty border)
  const m = Math.max(sx, sy) * 1.5, keep: number[] = [];
  for (let i = 0; i < n0; i++) if (pb.x[i] >= -m && pb.x[i] <= W + m && pb.y[i] >= -m && pb.y[i] <= H + m) keep.push(i);
  const n = keep.length;
  const set = emptySet(n, pb.full || inflate > 1, inflate);
  const jitterAmp = cfg.jitter, rnd = cfg.randomness, ranked = pb.rk.length === n0;
  for (let k = 0; k < n; k++) {
    const i = keep[k];
    let x = pb.x[i], y = pb.y[i];
    const pitch = pb.p[i], qx = Math.round(x * 3), qy = Math.round(y * 3);
    if (jitterAmp > 0) { x += (hash2(qx, qy, cfg.seed + 1) - 0.5) * jitterAmp * pitch; y += (hash2(qx, qy, cfg.seed + 2) - 0.5) * jitterAmp * pitch; }
    if (rnd > 0 && hash2(qx, qy, cfg.seed + 3) < rnd) { x += (hash2(qx, qy, cfg.seed + 4) - 0.5) * pitch * 3; y += (hash2(qx, qy, cfg.seed + 5) - 0.5) * pitch * 3; }
    set.x[k] = x; set.y[k] = y; set.pitch[k] = pitch; set.ang[k] = pb.a[i]; set.u[k] = pb.u[i];
    set.rank[k] = ranked ? pb.rk[i] : hash2(qx, qy, cfg.seed + 11);
  }
  return cfg.minDistance > 0 ? enforceMinDistance(set, cfg.minDistance) : set;
}

/** Is this a square / rect lattice turned by a multiple of 90°? (Those can be made to tile with no seam at all.) */
function snapsToTile(cfg: PatternConfig): 'plain' | 'swapped' | null {
  if ((cfg.type !== 'square' && cfg.type !== 'rect') || Math.abs(cfg.skew) > 1e-6 || cfg.subdivision !== 1) return null;
  const q = Math.round(cfg.rotation / 90);
  if (Math.abs(cfg.rotation - q * 90) > 1e-6) return null;
  return q % 2 === 0 ? 'plain' : 'swapped';
}

/** Generate the points of a pattern. `repeat` > 1 tiles one generated cell across the canvas:
 *   · the tile is generated in its own local frame (tile-local mapping) and its tone / flow callbacks average the source
 *     over every copy, so a repeated tone-following pattern still reacts to the image;
 *   · points are folded into the tile with wrap-around, and points that land on the same spot across the seam are merged,
 *     so there are no duplicate dots on tile borders and a periodic pattern (e.g. a grid) joins perfectly;
 *   · square / rect grids are snapped to a whole number of cells per tile so their seam is exact;
 *   · the warp (if any) is applied after tiling, in canvas space. */
export function generatePoints(cfg: PatternConfig, ctx: PatternContext): PointSet {
  const rep = Math.max(1, Math.round(cfg.repeat));
  if (rep === 1) return generateTile(cfg, ctx);
  const { W, H } = ctx, tw = W / rep, th = H / rep, warp = ctx.warp ?? null;
  let tcfg: PatternConfig = { ...cfg, repeat: 1 };
  const snap = snapsToTile(cfg);
  if (snap) {
    const scale = Math.max(0.1, cfg.scale), sx0 = Math.max(2, cfg.spacingX * scale), sy0 = Math.max(2, (cfg.uniform ? cfg.spacingX : cfg.spacingY) * scale);
    // local x runs along the canvas x axis (plain) or its y axis (swapped)
    const lx = snap === 'plain' ? tw : th, ly = snap === 'plain' ? th : tw;
    tcfg = { ...tcfg, uniform: false, spacingX: lx / Math.max(1, Math.round(lx / sx0)) / scale, spacingY: ly / Math.max(1, Math.round(ly / sy0)) / scale };
  }
  // tone / flow: average the source over (up to 4 × 4 of) the copies
  const side = Math.min(rep, 4), offs: [number, number][] = [];
  for (let j = 0; j < side; j++) for (let i = 0; i < side; i++) offs.push([Math.floor((i * rep) / side) * tw, Math.floor((j * rep) / side) * th]);
  const t = new Float64Array(2);
  const w0 = ctx.weight, f0 = ctx.flow;
  const weight = w0 ? (x: number, y: number) => { let s = 0; for (const [ox, oy] of offs) { if (warp) { warp.point(x + ox, y + oy, t); s += w0(t[0], t[1]); } else s += w0(x + ox, y + oy); } return s / offs.length; } : undefined;
  const flow = f0 ? (x: number, y: number): [number, number] => { let vx = 0, vy = 0; for (const [ox, oy] of offs) { const px = warp ? (warp.point(x + ox, y + oy, t), t[0]) : x + ox, py = warp ? t[1] : y + oy, v = f0(px, py); vx += v[0]; vy += v[1]; } return [vx / offs.length, vy / offs.length]; } : undefined;

  const tile = generateTile(tcfg, { W: tw, H: th, maxElements: Math.max(50, Math.floor(ctx.maxElements / (rep * rep))), weight, flow, warp: null });
  if (!tile.n) return emptySet(0, tile.capped, tile.inflate);

  // fold into the tile and merge seam duplicates (points that started inside the tile win)
  let sumP = 0, maxP = 0;
  for (let i = 0; i < tile.n; i++) { sumP += tile.pitch[i]; if (tile.pitch[i] > maxP) maxP = tile.pitch[i]; }
  const g = Math.max(2, (sumP / tile.n) * 0.5), gw = Math.max(1, Math.ceil(tw / g)), gh = Math.max(1, Math.ceil(th / g)), cells = new Map<number, number[]>();
  const wrap = (v: number, n: number) => ((v % n) + n) % n;
  const inside = (i: number) => tile.x[i] >= 0 && tile.x[i] < tw && tile.y[i] >= 0 && tile.y[i] < th;
  const order: number[] = [];
  for (let i = 0; i < tile.n; i++) if (inside(i)) order.push(i);
  for (let i = 0; i < tile.n; i++) if (!inside(i)) order.push(i);
  const wx = new Float32Array(tile.n), wy = new Float32Array(tile.n), kept: number[] = [], reach = Math.ceil((0.45 * maxP) / g);
  for (const i of order) {
    const x = wrap(tile.x[i], tw), y = wrap(tile.y[i], th), gx = Math.floor(x / g), gy = Math.floor(y / g), lim = 0.45 * tile.pitch[i];
    let dup = false;
    for (let j = gy - reach; j <= gy + reach && !dup; j++) for (let k = gx - reach; k <= gx + reach && !dup; k++) {
      const list = cells.get(wrap(j, gh) * gw + wrap(k, gw));
      if (!list) continue;
      for (const o of list) {
        let dx = Math.abs(wx[o] - x), dy = Math.abs(wy[o] - y);
        dx = Math.min(dx, tw - dx); dy = Math.min(dy, th - dy);
        if (dx * dx + dy * dy < lim * lim) { dup = true; break; }
      }
    }
    if (dup) continue;
    wx[i] = x; wy[i] = y; kept.push(i);
    const ck = Math.min(gh - 1, gy) * gw + Math.min(gw - 1, gx), l = cells.get(ck); if (l) l.push(i); else cells.set(ck, [i]);
  }
  const n = kept.length * rep * rep;
  let set = emptySet(n, tile.capped, tile.inflate), q = 0;
  for (let j = 0; j < rep; j++) for (let i = 0; i < rep; i++) for (const o of kept) {
    set.x[q] = wx[o] + i * tw; set.y[q] = wy[o] + j * th; set.pitch[q] = tile.pitch[o]; set.ang[q] = tile.ang[o]; set.u[q] = tile.u[o]; set.rank[q] = tile.rank[o]; q++;
  }
  if (warp) set = warpSet(set, warp, W, H, Math.max(2, cfg.spacingX * Math.max(0.1, cfg.scale)) * 1.5);
  return set;
}
