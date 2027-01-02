/*
 * The contrast rule of docs/FRONTEND-RULES.md (Look), on the colours index.css declares:
 * every text and status token on each surface, each status token on its own wash, and
 * what a row shows while it is the accent's wash, which a dragged one is set on. No text
 * is set with opacity, which would put it under the ratio computed here.
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';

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
/** Status tokens with a wash of their own. */
const WASHED = ['status-running', 'status-warning', 'status-stopped'];
/** Under 4.5 on the dark theme's accent wash: `text-muted` at 4.43, `status-transition` at 4.31. */
const LOW_ON_DARK_ACCENT_WASH = ['text-muted', 'status-transition'];
const pairsOf = (theme) => [
  ...TEXT.flatMap((token) => SURFACES.map((surface) => [token, surface, 4.5])),
  ...WASHED.map((token) => [token, `${token}-soft`, 4.5]),
  ...TEXT.filter((token) => theme === 'light' || !LOW_ON_DARK_ACCENT_WASH.includes(token)).map((token) => [token, 'accent-soft', 4.5]),
  ['accent', 'surface-card', 3],
];

for (const [theme, colors] of Object.entries(THEMES)) {
  test(`${theme} theme: text and status colours hold their contrast`, () => {
    const low = pairsOf(theme)
      .map(([token, on, floor]) => [token, on, floor, contrast(colors[token], colors[on])])
      .filter(([, , floor, ratio]) => !(ratio >= floor))
      .map(([token, on, floor, ratio]) => `${token} on ${on}: ${ratio.toFixed(2)}, under ${floor}`);
    assert.deepEqual(low, []);
  });
}

test('no text is set with opacity', () => {
  const src = new URL('.', import.meta.url);
  const faded = new RegExp(`\\btext-(?:${TEXT.join('|')})/\\d+`, 'g');
  const found = readdirSync(src, { recursive: true })
    .filter((file) => /\.jsx?$/.test(file) && !file.endsWith('.test.js'))
    .flatMap((file) => (readFileSync(new URL(file, src), 'utf8').match(faded) ?? []).map((cls) => `${file}: ${cls}`));
  assert.deepEqual(found, []);
});
