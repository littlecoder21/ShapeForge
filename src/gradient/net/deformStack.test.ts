import test from 'node:test';
import assert from 'node:assert/strict';
import { DEFORM_DEFAULTS, DEFORM_INFO, DEFORM_USES, addDeform, duplicateDeform, moveDeform, removeDeform, setAllDeforms, updateDeform, DEFORM_LIMIT } from './deformStack';
import { cloneNet, normalizeNet } from './normalize';
import { createRegion, allCellKeys, deleteRegion } from './regions';
import { renderNetPixels } from './raster';
import { createNet } from './topology';
import { DEFORM_KINDS } from './types';

const base = () => createNet({ rows: 4, cols: 4, colors: ['#ff0066', '#00c8ff', '#ffd000'], seed: 4 });

test('every deformation kind has info, defaults and a parameter list', () => {
  for (const k of DEFORM_KINDS) {
    assert.ok(DEFORM_INFO[k].label && DEFORM_INFO[k].hint, k);
    assert.ok(DEFORM_DEFAULTS[k], k);
    assert.ok(DEFORM_USES[k].includes('strength'), k);
  }
});

test('addDeform appends with unique stable ids and never touches nodes or handles', () => {
  let n = base();
  const nodesBefore = JSON.stringify(n.nodes);
  const ids = new Set<string>();
  for (const k of DEFORM_KINDS) { const r = addDeform(n, k); assert.ok(r.id, k); ids.add(r.id!); n = r.net; }
  assert.equal(n.deform.length, DEFORM_KINDS.length);
  assert.equal(ids.size, DEFORM_KINDS.length);
  assert.equal(JSON.stringify(n.nodes), nodesBefore, 'the control net is untouched');
  assert.equal(n.deform[0].kind, 'wave');
  assert.equal(n.deform[0].speed, 0, 'static unless animated on purpose');
});

test('the stack is limited and a full stack refuses politely', () => {
  let n = base();
  for (let i = 0; i < DEFORM_LIMIT; i++) n = addDeform(n, 'wave').net;
  const full = addDeform(n, 'swirl');
  assert.equal(full.id, null);
  assert.equal(full.net, n);
});

test('update validates, reorder / duplicate / remove keep the others intact', () => {
  let n = addDeform(addDeform(base(), 'wave').net, 'swirl').net;
  const [a, b] = n.deform.map(d => d.id);
  n = updateDeform(n, a, { strength: 7, radius: -5 });
  assert.equal(n.deform[0].strength, 1, 'clamped to the valid range');
  assert.equal(n.deform[0].radius, 0);
  n = moveDeform(n, b, -1);
  assert.deepEqual(n.deform.map(d => d.id), [b, a]);
  assert.equal(moveDeform(n, b, -1), n, 'moving past the top changes nothing');
  const dup = duplicateDeform(n, b);
  assert.equal(dup.net.deform.length, 3);
  assert.equal(dup.net.deform[1].kind, 'swirl');
  assert.notEqual(dup.id, b);
  n = removeDeform(dup.net, b);
  assert.deepEqual(n.deform.map(d => d.id), [dup.id, a]);
  assert.equal(removeDeform(n, 'nope'), n);
  assert.equal(updateDeform(n, 'nope', { strength: 0.5 }), n);
});

test('a deformation masked to a region survives edits and loses its mask when the region is deleted', () => {
  const m = base();
  const { net: withRegion, id: rid } = createRegion(m, allCellKeys(m).slice(0, 2));
  let n = addDeform(withRegion, 'bulge').net;
  n = updateDeform(n, n.deform[0].id, { mask: rid });
  assert.equal(n.deform[0].mask, rid);
  assert.equal(updateDeform(n, n.deform[0].id, { mask: 'ghost' }).deform[0].mask, null, 'unknown region ids are dropped');
  assert.equal(deleteRegion(n, rid).deform[0].mask, null);
});

test('ids stay unique after a JSON round trip and new deformations never reuse them', () => {
  let n = base();
  for (let i = 0; i < 3; i++) n = addDeform(n, 'ripple').net;
  const back = normalizeNet(JSON.parse(JSON.stringify(n)))!;
  const next = addDeform(back, 'flow');
  const ids = next.net.deform.map(d => d.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(cloneNet(next.net).deform.length, 4);
});

test('toggle all', () => {
  let n = addDeform(addDeform(base(), 'wave').net, 'twist').net;
  n = setAllDeforms(n, false);
  assert.ok(n.deform.every(d => !d.enabled));
  assert.equal(setAllDeforms(n, false), n);
});

test('a deformation changes the picture but the same stack renders identically twice', () => {
  const plain = base(), bent = addDeform(plain, 'swirl').net;
  const a = renderNetPixels(plain, 120, 80, { quality: 'full' }).data, b = renderNetPixels(bent, 120, 80, { quality: 'full' }).data, c = renderNetPixels(bent, 120, 80, { quality: 'full' }).data;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff += Math.abs(a[i] - b[i]);
  assert.ok(diff > 0, 'swirl moves colour');
  assert.deepEqual(Array.from(b), Array.from(c), 'deterministic');
});
