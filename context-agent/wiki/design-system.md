# Design system

> The rules for how the client's screens are drawn. Read this before writing any client UI. The product
> behavior behind these rules is in `context-human/concepts/ux.md`; the decisions that shaped them are
> ADR-012 to ADR-015. Keep this file current in the same change as any design-system change.

**Status:** The tokens, shared component baseline, and two-theme gallery are in `packages/ui`.
The Mac app uses the shared base styles and opens the lab with ⌘⇧D in its development server.
The Mac scratch shell and Settings page use the shared shell, fields, and feedback components.

## Hard rules

1. Feature code never defines a style. No raw color values, no arbitrary Tailwind values (bracket
   syntax), no inline `style`. Compose `@accomplice/ui` components and token-based utilities. The lint
   rule (ADR-014) enforces this. A genuine exception is made in code, beside the line, with a comment
   that says why.
2. Components read semantic tokens only, never palette values.
3. Every text and control color pair meets WCAG AA: 4.5:1 for text, 3:1 for control edges and meaningful
   graphics. The derivation function guarantees it; do not hand-pick a color to "fix" contrast.
4. Alignment is a first-order requirement. Each pane has one text edge at 16px and one fill edge at 8px.
   Bars in neighboring panes share a center line. Measure before calling a screen done.
5. Regions and rows are separated by space and tone, not lines. Use outlines for control edges;
   decorative lines are limited to table dividers, joined controls, menu separators, key caps,
   the one-pixel overlay edge in themes where overlays cannot be lighter than the page, and
   a labeled place-change rule within the conversation timeline.
6. Motion is for changes that happen to the user. Navigation the user chose (switching views, entering a
   mode) does not animate list rows.
7. US English in all UI copy.
8. Synthetic data only in the design lab and in tests. Never real Slack data.

## Tokens

Tokens are Tailwind v4 theme variables. Two layers (ADR-012).

### Palette layer

Per theme: three background tones, a text color, a muted text color, an accent, and status hues (ok,
warn, danger). The shipped palettes are Catppuccin Latte (light) and Macchiato (dark).

### Semantic layer

Produced from the palette by the derivation function.

| Token | Role |
| --- | --- |
| `color-bg` | The page: list, content area. |
| `color-bg-sunken` | The left column, the toolbar, the preview, cards. |
| `color-bg-deep` | Hover on sunken surfaces, neutral tags, avatars, inline code. |
| `color-text`, `color-text-muted` | Body text; secondary text and placeholders. |
| `color-accent`, `color-on-accent` | Accent as a fill (primary button, unread dot) and the text on it. |
| `color-accent-hover`, `color-danger-hover` | Contrasting tone steps for primary and danger hover. |
| `color-accent-text` | Accent as text on the page or on a tint. |
| `color-accent-tint`, `color-accent-tint-strong` | Selected and current fills; the changed-row marker. |
| `color-ok-*`, `color-warn-*`, `color-danger-*` | Each as `-text` and `-tint`. |
| `color-border`, `color-border-strong` | Decorative dividers (tables, joined controls, menu separators) and key caps. |
| `color-border-control` | The edge of inputs, selects, and unchecked controls. Must reach 3:1. |
| `color-ring` | Focus ring. |
| `color-avatar-0` through `color-avatar-12` | Outlined timeline initials and their strokes. |
| `overlay-bg`, `overlay-border`, `overlay-shadow` | The overlay treatment for the theme. |
| `color-scrim` | Behind a dialog. |

### Derivation rules

- `packages/ui/src/tokens/pairings.ts` is the usage inventory. Body and muted text (including
  placeholders) are checked on all four structural surfaces and all five tints. Accent text is checked
  on the page, overlay, neutral tag surface and both accent tints; status text on the page,
  overlay, neutral tag surface and its matching tint. On-accent text is checked on the resting
  and hovered fill. Danger text also passes on the danger hover tint. These text pairings target
  4.5:1. The inverted tooltip checks the reversed `bg` on `text` pair.
- Accent fills used as meaningful marks, control borders, and focus rings target 3:1 on all listed
  structural surfaces and tints. Tone marks and the invalid edge have explicit 3:1 overlay
  pairings. A focus ring is measured against the outer surface. Add a pairing
  before relying on a new token combination. Tints alone are not meaningful selection indicators.
- Keep passing source swatches, including Latte subtext1 and Macchiato subtext0. Otherwise correct
  lightness in OKLCH, reducing chroma only as needed for gamut. Check unrounded ratios on quantized
  bytes. If needed, weaken the tints, then normalize structural surfaces and tints into a shared
  dark or light luminance band while retaining their tone order.
- The nearest lighter palette tone gives an elevated overlay with a soft shadow and no edge.
  Without such a tone, use the page color, a decorative one-pixel `color-border-strong` edge,
  and a lighter shadow. The shared key-cap edge, dividers, scrims, and shadows have no standalone
  ratio target. Overlay text and indicators still pass against `overlay-bg`.
- Derivation runs at build time for shipped palettes and in the client for a user's accent or
  an imported palette. It adjusts colors silently and never prompts the user. A screen that
  accepts a palette from the user says that its colors may be adjusted for readability.
- The same code generates shipped CSS and runtime preview overrides. Consumers can use
  semantic CSS variables (for example, `--color-bg`) or Tailwind utilities such as `bg-ui-bg`.
  Scope explicit colors with `data-ui-theme="light|dark|system"`, and density with
  `data-ui-density="compact|regular"`. Use `data-ui-font="system"` to override Inter
  without changing the Fira Code role. No settings UI or palette import is shipped here.

### Fixed tokens

| Group | Values |
| --- | --- |
| Type | Inter by default (the UI typeface is a user setting: Inter or the system typeface), Fira Code (code and secrets, fixed). Fonts are bundled, never loaded over the network. Sizes 11, 12, 13 (base), 14, 16, 20. Line heights 16 and 20. Weights 400, 500, 600. Tabular numerals for counts and times. |
| Spacing | A 4px unit: 4, 8, 12, 16, 20, 24. |
| Radius | 4 (controls, tags, key caps), 6 (rows, cards), 8 (panels, overlays), full (pills, dots). |
| Sizes, compact | Control 28, row 32, toolbar 40, left column 244 (chat: 320). |
| Sizes, regular | Control 32, row 40, toolbar 40, base text 14. |
| Motion | Fast 120ms, base 180ms, edge peek 220ms, ease-out `cubic-bezier(.2, .8, .2, 1)`. |

Density is one global user setting with two steps (ADR-013). It is a block of token overrides.

### User settings

These are the settings for choices of taste. ADR-013 says why there are few and why they live in the service.
Adding one needs the owner's approval. Once you have it, add a row here in the same change.

