/*!
 * One Inspect for the web — a drop-in element inspector for any page.
 *
 * Turn it on, point at anything: the box (content · padding · margin) lights up with its size. Click to pin an element
 * and read its basic properties (size, font, colours, spacing, radius, layout); then point at another element to see
 * the distance between the two. ↑ / ↓ walk to the parent / first child, Esc unpins (again: turns it off).
 *
 * No dependencies, no build step, no framework. Its UI lives in a shadow root, so the page's CSS can't reach it and it
 * can't reach the page. Sizes are CSS pixels — also inside a zoomed or scaled area (a phone mockup shown at 80 %).
 *
 * Turn it off: the same shortcut, Esc twice, or "Turn off" in its panel.
 *
 *   <script type="module">
 *     import { OneInspect } from './one-inspect.js'
 *     OneInspect.init({ shortcut: 'Alt+I', button: true })
 *   </script>
 *
 * or, without modules: <script src="one-inspect.js"></script> → window.OneInspect.
 */

const DEFAULTS = {
  /** Only elements inside this element (or selector) are inspected; the rest of the page works as usual. */
  root: null,
  /** Elements matching this selector are never picked (e.g. your own toolbar). */
  ignore: '',
  /** Keyboard toggle, e.g. 'Alt+I' or 'Shift+I'. '' for none. Ignored while typing in a field. */
  shortcut: 'Alt+I',
  /** A small floating on/off button in the bottom-right corner. */
  button: false,
}

const state = {
  options: { ...DEFAULTS },
  on: false,
  host: null,
  shadow: null,
  layer: null,
  panel: null,
  fab: null,
  hovered: null,
  pinned: null,
  frame: 0,
  listeners: new Set(),
  keyBound: false,
}

// ---------------------------------------------------------------- public API

export const OneInspect = {
  /** Set options (any time) and wire the shortcut / button. Doesn't turn it on. */
  init(options = {}) {
    state.options = { ...state.options, ...options }
    if (!state.keyBound) { window.addEventListener('keydown', onShortcut, true); state.keyBound = true }
    if (state.options.button) mount()
    renderFab()
    return OneInspect
  },
  enable() { if (!state.on) { state.on = true; mount(); bind(); emit() } },
  disable() {
    if (!state.on) return
    state.on = false
    unbind()
    state.hovered = state.pinned = null
    draw()
    emit()
  },
  toggle() { state.on ? OneInspect.disable() : OneInspect.enable() },
  isOn: () => state.on,
  /** Called with true / false whenever it turns on or off. Returns an unsubscribe function. */
  onChange(fn) { state.listeners.add(fn); return () => state.listeners.delete(fn) },
  /** Pin an element from code. */
  inspect(el) { OneInspect.enable(); state.pinned = el; state.hovered = null; draw() },
  /** Turn off and remove every trace from the page. */
  destroy() {
    OneInspect.disable()
    window.removeEventListener('keydown', onShortcut, true)
    state.keyBound = false
    state.host?.remove()
    state.host = state.shadow = state.layer = state.panel = state.fab = null
  },
}

// A second copy of this file on the page (a hot reload, or two bundles) takes over: the old one is switched off and
// removed, so its listeners can't keep inspecting with nothing left to turn them off.
if (typeof window !== 'undefined') {
  if (window.OneInspect && window.OneInspect !== OneInspect) window.OneInspect.destroy?.()
  window.OneInspect = OneInspect
}

function emit() { renderFab(); for (const fn of state.listeners) fn(state.on) }

// ---------------------------------------------------------------- events

const BLOCKED = ['click', 'dblclick', 'auxclick', 'contextmenu', 'pointerdown', 'pointerup', 'mousedown', 'mouseup', 'touchstart', 'touchend', 'submit']

function bind() {
  window.addEventListener('pointermove', onMove, true)
  for (const type of BLOCKED) window.addEventListener(type, onBlocked, { capture: true, passive: false })
  window.addEventListener('scroll', redraw, true)
  window.addEventListener('resize', redraw)
  document.documentElement.addEventListener('pointerleave', onLeave)
}

function unbind() {
  window.removeEventListener('pointermove', onMove, true)
  for (const type of BLOCKED) window.removeEventListener(type, onBlocked, { capture: true })
  window.removeEventListener('scroll', redraw, true)
  window.removeEventListener('resize', redraw)
  document.documentElement.removeEventListener('pointerleave', onLeave)
}

