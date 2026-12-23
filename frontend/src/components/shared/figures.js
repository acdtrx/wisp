/*
 * A workload's figures, the two forms one set of items is shown in (docs/specs/UI.md,
 * Workload pages): the row (FiguresRow) and the card (FiguresCard). The items' shape is
 * FiguresRow's.
 */

import { formatDecimal } from '../../utils/formatters.js';

/** A percent's usual range; "100.0%" grows its slot. */
const PERCENT_SLOT = '99.9%';

/**
 * A running workload's CPU. It is a rate, so the stream's first sample has none (null):
 * a dash over an empty meter, which keep its place for the figure that follows.
 */
export function cpuFigure(percent) {
  return { label: 'CPU', value: percent == null ? '—' : `${formatDecimal(percent)}%`, slot: PERCENT_SLOT, percent: percent ?? 0 };
}

/** A meter's fill, in percent of its width: a percent held to 0–100. */
export function meterFill(percent) {
  return Math.min(100, Math.max(0, percent));
}

/**
 * The unit the row writes after each of its figures: a run of figures in the same unit
 * writes it once, after the last of them.
 */
export function rowUnits(figures) {
  return figures.map((f, i) => (f.unit && figures[i + 1]?.unit !== f.unit ? f.unit : null));
}

/**
 * The card's lines: first the identity items that have a value, each its label and its
 * value, `copy` for the one with a copy button (the address); then the live figures that
 * have a value, each its label, the unit written after the label, its value, and a meter
 * (its fill) for a percent.
 */
export function cardLines({ identity = [], live = [] }) {
  return {
    identity: identity
      .filter((item) => item.value)
      .map((item) => ({ label: item.label, value: item.value, mono: !!item.mono, copy: !!item.copy })),
    live: live
      .filter((f) => f.value != null)
      .map((f) => ({
        label: f.label,
        unit: f.unit ?? null,
        value: f.value,
        meter: f.percent == null ? null : meterFill(f.percent),
      })),
  };
}