| Setting | Options | Default | Scope |
| --- | --- | --- | --- |
| Theme mode | system, light, dark | system | global |
| Accent | a hue from the theme's palette | mauve | global |
| App icon | Check or Stack | Check | global (Mac) |
| Typeface | Inter, or the system typeface | Inter | global |
| Density | compact, regular | compact | global |
| Motion style | slide, lift, crossfade in place, calm | slide | global |
| Motion speed | slow, relaxed, normal, brisk, fast | normal | per motion style, except calm |
| Keyboard shortcuts | any allowed binding per action | the shipped set | global |
| Preview width | a share of the content area's width | 44% | per view |
| Avatars | show or hide the avatar column | show | global |
| Dates | relative and calendar, relative only, calendar only | relative and calendar | global |
| Times | system, 12-hour, 24-hour | system | global |
| Place divider alignment | right or center | right | global |
| Follow-up times | hover or keyboard focus, always | hover or keyboard focus | global |
| Log rejected events | on, off | off | global |

- The service stores and returns these without interpreting them. The client applies them as token overrides
  and to its shortcut registry. Log rejected events is the exception: it is a diagnostic setting, and the
  service reads it.
- Changing a set of options needs a mapping for values already saved.
- Code and secrets are always in Fira Code. Every typeface on offer is bundled or comes from the system.
- With reduced motion on, the client plays calm and leaves the saved style alone.
- Every combination of conversation settings keeps timestamps reachable by keyboard, links visible and
  completed tasks recognizable. They are the same in list, reading and triage modes, so Catch up and To do
  show times alike. Each view decides which properties appear under Details.
- The brief trial's selector is temporary and isn't a setting.

### Themes, accent, icons

A labeled ghost `Button` can take an accent or danger tone without a filled
background. The update offer uses accent plus Download; unchanged failure uses
danger plus Circle alert. The label, not color or icon alone, distinguishes them.
While an update runs, the same button shows `Spinner` beside "Updating…" and still opens
the panel. Use `busy` when a press must do nothing until the work ends.

- Theme mode: system, light, dark. Default accent: mauve. Default typeface: Inter.
- Icons: lucide, 14px, 1.75 stroke, `currentColor`. Meaning is carried by shape as well as color.

## The shell

```
┌ toolbar ───────────────────────────────────────────────────────────────┐
│ ● ● ●  [views][chat] │ Title · 3 unread | 7 total   [ Search is coming later ]   [triage][view][app] │
├ left column ─────────┬ content ─────────────────────────────────────────┤
│ To do            7   │ list                     ║ preview              │
│ PINNED               │                          ║                      │
│ …                    │                          ║                      │
└──────────────────────┴──────────────────────────────────────────────────┘
```

- **Toolbar.** One sunken bar across the window, toolbar height. Left group over the left column: the
  macOS window buttons, then a views button and a chat button. The selected one is highlighted; pressing
  it again hides the left column. Main group: the title with its counts, or view chips; the search field
  centered on the content column, then source status when applicable, Triage and More.
  More contains Show or Hide preview, View settings and App settings, with their keyboard hints. Pressed toolbar icons use accent ink and tint with a separate
  keyboard focus outline. Keep the control hit area at the density token.
- **Counts.** "N unread | N total", on the same text baseline as the title. Hidden whenever the list may
  be stale or unknown (loading, a failed view, the service down). They change when the user acts.
- **Chips.** Shown when browsing a collection. Each chip carries the view's unread count as a key cap,
  and no number when it is zero. Use 4px horizontal padding, 12px gaps and a stable label weight. Chips never wrap: the search field moves right to make room, and the
  last chip is "N more…", which opens a menu of every view (search, drag to reorder, pin, New view). The
  menu shows no counts and no check mark; the current view is highlighted. How many chips show depends on
  their measured widths and the room left, never on a window size, and the current view keeps its chip longest.
- **Title with a view menu.** To do and pinned views keep a plain title, never chips. When the left column is
  not in place, that title is a menu button (name, then a down arrow) listing every view, so no view is a dead end.
- **Not built yet.** Search and Chat look unavailable and say "coming later" in place, in a tooltip and to a
  screen reader. Search is a real read-only field, so typing in it is typing and never a shortcut. Their shortcuts,
  and Ask, show a short "… is coming later." notice. Remove each of these when the feature ships.
- **No footer.**
- **Left column.** Sunken. Views: To do with its count, a Pinned section, an entry to browse all
  conversations. Draggable right edge, 200 to 420px, double-click resets. When hidden, a 10px zone at the
  window's left edge shows the views (never the chat) over the content at once, with a 220ms slide that
  is off under reduced motion; they leave when the user picks a view or the pointer moves off. The zone must start a few pixels in from the real window
  edge, which is the resize grip.
- **Content.** List, an 8px gap that is the drag handle (double-click resets), and the preview (default
  44% wide; width remembered per view). The preview is a sunken panel with an 8px radius and an 8px right margin.
- **Full-screen modes.** Settings, full chat, and triage. In each, the app settings button is removed
  from the toolbar.

### Mac scratch shell

The native Mac title bar is an overlay with the system title **Accomplice** and the AppKit
traffic lights. The shared toolbar stays 40px high at both densities. With the pinned Tauri
overlay on macOS, the inset (16, 22) places button centers 20pt below the window top.
Reserve 92px before the first toolbar control or Triage title. The 60pt group has
16pt of clearance on either side. The inset is not top padding. After runtime upgrades, check a native window in both densities
because browser fixtures omit these buttons. Only the empty WebView drag layer opts into Tauri dragging. The scratch view omits triage, view chips and view settings.
Directory-backed views have all three. Chat and the search field stay unavailable, without key caps.
The toolbar title and count come from the committed view, not the list length
or the native window title. Settings reuses the toolbar with just its section title.

- `ShellFrame`, `ShellToolbar`, `ViewsRegion`/`ViewsColumn`, and `ShellContent` provide the
  sunken toolbar, content grid, and overlay slots. The Mac passes in-place, overlay, and
  peek modes; CSS does not select a second set of breakpoints. The two overlay modes paint the
  opaque `--color-overlay-bg` surface in both themes. `ShellCount` takes a known
  total and optional known unread count.
- `PaneFrame` keeps both pane slots mounted while changing their layout. `PreviewPane`
  scrolls independently. `Splitter` takes controlled CSS-pixel bounds and a sizing edge.
  It captures a pointer until release, cancellation, or a mode change. The two panes
  leave an 8px divider and an 8px right gutter. Stacking uses two and three shares of
  the remaining height, with no divider control. Numeric widths enter CSS only through
  the library's two grid custom properties.
- `RowList` and `ListOption` share the `Row` presentation without changing the caller's
  listbox semantics. The unread gutter stays reserved even if the dot is absent.
  Unsupported state, properties, and time slots are omitted. A selected option retains
  its 2px inset ring when the list loses focus. Keyboard focus replaces it with a
  2px inset outline and stronger tint. A focused list without an active descendant gets
  its own outline.
- `ShellStatus` announces a wait separately from any skeletons. `Skeleton decorative`
  contributes no live region or controls. Use “Catching up…” for view holdback after
  authenticated health succeeds; reserve “Reconnecting…” for the transport itself. `CenterPane` centers the shared empty and
  error states. `StatePane` uses the green check only for good news (`empty`); `waiting` is an empty view
  that is missing something, with a neutral mark. It lays out the primary action and optional ghost secondary
  action, in that keyboard order, using the same spacing as its title and detail.
  The red service indicator and the amber Problems popover share
  the toolbar message slot. The popover mounts outside the list and preview scrollers.