function isOwn(e) { return state.host && e.composedPath().includes(state.host) }

function rootEl() {
  const r = state.options.root
  if (!r) return document.documentElement
  return typeof r === 'string' ? document.querySelector(r) : r
}

function pickable(el) {
  if (!(el instanceof Element) || el === state.host) return false
  const root = rootEl()
  if (!root || !root.contains(el)) return false
  if (state.options.ignore && el.closest(state.options.ignore)) return false
  return true
}

function onMove(e) {
  if (isOwn(e)) return
  const el = pickable(e.target) ? e.target : null
  if (el !== state.hovered) { state.hovered = el; redraw() }
}

function onLeave() { state.hovered = null; redraw() }

function onBlocked(e) {
  if (isOwn(e) || !pickable(e.target)) return
  e.preventDefault()
  e.stopImmediatePropagation()
  if (e.type === 'click') { state.pinned = e.target === state.pinned ? null : e.target; state.hovered = null; draw() }
}

function onShortcut(e) {
  const typing = isTyping(e)
  if (state.on && !typing) {
    if (e.key === 'Escape') {
      e.preventDefault()
      if (state.pinned) { state.pinned = null; draw() } else OneInspect.disable()
      return
    }
    if (state.pinned && (e.key === 'ArrowUp' || e.key === 'ArrowDown')) {
      e.preventDefault()
      const next = e.key === 'ArrowUp' ? state.pinned.parentElement : state.pinned.firstElementChild
      if (next && pickable(next)) { state.pinned = next; draw() }
      return
    }
  }
  if (!state.options.shortcut || typing || !matchesShortcut(e, state.options.shortcut)) return
  e.preventDefault()
  OneInspect.toggle()
}

const NOT_TEXT = new Set(['button', 'checkbox', 'radio', 'range', 'color', 'file', 'image', 'reset', 'submit', 'hidden'])

/** A text field (or anything typed into) has focus: single-key shortcuts must not fire. Checks the key's own target and
 * the focused element, also inside shadow roots and same-origin iframes. */
function isEditable(el) {
  if (!(el instanceof Element)) return false
  if (el instanceof HTMLInputElement) return !NOT_TEXT.has(el.type)
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement) return true
  if (el instanceof HTMLElement && el.isContentEditable) return true
  return /^(textbox|searchbox|combobox|spinbutton)$/.test(el.getAttribute('role') || '')
}

function deepActive(doc = document) {
  let el = doc.activeElement
  while (el) {
    if (el.shadowRoot?.activeElement) el = el.shadowRoot.activeElement
    else if (el instanceof HTMLIFrameElement) { try { el = el.contentDocument?.activeElement ?? null } catch { break } }
    else break
  }
  return el
}

function isTyping(e) {
  return isEditable(e.composedPath?.()[0] ?? e.target) || isEditable(deepActive())
}

function matchesShortcut(e, combo) {
  const parts = combo.split('+').map((p) => p.trim().toLowerCase())
  const key = parts.pop()
  const want = (m) => parts.includes(m)
  if (e.altKey !== want('alt') || e.shiftKey !== want('shift') || e.ctrlKey !== want('ctrl')) return false
  if (e.metaKey !== (want('meta') || want('cmd'))) return false
  // e.code, so Alt+I still matches on a Mac (where Alt turns the key into "ˆ").
  return key.length === 1 ? e.code === `Key${key.toUpperCase()}` || e.code === `Digit${key}` : e.key.toLowerCase() === key
}

function redraw() {
  if (state.frame) return
  state.frame = requestAnimationFrame(() => { state.frame = 0; draw() })
}

// ---------------------------------------------------------------- measuring

/** How much the element is drawn bigger or smaller than its CSS size (CSS zoom / transform: scale on an ancestor). */
function scaleOf(el) {
  let node = el
  while (node && !(node instanceof HTMLElement && node.offsetWidth > 0)) node = node.parentElement
  if (!node) return 1
  const s = node.getBoundingClientRect().width / node.offsetWidth
  return s > 0 && Number.isFinite(s) ? s : 1
}

const px = (v) => parseFloat(v) || 0
const num = (n) => (Math.round(n * 100) / 100).toString()

