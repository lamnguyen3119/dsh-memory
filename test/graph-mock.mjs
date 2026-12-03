/**
 * graph-mock.mjs — mock canvas/DOM/RAF + React giả cho test GraphTab động.
 * Không trình duyệt, không package ngoài. Dùng chung cho ui-graph-canvas.test.mjs
 * và mục 5 của ui-p2-smoke.test.mjs.
 */

/** CanvasRenderingContext2D giả: ghi lại mọi lời gọi vẽ để test kiểm tra. */
export function makeCtx () {
  const calls = []
  let _ga = 1
  const ctx = {
    calls,
    fillStyle: '', strokeStyle: '', lineWidth: 1,
    font: '', textAlign: '', textBaseline: '', lineCap: '', lineJoin: '',
    setTransform: (...a) => calls.push(['setTransform', ...a]),
    clearRect: (...a) => calls.push(['clearRect', ...a]),
    fillRect: (...a) => calls.push(['fillRect', ...a]),
    beginPath: () => calls.push(['beginPath']),
    arc: (...a) => calls.push(['arc', ...a]),
    fill: () => calls.push(['fill']),
    stroke: () => calls.push(['stroke']),
    moveTo: (...a) => calls.push(['moveTo', ...a]),
    lineTo: (...a) => calls.push(['lineTo', ...a]),
    setLineDash: (d) => calls.push(['setLineDash', d]),
    measureText: (s) => ({ width: String(s).length * 6 }),
    strokeText: (...a) => calls.push(['strokeText', ...a]),
    fillText: (...a) => calls.push(['fillText', ...a]),
    save: () => calls.push(['save']),
    restore: () => calls.push(['restore'])
  }
  Object.defineProperty(ctx, 'globalAlpha', {
    get: () => _ga,
    set: (v) => { _ga = v; calls.push(['globalAlpha', v]) }
  })
  return ctx
}

/** DOM element giả đủ cho card overlay + canvas + wrap. */
export function makeEl (tag) {
  const el = {
    tagName: String(tag).toUpperCase(),
    style: {},
    children: [],
    textContent: '',
    parentNode: null,
    _listeners: {},
    appendChild (c) { this.children.push(c); c.parentNode = this; return c },
    removeChild (c) { const i = this.children.indexOf(c); if (i >= 0) this.children.splice(i, 1); c.parentNode = null; return c },
    remove () { if (this.parentNode) this.parentNode.removeChild(this) },
    contains (o) { if (o === this) return true; return this.children.some((c) => c.contains && c.contains(o)) },
    addEventListener (type, fn) { (this._listeners[type] = this._listeners[type] || []).push(fn) },
    removeEventListener (type, fn) { const a = this._listeners[type]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) } },
    dispatch (type, ev) { (this._listeners[type] || []).slice().forEach((fn) => fn(ev)) },
    setAttribute () {},
    getBoundingClientRect () { return { left: 0, top: 0, width: 900, height: 620 } }
  }
  return el
}

export function makeCanvas () {
  const c = makeEl('canvas')
  c.width = 900; c.height = 620
  c.ctx = makeCtx()
  c.getContext = (kind) => (kind === '2d' ? c.ctx : null)
  return c
}

/**
 * Cài global giả: window (giữ __ModuleLoader__ nếu có), document, RAF,
 * ResizeObserver, MutationObserver, getComputedStyle. Trả handle để test điều khiển.
 * opts.cssVars: map tên biến → giá trị (mặc định rỗng → engine dùng fallback).
 */