- `SettingsActions pinned` holds a step's Continue or Skip at the bottom edge while the step scrolls.
  First run uses it. Checkbox and radio marks, and a tag after the label, stay level with a long label's first line.

### Alignment reference

The design lab's **Full-size shell (1280 × 800)** disclosure shows the reference at compact density
independently of the comparison setting. The browser test measures the shared layout there.
The comparison's narrower specimens exercise state changes and clipping, not reference geometry.

At 1280×800, compact:

- Left column: section labels, nav icons, and the window buttons start at 16px; nav fills start at 8px.
- Main: title text, chip text, unread dots, and state text start at 16px; chip and row fills start at 8px.
  Row titles start at 30px, after the unread-dot gutter.
- The first nav item, the first row, and the preview share a top edge.
- The search field and anything dropped from it (chat, search results) share a center line.

### Live conversation views

- Directory-backed sidebar shortcuts show To do once and pinned views in directory order,
  with distinct counts including zero. Pin entries do not expand. All conversations
  remains the entry to view chips, even when All has a separate shortcut.
- `RowGroup` places a muted title and distinct count at the 16px text edge, with space
  between groups. That text labels the ARIA group without adding a heading to the
  listbox's accessible children. Rows keep their shared presentation and selection/focus styling.
- The production shell shows To do in title mode and uses `ViewSwitcher` (chips, then a menu for the rest)
  when browsing conversations; `chips={false}` makes it the title's view menu. An unread count is a key cap only when nonzero.
  The overflow menu has every view, marks the current one, and omits counts.
  Prioritize the active chip when space runs out. With no room for chips, the menu trigger
  names the active view. The disabled search placeholder yields to actions on small screens.
  Holdback removes counts and item-bearing content rather than covering it.
- `PreviewHeader` places the source name beside ghost action icons. `PreviewMessage` preserves
  plain text and line breaks, with a local timestamp and an author only when supplied.
  Separate title, metadata and messages by 12px.
  `PreviewProperties` uses the saved pin order and a shared label column with
  a 72px minimum that grows to fit labels such as Participants on one line. The
  compact shell stacks the preview rather than removing it. A completed
  splitter gesture, not a resize of the window, writes the preferred fraction.
- `ViewSettingsPanel` and `ViewSettingRow` use the shared viewport-constrained
  360px popover. They show confirmed Properties, preview pins, Sort, Group, Pin to sidebar,
  and a read-only Filter. The Group panel shows None and catalog-supported properties,
  with Hide empty groups disabled while Group is None. Built-in names cannot be edited and Delete is disabled.
- `FeedbackSurface` renders one marker at the first affected visible slot.
  `FeedbackSlot` reserves geometry inside the scroller; the Undo button is
  outside the listbox and effect layers are hidden from assistive technology. Marker expiry uses the shared
  displacement motion and never changes the committed counts.
  In a slot, the marker uses the row-height token. The title truncates, and
  the action button leaves room for its outside keyboard focus outline.
- The lab's Live view controls specimen uses synthetic chips, preview pins,
  action tooltips, view settings, and populated rows with an Undo marker and a
  retryable failure. Its off-screen action toast uses the lab's measured,
  theme-scoped toast viewport. Use the theme's overlay scope, not the preview
  element, to locate portalled tooltips and menus in browser tests.
  The shared feedback component also has a two-slot synthetic render test; it
  does not add bulk actions to the app.
- A listbox option can announce its context menu with `aria-haspopup`, but
  does not take `aria-expanded`. Button triggers still expose their expanded
  state.

### Window sizes

| Width | Left column | Preview |
| --- | --- | --- |
| Above 900 CSS px | In place, with a user toggle | Beside the list |
| Above 680 through 900 CSS px | Hidden by default; the views button opens it over the content | Beside the list |
| 680 CSS px and below | Hidden by default; opens over the content | Below the list; the list keeps about 40% of the pane height |

At 680 and below the toolbar drops the counts. At 440 and below the toolbar also hides
the unavailable Chat button to preserve room for the title and active controls. Use
`useShellWidth` and `shellGeometry` for these inclusive window cutoffs. Opening or peeking
the left column over the content does not change either pane's width. Stacking does not
hide the preview, remount either pane, or write the preferred preview share. See [verification](design-system-verification.md)
for measured scratch-shell offsets and the separate native measurement procedure.

## Scrollbars

The shared base stylesheet uses a transparent track on every surface. The thumb uses
`color-border-control` from the nearest theme. Use native forced colors and preserve native
scrollbar dimensions where the browser supports `scrollbar-color`.

## Rows and selection

- A row: unread dot, title (600 weight when unread), state line (muted, takes the remaining width and
  truncates), property chips right-aligned, time. It rests clear on the list's page tone and takes
  the sunken fill on hover.
- Direct-message wording sits beside the title in a muted, single-line metadata slot.
  The label keeps its natural width up to 40% of the row's text area; the title
  truncates first. It is not an author prefix. The Live view controls specimen
  pairs a long title with `Juno Marsh`, and shows named properties and a Summary
  preview pin. Titles and display labels isolate their text direction.
- **Selected row:** `color-accent-tint` fill, an inset 2px `color-accent` ring, 6px radius. Row content
  keeps its own colors.
- **Current nav item and active chip:** tint with 600-weight nav text and medium chip text, no ring or check mark. A nav item
  fills its row at the 8px fill edge, starts text at 16px, and may show a right-aligned count.
- List dates use small type and omit the current year. The state shares remaining space with
  the title. Selection stays visible on pointer input. Grouped and flat lists use focus-visible.
- The list pane's content box, before scrollbar or row padding, is an inline-size query
  container. Below 460 CSS px it removes the row's summary (`state`) slot from layout and
  accessibility. Starting at 460, the slot itself hides its text if its content box is
  less than 8ch in the summary font. It keeps the same allocation whether or not the text
  is drawn, and imposes no minimum width on titles, chips, or timestamps. Row height and
  selection stay the same. The full-size lab shell has roomy, crowded, and absent summaries.
- **Keyboard focus:** keep the selection edge inside the row. Use a 2px inset focus outline and the stronger tint so focus never expands the rectangle.
  A built-in view starts on its first visible row and resets there after Triage. Launch, reload, view navigation and Triage exit focus the list for immediate J/K movement. Respect focus already moved elsewhere during loading. Empty views focus the heading.
- **Tags** (multi-select values such as topics): squared, neutral fill, muted text. **Single-select
  values** with a meaning: a tag with a colored dot; the label stays neutral. **Attention** is a property
  like any other: a pill on the row by default, which each view can show, hide, or group by.
  In list panes, plain row tags show at most one line while keeping their full accessible text.
  Single-select chips retain their existing dot and label layout.
- Pills are for status. Squared tags are for labels. Do not swap them.

## The preview

