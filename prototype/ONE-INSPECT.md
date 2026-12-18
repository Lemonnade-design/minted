# One Inspect for the web

A drop-in element inspector for any website or web app. Turn it on, point at anything and read its size, font,
colours, spacing and radius, the way One Inspect does on Android.

One file (`one-inspect.js`), no dependencies, no build step, any framework (or none). Its UI sits in a shadow root, so
your CSS and its CSS never touch.

## What it shows

- **Point:** the element's box (content blue, padding green, margin orange) with its width × height.
- **Click:** pins it and opens a panel:
  - Box: size, padding, margin, border, radius.
  - Layout: display, flex direction or grid columns, gap, alignment.
  - Text: font, size, weight, line height and letter spacing (only for elements with their own text).
  - Colour: text, background, opacity, shadow.
  - **Copy** puts all of it on the clipboard.
- **Point at a second element** while one is pinned: red lines show the distance between the two. Inside each other:
  the four insets.
- **Keys:** ↑ / ↓ move to the parent / first child, Esc unpins, a second Esc turns it off.
- **Turn off:** the shortcut again, Esc twice, or **Turn off** in its panel.
- While it's on, clicks on the page are caught, so buttons and links don't fire.
- Sizes are CSS pixels, also inside a zoomed or scaled area (a phone mockup drawn at 80 %). There the panel adds the
  on-screen size.

## Add it to a project

Copy `one-inspect.js` (and `one-inspect.d.ts` for TypeScript) into the project.

ES module, in your app:

```js
import { OneInspect } from './one-inspect.js'

OneInspect.init({ shortcut: 'Alt+I', button: true })
```

Plain script tag, in any HTML page:

```html
<script src="one-inspect.js"></script>
<script>OneInspect.init({ button: true })</script>
```

In development only (Vite):

```js
if (import.meta.env.DEV) import('./one-inspect.js').then(({ OneInspect }) => OneInspect.init({ button: true }))
```

## Options

| Option | Default | What it does |
|---|---|---|
| `root` | whole page | Element or selector: only things inside it are inspected; the rest of the page keeps working. |
| `ignore` | `''` | Selector of elements never picked (your own toolbar, for example). |
| `shortcut` | `'Alt+I'` | Keyboard on/off: a key (`'I'`) or a combination (`'Alt+I'`, `'Shift+I'`). `''` for none. Ignored while typing in a field. |
| `button` | `false` | A floating on/off button in the bottom-right corner. |

## API

`init(options)` · `enable()` · `disable()` · `toggle()` · `isOn()` · `onChange(fn)` (returns an unsubscribe) ·
`inspect(element)` · `destroy()`.

React, for an on/off button of your own:

```tsx
const on = useSyncExternalStore(OneInspect.onChange, OneInspect.isOn)
<button aria-pressed={on} onClick={OneInspect.toggle}>Inspect</button>
```
