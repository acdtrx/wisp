# Phone Rules

What a UI used on a phone adds to `FRONTEND-RULES.md`.

- Make every screen work on a phone, by touch, as well as on a desktop.
- Give text fields at least a 16px font, and leave pinch zoom on.
- On a touch device, let only a tap on a field open the keyboard. Route every programmatic focus through one
  module that makes that call.
- Put hover effects under `@media (hover: hover)`, and grow tap targets at phone widths.