- The heading and actions share the title's first row. The full title wraps; place names
  belong to the timeline and the Places property, not a separate heading.
  Below a measured 400 CSS px (the preview border box, including padding), only More stays
  inline. At 400 and above, Done, Mute, and Open in source also appear inline. The title wraps
  and does not force the pane wider.
- More uses Done, Mute, Ask, Open in source, Reading mode, then Undo in that order. Skip the
  unshipped Ask and Reading mode entries. Inline and menu controls share names, availability,
  checked state, and confirmed hints. Do not draw a key cap for an unbound command.
- If resize removes a focused inline control, move focus to More without opening its menu or
  tooltip. Do not move focus back or close the menu on widening. Access changes and existing
  selection reconciliation take precedence. Triage always keeps Open in source inline and
  has no More fallback. Reading mode is unchanged.
- The first visible property in the saved above-divider order has a full-width lead.
  A generated ask (or a leading State) has a 14 px accent-text spark, medium weight
  and an accessible generated label. It never takes the original message's highlight.
  Other properties keep their labels. Muted facts wrap between entries; a later ask
  takes its own line. Pending wording is unmarked and appears only once; the stale
  marker is unbroken and gives the ask less room in the dock.
- Details is a separate disclosure. It precedes its expanded contents, the link
  failure notice, then the timeline. It does not stick. The title/actions row and
  any above-divider ask compact after the full title scrolls away, without a
  second heading or action set. Only the compact wording uses ellipses.
  The opening title's first line centers on its action buttons, and the Details arrow
  starts on the text edge with its fill before it.
  The list and reading opening inset belongs to the content, not the scrollport,
  so the compact dock meets the pane's inner top edge. Triage has no opening inset.
- The Shown when open settings panel uses keyboard moves and the same pointer order.
  Details is a labeled divider. Search hides reordering, not the ability to add an entry.
  Move buttons stay focusable during a save and at the ends of the order, but disabled
  moves cannot run. Confirming a move must not send focus back to the page.
  Title is always shown at the top; an existing Title entry still counts in the order.
  Unlisted Why, Places, Participants and Topics appear below the divider when permitted.
  Also asked follows them automatically. Shown on rows is separate.
- The Grouped views, pins and triage specimen shows the same header in list, triage
  and reading layouts, with ready, pending, stale, numeric and empty detail examples.
  Specimen headings follow the lab outline; list and reading landmarks include the theme.
  The row's context menu is separate from preview More.

## Components

Built on Radix primitives wherever Radix provides one (ADR-010). Every component is shown in the design
lab in every state listed.

| Component | States and notes |
| --- | --- |
| Button | Primary, secondary, ghost, danger; default, hover, focus, pressed, disabled, busy. Labels use weight 500. Hover changes the fill tone; press moves 1px. A ghost stays borderless, and busy keeps the resting box. |
| Icon button | As button, plus a persistent Radix Toggle state. Always has a tooltip and an accessible name. |
| Text field | Default, focus, filled, placeholder, disabled, invalid with error text, with help text. |
| Secret field | As text field, monospace, masked, with a show button. Disabling remasks it. No autocomplete, spellcheck, or echo into state. |
| Typeahead | Editable combobox. A single 2px inset focus outline replaces the resting border. Focus shows suggestions, typing requests results, arrows and Enter choose, Escape closes. More results keeps focus in the input. |
| Search select | `SearchSelect`: a typeahead over a choice from a list too long for a menu. It shows the choice until a click or a keystroke, then searches every option by its words, 30 at a time. Leaving or Escape keeps the choice. |
| Select, menu, context menu | Open, highlighted item, current item, disabled item, with key caps. Menu and typeahead highlights use the accent fill and on-accent ink. Menus can also show actions and separators. Context menu gestures do not replace the trigger’s primary action. |
| Switch, checkbox, radio | Plain label with a bordered track or mark, no outer button box. Off, on, focus, disabled. A radio uses an accent dot when selected. |
| Segmented control | One joined control with a 4px outer radius and thin dividers. Single-selection Radix Toggle Group exposes radio semantics. Arrows move focus; Space or Enter commits. Activating the current segment keeps it selected. Selection uses the tint, body text, and weight 500; focus adds a separate outline. |
| Form row | Label in a fixed left column, control, help or error text under the control. A "Saved" note sits in the margin beside the field so every field keeps the same edges. |
| Settings page | Shell toolbar, section navigation, and a single scrollable column. Uses shared field edges for text, secrets, selects, checkboxes, and grouped choices. |
| Field note | Fixed inline slot for pending, confirmed, and failed saves; optional Retry. The Saved note fades with the base motion token and does not animate under Reduce Motion. |
| Checklist step | Open or collapsed, locally done, current sunken panel, or muted future step. Status text stays visible when collapsed. |
| Detail list | A semantic list with no bullets or inset. The name is a ghost button with its fill 8px before the text edge; the name and detail lines share the text edge. `DetailListItem` names open an editor. `DetailEntry` is for an item that is not opened: a plain name, actions opposite it, and `DetailLine`s below, each with an optional warning (`problem`) and one action. |
| Data table | Real headers and subtle row dividers; read-only tables scroll in their own region. Columns are 16px apart. Field tables share the surrounding form edges. One whose rows have names lines them up with the field labels and uses the form's gap after them. |
| Section label | 11px, 600, uppercase, 0.06em tracking, muted. |
| Card, panel | Sunken, 6 or 8px radius, no border. |
| Dialog, popover | The overlay treatment for the theme; 8px radius. Dialogs have a scrim. `PopoverSection` puts a heading over a group, 16px after the last one. `HoverPopover` also opens on hover (see Trouble). |
| Scrolling popover | `Popover layout="scrolling"` constrains the panel to the viewport. A labeled, keyboard-focusable `PopoverBody` scrolls while the heading, explanation, and `PopoverFooter` stay in view. Footer groups wrap with trailing actions aligned to the end; a leading ghost button's label sits on the text edge. `PopoverStatus`, between the body and the footer, says what will happen or is happening. The three groups are 24px apart. The lab shows available, updating, and failed updates. |
| Progress bar | `ProgressBar`: a 4px rounded track in `color-border-control` with an accent fill, full width, sharing the text edge. For known amounts only. Put the amount in text beside it, and announce steps, not each change in the amount. |
| Tooltip | One inverted surface in both themes: `color-text` fills to the edge; `color-bg` colors text and key glyphs. Use the standard overlay edge and shadow, but no `overlay-bg` frame or separate inner surface. Opens on pointer movement or keyboard focus, stays closed on programmatic focus return, dismisses with Escape or window blur, and contains no interactive controls. Leaving, Escape or blur before it has drawn cancels it; that Escape is not consumed. |
| Toast | Overlay treatment; bottom center of the content area; one at a time. |
| Badge (pill) | ok, warn, danger, accent, plain; with or without a dot. Plain uses a control outline and muted text without a fill. |
| Tag, select value | See Rows. |
| Banner | Warn and danger tints. One 8px step around and between the icon, text and action. The text wraps; an optional `action` stays at the end, then Dismiss when `onDismiss` is set. |
| Key cap | See Keyboard. |
| Undo marker | See Feedback. |
| State pane | Empty, error. See States. |
| Skeleton | Placeholder rows and preview. |

