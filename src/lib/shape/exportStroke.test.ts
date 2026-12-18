import assert from 'node:assert/strict';
import test from 'node:test';
import { exportCode, type ShapeModel } from './geometry';

const line = (over: Partial<ShapeModel> = {}): ShapeModel => ({
  id: 'ink', name: 'Drawn line', kind: 'path', closed: false, fill: 'none', stroke: '#69dfb5', strokeWidth: 8, ink: true,
  points: [{ x: 100, y: 100 }, { x: 300, y: 200 }, { x: 500, y: 100 }], ...over,
});

test('a drawn line keeps its stroke in the SVG export (it used to come out invisible)', () => {
  const svg = exportCode(line(), 'SVG');
  assert.match(svg, /fill="none"/);
  assert.match(svg, /stroke="#69dfb5"/);
  assert.match(svg, /stroke-width="8"/);
  assert.match(svg, /stroke-linecap="round"/);
});

test('the viewBox grows by half the stroke so the edge is not clipped', () => {
  const svg = exportCode(line(), 'SVG');
  assert.match(svg, /viewBox="-4 -4 1008 608"/);
});

test('unstroked shapes keep the plain export', () => {
  const svg = exportCode(line({ stroke: 'none', strokeWidth: 0, fill: '#fff', closed: true }), 'SVG');
  assert.doesNotMatch(svg, /stroke/);
  assert.match(svg, /viewBox="0 0 1000 600"/);
});

test('a stroke-only shape says so in the CSS exports instead of silently going blank', () => {
  assert.match(exportCode(line(), 'HTML + CSS'), /background: transparent; \/\* stroke-only shape/);
  assert.match(exportCode(line({ fill: '#123456', closed: true }), 'REACT'), /background: #123456;/);
});