function toHex(color) {
  const m = color.match(/rgba?\(([^)]+)\)/)
  if (!m) return color
  const [r, g, b, a = '1'] = m[1].split(/[\s,/]+/).filter(Boolean)
  const hex = [r, g, b].map((v) => Math.round(px(v)).toString(16).padStart(2, '0')).join('').toUpperCase()
  const alpha = px(a)
  if (alpha === 0) return 'transparent'
  return alpha < 1 ? `#${hex} · ${Math.round(alpha * 100)}%` : `#${hex}`
}

function sides(cs, prop) {
  const t = px(cs[`${prop}Top`]), r = px(cs[`${prop}Right`]), b = px(cs[`${prop}Bottom`]), l = px(cs[`${prop}Left`])
  if (t === r && r === b && b === l) return t ? num(t) : '0'
  if (t === b && r === l) return `${num(t)} ${num(r)}`
  return `${num(t)} ${num(r)} ${num(b)} ${num(l)}`
}

function radius(cs) {
  const v = [cs.borderTopLeftRadius, cs.borderTopRightRadius, cs.borderBottomRightRadius, cs.borderBottomLeftRadius].map(px)
  return v.every((x) => x === v[0]) ? num(v[0]) : v.map(num).join(' ')
}

function hasOwnText(el) {
  for (const n of el.childNodes) if (n.nodeType === 3 && n.textContent.trim()) return true
  return el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement
}

/** "div.card" — CSS-module names shown without their hash (_card_x1y2z_12 → card). */
function label(el) {
  const tag = el.tagName.toLowerCase()
  const id = el.id ? `#${el.id}` : ''
  const classes = [...el.classList].slice(0, 2).map((c) => `.${c.replace(/^_?([A-Za-z][\w-]*?)_[a-z0-9]{5}(_\d+)?$/, '$1')}`).join('')
  return `${tag}${id}${classes}`
}

