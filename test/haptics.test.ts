import { test } from 'node:test';
import assert from 'node:assert/strict';
import { crossed, tick, zoneOf } from '../web/src/haptics.ts';

test('tick never throws without vibration support', () => {
  const nav = globalThis.navigator;
  Object.defineProperty(globalThis, 'navigator', { value: {}, configurable: true });
  try { assert.doesNotThrow(() => tick()); } finally { Object.defineProperty(globalThis, 'navigator', { value: nav, configurable: true }); }
});

test('crossed: only when the decide zone changes', () => {
  assert.equal(crossed(null, 'keep'), true);
  assert.equal(crossed('keep', 'keep'), false);
  assert.equal(crossed('keep', null), true);
  assert.equal(crossed(null, null), false);
});

test('zoneOf matches where letting go decides, and never while zoomed', () => {
  const box = { w: 400, h: 600 };
  assert.equal(zoneOf(130, 0, box, false), 'keep');   // past 30% of the width
  assert.equal(zoneOf(100, 0, box, false), null);     // the glow shows (15%) but letting go decides nothing
  assert.equal(zoneOf(-130, 0, box, false), 'delete');
  assert.equal(zoneOf(0, -160, box, false), 'later'); // past 25% of the height
  assert.equal(zoneOf(300, 0, box, true), null);      // zoomed: pans, never decides
});
