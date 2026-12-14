import test from 'node:test';
import assert from 'node:assert/strict';
import { defaultAnim, defaultColor, defaultField, defaultInk, defaultLayer, defaultMapping, defaultMod, defaultPattern, defaultSize, defaultSource, defaultTrack } from './defaults';
import { generateLayer } from './generate';
import { createFieldEvaluator, evalModulation, modSourceValue, newModResult } from './fields';
import type { HalftoneLayer } from './types';

const W = 400, H = 300;
const options = { W, H, time: 0, pointer: { x: 50, y: 50 } };
const ramp = [{ pos: 0, color: '#000000' }, { pos: 1, color: '#ffffff' }];
const flat = (): HalftoneLayer => defaultLayer({
  pattern: defaultPattern({ type: 'square', spacingX: 24, spacingY: 24, rotation: 0 }),
  mapping: defaultMapping({ source: defaultSource({ kind: 'constant', value: 0.6, ramp }), size: defaultSize({ max: 20 }) }),
  color: defaultColor({ inks: [defaultInk({ channel: 'luma' })] }),
});
const elements = (layer: HalftoneLayer, time = 0) => generateLayer(layer, { seed: 7 }, { ...options, time }).inks[0].elements;
const signature = (layer: HalftoneLayer, time = 0) => {
  const e = elements(layer, time);
  const checksum = (values: Float32Array) => {
    let sum = 0;
    for (let i = 0; i < e.n; i++) sum += values[i] * (1 + (i % 7) * 0.13);
    return sum.toFixed(3);
  };
  return `${e.n}:${checksum(e.x)}:${checksum(e.y)}:${checksum(e.size)}`;
};

test('custom curve and field modulation sources animate over time', () => {
  const curveLayer = flat();
  curveLayer.modulation = [defaultMod({ source: 'curve', target: 'position', amount: 0.8, frequency: 2, speed: 0.5 })];
  assert.notEqual(signature(curveLayer, 0), signature(curveLayer, 0.5));

  const fieldLayer = flat();
  fieldLayer.fields = [defaultField('radial', { x: 25, y: 50, radius: 25 })];
  fieldLayer.modulation = [defaultMod({ source: 'field', target: 'position', amount: 0.8, fieldId: fieldLayer.fields[0].id, speed: 0.5 })];
  assert.notEqual(signature(fieldLayer, 0), signature(fieldLayer, 0.5));
});

test('field input with an invalid id does not silently select another field', () => {
  const fields = [defaultField('radial')], evaluator = createFieldEvaluator(fields, W, H, 0);
  assert.equal(evaluator.scalarOf('missing-field', 0, 0), 0.5);
  assert.ok(evaluator.scalarOf(fields[0].id, W / 2, H / 2) > 0.5);
});

test('position modulators combine their direction vectors', () => {
  const mods = [
    defaultMod({ source: 'sine', target: 'position', amount: 1, frequency: 0.5, phase: 90, direction: 0 }),
    defaultMod({ source: 'sine', target: 'position', amount: 1, frequency: 0.5, phase: 90, direction: 90 }),
  ];
  const result = newModResult();
  evalModulation(mods, 0, 0, W, H, 0, W / 2, H / 2, null, result);
  assert.ok(result.positionX > 0.99);
  assert.ok(result.positionY > 0.99);
});

test('cosmic orbit source varies over time and orbit target displaces dots', () => {
  const mod = defaultMod({ source: 'orbit', frequency: 4, speed: 0.5 });
  assert.notEqual(modSourceValue(mod, 100, 120, W, H, 0, W / 2, H / 2, null), modSourceValue(mod, 100, 120, W, H, 0.5, W / 2, H / 2, null));
  const base = flat(), orbiting = flat();
  orbiting.modulation = [defaultMod({ source: 'sine', target: 'orbit', amount: 0.8, frequency: 2 })];
  assert.notEqual(signature(base), signature(orbiting));
});

test('animated size remains visible after overlap limiting', () => {
  const layer = flat();
  layer.animation = defaultAnim({ enabled: true, mode: 'oscillate', duration: 1, tracks: [defaultTrack({ target: 'size', amplitude: 100 })] });
  const still = elements(layer, 0), moving = elements(layer, 0.25);
  assert.ok(moving.size[0] > still.size[0] * 1.5, `animated ${moving.size[0]} should visibly exceed static ${still.size[0]}`);
});
