import test from 'node:test';
import assert from 'node:assert/strict';
import { hasBundledItalic, pickBundledFont, type BundledFont } from './fontFiles';

const FONTS: BundledFont[] = [
  { family: 'Inter', file: 'inter/Inter.ttf' }, { family: 'Inter', file: 'inter/Inter-Italic.ttf', style: 'italic' },
  { family: 'Lobster', file: 'lobster/Lobster-Regular.ttf' },
];

test('regression: italic loads the italic outline file when the family has one', () => {
  assert.equal(pickBundledFont(FONTS, 'Inter', false)!.font.file, 'inter/Inter.ttf');
  const italic = pickBundledFont(FONTS, 'Inter', true)!;
  assert.equal(italic.font.file, 'inter/Inter-Italic.ttf');
  assert.equal(italic.italicApplied, true);
});

test('families without an italic file keep the upright outlines and say so', () => {
  const lobster = pickBundledFont(FONTS, 'Lobster', true)!;
  assert.equal(lobster.font.file, 'lobster/Lobster-Regular.ttf');
  assert.equal(lobster.italicApplied, false);
  assert.equal(hasBundledItalic(FONTS, 'Lobster'), false);
  assert.equal(hasBundledItalic(FONTS, 'Inter'), true);
  assert.equal(pickBundledFont(FONTS, 'Arial', false), null);
});
