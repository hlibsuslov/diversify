# UI primitives: sizes and usage

The project's own radix/shadcn-style primitives. Do not overwrite them with `shadcn add`; adapt by hand.

## Control size scale

Heights are CSS px with the border included, defined in `src/index.css` as spacing tokens, so they work with any
spacing utility: `h-control-form`, `size-control-regular`, `min-h-control-dense`. (The root font is 17 px, so rem steps
such as `h-8` = 34 px do not land on the scale; don't use them for controls.)

| Token | px | Use | Size name | Icon / side padding |
|---|---|---|---|---|
| `control-dense` | 32 | dense tables, compact filters | `sm` | 16 / 10 |
| `control-compact` | 36 | local secondary actions (default) | `default` | 16 / 12 |
| `control-regular` | 40 | selects, segmented controls, rows, card actions | `lg` | 18 / 14 |
| `control-form` | 44 | form fields and form actions, dialog footer | `xl` | 20 / 16 |
| `control-prominent` | 48 | the one priority action, large touch layouts | `2xl` (Button only) | 20 / 20 |

The same size name gives the same height on `Button`, `Input`, `InputGroup`, `SelectTrigger` (`ControlSize` in
`control-size.ts`), so a field and its button line up when they share a name. `Toggle`/`ToggleGroup` take `sm`/`default`/`lg`.
Icon buttons: `icon-sm` 32, `icon` 36, `icon-lg` 40, `icon-xl` 44. `xs` / `icon-xs` (24) are below the scale: only inside a
field or a chip, never as a standalone target.

- Don't shrink a large button that works to make things uniform. Text may grow a control when a translation wraps.
- Touch: aim for a 44 × 44 target without overlapping a neighbour. Switch, checkbox and `CloseButton` extend their hit
  area with an `after:` pseudo-element; keep ~8 px free around them.
- Meaning is the variant, not the size: `default` = primary, `outline`/`secondary` = secondary, `ghost`/`link` = tertiary,
  `destructive`. One primary per view or dialog.

## States

Every control has hover, focus, disabled (50% opacity), `aria-invalid` (destructive border),
and inputs a read-only look. `Button loading` keeps the width and the name, shows a spinner, sets `aria-busy` and takes no
second press; report the outcome with a toast or an inline status, not only a colour. Badges are labels: never style them
as buttons, never make them clickable.

Focus: buttons, links, switches and checkboxes show a 3 px `ring` halo on `:focus-visible` (keyboard). Segments, tabs and toggles use a
tint for the keyboard. In dark themes, editable fields use `dark:bg-field` on the outer control, with a transparent input
inside a group. Keep ordinary fields quiet on focus. Only the service key and RPC editors in Networks & keys use the accent
ring while typing. Their resting fields have no visible border in dark themes.

## Switch

`<Switch>` 44 × 26 (`size="sm"` 32 × 20 for dense lists). Bordered track visible on any surface, outlined white thumb, equal
gap on both ends. Always give it a name (`<label htmlFor>` or `aria-label`); for a state that matters (live trading, a strategy
running) also say the state in words next to it. For a change the server must confirm, keep `checked` bound to the confirmed
value and flip it when the request succeeds, so the thumb never runs ahead of the result.

## SegmentedControl

`<SegmentedControl value onValueChange>` with `<SegmentedControlItem value>`: one choice out of a few short options that switch
a mode or view (Value / Profit, 7D / 30D). The only look for such a switch: a tinted track without a border, a tile without a
shadow that glides to the choice. Radio semantics, arrow keys, can't be cleared; `disabled` on the control or on a segment.

- `size`: `sm` 32 over a chart or table, `default` 36 beside a default select, `lg` 40 in forms (the default), `xl` 44 beside
  44 px fields in a dialog (48 on touch).
- `width`: `content` (the default) or `full`; `width="full" className="sm:w-fit"` fills the row on phones only.
- A row too long for its container scrolls inside itself. Don't set heights, padding or colours on a segment.
- Not for: page or dialog sections (`Tabs variant="line"`), filters with several values and wrapping chips (`ToggleGroup`).

## CodeInput

`<CodeField format={DEVICE_CODE | SETUP_CODE}>` (`components/common/code-field.tsx`) for every one-time code: the cells (`CodeInput`), one line
under them and Paste, which becomes Clear. `CodeDisplay` shows a code to compare in the same cells.

- The value is the bare characters; `formatCode` adds the dashes for the server and for text. What a code can hold is its `CodeFormat`.
- One real field lies over drawn cells: paste, autofill and screen readers see a text field. In a test click a cell with `force: true`.
- `status`: `checking` (a slow wave, typing is off, the focus stays), `error` (one shake, all selected; one wrong character is mended with a
  click), `success` (green from left to right, short). The line below says each state in words.
- It stands in the middle of its card or dialog, and so does a `CodeDisplay`.
- `onComplete` fires when the last character comes in or a whole code is pasted, not after changing one character of a full code: the form sends
  that itself after a pause. No button beside it, except for a code that waits: from a link that gives access, after a cancelled question or
  when the server didn't answer.

## Close, clear, remove

- `CloseButton` (`close-button.tsx`): closes a dialog, panel or notice. 36 px square, 18 px cross, 44 px target, name
  "Close" (i18n). `DialogContent` renders it in the corner; headers leave room with `pr-10` (`DialogHeader` default) or more.
- Clearing a field: a small cross inside the field (`InputGroupButton size="icon-xs"`), named "Clear …".
- Removing an item: `Trash2Icon` (or a menu item), named "Remove …". Don't use a bare cross for it next to a close button.

## Dialogs

- `Modal` (`components/common/modal.tsx`) for forms and details: title, description, fixed header and footer, one scrolling
  body, focus returns to the opener. Sizes `sm` / `md` / `lg` / `xl`.
- Footer text buttons are raised to 44 px automatically (`DIALOG_FOOTER_ACTIONS`), whatever size they were given.
- A click outside closes a dialog only until something was typed in it; after that only Escape, the close button or an
  action closes it.
- `ConfirmDialog` for a yes/no on an action; it stays open while the action runs and keeps it open on failure.
- Form fields in a dialog use `size="xl"` (44) with a permanent label above (`Field` + `FieldLabel`); placeholders show an
  example only. Link hints and errors to the field with `aria-describedby`.
