import { test } from 'node:test';
import assert from 'node:assert/strict';
import { hostAllowed } from '../server/http.ts';

const custom = 'declutter.example.com';

test('the custom domain from DECLUTTER_HOST is an allowed host, with or without a port', () => {
  assert.equal(hostAllowed('declutter.example.com', custom), true);
  assert.equal(hostAllowed('Declutter.Example.com:443', custom), true);
});

test('only that exact name: not other names under it, look-alikes or other subdomains', () => {
  assert.equal(hostAllowed('evil.declutter.example.com', custom), false);
  assert.equal(hostAllowed('declutter.example.com.evil.example', custom), false);
  assert.equal(hostAllowed('photos.example.com', custom), false);
  assert.equal(hostAllowed('example.com', custom), false);
});

test('no DECLUTTER_HOST: nothing extra is allowed, not even an empty Host', () => {
  assert.equal(hostAllowed('declutter.example.com', ''), false);
  assert.equal(hostAllowed('', ''), false);
  assert.equal(hostAllowed('localhost:4747', ''), true);
});
