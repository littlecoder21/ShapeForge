import test from 'node:test';
import assert from 'node:assert/strict';
import type { TextShapeData } from '../../lib/shape/geometry';
import { decorationStroke, frameScale, localizePoints, textExtent, textFrame, toLocal, withDecorations } from './decorate';
import { buildTextData } from './textContent';

const base = (): TextShapeData => buildTextData({
  value: 'Hi', font: 'sans-serif', fontSize: 48, weight: '400', italic: false, fill: '#fff', stroke: '#69dfb5', strokeWidth: 3,
  draw: false, animationPlaying: true, duration: 3, letterSpacing: 0, lineSpacing: 120, glyphShapes: [], advances: [30, 14],
  vectorGlyphs: [], strokes: [], drawMode: 'outline',
});

test('frame maps text coordinates to the artboard and back, including scale and rotation', () => {
  const text = { width: 200, height: 100 };
  const frame = textFrame([{ x: 100, y: 50 }, { x: 300, y: 50 }, { x: 300, y: 150 }, { x: 100, y: 150 }], text)!;
  assert.deepEqual(toLocal(frame, { x: 200, y: 100 }), { x: 100, y: 50 });
  assert.equal(frameScale(frame), 1);
  const scaled = textFrame([{ x: 0, y: 0 }, { x: 400, y: 0 }, { x: 400, y: 200 }, { x: 0, y: 200 }], text)!;
  assert.equal(frameScale(scaled), 2);
  assert.deepEqual(toLocal(scaled, { x: 200, y: 100 }), { x: 100, y: 50 });
  const turned = textFrame([{ x: 0, y: 0 }, { x: 0, y: 200 }, { x: -100, y: 200 }, { x: -100, y: 0 }], text)!; // rotated 90°
  const back = toLocal(turned, { x: -50, y: 100 })!;
  assert.ok(Math.abs(back.x - 100) < 1e-6 && Math.abs(back.y - 50) < 1e-6);
  const moved = localizePoints([{ x: 200, y: 100, out: { x: 220, y: 100 } }], frame)!;
  assert.deepEqual(moved[0], { x: 100, y: 50, out: { x: 120, y: 50 } });
});

test('a decoration on plain text keeps the letters and starts the stroke order', () => {
  const text = base();
  const first = decorationStroke({ d: 'M 0 0 L 10 10', closed: false, color: '#f00', width: 4 }, []);
  const next = withDecorations(text, [first], { advances: [30, 14] });
  assert.equal(next.draw, true);
  assert.equal(next.drawMode, 'custom');
  assert.equal(next.underlay, true);
  assert.deepEqual(next.customStrokes?.map(item => item.id), [first.id]);
  assert.match(next.content, /<text /); // the letters stay visible under the decoration
  assert.match(next.content, /data-stroke-id/);
  assert.match(next.content, /stroke="#f00"/);
});

test('later decorations continue the serial numbers after existing strokes', () => {
  const first = decorationStroke({ d: 'M 0 0 L 10 10', closed: false, color: '#f00', width: 4 }, []);
  let text = withDecorations(base(), [first], { advances: [30, 14] });
  const second = decorationStroke({ d: 'M 5 5 L 50 5', closed: false, color: '#0f0', width: 2 }, text.strokePaths ?? []);
  text = withDecorations(text, [second], { advances: [30, 14] });
  assert.deepEqual(text.strokePaths?.map(item => item.id), [first.id, second.id]);
  assert.equal(second.name, 'Decoration 2');
  // an explicit order keeps the new one last too
  const ordered = withDecorations({ ...text, strokeOrder: [second.id, first.id] }, [decorationStroke({ d: 'M 1 1 L 2 2', closed: false, color: '#00f', width: 2 }, text.strokePaths ?? [])], { advances: [30, 14] });
  assert.equal(ordered.strokeOrder?.length, 3);
  assert.equal(ordered.strokeOrder?.[2], ordered.customStrokes?.[2].id);
});

test('replacing a decoration swaps its geometry without changing its number', () => {
  const first = decorationStroke({ d: 'M 0 0 L 10 10', closed: false, color: '#f00', width: 4 }, []);
  const text = withDecorations(base(), [first], { advances: [30, 14] });
  const fixed = withDecorations(text, [{ ...first, d: 'M 0 0 C 5 0 10 5 10 10', closed: false }], { advances: [30, 14], replaceId: first.id });
  assert.equal(fixed.strokePaths?.length, 1);
  assert.equal(fixed.strokePaths?.[0].id, first.id);
  assert.equal(fixed.strokePaths?.[0].d, 'M 0 0 C 5 0 10 5 10 10');
  assert.equal(fixed.customStrokes?.length, 1);
});

test('the standalone extent grows to hold decorations drawn outside the text box', () => {
  const text = base();
  assert.deepEqual(textExtent(text), { x: 0, y: 0, w: text.width, h: text.height });
  const out = decorationStroke({ d: `M -20 ${text.height + 10} L ${text.width + 30} ${text.height + 40}`, closed: false, color: '#f00', width: 4 }, []);
  const next = withDecorations(text, [out], { advances: [30, 14] });
  const box = textExtent(next);
  assert.ok(box.x <= -22 && box.y === 0);
  assert.ok(box.w >= text.width + 52 && box.h >= text.height + 42);
});
