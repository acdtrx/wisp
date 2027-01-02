# Frontend Rules

How UI code is written, and the project's design.

- The client is an observer: it sends input and commands and renders the server's state.
  How that state reaches it: `ARCHITECTURE.md`.
- Give every view its own URL.
- Build a theme as a set of design tokens. Make all text meet WCAG AA (4.5:1) in every
  theme.
- Bundle JavaScript, CSS and fonts with the app, or use system defaults.
- Put one component in each file, and a view's components, styles and tests in one
  folder. A small component only that file uses may stay in it, unexported.
- Make every interactive element reachable by keyboard, with an accessible name and
  visible focus.

## Design `[PROJECT]`

Wisp is used from a desktop browser and from a phone. The consoles are the one exception
to [`PHONE-RULES.md`](PHONE-RULES.md): they are desktop only. What each screen shows, and
how it changes at phone widths: [`specs/UI.md`](specs/UI.md).

### Look

Clean and professional with subtle depth, after Linear and Vercel. The palette is
"Will-o'-the-Wisp": a luminous teal accent on cool neutrals with a faint teal cast. The
dark theme, "Dusk", is deep spruce, neither slate nor black.

The tokens and their value in each theme are in `frontend/src/index.css`: the light set in
`@theme`, the dark set under `:root[data-theme='dark']`.

| Token | For |
|-------|-----|
| `surface`, `surface-sidebar`, `surface-card` | The canvas, the left panel, cards. In both themes the panel is the deepest and cards the lightest |
| `surface-border`, `surface-input` | Borders and dividers; the fill of a text field |
| `accent`, `accent-hover` | Primary actions and active states: icons and filled buttons, never text |
| `accent-text` | Accent as text: links, active tabs, badges |
| `accent-soft` | The accent's background wash: selected rows, active tabs, hover |
| `accent-bright` | The far end of the accent's gradient; never text or a fill of its own |
| `status-running`, `status-warning`, `status-stopped`, `status-transition` | Running and success; paused, warnings and a needed restart; stopped, errors and danger; a state on its way to another |
| `status-running-soft`, `status-warning-soft`, `status-stopped-soft` | Their background washes |
| `text-primary`, `text-secondary`, `text-muted` | Text, muted the faintest |
| `console`, `console-text` | The terminal and the VM's screen, dark in both themes |

- Use a `*-soft` token for every background wash. A tinted border is the solid token with
  opacity (`border-status-stopped/30`).
- Keep every text and status token at 4.5:1 on each of the four surfaces, each status
  token at 4.5:1 on its own wash too, and `accent` at 3:1 on cards. Compute the ratio
  before changing a surface or a text token. Set no text with opacity
  (`text-text-muted/70`): the faintest text is `text-muted`.
- In the dark theme a running workload glows: its tile on Home, its icon in the left
  panel and in its page's header. Give that glow to nothing else, so it always means
  running. The Wisp glyph has one of its own, in the accent, in the top bar and on the
  login page: those two add it, never the glyph component.
- The theme is the viewer's, not the server's: it is kept in the browser, and follows the
  OS until the viewer picks one.

Text is set in the system font. **Bricolage Grotesque 600** (`font-display`), bundled in
`frontend/src/assets/fonts/`, is for brand moments: the wordmark, the login title, Home's
greeting and the heading of a full-page state. A card's title and a field's label are
small, all capitals and muted. State changes take 150 ms.

### Data

A page shows, edits or acts:

- **Show**: the page is the server's state, live, as text.
- **Edit**: one Edit per group of settings opens a form with the values as they are then.
  Save sends what changed in one request and closes the form; a failure keeps it open with
  the error. The last save wins. Creating a workload is a page of its own.
- **Act**: a switch or a button acts at once, in one request.

A command's control is busy until the server answers, with its ack or with the end of its
job. The page itself changes when the stream brings the new state.

### Errors

- Keep an error on screen until the user dismisses it or runs that command again.
- Show an error where it belongs: on the row or in the card it is about, or in the form
  that failed.
- Keep the data already shown when a read of it fails, with the error above it. With no
  data shown, the error is the view, with a Retry.

### Buttons

- Make an action an icon button with a `title`. Give a text label to the commit of a form
  or a dialog, and where the user asks for one.
- Choose the variant by what the action does: primary commits, danger (filled) confirms a
  destroy, `neutral-danger` removes or clears outside a confirm, neutral is the rest.
- Say in the `title` why a disabled control is off.
- Make a control that only navigates a link with a button's look.

### Cards and rows

- Put a page's content in cards, and a card's actions at the right of its header. Add is
  there too: `Plus`, with a second icon for the kind of thing where a card adds several.
- Order a row's actions: its own first (mount, test, restore), then Edit, then Delete.
- Show a row's state as a dot before its label.
- Change one row in one request, through an operation on that row, never by sending the
  whole list back. A route that takes the whole list by design says so in its spec.
- Create and edit a row in a modal form. A single value, such as a name, may be typed in
  place.

### Modal form editor

- Write one modal for each kind of thing, named after it; it owns its form, its checks and
  its request.
- Show what cannot be edited as text, not as a disabled field.
- Under a write-only secret, say that leaving it empty keeps the one on file.
- Ask before an action that deletes stored data, at the action itself, naming exactly what
  goes. An action that deletes nothing stored does not ask.
