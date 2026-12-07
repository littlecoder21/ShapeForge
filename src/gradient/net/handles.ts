import { add, clamp, len, r3, scale, sub, unit } from './geometry';
import { autoVector, handleFactor, indexOfKey, pctToPx, pxToPct, resolveGrid } from './grid';
import { cloneNet } from './normalize';
import { NET_LIMITS } from './normalize';
import { HANDLE_DIRS, OPPOSITE, type Frame, type HandleDir, type HandleMode, type NetMesh, type NetNode, type Vec2 } from './types';

/* ═══════════ Handle editing ═══════════
 * Handles are stored relative to their node in canvas %, so moving a node never detaches them. The four handle modes are
 * constraints between the two handles of a pair (left/right, top/bottom):
 *   independent  the handles move freely (a corner is allowed)
 *   aligned      opposite handles stay on one line through the node, each with its own length
 *   symmetric    opposite handles stay on one line and have the same length
 *   auto         handles are derived from the neighbouring nodes (smooth curves, nothing stored)
 * Editing an auto handle converts that node to "aligned" first, after baking the computed handles so the curve does not jump.
 */

const PAIRS: readonly (readonly [HandleDir, HandleDir])[] = [['l', 'r'], ['t', 'b']];
const clampVec = (v: Vec2): Vec2 => ({ x: r3(clamp(v.x, NET_LIMITS.handle[0], NET_LIMITS.handle[1])), y: r3(clamp(v.y, NET_LIMITS.handle[0], NET_LIMITS.handle[1])) });
/** Handles stay outside the node marker instead of collapsing onto its centre. This is in output px so the visible gap stays
 *  consistent across desktop, touch and different canvas sizes. */
export const MIN_HANDLE_PX = 8;
const CARDINAL: Readonly<Record<HandleDir, Vec2>> = { t: { x: 0, y: -1 }, r: { x: 1, y: 0 }, b: { x: 0, y: 1 }, l: { x: -1, y: 0 } };
const safeHandlePx = (v: Vec2, dir: HandleDir, min = MIN_HANDLE_PX): Vec2 => {
  const l = len(v);
  if (l >= min) return v;
  const d = l > 1e-9 ? unit(v) : CARDINAL[dir];
  return scale(d, min);
};

/** Stores the node's computed (auto) handles so it can switch to a manual mode without its curves moving. */
export function bakeAutoNode(n: NetMesh, f: Frame, key: string, mode: HandleMode = 'aligned'): void {
  const node = n.nodes[key], at = indexOfKey(n, key);
  if (!node || !at || node.mode !== 'auto') return;
  const g = resolveGrid(n, f);
  for (const d of HANDLE_DIRS) node.h[d] = clampVec(pxToPct(autoVector(g.P, g.nr, g.nc, at.r, at.c, d), f));
  node.mode = mode;
}

/** Bakes every auto node of the given rows (indices) so a topology edit around them keeps their curves exactly. */
export function bakeAutoRows(n: NetMesh, f: Frame, rowIdx: number[]): void {
  const g = resolveGrid(n, f);
  for (const r of rowIdx) for (let c = 0; c < n.cols.length; c++) {
    const node = n.nodes[`${n.rows[r]}:${n.cols[c]}`];
    if (!node || node.mode !== 'auto') continue;
    for (const d of HANDLE_DIRS) node.h[d] = clampVec(pxToPct(autoVector(g.P, g.nr, g.nc, r, c, d), f));
    node.mode = 'aligned';
  }
}

/** Writes an effective handle vector (px, as drawn) into a node's stored handle (undoing the tension multiplier). */
export function storeHandle(n: NetMesh, node: NetNode, d: HandleDir, effPx: Vec2, f: Frame): void {
  const k = handleFactor(n, node);
  if (k < 1e-4) return;
  node.h[d] = clampVec(pxToPct(scale(effPx, 1 / k), f));
}

/** Enforces the node's mode on its handle pairs. `driver` keeps its vector; the other handle of the pair follows it.
 *  `minPx` is the shortest handle left standing (MIN_HANDLE_PX keeps handles outside the node marker). Splitting a row or column passes 0:
 *  the handles it computes are exactly the ones that keep the surface where it was, so they must not be lengthened. */
