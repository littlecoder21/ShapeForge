import test from 'node:test';
import assert from 'node:assert/strict';
import { shaderMotionEnabled } from './animation';
import { rasterizeAnimationMask } from './raster';
import { buildScene } from './scene';
import { createNet } from './topology';
import { patchNodes } from './edit';
import { nodeKey } from './types';
import { normalizeNet } from './normalize';
import { outerNodesFixed, setOuterNodesFixed } from './edit';

test('shader motion defaults to interior nodes and honours saved per-node overrides', () => {
  const net = createNet({ rows: 4, cols: 4 });
  assert.equal(shaderMotionEnabled(net, 0, 0), false);
  assert.equal(shaderMotionEnabled(net, 0, 1), false);
  assert.equal(shaderMotionEnabled(net, 1, 1), true);

  net.nodes[nodeKey(net.rows[0], net.cols[0])].locked = false;
  net.nodes[nodeKey(net.rows[0], net.cols[0])].shaderMotion = true;
  const updated = patchNodes(net, [nodeKey(net.rows[1], net.cols[1])], { shaderMotion: false });
  const loaded = normalizeNet(JSON.parse(JSON.stringify(updated)))!;
  assert.equal(shaderMotionEnabled(loaded, 0, 0), true);
  assert.equal(shaderMotionEnabled(loaded, 1, 1), false);
});

test('shader motion mask follows per-node settings across the rendered mesh', () => {
  const net = createNet({ rows: 3, cols: 3 });
  const centerKey = nodeKey(net.rows[1], net.cols[1]);
  const sample = () => {
    const mask = rasterizeAnimationMask(buildScene(net, 96, 96, { quality: 'full', ss: 1, animationMask: true }));
    return mask.data[(48 * mask.w + 48) * 4];
  };
  assert.ok(sample() > 240, 'the interior node is fully animated');
  net.nodes[centerKey].shaderMotion = false;
  assert.equal(sample(), 0, 'disabling the only interior node leaves the mesh static');
  const border = net.nodes[nodeKey(net.rows[0], net.cols[0])];
  border.locked = false;
  border.shaderMotion = true;
  const mask = rasterizeAnimationMask(buildScene(net, 96, 96, { quality: 'full', ss: 1, animationMask: true }));
  assert.ok(mask.data[(1 * mask.w + 1) * 4] > 200, 'a border node can be manually enabled');
});

test('outer nodes are unlocked by default and can be explicitly fixed', () => {
  const net = createNet({ rows: 4, cols: 4 });
  assert.equal(outerNodesFixed(net), false);
  assert.equal(net.nodes[nodeKey(net.rows[0], net.cols[0])].locked, undefined);
  assert.equal(net.nodes[nodeKey(net.rows[3], net.cols[3])].locked, undefined);
  assert.equal(net.nodes[nodeKey(net.rows[1], net.cols[1])].locked, undefined);
  const defaultLoaded = normalizeNet(JSON.parse(JSON.stringify(net)))!;
  assert.equal(outerNodesFixed(defaultLoaded), false);

  const fixed = setOuterNodesFixed(net, true);
  assert.equal(outerNodesFixed(fixed), true);
  assert.ok(fixed.nodes[nodeKey(net.rows[0], net.cols[0])].locked);
  assert.ok(fixed.nodes[nodeKey(net.rows[3], net.cols[3])].locked);
  assert.equal(net.nodes[nodeKey(net.rows[0], net.cols[0])].locked, undefined, 'fixing is non-destructive');

  const loaded = normalizeNet(JSON.parse(JSON.stringify(fixed)))!;
  assert.equal(outerNodesFixed(loaded), true);
});
