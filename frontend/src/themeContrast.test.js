/*
 * The contrast rule of docs/FRONTEND-RULES.md (Look), on the colours index.css declares:
 * every text and status token on each surface, and the accent's text and the running
 * colour on the wash they are set on.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const css = readFileSync(new URL('./index.css', import.meta.url), 'utf8');

/** The `--color-*` hex values the block opening with `selector` declares, by token. */
function colorsOf(selector) {
  const start = css.indexOf(`${selector} {`);
  assert.notEqual(start, -1, `index.css has a ${selector} block`);
  const block = css.slice(start, css.indexOf('\n}', start));
  return Object.fromEntries([...block.matchAll(/^ {2}--color-([a-z-]+): (#[0-9a-f]{6});/gm)].map(([, token, hex]) => [token, hex]));
}

const light = colorsOf('@theme');
const THEMES = { light, dark: { ...light, ...colorsOf(":root[data-theme='dark']") } };

/** WCAG relative luminance. */
function luminance(hex) {
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(a, b) {
  const [lighter, darker] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (lighter + 0.05) / (darker + 0.05);
}

const SURFACES = ['surface', 'surface-sidebar', 'surface-card', 'surface-input'];
const TEXT = ['text-primary', 'text-secondary', 'text-muted', 'accent-text', 'status-running', 'status-warning', 'status-stopped', 'status-transition'];
const PAIRS = [
  ...TEXT.flatMap((token) => SURFACES.map((surface) => [token, surface, 4.5])),
  ['accent-text', 'accent-soft', 4.5],
  ['status-running', 'status-running-soft', 4.5],
  ['accent', 'surface-card', 3],
];

for (const [theme, colors] of Object.entries(THEMES)) {
  test(`${theme} theme: text and status colours hold their contrast`, () => {
    const low = PAIRS
      .map(([token, on, floor]) => [token, on, floor, contrast(colors[token], colors[on])])
      .filter(([, , floor, ratio]) => !(ratio >= floor))
      .map(([token, on, floor, ratio]) => `${token} on ${on}: ${ratio.toFixed(2)}, under ${floor}`);
    assert.deepEqual(low, []);
  });
}