export function constrainNode(node: NetNode, f: Frame, driver?: HandleDir, minPx = MIN_HANDLE_PX): void {
  if (node.mode === 'independent') {
    for (const d of HANDLE_DIRS) {
      const v = pctToPx(node.h[d], f), safe = safeHandlePx(v, d, minPx);
      node.h[d] = clampVec(pxToPct(safe, f));
    }
    return;
  }
  if (node.mode !== 'aligned' && node.mode !== 'symmetric') return;
  for (const [a, b] of PAIRS) {
    const va = pctToPx(node.h[a], f), vb = pctToPx(node.h[b], f), la = len(va), lb = len(vb);
    let dir: Vec2, lenA = la, lenB = lb;
    if (driver === a && la > 1e-9) { dir = unit(va); lenB = node.mode === 'symmetric' ? la : lb; }
    else if (driver === b && lb > 1e-9) { dir = scale(unit(vb), -1); lenA = node.mode === 'symmetric' ? lb : la; }
    else {
      const ua = la > 1e-9 ? unit(va) : { x: 0, y: 0 }, ub = lb > 1e-9 ? scale(unit(vb), -1) : { x: 0, y: 0 };
      dir = unit(add(ua, ub));
      if (len(dir) < 1e-9) dir = la > 1e-9 ? ua : ub;
      if (node.mode === 'symmetric') lenA = lenB = (la + lb) / 2;
    }
    if (len(dir) < 1e-9) continue;
    lenA = Math.max(minPx, lenA);
    lenB = Math.max(minPx, lenB);
    node.h[a] = clampVec(pxToPct(scale(dir, lenA), f));
    node.h[b] = clampVec(pxToPct(scale(dir, -lenB), f));
  }
}

/** Sets the handle mode of nodes (bakes auto handles first, then applies the constraint of the new mode). */
export function setNodeMode(net: NetMesh, f: Frame, keys: string[], mode: HandleMode): NetMesh {
  const n = cloneNet(net);
  for (const key of keys) {
    const node = n.nodes[key];
    if (!node || node.locked) continue;
    if (node.mode === 'auto' && mode !== 'auto') bakeAutoNode(n, f, key, mode);
    node.mode = mode;
    constrainNode(node, f);
  }
  return n;
}

/** Moves one handle to an absolute position (px). Auto nodes become aligned; the opposite handle follows according to the mode. */
export function dragHandle(net: NetMesh, f: Frame, key: string, dir: HandleDir, targetPx: Vec2): NetMesh {
  const source = net.nodes[key], at = indexOfKey(net, key);
  if (!source || !at || source.locked) return net;
  const node: NetNode = { ...source, h: { ...source.h }, ...(source.off ? { off: [...source.off] } : {}) };
  const n: NetMesh = { ...net, nodes: { ...net.nodes, [key]: node } };
  if (node.mode === 'auto') bakeAutoNode(n, f, key, 'aligned');
  const g = resolveGrid(n, f), origin = g.P[at.r * g.nc + at.c];
  storeHandle(n, node, dir, safeHandlePx(sub(targetPx, origin), dir), f);
  if (node.off) { node.off = node.off.filter(d => d !== dir); if (!node.off.length) delete node.off; }
  constrainNode(node, f, dir);
  return n;
}

/** Back to smooth automatic handles. */
export function resetHandles(net: NetMesh, keys: string[]): NetMesh {
  const n = cloneNet(net);
  for (const key of keys) {
    const node = n.nodes[key];
    if (!node || node.locked) continue;
    node.mode = 'auto'; delete node.off;
    for (const d of HANDLE_DIRS) node.h[d] = { x: 0, y: 0 };
  }
  return n;
}

export function setHandleEnabled(net: NetMesh, key: string, dir: HandleDir, enabled: boolean): NetMesh {
  const n = cloneNet(net), node = n.nodes[key];
  if (!node) return net;
  const off = new Set(node.off ?? []);
  if (enabled) off.delete(dir); else off.add(dir);
  if (off.size) node.off = HANDLE_DIRS.filter(d => off.has(d)); else delete node.off;
  return n;
}

/** Straightens the chosen handles (retracts them into the node without touching the mode). */
export function retractHandles(net: NetMesh, f: Frame, keys: string[]): NetMesh {
  const n = cloneNet(net);
  for (const key of keys) {
    const node = n.nodes[key];
    if (!node || node.locked) continue;
    if (node.mode === 'auto') bakeAutoNode(n, f, key, 'independent');
    for (const d of HANDLE_DIRS) node.h[d] = clampVec(pxToPct(CARDINAL[d].x === 0
      ? { x: 0, y: CARDINAL[d].y * MIN_HANDLE_PX }
      : { x: CARDINAL[d].x * MIN_HANDLE_PX, y: 0 }, f));
  }
  return n;
}

export const opposite = (d: HandleDir) => OPPOSITE[d];
