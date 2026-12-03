import { test } from 'node:test';
import assert from 'node:assert/strict';
import { entryHistory, tabFromSearch, tabNavigator, urlFor } from '../web/src/nav.ts';

test('tab and category live in the address', () => {
  assert.equal(tabFromSearch(''), 'review');
  assert.equal(tabFromSearch('?tab=progress'), 'progress');
  assert.equal(tabFromSearch('?tab=deleted&c=burst'), 'deleted');
  assert.equal(tabFromSearch('?tab=settings'), 'settings');
  assert.equal(tabFromSearch('?tab=nonsense'), 'review');
  assert.equal(urlFor('review', ''), '/');
  assert.equal(urlFor('review', 'burst'), '/?c=burst');
  assert.equal(urlFor('progress', 'burst'), '/?tab=progress&c=burst');
});

test('a shortcut into another tab still has Review behind it for the back gesture', () => {
  assert.deepEqual(entryHistory('?tab=progress'), ['/', '/?tab=progress']);
  assert.deepEqual(entryHistory('?tab=deleted&c=burst'), ['/?c=burst', '/?tab=deleted&c=burst']);
  assert.deepEqual(entryHistory('?c=blurry'), ['/?c=blurry']);
  assert.deepEqual(entryHistory(''), ['/']);
});

function fakeHistory(state: any = null) {
  const calls: string[] = [];
  const h = {
    state,
    back() { calls.push('back'); },
    pushState(st: any, _t: string, url: string) { calls.push(`push ${url}`); h.state = st; },
    replaceState(st: any, _t: string, url: string) { calls.push(`replace ${url}`); h.state = st; },
  };
  return { h, calls };
}

test('a fast double tap on Review goes back once, never out of the app', () => {
  const { h, calls } = fakeHistory();
  const shown: string[] = [];
  const nav = tabNavigator(h, (t) => shown.push(t), 'review');
  nav.go('progress', '');
  nav.go('review', '');
  nav.go('review', ''); // second tap before popstate arrives
  assert.deepEqual(calls, ['push /?tab=progress', 'back']);
  nav.popped('review');
  assert.deepEqual(shown, ['progress', 'review']);
});

test('switching tabs quickly keeps exactly one entry above Review', () => {
  const { h, calls } = fakeHistory();
  const nav = tabNavigator(h, () => {}, 'review');
  nav.go('progress', 'burst');
  nav.go('deleted', 'burst'); // before any re-render
  assert.deepEqual(calls, ['push /?tab=progress&c=burst', 'replace /?tab=deleted&c=burst']);
});

test('with no entry of ours to go back to, Review replaces the address instead of leaving', () => {
  const { h, calls } = fakeHistory(null); // e.g. history state lost
  const shown: string[] = [];
  const nav = tabNavigator(h, (t) => shown.push(t), 'progress');
  nav.go('review', 'blurry');
  assert.deepEqual(calls, ['replace /?c=blurry']);
  assert.deepEqual(shown, ['review']);
});

test('V1: a reload on Progress keeps the history it already has (no extra Review entry)', () => {
  assert.deepEqual(entryHistory('?tab=progress', { tab: 'progress' }), []);
  assert.deepEqual(entryHistory('?tab=progress', null), ['/', '/?tab=progress']);
});
