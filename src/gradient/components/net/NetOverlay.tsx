import { memo, useMemo, type CSSProperties, type ReactElement } from 'react';
import { handleHasEdge, handlePoint, keyAt, resolveGrid } from '../../net/grid';
import { cellPath, cubicPath, netPaths } from '../../net/pick';
import { cellIndex } from '../../net/regions';
import { HANDLE_DIRS, type Frame, type NetMesh } from '../../net/types';

/* The net drawn over the artwork, in canvas pixels. Strokes use non-scaling widths and markers are counter-scaled (--inv), so nodes and
 * handles keep the same on-screen size at every zoom level — the same technique the main preview's handles use. */

const INV: CSSProperties = { transform: 'scale(var(--inv))' };

export interface OverlayProps {
  net: NetMesh; frame: Frame;
  nodes: ReadonlySet<string>; primary: string | null; cells: ReadonlySet<string>; edge: string | null; region: string | null;
  hoverCell: string | null; hoverEdge: string | null; hoverNode: string | null;
  showNet: boolean; showHandles: 'selected' | 'all' | 'none'; showCells: boolean; showRegions: boolean;
  guideX: number | null; guideY: number | null;
}

function NetOverlay(p: OverlayProps) {
  const { net, frame } = p;
  const g = useMemo(() => resolveGrid(net, frame), [net, frame]);
  const paths = useMemo(() => netPaths(g), [g]);
  const straight = net.surface.mode === 'straight';

  const cellD = (key: string) => { const c = cellIndex(net, key); return c ? cellPath(g, c.i, c.j) : ''; };
  const edgeD = (key: string | null) => {
    if (!key) return '';
    const [axis, rowId, colId] = key.split(':'), r = net.rows.indexOf(rowId), c = net.cols.indexOf(colId);
    if (r < 0 || c < 0) return '';
    if (axis === 'h' && c < g.nc - 1) return cubicPath(g.hE[r * (g.nc - 1) + c]);
    if (axis === 'v' && r < g.nr - 1) return cubicPath(g.vE[r * g.nc + c]);
    return '';
  };

  const nodeEls = useMemo(() => {
    const out: ReactElement[] = [];
    for (let r = 0; r < g.nr; r++) for (let c = 0; c < g.nc; c++) {
      const key = keyAt(net, r, c), n = net.nodes[key], P = g.P[r * g.nc + c];
      const selected = p.nodes.has(key);
      if (n.hidden && !selected) continue;
      const primary = key === p.primary;
      out.push(<g key={key} transform={`translate(${P.x} ${P.y})`} data-testid={`ns-node-${r}-${c}`}>
        <g style={INV} className={`ns-node${selected ? ' sel' : ''}${primary ? ' primary' : ''}${n.locked ? ' locked' : ''}${n.hidden ? ' hid' : ''}${p.hoverNode === key ? ' hot' : ''}`}>
          {selected && <circle r={13} className="ns-node-halo" />}
          {n.fx && <circle r={10.5} fill="none" stroke="#fff" strokeOpacity={0.9} strokeWidth={1.5} strokeDasharray="2.6 2.6" pointerEvents="none" data-testid={`ns-fx-ring-${r}-${c}`} />}
          {n.locked ? <rect x={-6.5} y={-6.5} width={13} height={13} rx={3} className="ns-dot" style={{ fill: n.color }} /> : <circle r={7} className="ns-dot" style={{ fill: n.color }} />}
          {n.locked && <path d="M-2.6 0.4h5.2M0 -2.6v5.2" className="ns-lockmark" />}
        </g>
      </g>);
    }
    return out;
  }, [g, net, p.nodes, p.primary, p.hoverNode]);

  const handleEls = useMemo(() => {
    if (p.showHandles === 'none' || straight) return null;
    const out: ReactElement[] = [];
    for (let r = 0; r < g.nr; r++) for (let c = 0; c < g.nc; c++) {
      const key = keyAt(net, r, c);
      if (p.showHandles === 'selected' && !p.nodes.has(key)) continue;
      const node = net.nodes[key], P = g.P[r * g.nc + c];
      if (node.hidden && !p.nodes.has(key)) continue;
      for (const d of HANDLE_DIRS) {
        if (!handleHasEdge(g, r, c, d)) continue;
        const H = handlePoint(g, r, c, d);
        out.push(<g key={`${key}-${d}`} className={`ns-handle${node.locked ? ' locked' : ''}${node.mode === 'auto' ? ' auto' : ''}${key === p.primary ? ' primary' : ''}`} data-testid={`ns-handle-${r}-${c}-${d}`}>
          <line x1={P.x} y1={P.y} x2={H.x} y2={H.y} className="ns-hline" />
          <g transform={`translate(${H.x} ${H.y})`}><g style={INV}><circle r={4.6} className="ns-hdot" /></g></g>
        </g>);
      }
    }
    return out;
  }, [g, net, p.nodes, p.primary, p.showHandles, straight]);

  const regionEls = p.showRegions ? net.regions.filter(rg => rg.visible).map(rg => <path key={rg.id} d={rg.cells.map(cellD).join('')} className={`ns-region${rg.id === p.region ? ' active' : ''}`} style={{ fill: rg.color, stroke: rg.color }} />) : null;

  return <svg className="gs-overlay ns-overlay" width={frame.w} height={frame.h} viewBox={`0 0 ${frame.w} ${frame.h}`} preserveAspectRatio="none" data-testid="ns-overlay">
    {regionEls}
    {p.showCells && [...p.cells].map(k => <path key={k} d={cellD(k)} className="ns-cell sel" />)}
    {p.showCells && p.hoverCell && !p.cells.has(p.hoverCell) && <path d={cellD(p.hoverCell)} className="ns-cell hot" />}
    {p.showNet && <g className={`ns-net${straight ? ' straight' : ''}`}>
      <path d={paths.h + paths.v} className="ns-halo" />
      <path d={paths.h + paths.v} className="ns-edge" />
    </g>}
    {p.hoverEdge && p.hoverEdge !== p.edge && <path d={edgeD(p.hoverEdge)} className="ns-edge hot" />}
    {p.edge && <path d={edgeD(p.edge)} className="ns-edge sel" />}
    {p.guideX !== null && <line x1={(p.guideX / 100) * frame.w} x2={(p.guideX / 100) * frame.w} y1={-5000} y2={5000} className="ns-guide" />}
    {p.guideY !== null && <line y1={(p.guideY / 100) * frame.h} y2={(p.guideY / 100) * frame.h} x1={-5000} x2={5000} className="ns-guide" />}
    {handleEls}
    {p.showNet && nodeEls}
  </svg>;
}

export default memo(NetOverlay);