### Shared API and gallery

- Import `@accomplice/ui/base.css` and the optional `@accomplice/ui/components.css`. Production
  components are named exports of `@accomplice/ui`; the gallery only ships through the separate
  `@accomplice/ui/lab` entry. The component styles use semantic roles only.
- Buttons and choice controls take caller-owned handlers and values. `IconButton` requires a
  nonblank `label`, uses it for its name and tooltip, and stays focusable when unavailable.
  `Menu` and `ContextMenu` accept caller-owned triggers, action/separator items, and a radio group.
  `Keys` takes display grammar, not a key binding; set `shortcut` only for a real binding.
  `TextField` and `SecretField` link help and errors through stable IDs. A secret stays in the DOM
  input, and caller-owned save state is announced by the form row.
- Disabled primary buttons and icons use `color-bg-sunken`, `color-text-muted`, and
  `color-border-control`, with no hover tone or press travel. The contrast inventory checks
  muted ink against the sunken fill at 4.5:1. Text buttons are natively disabled; disabled
  icons remain focusable for their tooltip without accepting activation. Busy uses the
  resting button tone and spinner, not the disabled treatment.
- Provide an `OverlayScope` with a mounted target for tooltip, menu, select, dialog, popover, and
  toast. The target shares the invoking tokens and lives within any active modal. A gallery preview
  and its portal target use the same accent and theme and inherit density, type, and reduced motion
  from the lab. Nested overlays mount in the specimen dialog, not in the global preview portal.
- Opening a menu, Select, or popover closes the visible tooltip in its invoking scope.
  A nested surface keeps suppression active when another surface closes, including the
  handoff from More to View settings. Resuming tooltip behavior requires fresh pointer
  entry or keyboard focus, not focus restoration or a stationary pointer during resize.
- The gallery has labeled, invented specimens for both themes and densities, with actual
  interactive hover, focus, press, and open states. `required-specimens.test-support.ts` is the
  independent, spec-derived browser test inventory. It must not import gallery fixtures.
- The toast anchors to the visible intersection of the invoking preview content, comparison
  scroller client area, and viewport. It wraps if necessary, leaves an 8px bottom gap, and
  dismisses if the intersection disappears or becomes too small. Opening a second toast replaces
  the first. The shared viewport passes clicks through empty space; the toast itself accepts
  clicks, including on Undo. Toast routing and undo expiry fixtures are lab-local, not product logic.

## Feedback

- **Undo marker.** At the first affected on-screen slot, place a sunken line: what
  happened, the item's title, and an Undo button. Each marker leaves after about five seconds (a future
  setting), and the list then closes up with the user's motion style. Undo is a stack: the shortcut
  undoes the most recent action, and its key cap is shown only on the marker it applies to next. Several
  rows acted on together get one marker. Fill a vacated slot, or reserve a `FeedbackSlot` just
  after a retained row so its action menu stays usable. Slots aren't options and don't count as items.
- **Notices beside controls.** A page whose controls sit at the bottom keeps a `NoticeSlot` beside them;
  `TriageActions` and `TriageCompletion` have one. Notices in that overlay scope then show there, newest
  only, on one line, and on a line above the controls when narrow. They never cover a control.
- **Toast.** Only when there is nowhere to put a marker: the item is not in the current list, the thing
  is not a row, or the row is out of sight. `ToastStack` uses one bottom viewport for concurrent
  notices; each notice keeps its own identity, dismissal, and expiry.
- **Choice controls.** Done and Mute use the shared pressed button treatment (accent tint and
  inset selection ring). The treatment applies to `Button` and `IconButton`, not `Chip`, which
  also exposes `aria-pressed` but keeps its tint-only selection. A checked action in a menu uses
  a Radix checkbox item and the shared check indicator. A menu reserves the check and icon columns for
  every item when any item uses them, so labels share an edge. Keep the label and key hint the same in
  both states.
- **Failure.** The row returns in place with "Could not …" and Retry.

### States

- **Empty:** centered in the content area, preview hidden; a mark, a title, one line, at most one
  button. The line says why: Slack is still importing, the import stopped, To do needs AI, or there are
  no items. Only the last has the green mark; the others use a neutral one.
- **Loading:** skeleton rows and preview, with a gentle pulse that stops under reduced motion. Show only
  if loading takes more than a moment.
- **View error and service down:** one shared layout, centered, preview hidden: a red mark, a title, a
  line that says what is safe, one button. Service down also shows a red icon in the toolbar. Rows are
  held back, never shown stale.

### Trouble

Nothing when healthy. Something Accomplice keeps trying: an amber warning icon in the toolbar. Its panel
lists what is wrong under Sources and AI, each with a button to that page, and three providers at most.
Something in use that only the user can fix: the icon, and one banner across the top of the content, above
the list and the preview and above triage. The banner has one button and Dismiss. With problems on both
pages, its button opens the panel. When the list is held back (service down), the centered error state
takes the place of both.

The panel is a `HoverPopover`. Pointing at the icon opens it as a preview: focus and shortcuts stay where
they were, and it closes when the pointer leaves both. A click or Return pins it and moves focus in. Only
a pointer that moves counts, so an icon that shifts under a still pointer opens nothing. `data-preview`
keeps a preview out of the open-overlay shortcut gate.

## Settings pages

- Page headings use title type. Source coverage labels share the field label column, stacking
  above values in narrow containers. Checklist status sits opposite the step name.
  `SettingsActions` wraps buttons with an 8px gap and 16px block margins. Keep onboarding
  navigation separate from editor actions.

- Page mode: the left column lists Profile, Sources, AI, Keyboard, Appearance, and Background Service
  (installed app only), with "Back to app" first. The
  toolbar title reads "Settings › Section" on the normal toolbar's vertical centerline. All
  left-column labels align after a shared arrow gutter. Back to app uses the gutter
  for its arrow. Use `SettingsHeading` for a section title and trailing action, and ghost
  buttons for subsection tabs. Only the content column scrolls vertically on long pages.
  Keep the noninteractive toolbar heading focusable without a visible outline. Content is one column, at most 680px wide, on the 16px edge.
- Save as you go. Text fields save on blur. Show "Saved" beside the field, then fade it. On failure show
  "Could not save" and Retry in the same place.
- Anything that leaves the machine or cannot be quietly undone keeps an explicit button; destructive
  actions confirm in a dialog.
- Sources: connected sources (or one line when the loaded list is empty), then a checklist for the
  one being added. Keep live status and required actions visible. Group history warnings
  under Coverage details, with affected periods and change kinds under each description. Finished steps collapse to a
  line with a green mark; the current step is open on a sunken panel; later steps are muted. Progress
  persists, which means the service has to remember a half-finished setup. The kind picker shows sources that are not available yet as "Coming later".
- Sources ends with Troubleshooting: one `Switch` in a `SettingsField` with a line of help under it. The
  switch moves only when the save is confirmed. First run leaves this section out.
