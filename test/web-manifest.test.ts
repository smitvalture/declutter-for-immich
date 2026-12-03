import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

test('home-screen shortcuts open each tab, and colours match the app', () => {
  const m = JSON.parse(readFileSync('web/public/manifest.webmanifest', 'utf8'));
  assert.deepEqual(m.shortcuts.map((s: any) => [s.name, s.url]),
    [['Review', '/'], ['Progress', '/?tab=progress'], ['Recently deleted', '/?tab=deleted'], ['Settings', '/?tab=settings']]);
  assert.equal(m.theme_color, m.background_color);
  assert.match(readFileSync('web/index.html', 'utf8'), new RegExp(`name="theme-color" content="${m.theme_color}"`));
  assert.match(readFileSync('web/src/style.css', 'utf8'), new RegExp(`--bg: ${m.theme_color};`)); // status bar = app surface
});