function describe(el) {
  const cs = getComputedStyle(el)
  const scale = scaleOf(el)
  const r = el.getBoundingClientRect()
  const rows = []
  const add = (group, name, value, swatch) => rows.push({ group, name, value, swatch })

  add('Box', 'Size', `${num(r.width / scale)} × ${num(r.height / scale)}`)
  if (Math.abs(scale - 1) > 0.01) add('Box', 'On screen', `${num(r.width)} × ${num(r.height)} (${Math.round(scale * 100)} %)`)
  add('Box', 'Padding', sides(cs, 'padding'))
  add('Box', 'Margin', sides(cs, 'margin'))
  if (px(cs.borderTopWidth) || px(cs.borderRightWidth) || px(cs.borderBottomWidth) || px(cs.borderLeftWidth)) {
    add('Box', 'Border', `${sides({ borderTop: cs.borderTopWidth, borderRight: cs.borderRightWidth, borderBottom: cs.borderBottomWidth, borderLeft: cs.borderLeftWidth }, 'border')} ${cs.borderTopStyle}`, cs.borderTopColor)
  }
  if (radius(cs) !== '0') add('Box', 'Radius', radius(cs))

  if (cs.display.includes('flex') || cs.display.includes('grid')) {
    const dir = cs.display.includes('flex') ? cs.flexDirection : `${cs.gridTemplateColumns.split(' ').length} columns`
    add('Layout', 'Display', `${cs.display} · ${dir}`)
    if (cs.rowGap !== 'normal' || cs.columnGap !== 'normal') {
      const g = px(cs.rowGap) === px(cs.columnGap) ? num(px(cs.rowGap)) : `${num(px(cs.rowGap))} ${num(px(cs.columnGap))}`
      add('Layout', 'Gap', g)
    }
    add('Layout', 'Align', `${cs.alignItems} · ${cs.justifyContent}`)
  } else {
    add('Layout', 'Display', cs.display)
  }
  if (cs.position !== 'static') add('Layout', 'Position', cs.position)

  if (hasOwnText(el)) {
    add('Text', 'Font', cs.fontFamily.split(',')[0].replace(/["']/g, '').trim())
    add('Text', 'Size', `${num(px(cs.fontSize))}`)
    add('Text', 'Weight', cs.fontWeight)
    add('Text', 'Line height', cs.lineHeight === 'normal' ? 'normal' : num(px(cs.lineHeight)))
    if (cs.letterSpacing !== 'normal' && px(cs.letterSpacing)) add('Text', 'Letter spacing', num(px(cs.letterSpacing)))
    if (cs.textAlign !== 'start') add('Text', 'Align', cs.textAlign)
  }

  add('Colour', 'Text', toHex(cs.color), cs.color)
  if (toHex(cs.backgroundColor) !== 'transparent') add('Colour', 'Background', toHex(cs.backgroundColor), cs.backgroundColor)
  if (cs.backgroundImage !== 'none') add('Colour', 'Image', cs.backgroundImage.startsWith('url') ? 'image' : 'gradient')
  if (cs.opacity !== '1') add('Colour', 'Opacity', `${Math.round(px(cs.opacity) * 100)} %`)
  if (cs.boxShadow !== 'none') add('Colour', 'Shadow', 'yes')

  return { label: label(el), rows }
}

// ---------------------------------------------------------------- drawing

function mount() {
  if (state.host) return
  const host = document.createElement('one-inspect')
  host.style.cssText = 'all: initial; position: fixed; inset: 0; z-index: 2147483646; pointer-events: none;'
  const shadow = host.attachShadow({ mode: 'open' })
  shadow.innerHTML = `<style>${CSS}</style><div class="layer"></div><div class="panel" hidden></div><button class="fab" type="button" hidden aria-label="Inspect" title="Inspect"></button>`
  document.documentElement.appendChild(host)
  state.host = host
  state.shadow = shadow
  state.layer = shadow.querySelector('.layer')
  state.panel = shadow.querySelector('.panel')
  state.fab = shadow.querySelector('.fab')
  state.fab.innerHTML = ICON
  state.fab.addEventListener('click', () => OneInspect.toggle())
  state.panel.addEventListener('click', onPanelClick)
}

function renderFab() {
  if (!state.fab) return
  state.fab.hidden = !state.options.button
  state.fab.setAttribute('aria-pressed', String(state.on))
}

function box(cls, left, top, width, height, text) {
  const d = document.createElement('div')
  d.className = cls
  d.style.cssText = `left:${left}px;top:${top}px;width:${Math.max(0, width)}px;height:${Math.max(0, height)}px`
  if (text) d.textContent = text
  return d
}

/** Content (blue), padding (green) and margin (orange) of one element, like the browser's dev tools. */
function drawBoxModel(el, kind) {
  const out = document.createDocumentFragment()
  const r = el.getBoundingClientRect()
  const cs = getComputedStyle(el)
  const s = scaleOf(el)
  const m = { t: px(cs.marginTop) * s, r: px(cs.marginRight) * s, b: px(cs.marginBottom) * s, l: px(cs.marginLeft) * s }
  const bd = { t: px(cs.borderTopWidth) * s, r: px(cs.borderRightWidth) * s, b: px(cs.borderBottomWidth) * s, l: px(cs.borderLeftWidth) * s }
  const p = { t: px(cs.paddingTop) * s, r: px(cs.paddingRight) * s, b: px(cs.paddingBottom) * s, l: px(cs.paddingLeft) * s }
  if (kind === 'hover') {
    out.append(box('margin', r.left - m.l, r.top - m.t, r.width + m.l + m.r, r.height + m.t + m.b))
    out.append(box('padding', r.left + bd.l, r.top + bd.t, r.width - bd.l - bd.r, r.height - bd.t - bd.b))
    out.append(box('content', r.left + bd.l + p.l, r.top + bd.t + p.t, r.width - bd.l - bd.r - p.l - p.r, r.height - bd.t - bd.b - p.t - p.b))
  }
  out.append(box(`outline ${kind}`, r.left, r.top, r.width, r.height))
  const tag = box(`size ${kind}`, r.left, r.bottom + 4, 0, 0, `${num(r.width / s)} × ${num(r.height / s)}`)
  if (r.bottom + 24 > innerHeight) tag.style.top = `${r.top - 22}px`
  out.append(tag)
  return out
}

/** Red lines with the distance between the pinned element (a) and the hovered one (b), like Figma's Alt. */
function drawDistances(a, b) {
  const out = document.createDocumentFragment()
  const A = a.getBoundingClientRect(), B = b.getBoundingClientRect()
  const s = scaleOf(a)
  const line = (x1, y1, x2, y2) => {
    const len = Math.hypot(x2 - x1, y2 - y1)
    if (len < 1) return
    const horizontal = y1 === y2
    out.append(box(horizontal ? 'dist h' : 'dist v', Math.min(x1, x2), Math.min(y1, y2), horizontal ? len : 1, horizontal ? 1 : len))
    const t = box('dist-label', (x1 + x2) / 2, (y1 + y2) / 2, 0, 0, num(len / s))
    out.append(t)
  }
  const inside = (o, i) => i.left >= o.left && i.right <= o.right && i.top >= o.top && i.bottom <= o.bottom
  const [outer, inner] = inside(A, B) ? [A, B] : inside(B, A) ? [B, A] : [null, null]
  if (outer) {
    const cx = inner.left + inner.width / 2, cy = inner.top + inner.height / 2
    line(cx, outer.top, cx, inner.top)
    line(cx, inner.bottom, cx, outer.bottom)
    line(outer.left, cy, inner.left, cy)
    line(inner.right, cy, outer.right, cy)
    return out
  }
  const midY = (Math.max(A.top, B.top) + Math.min(A.bottom, B.bottom)) / 2
  const midX = (Math.max(A.left, B.left) + Math.min(A.right, B.right)) / 2
  const yOverlap = Math.min(A.bottom, B.bottom) > Math.max(A.top, B.top)
  const xOverlap = Math.min(A.right, B.right) > Math.max(A.left, B.left)
  const y = yOverlap ? midY : A.top + A.height / 2
  const x = xOverlap ? midX : A.left + A.width / 2
  if (A.right <= B.left) line(A.right, y, B.left, y)
  else if (B.right <= A.left) line(B.right, y, A.left, y)
  if (A.bottom <= B.top) line(x, A.bottom, x, B.top)
  else if (B.bottom <= A.top) line(x, B.bottom, x, A.top)
  return out
}

function draw() {
  if (!state.layer) return
  state.layer.replaceChildren()
  if (state.pinned && !state.pinned.isConnected) state.pinned = null
  if (!state.on) { state.panel.hidden = true; return }
  const { hovered, pinned } = state
  if (pinned) state.layer.append(drawBoxModel(pinned, 'pinned'))
  if (hovered && hovered !== pinned) state.layer.append(drawBoxModel(hovered, 'hover'))
  if (pinned && hovered && hovered !== pinned) state.layer.append(drawDistances(pinned, hovered))
  drawPanel()
}

function esc(s) { return String(s).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]) }

function drawPanel() {
  const el = state.pinned
  const panel = state.panel
  if (!el) {
    panel.hidden = false
    panel.className = 'panel hint'
    panel.innerHTML = '<span>Point at anything · click to pin</span><button type="button" data-act="off">Turn off</button>'
    place(panel, null)
    return
  }
  const { label: name, rows } = describe(el)
  let html = `<header><span class="name" title="${esc(name)}">${esc(name)}</span><button type="button" data-act="copy">Copy</button><button type="button" data-act="close" aria-label="Unpin" title="Unpin">✕</button><button type="button" data-act="off">Turn off</button></header>`
  let group = ''
  for (const row of rows) {
    if (row.group !== group) { group = row.group; html += `<div class="group">${group}</div>` }
    const sw = row.swatch ? `<i style="background:${esc(row.swatch)}"></i>` : ''
    html += `<div class="row"><span>${row.name}</span><b>${sw}${esc(row.value)}</b></div>`
  }
  html += `<footer>↑ parent · ↓ child · point at another element for distance</footer>`
  panel.hidden = false
  panel.className = 'panel'
  panel.innerHTML = html
  place(panel, el.getBoundingClientRect())
}

/** Beside the element where there is room (right, then left), else in the bottom-left corner. */
function place(panel, r) {
  const w = panel.offsetWidth, h = panel.offsetHeight, gap = 12
  let left = 16, top = innerHeight - h - 16
  if (r) {
    if (r.right + gap + w < innerWidth - 8) left = r.right + gap
    else if (r.left - gap - w > 8) left = r.left - gap - w
    top = Math.min(Math.max(8, r.top), innerHeight - h - 8)
  }
  panel.style.left = `${left}px`
  panel.style.top = `${Math.max(8, top)}px`
}

function onPanelClick(e) {
  const act = e.target.closest?.('[data-act]')?.dataset.act
  if (act === 'close') { state.pinned = null; draw() }
  if (act === 'off') OneInspect.disable()
  if (act === 'copy' && state.pinned) {
    const { label: name, rows } = describe(state.pinned)
    const text = [name, ...rows.map((r) => `${r.group} · ${r.name}: ${r.value}`)].join('\n')
    navigator.clipboard?.writeText(text).then(() => {
      const b = state.panel.querySelector('[data-act="copy"]')
      if (b) { b.textContent = 'Copied'; setTimeout(() => { b.textContent = 'Copy' }, 1200) }
    })
  }
}

const ICON = '<svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 4h6M4 4v6M20 4h-6M20 4v6M4 20h6M4 20v-6"/><path d="m13 13 7 7M13 13v5M13 13h5"/></svg>'

// The tool's own look: fixed colours on purpose, so it reads the same on any site, light or dark.
const CSS = `
:host { all: initial; }
.layer, .layer * { position: fixed; pointer-events: none; box-sizing: border-box; }
.margin { background: rgba(246, 178, 107, .14); }
.padding { background: rgba(147, 196, 125, .16); }
.content { background: rgba(111, 168, 220, .14); }
.outline { outline: 1px solid #2F80ED; }
.outline.pinned { outline: 2px solid #E8336B; }
.size { width: auto !important; height: auto !important; padding: 2px 6px; border-radius: 4px; white-space: nowrap;
  font: 600 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace; color: #fff; background: #2F80ED; }
.size.pinned { background: #E8336B; }
.dist.h { border-top: 1px solid #E8336B; }
.dist.v { border-left: 1px solid #E8336B; }
.dist-label { width: auto !important; height: auto !important; transform: translate(-50%, -50%); padding: 1px 5px;
  border-radius: 4px; font: 600 11px/16px ui-monospace, SFMono-Regular, Menlo, monospace; color: #fff; background: #E8336B; }
.panel { position: fixed; pointer-events: auto; width: 260px; max-height: calc(100vh - 16px); overflow: auto;
  padding: 8px 12px 10px; border-radius: 10px; background: #17181C; color: #E8E9ED; box-shadow: 0 8px 28px rgba(0,0,0,.35);
  font: 12px/18px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; }
.panel[hidden] { display: none; }
.panel.hint { width: auto; display: flex; align-items: center; gap: 10px; padding: 6px 6px 6px 12px; color: #B4B7C0; }
.panel.hint button, header button { all: unset; cursor: pointer; padding: 1px 8px; border-radius: 6px; background: #2C2E35; color: #E8E9ED; font-size: 11px; line-height: 18px; }
.panel.hint button:hover { background: #3A3D46; }
header { display: flex; align-items: center; gap: 6px; padding-bottom: 6px; border-bottom: 1px solid #2C2E35; }
.name { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap;
  font: 600 12px/18px ui-monospace, SFMono-Regular, Menlo, monospace; color: #F28DB0; }
header button { all: unset; cursor: pointer; padding: 1px 8px; border-radius: 6px; background: #2C2E35; color: #E8E9ED; font-size: 11px; line-height: 18px; }
header button:hover { background: #3A3D46; }
.group { margin-top: 8px; color: #8A8E99; font-size: 10px; letter-spacing: .06em; text-transform: uppercase; }
.row { display: flex; justify-content: space-between; gap: 12px; }
.row span { color: #B4B7C0; white-space: nowrap; }
.row b { display: inline-flex; align-items: center; gap: 6px; min-width: 0; font-weight: 500; text-align: right;
  font-family: ui-monospace, SFMono-Regular, Menlo, monospace; overflow-wrap: anywhere; }
.row i { flex: none; width: 10px; height: 10px; border-radius: 3px; box-shadow: inset 0 0 0 1px rgba(255,255,255,.25); }
footer { margin-top: 8px; padding-top: 6px; border-top: 1px solid #2C2E35; color: #8A8E99; font-size: 11px; }
.fab { all: unset; position: fixed; right: 16px; bottom: 16px; pointer-events: auto; cursor: pointer; display: grid;
  place-items: center; width: 40px; height: 40px; border-radius: 50%; background: #17181C; color: #E8E9ED;
  box-shadow: 0 4px 16px rgba(0,0,0,.3); }
.fab[hidden] { display: none; }
.fab[aria-pressed="true"] { background: #E8336B; color: #fff; }
.fab:focus-visible { outline: 2px solid #2F80ED; outline-offset: 2px; }
`
