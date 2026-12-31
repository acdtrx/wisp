/**
 * The console well's colours, from the `--color-console` tokens in index.css, for what
 * paints itself from JS: the terminal and the noVNC screen. Resolved at call time: the
 * values change with the theme, and callers re-apply them.
 *
 * @returns {{ background: string, foreground: string }}
 */
export function consoleTheme() {
  const styles = getComputedStyle(document.documentElement);
  return {
    background: styles.getPropertyValue('--color-console').trim(),
    foreground: styles.getPropertyValue('--color-console-text').trim(),
  };
}