- AI is one page: a banner per stopped provider, used or not, the Use AI switch, Model,
  Except, Daily limit, Providers, Supporting models, Incomplete checks (only when there are any) and Usage, which
  opens in place. Models are search selects on the shared field edges. Providers are `DetailEntry`
  items with a menu; their editors open inside the entry. A banner and its entry show the same action
  and the same progress.
- At the daily limit the Model line says AI is paused, the field's status sentence replaces its count,
  and the toolbar list adds one line after the providers. There is no banner and no warning color:
  the limit works as the owner set it.
- First run's AI step shows the providers, then the main model and the daily limit once one is connected. Turn on AI is
  the step's main button. It appears with the first provider and waits for a saved model.
- Usage is a true data table with a quiet row divider. Stack filters above it. In a `fields` table,
  row names sit level with the text in their controls.
  Lines and buttons under a control go inside its `SettingsControl` or `SettingsField`, so they
  share its start edge and spacing.
- All controls in a section share the same outer edges at a given size and density, including the secret
  reveal button and the full segmented track. Reserve the note and Retry space beside the control on
  wide pages. The narrow shell wraps navigation above the page and stacks labels above full-width
  controls, with a reserved line below each save-on-change field. The motion segments stay on one line
  at the 360px minimum window width. A section-wide outage gets one notice, not a note on every field.
  Keep read-only table overflow within the table region.
- Topics uses `SettingsTextField` for aligned name and multiline description controls and
  `SettingsField` for labeled groups, read-only values, and grouped choices. Both reserve the
  shared note slot when `feedback` is null. The Settings lab's Topics specimen exercises the
  same text and choice start edges and saved, pending, and failed states in each theme.
- `SettingsTextField` takes `help`, one small muted line each, and `children` for what the field has
  come to, such as today's count under the daily limit. Both sit under the control on its start edge.
  Help is part of the field's description for assistive technology; children are not, so announce one
  only when it is news. A single-line field that saves by itself saves on blur and Enter, once. The
  lab's AI and first-run specimens show help, status, failed and disabled states.
- Background Service uses `SettingsField` for offline status, instructions and actions.
  A paused service shows the copyable Terminal command in `CodeExcerpt`. Confirmation
  returns focus to the action or to the Settings heading when that action is gone.
- Focus the Settings heading on entry and section changes. Back to app and unhandled Escape reveal
  the live view without replaying row motion. A Select or confirmation handles Escape before the page.
  From More, return to the active list when it has a selected conversation and fall back to More.
  Otherwise restore the invoker, or App settings and then the app heading when the problem has cleared.
  The Settings overlay target sits within the app's theme scope but outside the page scroller.
- Confirmed theme mode, named accent, typeface and density apply to the whole app, including overlays.
  The Appearance preview uses synthetic rows and the production motion engine. Speed or style
  changes demonstrate slow and rapid reorders over ten seconds. Stop and Replay control the
  sequence, while clicks, arrows and J/K change only the sample selection. Reduce Motion uses Calm.
  System uses the current Latte or Macchiato scheme without a write. Inter and System change the UI
  face; monospace content and secrets still use Fira Code.

**Settings entry:** Settings opens to Profile unless entered from the Problems panel, a banner or shortcuts sheet. Repeating the native Settings action while open
leaves the section and its requests alone. Scope limits versus the target above:

- **App icon:** a radio group beside Accent. Each option puts a 44px `AppIconPicture` between the radio
  mark and its label, in the dark shade of the chosen accent in both themes, because the icon's tile is
  always dark. The pictures are decorative; the labels name the choices.
- Only routing, motion and the five appearance choices show implicit save feedback. Applicable
  text preferences saving on blur are follow-up work; text drafts, filters and secret inputs retain
  their current triggers.
- The Sources and first-run checklist share confirmed service progress. Returning from Slack or
  copying the manifest does not complete or verify a step. Credentials stay in masked inputs.