export function installGraphMocks (opts = {}) {
  const rafQueue = []
  let rafId = 0
  const win = (typeof globalThis.window === 'object' && globalThis.window) || {}
  win.devicePixelRatio = opts.dpr ?? 2
  const winL = {}
  win.addEventListener = (t, fn) => { (winL[t] = winL[t] || []).push(fn) }
  win.removeEventListener = (t, fn) => { const a = winL[t]; if (a) { const i = a.indexOf(fn); if (i >= 0) a.splice(i, 1) } }
  win.dispatch = (t, ev) => { (winL[t] || []).slice().forEach((fn) => fn(ev)) }
  win.matchMedia = undefined
  globalThis.window = win
  globalThis.requestAnimationFrame = (cb) => { rafId += 1; rafQueue.push({ id: rafId, cb }); return rafId }
  globalThis.cancelAnimationFrame = (id) => { const i = rafQueue.findIndex((r) => r.id === id); if (i >= 0) rafQueue.splice(i, 1) }
  const doc = { documentElement: makeEl('html'), body: makeEl('body'), createElement: (tag) => makeEl(tag) }
  globalThis.document = doc
  const vars = opts.cssVars ?? {}
  globalThis.getComputedStyle = () => ({ getPropertyValue: (name) => vars[name] ?? '' })
  const roInstances = []
  globalThis.ResizeObserver = class {
    constructor (cb) { this.cb = cb; this.disconnected = false; roInstances.push(this) }
    observe (el) { this.el = el }
    disconnect () { this.disconnected = true }
    trigger (w, h) { this.cb([{ contentRect: { width: w, height: h } }]) }
  }
  const moInstances = []
  globalThis.MutationObserver = class {
    constructor (cb) { this.cb = cb; this.disconnected = false; moInstances.push(this) }
    observe () {}
    disconnect () { this.disconnected = true }
    trigger () { this.cb([]) }
  }
  return {
    win, doc, rafQueue, roInstances, moInstances, vars,
    flushRaf (max = 100000) { let n = 0; while (rafQueue.length > 0 && n < max) { const r = rafQueue.shift(); r.cb(); n++ } return n },
    stepRaf () { const r = rafQueue.shift(); if (r) { r.cb(); return true } return false }
  }
}

/**
 * React giả: hook theo vị trí, useRef ỔN ĐỊNH qua các lần render (để test gắn
 * canvas/wrap vào ref rồi chạy effect), ghi lại setter + effect.
 */
export function createReactMock () {
  let ctx = { queue: [], idx: 0, sets: [], effects: [] }
  const React = {
    createElement: (type, props, ...children) => ({ type, props: props ?? {}, children: children.flat(Infinity).filter((c) => c !== null && c !== undefined && c !== false && c !== true) }),
    useState: (init) => {
      const i = ctx.idx++
      const v = i < ctx.queue.length ? ctx.queue[i] : (typeof init === 'function' ? init() : init)
      if (i >= ctx.queue.length) ctx.queue[i] = v
      return [v, (nv) => ctx.sets.push({ idx: i, value: nv })]
    },
    useEffect: (fn) => { ctx.effects.push(fn) },
    useCallback: (fn) => fn,
    useRef: (init) => {
      const i = ctx.idx++
      if (i >= ctx.queue.length || !ctx.queue[i] || typeof ctx.queue[i] !== 'object' || !('current' in ctx.queue[i])) ctx.queue[i] = { current: init ?? null }
      return ctx.queue[i]
    }
  }
  function render (comp, props, queue) {
    ctx = { queue: queue ?? [], idx: 0, sets: [], effects: [] }
    const tree = comp(props ?? {})
    return { tree, sets: ctx.sets, effects: ctx.effects, queue: ctx.queue }
  }
  function expand (type, props) {
    const saved = ctx
    ctx = { queue: [], idx: 0, sets: [], effects: [] }
    try { return type(props ?? {}) } finally { ctx = saved }
  }
  function flat (tree) {
    const out = []
    const walk = (n) => { if (!n || typeof n !== 'object') return; out.push(n); if (typeof n.type === 'function') { walk(expand(n.type, n.props)); return } (n.children ?? []).forEach(walk) }
    walk(tree)
    return out
  }
  function findComp (tree, name) {
    let found = null
    const walk = (n) => { if (!n || typeof n !== 'object' || found) return; if (typeof n.type === 'function' && n.type.name === name) { found = n.type; return } (n.children ?? []).forEach(walk) }
    walk(tree)
    return found
  }
  return { React, render, flat, findComp, expand }
}