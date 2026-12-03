import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampPan, clampPanView, clampScale, swipeVerdict, releaseVerdict } from '../shared/zoomMath.ts';

const box = { w: 100, h: 200 };

test('no panning at 1x', () => {
  assert.deepEqual(clampPan(1, 40, -30, box), { x: 0, y: 0 });
});

test('pan is limited so the zoomed photo always covers its box', () => {
  assert.deepEqual(clampPan(2, 80, 0, box), { x: 50, y: 0 }); // (2-1)*100/2
  assert.deepEqual(clampPan(2, -80, -500, box), { x: -50, y: -100 });
  assert.deepEqual(clampPan(3, 10, 20, box), { x: 10, y: 20 });
});

test('scale stays between 1x and 5x', () => {
  assert.equal(clampScale(0.4), 1);
  assert.equal(clampScale(2.5), 2.5);
  assert.equal(clampScale(9), 5);
});

test('swipeVerdict: left delete, right keep, up later, small moves nothing', () => {
  const card = { w: 300, h: 600 };
  assert.equal(swipeVerdict(-120, 0, card), 'delete'); // > 30% width
  assert.equal(swipeVerdict(120, 10, card), 'keep');
  assert.equal(swipeVerdict(5, -200, card), 'later'); // > 25% height, mostly vertical
  assert.equal(swipeVerdict(40, -60, card), null);
  assert.equal(swipeVerdict(-100, -170, card), 'later'); // vertical dominates
  assert.equal(swipeVerdict(0, 300, card), null); // swipe down does nothing
});

test('a release after any multi-touch never swipes (C1)', () => {
  const card = { w: 360, h: 640 };
  assert.equal(releaseVerdict({ mx: -130, my: 0, card, sawMultiTouch: true, zoomed: false }), null);
  assert.equal(releaseVerdict({ mx: 0, my: -200, card, sawMultiTouch: true, zoomed: false }), null);
  assert.equal(releaseVerdict({ mx: -130, my: 0, card, sawMultiTouch: false, zoomed: true }), null);
  assert.equal(releaseVerdict({ mx: -130, my: 0, card, sawMultiTouch: false, zoomed: false }), 'delete');
});

test('F2: a zoomed photo pans across the whole screen, edges flush with the screen, never past them', () => {
  const card = { left: 14, top: 58, w: 384, h: 497 }, view = { w: 412, h: 915 };
  // 2x: 768 x 994, centred on the card (206, 306.5). Horizontally it may move 178 each way (flush with 0 and 412).
  assert.deepEqual(clampPanView(2, 999, 0, card, view).x, 178);
  assert.deepEqual(clampPanView(2, -999, 0, card, view).x, -178);
  // Vertically the photo is taller than the screen: its bottom must reach 915 and its top stay at or above 0.
  assert.equal(clampPanView(2, 0, 0, card, view).y, 111.5);   // no black gap under the photo
  assert.equal(clampPanView(2, 0, 999, card, view).y, 190.5);  // top flush with the screen top
  // Smaller than the screen in one direction (1.05x wide = 403 < 412): it stays fully on screen.
  const r = clampPanView(1.05, 50, 0, card, view);
  assert.ok(Math.abs(r.x - 4.4) < 0.01, String(r.x));
});