- Keyboard (#52) shows the confirmed registry and saves only after explicit confirmation. The
  shortcuts sheet can open Keyboard directly without starting a Sources visit.

### First run

First run reuses `SettingsPage` with its `setup` mode: flat step rows, a green completed
mark, a neutral ring for pending and skipped steps, and visible Skipped text. The selected step
uses tint at weight 500. The toolbar can host the same warning controls as the app. It has no normal
view or Settings actions. Profile and source pickers use the shared field edges, `Typeahead`,
`Checkbox`, squared `Tag` labels, and reserved `FieldNote` feedback. The lab's first-run specimen
covers the pre- and post-choice navigation, checklist, early channel loading, AI states, and Profile
edit feedback in both schemes and densities.

## Chat

One surface, three places.

| Place | How it is reached | Header |
| --- | --- | --- |
| Dropped from the search field | "Ask about …" in search results, or the ask shortcut | "Ask", a subject tag, then history, pin to left, fill |
| Pinned in the left column | Pin, or the toolbar chat button | "Ask", a subject tag, then history, fill |
| Filling the content area | Fill | None. The toolbar shows "Ask", the subject tag, and a leave button (inward arrows) |

- Pinned, the chat replaces the views in the left column at 320px; the list and preview do not move.
- In full mode the left column shows recent chats with the current one highlighted.
- Leaving full mode returns to the place it was entered from.
- There is no close button: Escape or the toolbar chat button closes it.
- The dropped panel uses the overlay treatment, like menus, popovers, dialogs, and toasts.
- The subject defaults to the current view, not the selected item.

## Search

Typing in the search field drops a panel up to 820px wide, centered under the field: grouped, ranked
results on the left (conversations, topics and views, then "Ask about …"); a preview of the highlighted
result on the right with its related items numbered 1 to 9; a footer of key hints.

## Triage

- Reserve 4px inside both ends of the queue window for the current circle outline.
- A toolbar toggle changes to an X labeled “Exit triage” during review; Escape also leaves. Left column hidden; toolbar title
  "Triage" with the view name as a tag. Focus goes to the named item region on entry, not to
  the toggle's tooltip. An empty queue goes straight to the completion Back button.
- The item is a centered column up to 720px on a sunken panel. The item and tally panels
  both use an 8px gutter and the preview's 8px radius. Progress ("3 of 7") is at the item's top right.
- The queue is a rail of 16px outer-diameter circles in a separate track with a 16px gap. Use a check for done, a centered bell-off for
  muted, an empty ring for undecided, a ring around the current one. The title is a tooltip, using the
  app's tooltip, not the system's. Keep the latest authorized title for each captured item,
  including items that have stopped matching the view.
- The rail fits as many complete circles as the window allows, centering the current one when possible.
  The current circle carries the region’s focus cue. Individual controls retain keyboard outlines.
  Reserve space for muted +N labels, clip without a fade, and slide one step when navigation
  shifts the window. Animate shifts and newly visible circles on resize. Under Reduce Motion, update without animation.
- Keep only the intrinsic-height, end-aligned progress above the scroller. Anchor Done (E)
  and Mute (M) below it. Put Open in source beside the title as an icon with its name and shortcut in a tooltip. A
  decision saves at once and moves to the next item. J and K move without deciding, which is how an item
  is skipped; there is no Skip action. Undo works here too (see `decisions/attention-undo-session.md`).
- The end has one Back to the source view action. Show a green check and “<view> is clear” when
  no item is undecided; otherwise show “N left undecided” and add the undecided count to the tally.
  Return and Escape use the same exit and return focus to the list or empty view heading.
- `TriagePanel`, `TriageActions`, and `TriageCompletion` present these data-driven states.
  The Grouped views, pins and triage lab specimen covers the multi-topic list, empty and pending
  headings, both sidebar states, the long rail, a narrow action row, and both tallies. The lab
  gives each landmark a name that distinguishes its theme and state from the other specimens.

### Reading mode

Not built yet (#165). It uses the same page as triage. The left column, the list and the search field leave,
but search still opens over the page and the conversation's actions stay in reach. Undo is offered in a
notice at the bottom of the page. Leaving returns to the list at the same item.

## View settings menu

Opened from More or with the View settings shortcut; 360px; the overlay treatment. Modeled on Notion's. The owner accepted
this first design as close enough to build from; expect refinement.
When a preview or its placeholder occupies the pane, anchor to the top of the visible list
and keep the panel inside the list rectangle in both side-by-side and stacked layouts.
Shrink it from the preferred width and scroll it if the list is short. With no preview pane,
use the toolbar trigger and viewport bounds. Change placement in the same open panel: keep
its subpanel, draft, and focus for the same editable view. Keep Radix dismissal and the toolbar
focus return. The full-size shell demonstrates both anchors.

Use full-width ghost buttons with a leading icon, label, trailing value and chevron for the
implemented navigation rows. Stack them without gaps and retain the density’s minimum control height. Align the pin switch to the right. The list below includes planned controls.

- Main: a name field; rows for Layout, Properties, Filter, Sort, Group, each showing its current value
  and a chevron; then Pin to sidebar (switch), Duplicate view, Delete view.
- Each row opens a panel in the same menu with a back arrow.
- Escape returns focus to the list when a conversation is selected, so J and Done work at once; otherwise to
  More. Changing panel starts the new one at its top (`ViewSettingsPanel page`), with focus on its first control.
- Properties: a search field; "Shown on rows" (drag handle, name, eye) above "Hidden"; Hide all and Show
  all; the title is always shown; a last row leads to the properties pinned in the preview.
- Filter: "match All or Any of these", then rules of property, comparison, value, each removable.
- Sort: an ordered, draggable list of property and direction.
- Group: one property or none; a switch to hide empty groups.
- Built-in views: Delete is disabled and says "Built in". To do's filter is read-only and says "Set by
  attention".

## Keyboard

- **Grammar.** One key cap for a single key. Caps side by side for keys held together. A small "then"
  between caps pressed in sequence. A small "or" between alternatives. The same drawing in tooltips,
  menus, the shortcuts sheet, and Settings.
- **Key cap.** 11px, 500, a 1px `color-border-strong` border with a 2px bottom edge, 4px radius.
- **Sheet.** `?` opens a read-only dialog listing every shortcut in groups, searchable, with a button to
  Settings. Use a full-width stacked `TextField` and align the row labels and key caps to
  its left and right edges.
- **Rebinding.** Settings › Keyboard lists every action. Selecting a binding records a new one. A changed
  binding is tinted and has Reset, and the page has Reset all. A conflict names what already uses the key
  and changes nothing until the user chooses. Bindings are stored in the service (ADR-013).
- **Shared components.** `Keys` accepts a `binding` hint (alternatives → steps → held caps);
  `spokenKeys` uses the same traversal. Only representable active single strokes get ARIA shortcut
  notation; keep sequence and punctuation descriptions as text. `ShortcutGroup`,
  `ShortcutRow`, and `ShortcutControls` share spacing in the sheet and Settings. Changed rows
  use `color-accent-tint` plus the text “Changed,” never color alone. The row text stays on the 16px
  edge and the tint starts on the 8px edge. Settings rows leave separate space for Reset and
  feedback so both editable and fixed caps stay aligned. At narrow widths feedback goes
  below its row. Reset all is disabled when the map matches shipped bindings; its space
  remains reserved.
- **Recorder.** Focus a stroke control to record. Remove focuses the adjacent Remove control, or
  Add alternative when that was the last one. Tab moves focus and Return activates buttons.
  Option is unsupported; keep the draft unchanged on rejection.
- **Preview toggle.** A pressed toolbar icon shows the preview. `PaneFrame.previewHidden` removes
  both preview and divider without remounting the list or resetting its width. Width alone stacks
  panes, never hides the preview.
- **Rules.** Sequences for navigation only. Escape, Return, and the arrow keys are fixed.
- **Defaults.** J/K or arrows move; E done; M mute; V open in source; S reserved for snooze; A ask about
  this; T triage; `.` view settings; `[` and `]` show or hide the left column and the preview; ⌘J chat;
  ⌘K search or ask; ⌘Z undo; ⌘, Settings; `?` shortcuts.
- **Development only.** ⌘⇧D opens the design lab in `mac:dev`. It is not a production binding and
  cannot be rebound.

## Motion

Four row-motion styles (the `ui.motion` setting) and a speed per style.

| Style | Move | Arrive | Leave | Base |
| --- | --- | --- | --- | --- |
| slide | Glide to the new place | Slide in from the left with a fade | Slide out to the right with a fade | 280ms |
| lift | The changed row grows 2% and gains a shadow, travels over the others, lands; displaced rows slide underneath | Lands from slightly enlarged | Lifts and fades | 1000ms |
| crossfade | Fade out at the changed row’s old place while fading in at the new; displaced rows only fade in | Fade in | Fade out | 360ms |
| calm | None; the changed row carries a strong tint that fades | Same marker | Removed at once | 1800ms marker |

- Speed steps multiply the base: slow 2, relaxed 1.5, normal 1, brisk 0.75, fast 0.5. Calm has no speed.
  Appearance shows one speed control on the next field row, acting on the selected style.
- Slide moves and arrivals use the design-system `--ease-ui-out` curve; exits ease in.
- Lift moves ease in and out within each phase: lift off at 0–22%, travel at 22–78%, and
  land at 78–100%. Displaced rows hold until 22%, glide underneath from 22–78%, then rest.
  The planner eases the keyframe intervals so those percentages are elapsed time. Lift arrivals
  and departures ease in and out over the same speed-scaled duration as moves.
- Crossfade eases in on the new row and eases out on the old silhouette. Only a rank-changing move
  or ordinary departure creates a silhouette. Calm holds the strong tint at full opacity for the
  first 30% of 1800ms, then fades linearly.
- The row that caused the reorder travels on an opaque page surface (selected rows keep the
  opaque selection fill and ring). In Lift it grows to 102% and uses the shared elevation shadow
  token. Slide arrives from the left and leaves to the right by one 12px spacing step.
- Travelling foreground rows stack by final index, later on top. Exits stack by previous index,
  above displaced rows and below the foreground. Animated exits and old crossfade slots use
  content-free silhouettes; the Calm tint sits behind current row text. Temporary layers are
  not interactive or accessible. If another move interrupts ongoing travel, it starts from the
  row’s in-flight position instead of snapping to its last layout slot.
- Reduce Motion plays Calm without changing the setting. A preference change, view switch,
  holdback, or layout reset cancels obsolete tracks without replaying the last update.
  Withdrawal removes a row and its effect immediately, with no departure or withdrawal-only
  reflow.
- `MotionControls` uses the shared segmented control and Select; the selected segment can be
  deliberately activated again to upgrade a legacy setting. Calm has no Speed control. Keep a
  Select portal inside the Settings theme scope and outside the page scroller. In a dialog, scope its portal to that dialog.

## Conversation sample

Appearance places the sample below its shared conversation fields. The sample uses the sunken
surface, panel radius, and standard spacing in the Settings column. Its optional initials use a
control-sized round tint; hiding them removes the column. Names and message text use body text.
Dates, clocks, and the right- or center-aligned place label use muted small text. Use spacing, not
a rule, to mark the place change.

The main clock stays visible without a Tab stop. The follow-up clock reserves space and uses
opacity for visual hiding, so it still supplies the group's accessible description and remains
semantic text. Hover or keyboard focus reveals it; the keyboard stop uses the standard focus ring.
Always shows the clock and removes the stop. Neither mode animates. The Settings lab demonstrates
both modes in both themes, including the avatar-free and centered-place layout.

## The design lab

### Built so far

The shared token lab opens in a browser at [127.0.0.1:4179](http://127.0.0.1:4179/)
with no service. In the Mac app, ⌘⇧D opens it only on the Vite development-server path used by
`mac:dev`, even with the service stopped. Packaged builds, including debug packages, exclude
the listener, lab code, and lab assets.

- The surrounding controls follow the system color scheme and keep the shipped mauve theme.
  Previews stay explicitly Latte and Macchiato. The accent choice affects only the previews;
  density applies throughout the lab. Choices are local.
- Both preview columns show the required contrast pairings with measured ratios, targets and a
  written result. Type, spacing, radius, and size specimens show the computed token values;
  accent fills keep the geometry legible in both themes. The toolbar and first preview share
  the 16px text edge, with the preview fill starting at 8px. Both themes render the same
  synthetic list with production row effects. Arrive, Move, Leave, and Reset drive both lists.
  Reset restores the fixture without playing motion or changing the local style or speeds.
  Lab-local Reduce Motion requests Calm and cannot override macOS Reduce Motion.
- Each preview has an invented Settings specimen for aligned fields, tables, checklist states,
  save notes, and confirmations. The Mac page uses only the shared production styles.
- Only invented data is used. Common checks run axe for both surrounding appearances and both
  densities with the two previews fixed, including the accent picker.

### Target

- Show every component in every state in the [Components table](#components), including error
  states.
- Keep the light and dark specimens side by side, with controls for density, accent, and reduced
  motion.
- Show the four motion styles in a synthetic list with rows arriving, moving, and leaving.
- Use invented data only, and run the ADR-014 accessibility check over this screen.

## Undecided

Do not guess these; ask the owner.

- Whether each kind of item gets its own entry in the left column.

Workspace observations use the shared `TextField` with the native `datetime-local` input.
It uses the same label, hint, error, and focus rules as the date field. See the Settings lab.

Sources places **Sync now** beside **Recheck** in the existing `SettingsActions` group.
Use the shared busy state to keep focus on submission, and a polite note for the committed
outcome. Coverage polling is not a live announcement.

## Read-only Markdown

The lab’s **Release rehearsal** conversation uses the same Markdown primitives as the Mac preview.
The existing theme columns and density control cover all four combinations. Each body owns its
own formatting within its timeline item. Plain fallbacks preserve line breaks.

- Visual Markdown headings use body-sized semibold text and spacing by level; they do not
  extend the pane’s outline. Each quote step is `--spacing-ui-3`; inline code uses the code
  face and `--color-bg-deep` fill, including inside active links.
- Mentions use accent text and remain selectable, with a text-labeled focusable button only
  when the caller provides an action. Active external links stay underlined and disclose an
  exact, different destination in the shared tooltip and accessible label. Refused links are
  text, not controls.
- Code and tables scroll in their own labeled, focusable regions when needed. Both keep
  their bordered sunken surfaces and use `--ui-markdown-block-max`; cells keep their column
  headers. Generic images use wording and may offer a link; they never load pixels.
- Standard emoji use `--text-ui-emoji` (16px), independent of heading typography.
  `MarkdownEmojiPicture` uses that same square token for verified custom emoji, aligned
  to the text bottom. Its first layout is an empty box with the exact shortcode as
  accessible text. Ready pictures use contain fitting; Reduce Motion displays only the
  checked still variant. The exact shortcode remains the only copy wording. Fallback
  returns to inherited prose size and the preview preserves the reading anchor. The lab
  covers still, animated, pending, fallback, wide, and tall slots. Inline and fenced code
  do not use the slot.
- A disabled checkbox exposes task state without a Tab stop. Strike is visual on completed
  wording only, not on surrounding whitespace, the checkbox, or nested items. Authored
  strike remains semantic.

## Conversation timeline

The list preview, triage, and invented Settings sample share `ConversationTimeline`.
The reading column is the query container. At 576 px its byline becomes a 168 px
side column. Below 576 px, lead names and full clocks go above the text.
Follow-up clocks share the message's first baseline: short in the side column
or avatar gutter, full in the avatar-free trailing slot (64 px minimum plus 4 px).
The 4 px follow-up and 12 px turn gaps are independent of hover and focus. Only
opacity changes on reveal; even a plain time is in the Tab order.

Date and place labels are inside the following list item, not outline headings.
The labeled place rule can sit right or center. Only the permitted name is a
link; its icon and rule are inert. Unresolved places get no icon or inferred
source. The participant inspector uses an anchored, read-only Radix popover.

Clickable names, clocks and places are quiet at rest: names use the text color and
semibold weight, clocks and places the muted color, with no underline. Hover and
`:focus-visible` add accent text and an underline. Only links inside message bodies
are always underlined. A lead clock below 576 px sits 8 px after the name; the right
edge belongs to place dividers. Names stay on one line and end in an ellipsis; the
accessible name and the inspector keep the full name.

The outlined avatar uses an account's current initials, or a neutral mark. Its
foreground is checked at 4.5:1 against the page, sunken, and deep surfaces, which
also exceeds the 3:1 stroke requirement. The thirteenth slot is assigned before
cycling. `avatarHueOrder` keeps neighboring slots far apart, starting with blue and flamingo. A spare swatch replaces a slot that matches the accent without moving
accounts between slots. No photo data is supplied to the avatar.

The lab's Reading timeline specimen includes a permitted destination, an unavailable
place, a plain follow-up time and all hue slots; the Settings specimen exercises
the same layout and formatting without actions.
