import assert from 'node:assert/strict';
import test from 'node:test';
import { newProject } from '../../gradient/engine/model';
import { exportCode, exportPageSvg, type ShapeModel } from './geometry';

const textShape = (fill: boolean): ShapeModel => ({
  id: 'gradient-text',
  name: 'Gradient text',
  kind: 'polygon',
  points: [{ x: 100, y: 80 }, { x: 500, y: 80 }, { x: 500, y: 240 }, { x: 100, y: 240 }],
  closed: true,
  fill: 'none',
  stroke: 'none',
  strokeWidth: 0,
  paint: { project: newProject(), fill, stroke: false, css: false },
  text: {
    value: 'Hi', font: 'Arial', fontSize: 48, weight: '700', italic: false,
    fill: '#fff', stroke: 'none', strokeWidth: 0, draw: false, duration: 1,
    letterSpacing: 0, lineSpacing: 1, glyphShapes: [], width: 100, height: 40,
    content: '<path d="M0 0H20V20H0Z" fill="#fff"/>',
  },
});

test('gradient paint overlays editable SVG text in single-shape and page exports', () => {
  const shape = textShape(true);
  const single = exportCode(shape, 'SVG');
  const page = exportPageSvg([shape]);

  for (const svg of [single, page]) {
    assert.match(svg, /sfp-text-gradient-text-mask/);
    assert.match(svg, /mask-type:alpha/);
    assert.match(svg, /<path d="M0 0H20V20H0Z"/);
    assert.match(svg, /<g transform="matrix\(/);
  }
});

test('text SVG exports keep their original fill when gradient fill is disabled', () => {
  const svg = exportCode(textShape(false), 'SVG');
  assert.doesNotMatch(svg, /sfp-text-gradient-text-mask/);
  assert.match(svg, /<path d="M0 0H20V20H0Z"/);
});
